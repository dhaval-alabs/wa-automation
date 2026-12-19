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
const lead = (team: string | null) => ({ role: "lead", team: team as never });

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

describe("marketing", () => {
  it("owns the social inboxes — cold DM, PPC and organic land on Instagram and Facebook", () => {
    expect(canOpenTab(member("marketing"), "instagram")).toBe(true);
    expect(canOpenTab(member("marketing"), "facebook")).toBe(true);
  });

  it("does not get Meta Ads or Web Chat with them", () => {
    expect(canOpenTab(member("marketing"), "ads")).toBe(false);
    expect(canOpenTab(member("marketing"), "webchat")).toBe(false);
  });

  it("gets the base set plus exactly those two", () => {
    expect([...tabsForMember("marketing" as never)].sort()).toEqual(
      [...BASE_MEMBER_TABS, "instagram", "facebook"].sort(),
    );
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
  it("gets the base set plus Templates (read-only) — no channel screens", () => {
    expect([...tabsForMember("ops" as never)].sort()).toEqual([...BASE_MEMBER_TABS, "templates"].sort());
    for (const t of CHANNELS) expect(canOpenTab(member("ops"), t)).toBe(false);
  });
  it("an ops lead gets Templates too; no other team does", () => {
    expect(canOpenTab(lead("ops"), "templates")).toBe(true);
    for (const team of ["marketing", "sales", "api", null]) {
      expect(canOpenTab(member(team), "templates"), `member/${team}`).toBe(false);
    }
  });
});

describe("no member reaches the admin surface", () => {
  it("Features are closed to every team (ops may read Templates, nothing else)", () => {
    for (const team of ["marketing", "sales", "ops", "api", null]) {
      for (const t of FEATURES) {
        if (team === "ops" && t === "templates") continue;
        expect(canOpenTab(member(team), t), `${team}/${t}`).toBe(false);
      }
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

// Found the hard way: sign-in security started life as a section of Settings,
// which is admin-only. A member therefore had no way to add the recovery number
// their own password reset depends on, and the reset silently did nothing for
// exactly the people least able to fix it. Everyone's own account has to be
// reachable by everyone.
describe("everyone can reach their own account", () => {
  it("is open to every team, and to a member with no team at all", () => {
    for (const team of ["marketing", "sales", "ops", "api", null]) {
      expect(canOpenTab(member(team), "security"), `member/${team}`).toBe(true);
      expect(canOpenTab(lead(team), "security"), `lead/${team}`).toBe(true);
    }
    expect(canOpenTab(admin, "security")).toBe(true);
  });

  it("is in the base set, so it cannot be lost by reshuffling teams", () => {
    expect(BASE_MEMBER_TABS).toContain("security");
  });

  it("is not an admin screen — it must not sit in General with settings", () => {
    expect(GENERAL).not.toContain("security" as Tab);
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


// ── Team leads (0076) ────────────────────────────────────────────────────────
//
// One extra screen, not a different portal. A lead runs a team; they do not
// configure the platform, so everything under Features and General stays out of
// reach — and that is enforced server-side by requireRoleAdmin, not by this list.
describe("team leads", () => {
  it("gets their team's screens plus Team Progress", () => {
    for (const t of ["marketing", "sales", "ops", "api"] as const) {
      for (const tab of TEAM_TABS[t]) expect(canOpenTab(lead(t), tab)).toBe(true);
      expect(canOpenTab(lead(t), "team")).toBe(true);
    }
  });

  it("still cannot open a single admin screen", () => {
    for (const t of [...FEATURES, ...GENERAL]) expect(canOpenTab(lead("sales"), t)).toBe(false);
  });

  it("does not inherit another team's channel screens", () => {
    // Sales owns the social inboxes; the ops lead is senior on ops, not on sales.
    for (const t of CHANNELS) expect(canOpenTab(lead("ops"), t)).toBe(false);
  });

  it("keeps Team Progress away from members", () => {
    expect(canOpenTab(member("sales"), "team")).toBe(false);
    expect(canOpenTab(member(null), "team")).toBe(false);
  });

  it("gives an admin Team Progress too — it is the overall view", () => {
    expect(canOpenTab(admin, "team")).toBe(true);
  });
});

describe("tabsFor", () => {
  it("returns null for an admin — no restriction, not an empty allow-list", async () => {
    const { tabsFor } = await import("../portal-tabs");
    expect(tabsFor(admin)).toBeNull();
  });

  it("agrees with canOpenTab for every role and tab", async () => {
    const { tabsFor } = await import("../portal-tabs");
    const ALL: Tab[] = [...BASE_MEMBER_TABS, ...CHANNELS, ...FEATURES, ...GENERAL, "team"];
    for (const u of [member("sales"), member("ops"), member(null), lead("sales"), lead("ops")]) {
      const set = tabsFor(u)!;
      for (const t of ALL) expect(set.has(t)).toBe(canOpenTab(u, t));
    }
  });
});
