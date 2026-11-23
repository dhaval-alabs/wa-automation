import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { mirrorChatToCrm, type CrmLine, type MirrorDeps } from "../webchatcrm";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

// The real case, 21 Nov 2026: the web chat log in LeadSquared held only the
// visitor's answers ("Gurgaon", "BA", "2") with none of the questions, and
// nothing from before the phone number was shared.
function deps(over: Partial<MirrorDeps> & { phone?: string | null; earlier?: { role: string; source: string; body: string; created_at: string }[] } = {}) {
  const pushed: { body: string; direction: string; via: string; source?: string }[] = [];
  const d: MirrorDeps = {
    resolvePhone: async () => over.phone === undefined ? "9876500001" : over.phone,
    earlierMessages: async () => over.earlier ?? [],
    push: async p => { pushed.push({ body: p.body, direction: p.direction, via: p.via ?? "", source: p.source }); },
    ...over,
  };
  return { d, pushed };
}

const lines: CrmLine[] = [
  { body: "Live Online", direction: "inbound", via: "lead" },
  { body: "How can we assist you today?\n• Know more about Courses • Talk to a Counselor", direction: "outbound", via: "bot" },
];

describe("what reaches the CRM for a web chat", () => {
  it("every line of the request, in order: the visitor's message, then the bot's question", async () => {
    const { d, pushed } = deps();
    await mirrorChatToCrm({ channel: "Web chat", lines, phoneKnownAtStart: true, before: "2026-11-21T07:35:04Z" }, d);
    expect(pushed.map(p => [p.direction, p.body.slice(0, 11)])).toEqual([["inbound", "Live Online"], ["outbound", "How can we "]]);
  });

  it("the first time a phone is known, the earlier part of the chat goes first", async () => {
    const earlier = [
      { role: "user", source: "inbound", body: "Hi", created_at: "2026-11-21T07:33:02Z" },
      { role: "assistant", source: "bot", body: "Welcome to the course advisor", created_at: "2026-11-21T07:33:03Z" },
      { role: "user", source: "inbound", body: "Tanvvi", created_at: "2026-11-21T07:33:29Z" },
      { role: "assistant", source: "bot", body: "Mobile number?", created_at: "2026-11-21T07:33:29Z" },
    ];
    const { d, pushed } = deps({ earlier });
    await mirrorChatToCrm({ channel: "Web chat", lines: [{ body: "9876500001", direction: "inbound", via: "lead" }, { body: "Email?", direction: "outbound", via: "bot" }], phoneKnownAtStart: false, before: "2026-11-21T07:34:08Z", source: "google / cpc / masterclass" }, d);
    expect(pushed.map(p => p.body)).toEqual(["Hi", "Welcome to the course advisor", "Tanvvi", "Mobile number?", "9876500001", "Email?"]);
    expect(pushed.map(p => p.via)).toEqual(["lead", "bot", "lead", "bot", "lead", "bot"]);
    // The campaign source rides along, so a lead created from the first line is filed under it.
    expect(pushed[0].source).toBe("google / cpc / masterclass");
  });

  it("no earlier lines once the phone was already known (they were sent at the time)", async () => {
    let asked = false;
    const { d, pushed } = deps({ earlierMessages: async () => { asked = true; return []; } });
    await mirrorChatToCrm({ channel: "Web chat", lines, phoneKnownAtStart: true, before: "2026-11-21T07:35:04Z" }, d);
    expect(asked).toBe(false);
    expect(pushed).toHaveLength(2);
  });

  it("nothing at all while there is still no phone to match a CRM lead", async () => {
    const { d, pushed } = deps({ phone: null });
    await mirrorChatToCrm({ channel: "Web chat", lines, phoneKnownAtStart: false, before: "2026-11-21T07:33:29Z" }, d);
    expect(pushed).toHaveLength(0);
  });

  it("an agent's earlier reply is labelled as the agent, not the bot", async () => {
    const { d, pushed } = deps({ earlier: [{ role: "assistant", source: "agent", body: "Hello, Riya here", created_at: "2026-11-21T07:00:00Z" }] });
    await mirrorChatToCrm({ channel: "Web chat", lines: [], phoneKnownAtStart: false, before: "2026-11-21T08:00:00Z" }, d);
    expect(pushed[0]).toMatchObject({ direction: "outbound", via: "agent" });
  });

  it("one failed push never stops the rest, and never throws into the widget", async () => {
    let n = 0;
    const { d } = deps({ push: async () => { n++; if (n === 1) throw new Error("LSQ down"); } });
    await expect(mirrorChatToCrm({ channel: "Web chat", lines, phoneKnownAtStart: true, before: "x" }, d)).resolves.toBeUndefined();
    expect(n).toBe(2);
  });
});

describe("wired into the web chat route and the flow engine", () => {
  const route = read("src/app/api/widget/message/route.ts");
  it("flow messages are collected for the CRM, not only shown in the widget", () => {
    expect(route).toContain("onBotMessage: (body: string) => crmLines.push({ body, direction: \"outbound\", via: \"bot\" })");
    const eng = read("src/lib/flowengine.ts");
    expect(eng).toContain("opts.onBotMessage");
    const sender = eng.slice(eng.indexOf("function webchatSender"), eng.indexOf("export const ESCALATION_HOLD_MS"));
    expect(sender).toContain("onSent?.(persist || mediaUrl || \"\")");
  });
  it("the AI reply and the hand-off line are collected too", () => {
    expect(route).toContain("crmLines.push({ body: CLOSING_MSG, direction: \"outbound\", via: \"bot\" })");
    expect(route).toContain("crmLines.push({ body: r.reply, direction: \"outbound\", via: \"bot\" })");
  });
  it("one callback sends them all, in order, after the reply has gone to the visitor", () => {
    expect(route.match(/^\s*after\(/gm)?.length).toBe(1);   // calls, not comments
    expect(route).toContain("mirrorChatToCrm(");
    expect(route).not.toContain("syncWebToLsq(");
  });
});
