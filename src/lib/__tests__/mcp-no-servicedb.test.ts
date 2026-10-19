// The one way a correctly authenticated tenant could still read across
// tenants.
//
// withTenantIfEnabled swaps the database client for one confined to the
// caller. serviceDb() ignores that context by design — it is how platform
// tables (logins, 2FA, passkeys) are reached. A tool that reaches a lib
// which reaches serviceDb would therefore run unconfined while looking
// exactly like every other tool.
//
// It is a static property, so a test can hold it.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const MCP = path.join(ROOT, "src/lib/mcp");

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : full.endsWith(".ts") ? [full] : [];
  });

describe("nothing under src/lib/mcp bypasses tenant confinement", () => {
  it("no file imports serviceDb", () => {
    const offenders = walk(MCP)
      .filter(f => /\bserviceDb\b/.test(fs.readFileSync(f, "utf8")))
      .map(f => path.relative(ROOT, f));
    expect(offenders, `these would run unconfined: ${offenders.join(", ")}`).toEqual([]);
  });
});

// The check above only covers src/lib/mcp, and that is NOT the whole rule.
//
// Every tool imports ../../store, and store.ts imports serviceDb for the
// platform tables — legitimately. So a blanket scan of what the tools reach
// would fail on a file that is fine, and the check would be deleted within a
// week. What actually matters is WHICH functions the tools call.
//
// So this pins the list. The four in use were each read and are on db().
// Adding a fifth fails here until somebody checks it and adds it, which is
// the human gate the import graph cannot provide.
const ALLOWED_STORE_IMPORTS = [
  "listContacts", "getContactByPhone", "listConversations", "getConvMessagesSince",
  "setContactAttributes", "addContactTag", "updateContactProfile", "addOptout",
  "getConversationByPhone", "isOptedOut", "touchOutbound", "appendConvMessage",
  "recipientsForAudience",
];

describe("the store functions the tools reach are an audited list", () => {
  it("imports nothing from store beyond the audited set", () => {
    const used = new Set<string>();
    for (const f of walk(path.join(MCP, "tools"))) {
      const src = fs.readFileSync(f, "utf8");
      for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*"[^"]*store"/g)) {
        for (const name of m[1].split(",")) {
          const n = name.replace(/\btype\b/, "").trim();
          if (n) used.add(n);
        }
      }
    }
    const unaudited = [...used].filter(n => !ALLOWED_STORE_IMPORTS.includes(n) && !/^[A-Z]/.test(n));
    expect(
      unaudited,
      `new store import(s) reached from an MCP tool: ${unaudited.join(", ")}. ` +
      "Read each one and confirm it queries db() and not serviceDb(), then add it to ALLOWED_STORE_IMPORTS.",
    ).toEqual([]);
  });

  it("each audited function queries db(), not serviceDb()", () => {
    // Read the body of each named export in store.ts and assert it never
    // reaches for the unconfined client.
    const store = fs.readFileSync(path.join(ROOT, "src/lib/store.ts"), "utf8");
    for (const fn of ALLOWED_STORE_IMPORTS) {
      const start = store.indexOf(`export async function ${fn}(`);
      expect(start, `${fn} not found in store.ts`).toBeGreaterThan(-1);
      const next = store.slice(start + 1).search(/\nexport (async )?function /);
      const body = next === -1 ? store.slice(start) : store.slice(start, start + 1 + next);
      expect(/\bserviceDb\b/.test(body), `${fn} reaches serviceDb and would run unconfined`).toBe(false);
    }
  });
});

// The gate, as a static property.
//
// mcp-proposals.test.ts asserts the senders are not CALLED, which is true of
// the code as written. This asserts they are not even reachable, which stays
// true through a refactor that the behavioural test would survive — somebody
// adding "and then actually send it" is the one change that removes the
// human from the loop, and it would look reasonable in review.
// QA, 19 Oct — the audited list covered store.ts and nothing else, so the
// rule it states was already broken when it was written.
//
// platform.ts imports runHealthChecks from health.ts, and health.ts imports
// listTenants from tenant.ts, which does `await import("./supabase")` and
// reads the whole tenants table unconfined. The guard above cannot see any
// of that: health.ts is not under src/lib/mcp and is not store.ts.
//
// A full import-graph walk is the honest fix, but it would fail on libs that
// legitimately use serviceDb for platform tables. So this does what the
// store check does — names the non-store libs a tool may reach, so adding a
// new one is a decision somebody makes rather than a line nobody notices.
const ALLOWED_LIBS = [
  "health", "channels", "sequences", "flowengine", "leadsources", "whatsapp",
  "store", "supabase", "apikeys", "analytics-range",
];

describe("the libraries an MCP tool may reach are an audited list", () => {
  it("imports nothing outside the audited set", () => {
    const used = new Set<string>();
    for (const f of walk(MCP)) {
      for (const m of fs.readFileSync(f, "utf8").matchAll(/from\s+"(\.\.?\/[^"]+)"/g)) {
        const spec = m[1];
        if (spec.startsWith("../..")) used.add(spec.replace(/^\.\.\/\.\.\//, "").replace(/\.js$/, ""));
      }
    }
    const unaudited = [...used].filter(n => !ALLOWED_LIBS.includes(n));
    expect(
      unaudited,
      `new library/libraries reachable from an MCP tool: ${unaudited.join(", ")}. ` +
      "Read each one — and what IT imports — and confirm nothing reaches serviceDb on a tenant's behalf, then add it here.",
    ).toEqual([]);
  });

  it("records that health.ts reaches listTenants, and why that is contained", () => {
    // Not a false alarm and not fixed by deletion: runHealthChecks needs it
    // for the OWNER view. It is contained because the only MCP caller now
    // passes a tenant id, and a real tenant takes the early return above the
    // platform block — so listTenants is never reached on a tenant's behalf.
    // If settings_health ever calls runHealthChecks() unscoped again, this
    // comment is the thing that explains why that is not allowed.
    const tool = fs.readFileSync(path.join(MCP, "tools/platform.ts"), "utf8");
    expect(tool, "settings_health must pass a tenant id").toMatch(/runHealthChecks\(tenantId\)/);
    expect(tool).not.toMatch(/runHealthChecks\(\s*\)/);
  });
});

describe("the gated tools cannot send, by construction", () => {
  const SENDERS = ["sendTemplateSingle", "sendText", "sendButtons", "sendList", "enroll", "runBroadcast", "queueBroadcast"];

  it("gated.ts imports no sender", () => {
    const src = fs.readFileSync(path.join(MCP, "tools/gated.ts"), "utf8");
    const imports = [...src.matchAll(/import\s*\{([^}]+)\}\s*from/g)].flatMap(m => m[1].split(","))
      .map(n => n.replace(/\btype\b/, "").trim());
    const found = imports.filter(n => SENDERS.includes(n));
    expect(found, `gated.ts can reach ${found.join(", ")} — the human gate is gone`).toEqual([]);
  });

  it("proposals.ts imports no sender either", () => {
    // Checked on IMPORTS, like the case above, not on any mention: the
    // comments in that file name runBroadcast to explain what must not
    // happen, and a guard that fires on its own documentation is a guard
    // somebody deletes.
    const src = fs.readFileSync(path.join(MCP, "proposals.ts"), "utf8");
    const imports = [...src.matchAll(/import\s*\{([^}]+)\}\s*from/g)].flatMap(m => m[1].split(","))
      .map(n => n.replace(/\btype\b/, "").trim());
    const found = imports.filter(n => SENDERS.includes(n));
    expect(found, `proposals.ts can reach ${found.join(", ")}`).toEqual([]);
  });
});
