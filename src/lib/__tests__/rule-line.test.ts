// An automatic-message rule in the list, in words (4 Dec). The row used to read
// "· 1 condition · after 1 minutes · max 1/24h"; this is what it says now.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { ruleLine, type StoredRule } from "../rulesimple";

const base: StoredRule = {
  name: "Welcome", active: true, eventKey: "signed_up", conditions: [], templateName: "welcome_msg", languageCode: "en",
  variables: [], headerImageUrl: null, delayValue: 0, delayUnit: "minutes", windowStartHour: null, windowEndHour: null,
  frequencyCapHours: 0, channelId: null,
};

describe("ruleLine", () => {
  it("a plain rule sends right away, every time", () => {
    expect(ruleLine(base)).toEqual(["Right away", "every time"]);
  });
  it("a delay reads as later, in the right number", () => {
    expect(ruleLine({ ...base, delayValue: 1, delayUnit: "minutes" })[0]).toBe("1 minute later");
    expect(ruleLine({ ...base, delayValue: 2, delayUnit: "hours" })[0]).toBe("2 hours later");
  });
  it("a time taken from the event reads before or after it", () => {
    expect(ruleLine({ ...base, delayValue: 12, delayUnit: "hours", anchorField: "session_at", anchorDirection: "before" })[0])
      .toBe("12 hours before session at");
  });
  it("names checks, re-checks, pictures, hours and repeats in words", () => {
    expect(ruleLine({
      ...base, conditions: [{ source: "payload", key: "a", op: "exists", value: "" }, { source: "payload", key: "b", op: "exists", value: "" }],
      recheckAtSend: true, headerImageMode: "creative", creativeSet: "launch", windowStartHour: 9, windowEndHour: 21, frequencyCapHours: 24,
    })).toEqual(["Right away", "only if 2 checks pass", "checked again just before sending", "picture from the launch set", "only 9 AM to 9 PM IST", "at most once a day per person"]);
    expect(ruleLine({ ...base, conditions: [{ source: "payload", key: "a", op: "exists", value: "" }], frequencyCapHours: 72 }))
      .toEqual(["Right away", "only if 1 check passes", "at most once every 3 days per person"]);
    expect(ruleLine({ ...base, frequencyCapHours: 168 })[1]).toBe("at most once a week per person");
    expect(ruleLine({ ...base, frequencyCapHours: 5 })[1]).toBe("at most once every 5 hours per person");
  });
});

describe("the Broadcast screen", () => {
  const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
  const slice = (name: string) => page.slice(page.indexOf(`function ${name}(`), page.indexOf("\nfunction ", page.indexOf(`function ${name}(`) + 20));
  const tab = slice("BroadcastTab"), api = slice("ApiBroadcasting"), auto = slice("AutomationsTab"), now = slice("BroadcastNow"), rail = slice("BroadcastRail");
  it("names its three parts in plain words, and says what the chosen one is for", () => {
    const parts = page.slice(page.indexOf("const BROADCAST_PARTS"), page.indexOf("function BroadcastTab("));
    for (const w of ['label: "Send a broadcast"', 'label: "Automatic messages"', 'label: "Simple auto-sends"']) expect(parts).toContain(w);
    expect(tab).not.toMatch(/>API broadcasting<|>Auto-sends<|>Broadcast now</);
    expect(tab).toContain("BROADCAST_PARTS.find(p => p.key === sub)");
  });
  it("lists rules in words, with the developer details folded away", () => {
    expect(api).toContain("ruleLine(r, tzLabel(bizZone))");   // in the business's own time zone
    expect(api).not.toContain("max 1/");
    expect(api).toContain("For your developer");
    expect(api).toContain("{devOpen && (");
    expect(api).not.toContain("0012_api_rules.sql");
  });
  it("calls a saved list a list, everywhere", () => {
    expect(now).not.toMatch(/Tick one or more batches|No batches yet/);
    expect(now).not.toContain("fee reminders"); // Mindbird is industry-neutral
  });
  it("the side panel speaks plainly", () => {
    expect(rail).not.toMatch(/"Platform cap"|"Meta throughput"|"Meta tier limit"|Opted out \(auto-skipped\)/);
    expect(rail).toContain("Sent today");
  });
  it("simple auto-sends show what starts them in words", () => {
    expect(auto).not.toContain("On API event (named)");
    expect(auto).toContain("AUTO_TRIGGER_WORDS");
  });
});
