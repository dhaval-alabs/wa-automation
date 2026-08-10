import { describe, it, expect, vi, beforeEach } from "vitest";

// Tiny in-memory fake of the exact Supabase chains handlehub.ts calls:
//   .from(t).select("*").order(...)            → thenable, returns rows
//   .from(t).select("*").eq(k, v).maybeSingle() → single row or null
const h = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]> }));

vi.mock("../supabase", () => ({
  db: () => ({
    from(table: string) {
      return {
        select() {
          const filters: [string, unknown][] = [];
          const rows = () => (h.tables[table] ?? []).filter(r => filters.every(([k, v]) => r[k] === v));
          const builder = {
            eq(k: string, v: unknown) { filters.push([k, v]); return builder; },
            order() { return builder; },
            async maybeSingle() { const hit = rows()[0]; return { data: hit ? { ...hit } : null, error: null }; },
            then(resolve: (v: { data: Record<string, unknown>[]; error: null }) => void) {
              resolve({ data: rows().map(r => ({ ...r })), error: null });
            },
          };
          return builder;
        },
      };
    },
  }),
}));

import { parseRef, stripRef, trackedLink, resolveBridgeTarget, bridgeUrl, starterMessage, REF_RE } from "../handlehub";

// Handle Hub attribution loop, current format: a tracked link embeds its ref
// code as INVISIBLE zero-width characters after the greeting — the customer's
// prefilled (and sent) message reads completely clean, nothing bracketed. On
// inbound the webhook must recover that exact code and strip the payload so
// the stored/answered message is the customer's real, visible text.
describe("Handle Hub — invisible ref encoding", () => {
  it("builds a wa.me link whose VISIBLE text is exactly the greeting — nothing bracketed", () => {
    const link = trackedLink({ number: "919555219007", handle: "analytixlabs", greeting: "Hi! I'd like to know more." }, { refCode: "ab12cd" });
    expect(link).toContain("https://wa.me/919555219007?text=");
    const prefilled = decodeURIComponent(link!.split("text=")[1]);
    expect(prefilled).not.toContain("[");
    expect(prefilled).not.toContain("ref");
    expect(prefilled.replace(/[\u200B\u200C\u200D]/g, "")).toBe("Hi! I'd like to know more.");
  });

  it("returns null when no number is configured", () => {
    expect(trackedLink({ number: "", handle: "x", greeting: "Hi" }, { refCode: "ab12cd" })).toBeNull();
  });

  it("round-trips: the code minted into a link is exactly what parseRef recovers, and stripRef leaves the greeting untouched", () => {
    const cfg = { number: "919555219007", handle: "x", greeting: "Hello!" };
    const link = trackedLink(cfg, { refCode: "k7m2q9" })!;
    const prefilled = decodeURIComponent(link.split("text=")[1]);
    expect(parseRef(prefilled)).toBe("k7m2q9");
    expect(stripRef(prefilled)).toBe("Hello!");
  });

  it("round-trips codes of varying length (genCode doesn't always yield exactly 7 chars)", () => {
    for (const code of ["a", "ab12", "z9x8w7v6", "0123456789abcdef"]) {
      const link = trackedLink({ number: "919555219007", handle: "", greeting: "Hi" }, { refCode: code })!;
      const prefilled = decodeURIComponent(link.split("text=")[1]);
      expect(parseRef(prefilled)).toBe(code);
    }
  });

  it("degrades gracefully when the customer edits the prefilled text away — unattributed, not broken", () => {
    expect(parseRef("hi, just curious about pricing")).toBeNull();
    expect(stripRef("hi, just curious about pricing")).toBe("hi, just curious about pricing");
  });

  it("still recognizes the legacy visible [ref:CODE]/(ref:CODE) format for links already handed out", () => {
    expect(parseRef("Hi there [ref:ab12cd]")).toBe("ab12cd");
    expect(parseRef("Hello (REF: XY99Z)")).toBe("xy99z");
    expect(stripRef("Hi! I'd like to know more. [ref:ab12cd]")).toBe("Hi! I'd like to know more.");
    expect(stripRef("Interested  [ref:zzzz]  in the course")).toBe("Interested in the course");
  });

  it("REF_RE (legacy format) ignores a code that's too short/long (avoids false positives)", () => {
    expect(parseRef("[ref:ab]")).toBeNull();
    expect(parseRef("[ref:abcdef0123456789xyz]")).toBeNull();
    expect(REF_RE.test("[ref:abcd]")).toBe(true);
  });
});

// Google Ads "Message assets" take a phone number and a starter message and
// nothing else — no URL — so the tracking code has to travel inside the message
// itself. This is the text pasted into that box.
describe("Handle Hub — starter message (Google Ads Message asset)", () => {
  const EP = { number: "919555525908", handle: "", greeting: "Hi! I'd like to know more." };
  const GOOGLE_TEXT = "Hi, I found your course on Google. Can you please share more details about your Data Science / Analytics / AI program?";
  const visible = (s: string) => s.replace(/[\u200B\u200C\u200D]/g, "");

  it("uses the source's own message when set, so each campaign keeps its wording", () => {
    const m = starterMessage(EP, { refCode: "g00gle1", message: GOOGLE_TEXT });
    expect(visible(m)).toBe(GOOGLE_TEXT);      // reads exactly as typed…
    expect(parseRef(m)).toBe("g00gle1");        // …and still carries the code
  });

  it("falls back to the entry point greeting when the source has no message of its own", () => {
    expect(visible(starterMessage(EP, { refCode: "abc1234" }))).toBe("Hi! I'd like to know more.");
    expect(visible(starterMessage(EP, { refCode: "abc1234", message: "   " }))).toBe("Hi! I'd like to know more.");
    expect(visible(starterMessage(EP, { refCode: "abc1234", message: null }))).toBe("Hi! I'd like to know more.");
  });

  it("survives the round trip the customer's message actually takes", () => {
    // Google prefills it → customer sends it verbatim → webhook decodes+strips.
    const sent = starterMessage(EP, { refCode: "k7m2q9", message: GOOGLE_TEXT });
    expect(parseRef(sent)).toBe("k7m2q9");
    expect(stripRef(sent)).toBe(GOOGLE_TEXT);
  });

  it("two campaigns on the SAME number stay distinguishable", () => {
    const noida = starterMessage(EP, { refCode: "noida11", message: GOOGLE_TEXT });
    const blr = starterMessage(EP, { refCode: "blr2222", message: GOOGLE_TEXT });
    expect(visible(noida)).toBe(visible(blr));   // identical to the reader…
    expect(parseRef(noida)).toBe("noida11");     // …different to us
    expect(parseRef(blr)).toBe("blr2222");
  });

  it("trackedLink is built from the same text, so link and Message asset agree", () => {
    const link = trackedLink(EP, { refCode: "g00gle1", message: GOOGLE_TEXT })!;
    const prefilled = decodeURIComponent(link.split("text=")[1]);
    expect(prefilled).toBe(starterMessage(EP, { refCode: "g00gle1", message: GOOGLE_TEXT }));
  });
});

// The /chat bridge page: Google Ads can't point at wa.me (off-domain
// destination + auto-redirect are both disallowed), so ads land here and the
// customer taps through — which is what lets the ref code ride along and makes
// Google traffic attributable instead of guessed at.
describe("Handle Hub — /chat bridge resolution", () => {
  const PPC = { id: "ep_ppc", label: "PPC", number: "919555525908", handle: "", greeting: "Hi!", created_at: "2026-01-01" };
  const ORGANIC = { id: "ep_org", label: "Organic", number: "919555219007", handle: "", greeting: "Hello!", created_at: "2026-01-02" };

  beforeEach(() => {
    h.tables.wa_handle_entry_points = [{ ...PPC }, { ...ORGANIC }];
    h.tables.wa_handle_sources = [
      { id: "s1", entry_point_id: "ep_ppc", label: "Google Brand", ref_code: "g00gle1", kind: "link", touches: 0, last_touch_at: null, created_at: "2026-01-03" },
      { id: "s2", entry_point_id: "ep_org", label: "Website Footer", ref_code: "web5678", kind: "link", touches: 0, last_touch_at: null, created_at: "2026-01-04" },
    ];
  });

  const codeIn = (link: string) => parseRef(decodeURIComponent(link.split("text=")[1]));

  it("resolves ?src=<ref code> to that source's OWN number, with the code embedded", async () => {
    const t = (await resolveBridgeTarget("g00gle1"))!;
    expect(t.source?.label).toBe("Google Brand");
    expect(t.entryPoint.number).toBe("919555525908");   // the PPC line, not merely the first
    expect(codeIn(t.link)).toBe("g00gle1");
  });

  it("also accepts the source's label as a slug, so ad URLs can stay readable", async () => {
    const t = (await resolveBridgeTarget("google-brand"))!;
    expect(t.source?.refCode).toBe("g00gle1");
    expect(codeIn(t.link)).toBe("g00gle1");
  });

  it("routes a source on a different number to THAT number (multi-number safety)", async () => {
    const t = (await resolveBridgeTarget("web5678"))!;
    expect(t.entryPoint.number).toBe("919555219007");
    expect(codeIn(t.link)).toBe("web5678");
  });

  it("an unknown src still opens a working chat — unattributed, never a dead ad destination", async () => {
    const t = (await resolveBridgeTarget("typo-nobody-configured"))!;
    expect(t.source).toBeNull();
    expect(t.link).toContain("https://wa.me/919555525908");   // falls back to the first entry point
    expect(codeIn(t.link)).toBeNull();                        // ...carrying no code
  });

  it("a missing src behaves the same as an unknown one", async () => {
    const t = (await resolveBridgeTarget(""))!;
    expect(t.source).toBeNull();
    expect(codeIn(t.link)).toBeNull();
  });

  it("returns null when no entry point is configured at all (page shows a notice, not a dead button)", async () => {
    h.tables.wa_handle_entry_points = [];
    expect(await resolveBridgeTarget("g00gle1")).toBeNull();
  });

  it("skips an entry point whose number was blanked out rather than falling back to it", async () => {
    h.tables.wa_handle_entry_points = [{ ...PPC, number: "" }, { ...ORGANIC }];
    const t = (await resolveBridgeTarget("unknown-source"))!;
    expect(t.entryPoint.number).toBe("919555219007");   // the still-usable line
  });

  it("never carries a ref code onto a DIFFERENT number — that would book the chat under a source it didn't come from", async () => {
    h.tables.wa_handle_entry_points = [{ ...PPC, number: "" }, { ...ORGANIC }];
    const t = (await resolveBridgeTarget("g00gle1"))!;   // its own line is unusable
    expect(t.entryPoint.number).toBe("919555219007");    // routed to the working line…
    expect(t.source).toBeNull();                         // …deliberately unattributed
    expect(codeIn(t.link)).toBeNull();
  });

  it("refuses to guess when two labels slugify the same, instead of silently picking one", async () => {
    h.tables.wa_handle_sources = [
      { id: "s1", entry_point_id: "ep_ppc", label: "Google Ads", ref_code: "aaa1111", kind: "link", touches: 0, last_touch_at: null, created_at: "2026-01-03" },
      { id: "s2", entry_point_id: "ep_org", label: "google ads", ref_code: "bbb2222", kind: "link", touches: 0, last_touch_at: null, created_at: "2026-01-04" },
    ];
    const t = (await resolveBridgeTarget("google-ads"))!;
    expect(t.source).toBeNull();
    expect(codeIn(t.link)).toBeNull();
  });

  it("an exact ref code still wins even when labels are ambiguous", async () => {
    h.tables.wa_handle_sources = [
      { id: "s1", entry_point_id: "ep_ppc", label: "Google Ads", ref_code: "aaa1111", kind: "link", touches: 0, last_touch_at: null, created_at: "2026-01-03" },
      { id: "s2", entry_point_id: "ep_org", label: "google ads", ref_code: "bbb2222", kind: "link", touches: 0, last_touch_at: null, created_at: "2026-01-04" },
    ];
    expect(codeIn((await resolveBridgeTarget("bbb2222"))!.link)).toBe("bbb2222");
  });

  it("bridgeUrl hands out the REF CODE, so renaming a source can't break a live ad", () => {
    expect(bridgeUrl("https://waba.analytixlabs.co.in", { refCode: "g00gle1" }))
      .toBe("https://waba.analytixlabs.co.in/chat?src=g00gle1");
    expect(bridgeUrl("https://waba.analytixlabs.co.in/", { refCode: "g00gle1" }))
      .toBe("https://waba.analytixlabs.co.in/chat?src=g00gle1");   // trailing slash tolerated
  });
});
