// "Personal chat" template button (11 Dec 2026). A lead taps it and WhatsApp
// opens on the personal line of the team member who owns them in LeadSquared,
// with a message already typed. Never on an API number. With no owner yet, the
// next sales team member takes the lead, by turn, and becomes its owner.
import { describe, it, expect } from "vitest";
import {
  choosePersonalLine, chatLink, isPersonalLine, parseLines, suggestEmail,
  personalTarget, isPersonalTarget, prefillOf, type PersonalLine,
} from "../personalchat";

const line = (channelId: string, email: string, team: PersonalLine["team"] = "sales", number = `9198000000${channelId.slice(-2)}`): PersonalLine =>
  ({ channelId, name: channelId, email, number, team });

const asha = line("ch-01", "asha@x.com");
const asha2 = line("ch-02", "asha@x.com");
const ravi = line("ch-03", "ravi@x.com");
const meena = line("ch-04", "meena@x.com");
const opsLine = line("ch-05", "ops@x.com", "ops");
const LINES = [asha, asha2, ravi, meena, opsLine];
const ACTIVE = new Set(["asha@x.com", "ravi@x.com", "meena@x.com", "ops@x.com", "boss@x.com"]);

const base = {
  lines: LINES,
  chatChannelId: null as string | null,
  owner: { reached: true, email: null as string | null },
  storedEmail: null as string | null,
  activeEmails: ACTIVE as Set<string> | null,
  turn: 0,
  phone: "919811112222",
};

describe("who a tap goes to", () => {
  it("the LeadSquared owner, on their line", () => {
    const p = choosePersonalLine({ ...base, owner: { reached: true, email: "ravi@x.com" } });
    expect(p).toEqual({ line: ravi, why: "owner", setOwner: false });
  });

  it("matches the owner's email whatever its case", () => {
    expect(choosePersonalLine({ ...base, owner: { reached: true, email: "RAVI@X.com" } })?.line).toBe(ravi);
  });

  it("keeps the lead on the owner's line they already chat on when the owner has two", () => {
    const p = choosePersonalLine({ ...base, owner: { reached: true, email: "asha@x.com" }, chatChannelId: "ch-02" });
    expect(p?.line).toBe(asha2);
  });

  it("the LeadSquared owner wins over another member's line the chat sits on", () => {
    const p = choosePersonalLine({ ...base, owner: { reached: true, email: "asha@x.com" }, chatChannelId: "ch-03" });
    expect(p?.line).toBe(asha);
    expect(p?.why).toBe("owner");
  });

  it("an owner with no linked line keeps the lead: the chat's own line, nothing changed", () => {
    const p = choosePersonalLine({ ...base, owner: { reached: true, email: "boss@x.com" }, chatChannelId: "ch-04" });
    expect(p).toEqual({ line: meena, why: "chat", setOwner: false });
  });

  it("an owner with no linked line and a chat on an API number: a sales member covers, and the owner stays", () => {
    const p = choosePersonalLine({ ...base, owner: { reached: true, email: "boss@x.com" }, chatChannelId: "api-1" });
    expect(p?.why).toBe("covering");
    expect(p?.setOwner).toBe(false);
    expect(p?.line.team).toBe("sales");
    // the same lead lands on the same member every time
    for (const turn of [1, 2, 7]) expect(choosePersonalLine({ ...base, owner: { reached: true, email: "boss@x.com" }, turn })?.line).toBe(p?.line);
  });

  it("when the user list can't be read, an unlinked owner is never taken over", () => {
    const p = choosePersonalLine({ ...base, activeEmails: null, owner: { reached: true, email: "someone@x.com" } });
    expect(p?.why).toBe("covering");
    expect(p?.setOwner).toBe(false);
  });

  it("no owner, chat already on a member's line: that member, and they become the owner", () => {
    const p = choosePersonalLine({ ...base, chatChannelId: "ch-03" });
    expect(p).toEqual({ line: ravi, why: "chat", setOwner: true });
  });

  it("no owner, but we gave this lead someone before: the same person again", () => {
    const p = choosePersonalLine({ ...base, storedEmail: "MEENA@x.com", turn: 0 });
    expect(p).toEqual({ line: meena, why: "stored", setOwner: true });
  });

  it("no owner at all: sales members take turns, one per person, and become the owner", () => {
    const picks = [0, 1, 2, 3].map(turn => choosePersonalLine({ ...base, turn }));
    expect(picks.map(p => p?.line.channelId)).toEqual(["ch-01", "ch-03", "ch-04", "ch-01"]);
    expect(picks.every(p => p?.why === "assigned" && p.setOwner)).toBe(true);
  });

  it("never gives a lead to the ops team by turn", () => {
    for (let turn = 0; turn < 12; turn++) expect(choosePersonalLine({ ...base, turn })?.line.team).toBe("sales");
  });

  it("skips a member who is no longer an active LeadSquared user", () => {
    const active = new Set(["ravi@x.com"]);
    for (let turn = 0; turn < 4; turn++) expect(choosePersonalLine({ ...base, activeEmails: active, turn })?.line).toBe(ravi);
  });

  it("an owner who is no longer an active user counts as no owner", () => {
    const p = choosePersonalLine({ ...base, owner: { reached: true, email: "left@x.com" }, turn: 1 });
    expect(p).toEqual({ line: ravi, why: "assigned", setOwner: true });
  });

  it("when LeadSquared can't be reached, a member is picked but nobody's owner is changed", () => {
    const p = choosePersonalLine({ ...base, owner: { reached: false, email: null } });
    expect(p?.why).toBe("assigned");
    expect(p?.setOwner).toBe(false);
    expect(choosePersonalLine({ ...base, owner: { reached: false, email: null }, storedEmail: "ravi@x.com" })).toEqual({ line: ravi, why: "stored", setOwner: false });
  });

  it("nothing to pick from: no answer rather than a wrong number", () => {
    expect(choosePersonalLine({ ...base, lines: [opsLine] })).toBeNull();
    expect(choosePersonalLine({ ...base, lines: [] })).toBeNull();
  });
});

describe("the WhatsApp link a tap opens", () => {
  it("opens the member's number with the message typed, first name filled in", () => {
    expect(chatLink("+91 98000 00001", "Hi, I'm {name}. Can we talk?", "asha verma"))
      .toBe("https://wa.me/919800000001?text=Hi%2C%20I'm%20Asha.%20Can%20we%20talk%3F");
  });
  it("reads cleanly when the name is unknown", () => {
    expect(chatLink("919800000001", "Hi {name}, can we talk?", null)).toBe(`https://wa.me/919800000001?text=${encodeURIComponent("Hi, can we talk?")}`);
    expect(chatLink("919800000001", "Hello {name}", "")).toBe(`https://wa.me/919800000001?text=Hello`);
    // a phone number saved as the name is not a name
    expect(chatLink("919800000001", "Hello {name}", "9876543210")).toBe(`https://wa.me/919800000001?text=Hello`);
  });
  it("no message: just the chat", () => {
    expect(chatLink("919800000001", "  ", "Asha")).toBe("https://wa.me/919800000001");
  });
  it("refuses a number that isn't one", () => {
    expect(chatLink("12345", "hi", "Asha")).toBeNull();
    expect(chatLink("", "hi", "Asha")).toBeNull();
  });
});

describe("the button's stored target", () => {
  it("round-trips the typed message", () => {
    const t = personalTarget("Hi, I'm {name} & I'd like a call");
    expect(isPersonalTarget(t)).toBe(true);
    expect(prefillOf(t)).toBe("Hi, I'm {name} & I'd like a call");
  });
  it("is never mistaken for a web link", () => {
    expect(isPersonalTarget("https://example.com")).toBe(false);
    expect(isPersonalTarget(null)).toBe(false);
    expect(prefillOf("https://example.com")).toBe("");
  });
});

describe("which numbers can be personal lines", () => {
  const ch = { kind: "whatsapp", active: true, coex: true, mode: "manual", team: "sales" };
  it("a team member's own WhatsApp line", () => {
    expect(isPersonalLine(ch)).toBe(true);
    expect(isPersonalLine({ ...ch, team: "ops" })).toBe(true);
  });
  it("never an API, broadcast or automatic number, nor a switched-off one", () => {
    expect(isPersonalLine({ ...ch, team: "api" })).toBe(false);
    expect(isPersonalLine({ ...ch, mode: "broadcast" })).toBe(false);
    expect(isPersonalLine({ ...ch, mode: "full" })).toBe(false);
    expect(isPersonalLine({ ...ch, coex: false })).toBe(false);
    expect(isPersonalLine({ ...ch, active: false })).toBe(false);
    expect(isPersonalLine({ ...ch, kind: "instagram" })).toBe(false);
  });
});

describe("the saved links", () => {
  it("keeps well-formed rows and lower-cases emails", () => {
    expect(parseLines({ "ch-1": { email: "A@X.com", number: "919800000001" }, "ch-2": { email: "", number: "9198" }, "ch-3": "junk", "ch-4": { email: "b@x.com" } }))
      .toEqual({ "ch-1": { email: "a@x.com", number: "919800000001" } });
    expect(parseLines(null)).toEqual({});
    expect(parseLines([1, 2])).toEqual({});
  });

  it("remembers a number that came from LeadSquared, and nothing else about where it came from", () => {
    expect(parseLines({
      "ch-1": { email: "a@x.com", number: "919800000001", source: "leadsquared" },
      "ch-2": { email: "b@x.com", number: "919800000002", source: "typed-in" },
    })).toEqual({
      "ch-1": { email: "a@x.com", number: "919800000001", source: "leadsquared" },
      "ch-2": { email: "b@x.com", number: "919800000002" },
    });
  });
});

describe("suggesting who a line belongs to", () => {
  const users = [
    { id: "1", email: "pooja.rawat@x.com", firstName: "Pooja", lastName: "Rawat", active: true },
    { id: "2", email: "pooja.singh@x.com", firstName: "Pooja", lastName: "Singh", active: true },
    { id: "3", email: "devaki@x.com", firstName: "Devaki", lastName: "G", active: true },
    { id: "4", email: "old@x.com", firstName: "Karan", lastName: "Old", active: false },
  ];
  it("by first and last name, ignoring numbers and 'new' in the line's name", () => {
    expect(suggestEmail("Pooja Rawat 2", users)).toBe("pooja.rawat@x.com");
    expect(suggestEmail("Pooja R", users)).toBe("pooja.rawat@x.com");
    expect(suggestEmail("Devaki", users)).toBe("devaki@x.com");
    expect(suggestEmail("Devaki New", users)).toBe("devaki@x.com");
  });
  it("no guess when two people fit, or the only fit has left", () => {
    expect(suggestEmail("Pooja", users)).toBeNull();
    expect(suggestEmail("Karan", users)).toBeNull();
    expect(suggestEmail("", users)).toBeNull();
  });
});

describe("how a tapped button is shown to people", () => {
  it("a Personal chat button reads as that, never as its stored address", async () => {
    const { shownTarget } = await import("../personalchat");
    expect(shownTarget(personalTarget("Hi {name}"))).toBe("Personal chat");
    expect(shownTarget("https://customer.example/offer")).toBe("https://customer.example/offer");
    expect(shownTarget(null)).toBeNull();
  });

  it("every screen that lists clicked links uses it", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of [
      "src/app/api/admin/campaigns/[id]/funnel/route.ts",
      "src/app/api/crm/insights/route.ts",
      "src/app/api/admin/contacts/brief/route.ts",
      "src/app/api/admin/contacts/profile/route.ts",
    ]) expect(readFileSync(`${process.cwd()}/${f}`, "utf8"), f).toContain("shownTarget(");
  });
});
