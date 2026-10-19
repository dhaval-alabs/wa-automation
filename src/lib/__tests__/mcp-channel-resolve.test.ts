// An MCP tool must never fall through to the platform's own WhatsApp number.
//
// QA, 19 Oct. credsFor() answers `undefined` for BOTH "no channel asked for"
// and "that channel id does not resolve" — and under RLS, another tenant's
// channel id is exactly "does not resolve". The senders read undefined as
// "use META_WA_ACCESS_TOKEN", which health.ts itself calls "the company's
// own primary line".
//
// So a tenant holding the templates scope could list, create on, and DELETE
// from the platform operator's WhatsApp Business Account — and be told it
// worked. Omitting channel_id did the same thing, and that is the default
// path for any agent that does not know a channel id.
//
// Two rules, and the second matters as much as the first: a channel that was
// ASKED FOR and did not resolve is an error, and no channel asked for means
// the tenant's own default — never the environment.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  channels: [] as { id: string; name: string; isDefault: boolean; active: boolean; kind: string; token: string; phoneId: string }[],
}));

vi.mock("../channels", () => ({
  getChannel: async (id: string) => h.channels.find(c => c.id === id) ?? null,
  explicitDefaultChannel: async () => h.channels.find(c => c.isDefault && c.active) ?? undefined,
}));

const { resolveToolChannel } = await import("../mcp/channel");

const CH = (id: string, isDefault = false) => ({ id, name: `num-${id}`, isDefault, active: true, kind: "whatsapp", token: "t", phoneId: "p" });

beforeEach(() => { h.channels = [CH("ch-A", true), CH("ch-B")]; });

describe("a channel the caller named", () => {
  it("resolves when it is theirs", async () => {
    const r = await resolveToolChannel("ch-B");
    expect(r.error).toBeUndefined();
    expect(r.name).toBe("num-ch-B");
  });

  it("is an ERROR when it does not resolve — never a silent downgrade", async () => {
    // Another tenant's id looks exactly like this under RLS.
    const r = await resolveToolChannel("ch-SOMEBODY-ELSE");
    expect(r.creds, "it fell through to the env credentials").toBeUndefined();
    expect(r.error).toMatch(/not connected|no such number/i);
  });
});

describe("no channel named", () => {
  it("uses the tenant's own default", async () => {
    const r = await resolveToolChannel(null);
    expect(r.error).toBeUndefined();
    expect(r.name).toBe("num-ch-A");
  });

  it("is an ERROR when the tenant has no usable default", async () => {
    // The old behaviour here was the worst case: undefined creds, which the
    // senders read as the platform's own number.
    h.channels = [];
    const r = await resolveToolChannel(null);
    expect(r.creds).toBeUndefined();
    expect(r.error).toMatch(/no WhatsApp number|not connected/i);
  });

  it("never returns undefined creds without an error", async () => {
    // The invariant that makes the fall-through impossible: a caller that
    // checks `error` can never be handed undefined creds.
    for (const ref of [null, "ch-A", "ch-nope"]) {
      h.channels = ref === "ch-A" ? [CH("ch-A", true)] : [];
      const r = await resolveToolChannel(ref);
      expect(Boolean(r.creds) || Boolean(r.error), String(ref)).toBe(true);
    }
  });
});
