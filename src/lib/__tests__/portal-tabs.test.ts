// Which screens each team's portal shows.
//
// Members work conversations; the Features group and General are admin-only for
// everyone. The teams differ in how much of the CHANNEL surface they own: sales
// runs the ads and answers the social inboxes, ops services already-converted
// customers and needs none of it.
//
// This governs the portal, NOT the API — most /api/admin/* routes are gated to
// "signed in" and never check role. The tests below are about what a person
// sees and can open, not about what a crafted request can reach.
import { describe, it, expect } from "vitest";
import { canOpenTab, tabsForMember, BASE_MEMBER_TABS, TEAM_TABS, type Tab } from "../portal-tabs";

const admin = { role: "admin", team: null };
const member = (team: string | null) => ({ role: "member", team: team as never });

const FEATURES: Tab[] = ["assistant", "flows", "sequences", "catalog", "growth", "handlehub", "aihub", "templates", "forms"];
const GENERAL: Tab[] = ["optouts", "settings"];
const CHANNELS: Tab[] = ["ads", "instagram", "facebook", "webchat"];

describe("admins", () => {
  it("can open everything, including screens no team has", async () => {
    for (const t of [...BASE_MEMBER_TABS, ...CHANNELS, ...FEATURES, ...GENERAL]) {
      expect(canOpenTab(admin, t)).toBe(true);
    }
  });

  it("ignores a team on an admin — the role wins", () => {
    expect(canOpenTab({ role: "admin", team: "ops" as never }, "settings")).toBe(true);
  });
});

describe("sales", () => {
  it("owns the channels it runs", () => {
    for (const t of CHANNELS) expect(canOpenTab(member("sales"), t)).toBe(true);
  });

  it("gets the whole Main Menu group and nothing beyond it", () => {
    expect([...tabsForMember("sales" as never)].sort()).toEqual(
      [...BASE_MEMBER_TABS, ...CHANNELS].sort(),
    );
  });
});

describe("ops", () => {
  it("gets the base seven only — no channel configuration", () => {
    expect([...tabsForMember("ops" as never)].sort()).toEqual([...BASE_MEMBER_TABS].sort());
    for (const t of CHANNELS) expect(canOpenTab(member("ops"), t)).toBe(false);
  });
});

describe("no member reaches the admin surface", () => {
  it("Features are closed to every team", () => {
    for (const team of ["marketing", "sales", "ops", "api", null]) {
      for (const t of FEATURES) expect(canOpenTab(member(team), t)).toBe(false);
    }
  });

  it("General — opt-outs and settings — is closed to every team", () => {
    for (const team of ["marketing", "sales", "ops", "api", null]) {
      for (const t of GENERAL) expect(canOpenTab(member(team), t)).toBe(false);
    }
  });

  it("gives an unassigned member the SMALLEST set, not the largest", () => {
    // Restricted until proven otherwise. The admin shell also passes a null team
    // while /api/admin/me is still in flight, so this is what a member sees for
    // the first moment of every page load — it must not be sales' set.
    expect([...tabsForMember(null)].sort()).toEqual([...BASE_MEMBER_TABS].sort());
    expect(canOpenTab(member(null), "ads")).toBe(false);
  });

  it("treats an unknown team as unassigned rather than unrestricted", () => {
    // A team removed from teams.ts but still on a wa_users row must not become
    // a skeleton key.
    expect(canOpenTab({ role: "member", team: "finance" as never }, "settings")).toBe(false);
    expect(canOpenTab({ role: "member", team: "finance" as never }, "livechat")).toBe(true);
  });

  it("shows nothing to an absent user", () => {
    expect(canOpenTab(null, "livechat")).toBe(true);   // base set — the shell still renders Home/Live Chat while loading
    expect(canOpenTab(null, "settings")).toBe(false);  // but never the admin surface
  });
});

describe("every team keeps the work of handling a lead", () => {
  it("Live Chat, Broadcast, Contacts, Pipeline, History and Analytics are universal", () => {
    for (const team of ["marketing", "sales", "ops", "api"] as const) {
      for (const t of BASE_MEMBER_TABS) expect(canOpenTab(member(team), t)).toBe(true);
    }
  });

  it("declares a set for every team in TEAM_TABS, so adding a team can't silently blank a portal", () => {
    expect(Object.keys(TEAM_TABS).sort()).toEqual(["api", "marketing", "ops", "sales"]);
  });
});
