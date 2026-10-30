// Where Mindbird tells a business's Slack / CRM that something happened.
//
// The handlers themselves cannot run here (Meta webhooks, sessions, the AI),
// so this pins the wiring by its shape: every inbound path announces a new
// lead only when the conversation was created by that message; the shared
// find-or-create never announces anything itself, because it also runs when
// Mindbird writes first (a CRM send, a sequence, a nudge) and those are not
// new leads; and a hand-off or an opt-out is announced once, on the change.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const STORE = src("src/lib/store.ts");
const body = (s: string, signature: string) => {
  const start = s.indexOf(signature);
  expect(start, signature).toBeGreaterThan(-1);
  return s.slice(start, s.indexOf("\n}\n", start));
};

describe("new leads", () => {
  for (const route of [
    "src/app/api/webhooks/whatsapp/route.ts", "src/app/api/webhooks/instagram/route.ts",
    "src/app/api/webhooks/messenger/route.ts", "src/app/api/widget/message/route.ts",
  ]) {
    it(`${route} announces a lead only for a conversation it just created`, () => {
      const s = src(route);
      expect(s).toMatch(/const isNewChat = conv\.isNew === true;/);
      expect(s).toMatch(/if \(isNewChat\) emitOutbound\(conversationEvent\("lead\.created", conv/);
      expect(s.match(/emitOutbound\(conversationEvent\("lead\.created"/g)).toHaveLength(1);
    });
  }

  it("a Facebook / Instagram lead form is a new lead too", () => {
    expect(body(src("src/app/api/webhooks/messenger/route.ts"), "async function handleLeadgen")).toMatch(/emitOutbound\(\{\s*key: "lead\.created",[^}]*leadForm: true/);
  });

  it("find-or-create marks a new conversation but never announces it", () => {
    const fn = body(STORE, "export async function getOrCreateConversation(");
    expect(fn).toContain("isNew: true");
    expect(fn).not.toMatch(/emitOutbound\(|announce\(/);
  });

  it("paths where Mindbird writes first never announce a lead", () => {
    for (const p of ["src/app/api/crm/send/route.ts", "src/app/api/crm/rnr-nudge/route.ts", "src/lib/sequences.ts"]) {
      expect(src(p), p).not.toMatch(/emitOutbound\(/);
    }
  });
});

describe("hand-offs and opt-outs", () => {
  it("a hand-off is announced once, when the chat becomes escalated", () => {
    const fn = body(STORE, "export async function escalateConversation(");
    expect(fn).toMatch(/if \(before && \(before as Record<string, unknown>\)\.status !== "escalated"\) \{[\s\S]*announce\(conversationEvent\("chat\.escalated"/);
  });

  it("an opt-out is announced once, not again for a second STOP", () => {
    const fn = body(STORE, "export async function addOptout(");
    expect(fn).toMatch(/if \(!\(before \?\? \[\]\)\.length\) void announceOptout\(/);
    expect(body(STORE, "async function announceOptout(")).toContain('"contact.opted_out"');
  });
});

describe("store.ts stays out of next/server", () => {
  // The admin page's client bundle reaches store.ts through its imports, and
  // the build refuses after() anywhere in that bundle — it failed exactly so.
  it("announces through the hook, never importing the outbound module", () => {
    expect(STORE).toContain('from "./integrations/delivery"');
    expect(STORE).not.toContain("integrations/outbound");
    expect(src("src/lib/integrations/delivery.ts")).not.toMatch(/from "next\/server"|^import (?!type)/m);
  });

  it("the server installs the real handler at start", () => {
    expect(src("src/instrumentation.ts")).toMatch(/installOutbound\(\)/);
  });
});

