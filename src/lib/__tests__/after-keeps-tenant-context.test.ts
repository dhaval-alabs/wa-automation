// The tenant context must survive Next's after().
//
// Several entry points defer their CRM sync and follow-up automation with
// after(): the WhatsApp webhook pushes the LeadSquared activity there, and the
// web-chat widget mirrors both sides of the conversation. Those callbacks read
// contacts and write conversations, so they need the same confinement as the
// request that scheduled them.
//
// after() is different from every other async shape tenantcontext.test.ts
// covers. A `void (async () => …)()` is an ordinary child of the current
// execution context and inherits the store for free. An after callback is
// handed to Next, stored in a list, and invoked LATER by Next's own scheduler —
// after the response has been sent. Whether our store reaches it depends
// entirely on whether Next captures the async context at the moment after() is
// called, and that is Next's implementation detail, not ours.
//
// It does: next/dist/server/after/after-context.js wraps the callback in
// bindSnapshot(), which is AsyncLocalStorage.bind — the static form that
// captures EVERY async store and restores them all when the function runs.
//
// If a Next upgrade changed that, nothing would break loudly. The CRM sync
// would quietly move back onto the service client, reading contacts across all
// tenants, and the only evidence would be a LeadSquared activity pushed against
// the wrong business's lead. So both halves are pinned here: that Node's bind
// really does carry our store, and that Next still uses it.
import { describe, it, expect, vi } from "vitest";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "fs";
import { join } from "path";

const A = "00000000-0000-0000-0000-000000000001";
const B = "22222222-2222-2222-2222-222222222222";

vi.mock("../tenantdb", () => ({
  tenantDb: async (tenantId: string) => ({ __label: `tenant:${tenantId}` }),
  tenantToken: async () => "token",
  tenantDbAvailable: () => true,
  clearTenantDbCache: () => {},
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ __label: "service" }) }));

const label = (c: unknown) => (c as { __label: string }).__label;

// Stands in for Next's AfterContext: collect bound callbacks during the
// request, run them once it is over. Deliberately the same two steps Next
// takes — bindSnapshot at schedule time, invoke from outside the request.
function makeAfter() {
  const queue: (() => Promise<unknown>)[] = [];
  return {
    after(cb: () => Promise<unknown>) { queue.push(AsyncLocalStorage.bind(cb)); },
    async flush() { for (const cb of queue) await cb(); },
  };
}

describe("after() callbacks keep the tenant context", () => {
  it("a callback scheduled inside a context still gets the confined client", async () => {
    process.env.SUPABASE_JWT_SECRET = "s".repeat(48);
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_KEY = "service-key";
    vi.resetModules();
    const { runAsTenant } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    const a = makeAfter();

    let seen = "";
    await runAsTenant(A, async () => { a.after(async () => { seen = label(db()); }); });

    // The request is over and the context has been restored — exactly the state
    // Next runs after callbacks in.
    expect(label(db())).toBe("service");
    await a.flush();
    expect(seen).toBe(`tenant:${A}`);
  });

  it("two requests' callbacks keep their own tenants", async () => {
    // Both are queued before either runs, so a captured-per-callback store is
    // distinguishable from one read at flush time.
    vi.resetModules();
    const { runAsTenant } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    const a = makeAfter();

    const seen: string[] = [];
    await runAsTenant(A, async () => { a.after(async () => { seen.push(label(db())); }); });
    await runAsTenant(B, async () => { a.after(async () => { seen.push(label(db())); }); });
    await a.flush();
    expect(seen).toEqual([`tenant:${A}`, `tenant:${B}`]);
  });

  it("an UNBOUND callback loses it — the positive control", async () => {
    // Proves the two tests above pass because of the binding and not because
    // the store happens to still be set when the queue is drained. This is the
    // exact behaviour we would get if Next stopped binding.
    vi.resetModules();
    const { runAsTenant } = await import("../tenantcontext");
    const { db } = await import("../supabase");
    const queue: (() => Promise<unknown>)[] = [];

    let seen = "";
    await runAsTenant(A, async () => { queue.push(async () => { seen = label(db()); }); });
    for (const cb of queue) await cb();
    expect(seen).toBe("service");
  });
});

describe("Next still binds the async context into after()", () => {
  it("after-context.js wraps the callback in a context-capturing bind", () => {
    const src = readFileSync(
      join(__dirname, "../../../node_modules/next/dist/server/after/after-context.js"),
      "utf8",
    );
    // Tolerant on purpose: bindSnapshot, a direct .bind, or snapshot() all
    // capture the async context. Only an unwrapped callback is a problem, so a
    // rename inside the same mechanism must not fail this.
    // Next compiles the helper call as `(0, _mod.bindSnapshot)(cb)`, so the
    // identifier is followed by `)` rather than `(` — match the name itself.
    const binds = /bindSnapshot|AsyncLocalStorage\.bind\s*\(|\.snapshot\s*\(\s*\)/.test(src);
    expect(binds, [
      "Next's after() no longer appears to capture the async context when a",
      "callback is scheduled.",
      "",
      "If that is right, every after() callback in this codebase has silently",
      "left its tenant context: the CRM syncs in the WhatsApp webhook and the",
      "web-chat widget would run on the SERVICE client, reading contacts across",
      "all tenants and pushing activity against the wrong business's lead.",
      "",
      "Check next/dist/server/after/after-context.js. If the mechanism was only",
      "renamed, widen the pattern in this test. If the binding is genuinely gone,",
      "capture the tenant explicitly at the call site instead:",
      "  const t = currentTenantId();",
      "  after(() => withTenantIfEnabled(t, () => sync(…)));",
    ].join("\n")).toBe(true);
  });
});
