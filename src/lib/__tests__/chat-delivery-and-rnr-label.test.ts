// Two things Live Chat got wrong about one message (8 Dec 2026).
//
// An RNR nudge went to a lead; Meta accepted it, then refused to deliver it
// (131049, its per-person marketing cap). The chat showed an ordinary sent
// bubble labelled "AI": the counsellor believed the lead had it, and that the
// AI had written it. Broadcasts already showed "Not delivered"; anything sent
// outside a campaign (RNR, drips, replies) never did.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { attachDelivery } from "../convbroadcasts";
import type { ConvMessage } from "../store";

const msg = (over: Partial<ConvMessage>): ConvMessage => ({
  id: "m1", role: "assistant", body: "Hi", source: "bot", createdAt: "2026-12-08T13:03:32Z", metaMessageId: "wamid.A", ...over,
});
const FAILED_131049 = { meta_message_id: "wamid.A", status: "failed", error_detail: "This message was not delivered to maintain healthy ecosystem engagement." };

describe("a message's delivery, from Meta's report", () => {
  it("a message Meta refused says so, in plain words, with what to do", () => {
    const [m] = attachDelivery([msg({})], [FAILED_131049]);
    expect(m.delivery?.status).toBe("failed");
    expect(m.delivery?.reason).toMatch(/many marketing messages lately/);
    expect(m.delivery?.fix).toMatch(/day or two/);
  });

  it("a delivered message carries its status and no reason", () => {
    const [m] = attachDelivery([msg({})], [{ meta_message_id: "wamid.A", status: "delivered", error_detail: null }]);
    expect(m.delivery).toEqual({ status: "delivered", reason: null, fix: null });
  });

  it("the lead's own messages, messages with no report, and broadcast bubbles are left alone", () => {
    const user = msg({ id: "u", role: "user", source: "inbound" });
    const none = msg({ id: "n", metaMessageId: "wamid.B" });
    const bc = msg({ id: "b", broadcast: { name: "X", template: "t", status: "failed", kind: "broadcast", error: "e" } });
    const out = attachDelivery([user, none, bc], [FAILED_131049, { ...FAILED_131049, meta_message_id: "wamid.B2" }]);
    expect(out.map(m => m.delivery ?? null)).toEqual([null, null, null]);
  });
});

describe("wiring", () => {
  const route = readFileSync("src/app/api/admin/conversations/[id]/route.ts", "utf8");
  const page = readFileSync("src/app/admin/page.tsx", "utf8");
  const store = readFileSync("src/lib/store.ts", "utf8");
  const rnr = readFileSync("src/app/api/crm/rnr-nudge/route.ts", "utf8");

  it("opening a chat attaches each message's delivery report", () => {
    expect(route).toMatch(/deliveryFor\(/);
  });

  it("Live Chat shows a refused message as Not delivered, with the reason", () => {
    expect(page).toMatch(/m\.delivery\?\.status === "failed"/);
    expect(page).toMatch(/Not delivered: \{m\.delivery\.reason\}/);
  });

  it("an RNR nudge is saved as an RNR message and labelled so, not as AI", () => {
    expect(rnr).toMatch(/source: "rnr"/);
    expect(page).toMatch(/m\.source === "rnr" \? "RNR message · "/);
  });

  it("before the migration, an RNR message is still saved (as bot) rather than lost", () => {
    const fn = store.slice(store.indexOf("export async function appendConvMessage"));
    expect(fn.slice(0, fn.indexOf("\n}\n"))).toMatch(/error\.code === "23514" && row\.source === "rnr"/);
  });

  it("RNR messages still count toward the automatic-message cap", () => {
    const fn = store.slice(store.indexOf("export async function countAutomatedSends"));
    expect(fn.slice(0, fn.indexOf("\n}\n"))).toMatch(/\.in\("source", \["bot", "rnr"\]\)/);
  });

  it("a migration allows the new source", () => {
    const files = readdirSync("supabase/migrations").filter(f => /rnr_message_source/.test(f));
    expect(files.length).toBe(1);
    const sql = readFileSync(`supabase/migrations/${files[0]}`, "utf8");
    expect(sql).toMatch(/source in \('inbound', ?'bot', ?'agent', ?'rnr'\)/);
  });
});

// The LeadSquared chat panel shows the same chat; there an RNR nudge read "Agent".
describe("LeadSquared chat panel", () => {
  it("labels an RNR nudge as an RNR message, not as a person", () => {
    const panel = readFileSync("src/app/crm/chat/page.tsx", "utf8");
    expect(panel).toMatch(/m\.source === "rnr" \? "RNR message"/);
  });
});
