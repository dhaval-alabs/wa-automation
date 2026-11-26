// Suspending a tenant has to actually stop them sending.
//
// tenantMaySend() was correct from the day it was written and was called from
// exactly one place — cronpasses.ts. So "suspended" stopped a tenant's cron and
// nothing else: they could still broadcast, reply, send templates and mint OTPs
// from the portal. A billing status that blocks nothing cannot be the basis for
// charging anyone, which is why this is a production blocker and not polish.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const TENANT = "22222222-2222-2222-2222-222222222222";

const h = vi.hoisted(() => ({
  tenantId: null as string | null,
  tenants: [] as { id: string; status: string }[],
  throws: false,
}));

vi.mock("../tenantstore", () => ({ currentTenantId: () => h.tenantId, callerTenantId: () => h.tenantId }));
vi.mock("../tenant", async (orig) => {
  const real = await orig<typeof import("../tenant")>();
  return {
    ...real,
    listTenants: async () => {
      if (h.throws) throw new Error("register unavailable");
      return h.tenants;
    },
  };
});

async function gate() {
  const m = await import("../sendgate");
  m.clearSendGateCache();
  return m;
}

beforeEach(() => {
  h.tenantId = TENANT;
  h.tenants = [{ id: TENANT, status: "active" }, { id: COMPANY, status: "active" }];
  h.throws = false;
  vi.resetModules();
});

describe("who may send", () => {
  it.each([
    ["active", null],
    ["trialing", null],
    ["grace", null],
  ])("lets a %s tenant send", async (status, expected) => {
    const { sendBlockedReason } = await gate();
    h.tenants = [{ id: TENANT, status }];
    expect(await sendBlockedReason()).toBe(expected);
  });

  it("stops a suspended tenant, with a reason an admin can act on", async () => {
    const { sendBlockedReason } = await gate();
    h.tenants = [{ id: TENANT, status: "suspended" }];
    const r = await sendBlockedReason();
    expect(r).toMatch(/suspended/i);
    expect(r).toMatch(/invoice/i);   // says what to DO, not just what happened
  });

  it("stops a cancelled tenant, and says something different", async () => {
    const { sendBlockedReason } = await gate();
    h.tenants = [{ id: TENANT, status: "cancelled" }];
    const r = await sendBlockedReason();
    expect(r).toMatch(/cancelled/i);
    expect(r).toMatch(/support/i);
    // Not the same message: "pay your invoice" is wrong advice for an account
    // that was deliberately closed.
    h.tenants = [{ id: TENANT, status: "suspended" }];
    const { sendBlockedReason: s2 } = await gate();
    expect(await s2()).not.toBe(r);
  });

  it("grace still sends — that is the point of a grace window", async () => {
    // A failed payment must not cut a business off mid-conversation with their
    // own customers; the window exists so somebody can fix the card.
    const { sendBlockedReason } = await gate();
    h.tenants = [{ id: TENANT, status: "grace" }];
    expect(await sendBlockedReason()).toBeNull();
  });
});

describe("what it deliberately does not block", () => {
  it("allows everything when there is no tenant context", async () => {
    // Enforcement off, or an unscoped internal path. Must behave exactly as
    // before this file existed.
    const { sendBlockedReason } = await gate();
    h.tenantId = null;
    h.tenants = [{ id: TENANT, status: "suspended" }];
    expect(await sendBlockedReason()).toBeNull();
  });

  it("allows an unknown tenant rather than guessing", async () => {
    const { sendBlockedReason } = await gate();
    h.tenants = [];
    expect(await sendBlockedReason()).toBeNull();
  });

  it("FAILS OPEN when the register cannot be read", async () => {
    // The opposite default to the isolation gate, on purpose. Failing closed on
    // a database blip would stop every paying tenant's messages — a visible
    // outage caused by our own infrastructure — to prevent a suspended tenant
    // sending for up to a minute. The asymmetry points the other way here.
    const { sendBlockedReason } = await gate();
    h.throws = true;
    expect(await sendBlockedReason()).toBeNull();
  });
});

describe("caching", () => {
  it("does not re-read the register for every recipient of a broadcast", async () => {
    const { sendBlockedReason, clearSendGateCache } = await import("../sendgate");
    clearSendGateCache();
    let reads = 0;
    const mod = await import("../tenant");
    vi.spyOn(mod, "listTenants").mockImplementation(async () => { reads++; return h.tenants as never; });
    for (let i = 0; i < 50; i++) await sendBlockedReason();
    expect(reads).toBe(1);
  });
});

describe("every sender is gated", () => {
  // A guard, not an example. Adding a new sender without the gate is the
  // realistic way this regresses — it would pass every other test in the suite.
  const src = readFileSync(join(__dirname, "../whatsapp.ts"), "utf8");

  // Posts content into a customer's thread but is exempt, with the reason:
  const EXEMPT: Record<string, string> = {
    sendTypingIndicator: "carries no content and expires by itself; blocking it would only make the bot look broken",
  };

  function sendersHittingMeta(): string[] {
    const out: string[] = [];
    const lines = src.split("\n");
    let current: string | null = null;
    for (const line of lines) {
      const m = line.match(/^export async function (\w+)\(/);
      if (m) current = m[1];
      // "etch(" rather than "fetch(", so this matches both a bare fetch and
      // the extFetch wrapper that gave every outbound call a timeout. That
      // rename broke this scan to zero matches, and the control below is the
      // only reason anyone noticed — a scan that silently finds nothing passes
      // every assertion built on it.
      if (current && /etch\(`\$\{GRAPH\}\/\$\{phoneId\}\/messages`/.test(line)) {
        if (!out.includes(current)) out.push(current);
      }
    }
    return out;
  }

  it("found the senders — the control", () => {
    // Without this a broken regex would find nothing and pass everything.
    expect(sendersHittingMeta().length).toBeGreaterThanOrEqual(10);
  });

  it("every function that posts a message checks the gate first", () => {
    const ungated = sendersHittingMeta().filter(fn => {
      if (fn in EXEMPT) return false;
      const start = src.indexOf(`export async function ${fn}(`);
      const body = src.slice(start, start + 1200);
      return !body.includes("sendBlockedReason()");
    });
    expect(ungated, `ungated senders (add the gate, or list them in EXEMPT with a reason): ${ungated.join(", ")}`).toEqual([]);
  });

  it("sendCampaign returns the gate as a SendResult, not a bare error", () => {
    // Its callers destructure SendResult; returning { error } would throw on
    // .sentCount and read as a crash rather than a blocked account.
    const at = src.indexOf("export async function sendCampaign(");
    const body = src.slice(at, at + 1200);
    expect(body).toMatch(/skippedCount: params\.recipients\.length/);
    expect(body).toMatch(/errors: \[blocked\]/);
  });
});
