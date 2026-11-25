// Tapping "Opt-In" on a WhatsApp template records consent.
//
// Mindbird sends a MARKETING template only to someone with an opt-in on
// record. That record came only from an import with the consent box ticked,
// so a student who tapped "Opt-In" on the subscription template was still
// skipped by every marketing broadcast. The tap now records it, with the
// message as the evidence, and the bot stays out of the reply.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

type Contact = { id: string; phone: string; optin_at: string | null; optin_source?: string; optin_method?: string; optin_evidence?: string | null };

const h = vi.hoisted(() => ({ contacts: [] as Contact[], ledger: [] as Record<string, unknown>[], failLedger: false }));

vi.mock("../supabase", () => ({
  db: () => ({
    from(table: string) {
      const filters: ((r: Contact) => boolean)[] = [];
      let patch: Partial<Contact> | null = null, lim = Infinity;
      const hit = () => h.contacts.filter(r => filters.every(f => f(r))).slice(0, lim);
      const b = {
        select: () => b,
        eq(k: keyof Contact, v: unknown) { filters.push(r => r[k] === v); return b; },
        like(k: keyof Contact, pat: string) { const tail = pat.replace(/^%/, ""); filters.push(r => String(r[k]).endsWith(tail)); return b; },
        limit(n: number) { lim = n; return b; },
        update(p: Partial<Contact>) { patch = p; return b; },
        async maybeSingle() { return { data: hit()[0] ?? null, error: null }; },
        async insert(row: Record<string, unknown>) {
          if (table !== "wa_consent_log") return { error: null };
          if (h.failLedger) throw new Error("ledger down");
          h.ledger.push(row); return { error: null };
        },
        then(res: (v: unknown) => unknown) {
          if (patch) for (const r of hit()) Object.assign(r, patch);
          return Promise.resolve({ data: null, error: null }).then(res);
        },
      };
      return b;
    },
  }),
}));

const { grantConsentFromReply, OPTIN_REPLY_RE } = await import("../audience");

beforeEach(() => {
  h.contacts = [{ id: "c1", phone: "919876500001", optin_at: null }, { id: "c2", phone: "9876500002", optin_at: null }];
  h.ledger = []; h.failLedger = false;
});

describe("what counts as opting in", () => {
  it("the button and the same words typed", () => {
    for (const t of ["Opt-In", "opt in", "OPTIN", "  Opt In  ", "Subscribe"]) expect(OPTIN_REPLY_RE.test(t), t).toBe(true);
  });

  it("never a question that mentions it, an opt-out, or START", () => {
    for (const t of ["how do I opt in?", "opt in later", "Opt-Out", "stop", "start", "yes"]) expect(OPTIN_REPLY_RE.test(t), t).toBe(false);
  });
});

describe("grantConsentFromReply", () => {
  it("marks the contact opted in and keeps the tap as evidence", async () => {
    expect(await grantConsentFromReply({ phone: "919876500001", text: "Opt-In", messageId: "wamid.IN", repliedTo: "wamid.TEMPLATE", tapped: true })).toBe(true);
    expect(h.contacts[0]).toMatchObject({ optin_source: "inbound_message", optin_method: 'Tapped "Opt-In" on a WhatsApp message' });
    expect(h.contacts[0].optin_at).toBeTruthy();
    expect(h.ledger).toEqual([expect.objectContaining({
      contact_id: "c1", event: "granted", actor: "contact",
      evidence: "WhatsApp message wamid.IN, replying to wamid.TEMPLATE",
    })]);
  });

  it("finds a contact saved without the country code", async () => {
    await grantConsentFromReply({ phone: "919876500002", text: "opt in", messageId: "wamid.X", tapped: false });
    expect(h.contacts[1].optin_at).toBeTruthy();
    expect(h.contacts[1].optin_method).toBe('Replied "opt in" on WhatsApp');
  });

  it("reports failure instead of throwing inside the webhook", async () => {
    h.failLedger = true;
    await expect(grantConsentFromReply({ phone: "919876500001", text: "Opt-In", messageId: "m", tapped: true })).resolves.toBe(false);
  });
});

// The webhook wiring is control flow inside one long handler, so it is read
// as source: what matters is where these lines sit relative to each other.
describe("the WhatsApp webhook", () => {
  const src = readFileSync(join(process.cwd(), "src/app/api/webhooks/whatsapp/route.ts"), "utf8");
  const at = (needle: string) => {
    const i = src.indexOf(needle);
    expect(i, `missing: ${needle}`).toBeGreaterThan(-1);
    return i;
  };

  it("records the opt-in after the opt-out gates, so a STOP is still a STOP", () => {
    expect(at("if (OPTOUT_RE.test(text))")).toBeLessThan(at("if (OPTIN_REPLY_RE.test(text)) {"));
    expect(at("if ((await optoutSet()).has(last10(from))) return;")).toBeLessThan(at("if (OPTIN_REPLY_RE.test(text)) {"));
  });

  it("thanks them on every line except a counsellor's personal one (a broadcast-only line answers their own Opt-In)", () => {
    expect(src).toContain('if (optedIn && channel?.mode !== "manual") {');
  });

  it("keeps the bot from answering \"Opt-In\" as if it were a question", () => {
    expect(at("if (optedIn) return;")).toBeLessThan(at("const handledByDrip"));
  });
});
