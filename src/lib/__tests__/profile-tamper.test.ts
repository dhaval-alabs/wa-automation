import { describe, it, expect, vi, beforeEach } from "vitest";

// The 14 Sep 2026 hijack of +91 95552 19007 changed the business profile —
// photo and description — before the phishing blast. Nothing noticed, because
// the portal only read the profile when someone opened the Profile screen.
//
// The hard part is not detecting a change, it is NOT detecting one that did not
// happen: Meta re-signs profile_picture_url on every read, so a naive compare
// alerts every hour until somebody mutes it.

const h = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));
vi.mock("../store", () => ({
  getSetting: async (k: string, d: unknown) => (k in h.settings ? h.settings[k] : d),
  setSetting: async (k: string, v: unknown) => { h.settings[k] = v; },
}));

import { fingerprint, diff, photoIdentity, verifyProfile, adoptProfile, forgetProfile, describe as describeChanges } from "../profileguard";

// The real profile as it stands on +91 95552 19007.
const REAL = {
  about: "India's top-ranked institute for AI & Data Science courses since 2011",
  description: "India's top-ranked institute for AI & Data Science courses since 2011, we focus on practical and tailored learning to make you job-ready.",
  email: "info@analytixlabs.co.in",
  address: "",
  vertical: "EDU",
  websites: ["https://www.analytixlabs.co.in/"],
  profilePictureUrl: "https://pps.whatsapp.net/v/t61.24694-24/596411470_4617213981933080_3003187370534021872_n.jpg?ccb=11-4&oh=01_Q5Aa5gFrmCsOIsfqAPjJqqLtmgsBV0v7dwEu0R5eUeZK1OHgqQ&oe=6AACA269&_nc_sid=5e03e0&_nc_cat=104",
};
// Same photo, next read — Meta regenerated oh / oe / _nc_cat.
const RESIGNED = { ...REAL, profilePictureUrl: "https://pps.whatsapp.net/v/t61.24694-24/596411470_4617213981933080_3003187370534021872_n.jpg?ccb=11-4&oh=01_TOTALLY_DIFFERENT_SIGNATURE&oe=6BBB1234&_nc_sid=aaaaaa&_nc_cat=111" };
// A genuinely different image — different media id in the path.
const SWAPPED = { ...REAL, profilePictureUrl: "https://pps.whatsapp.net/v/t61.24694-24/999999999_1111111111111111_2222222222222222222_n.jpg?ccb=11-4&oh=01_Q5Aa5gFrmCsOIsfqAPjJqq&oe=6AACA269" };

beforeEach(() => { h.settings = {}; });

describe("photo identity", () => {
  it("ignores the rotating signature — the same image re-signed is not a change", () => {
    expect(photoIdentity(REAL.profilePictureUrl)).toBe(photoIdentity(RESIGNED.profilePictureUrl));
    expect(diff(fingerprint(REAL), fingerprint(RESIGNED))).toEqual([]);
  });

  it("still catches an actually different image", () => {
    const d = diff(fingerprint(REAL), fingerprint(SWAPPED));
    expect(d.map(c => c.field)).toEqual(["photo"]);
  });

  it("keeps the host, so the same path served from somewhere else is a change", () => {
    expect(photoIdentity("https://evil.example/v/t61.24694-24/596411470_x_n.jpg?oh=1"))
      .not.toBe(photoIdentity(REAL.profilePictureUrl));
  });

  it("survives an empty or unparseable url instead of throwing", () => {
    expect(photoIdentity("")).toBe("");
    expect(photoIdentity(undefined)).toBe("");
    expect(photoIdentity("not a url")).toBe("not a url");
  });
});

describe("fingerprint stability", () => {
  it("treats website reordering as unchanged", () => {
    const a = { ...REAL, websites: ["https://a.example", "https://b.example"] };
    const b = { ...REAL, websites: ["https://b.example", "https://a.example"] };
    expect(diff(fingerprint(a), fingerprint(b))).toEqual([]);
  });

  it("treats whitespace-only edits as unchanged", () => {
    expect(diff(fingerprint(REAL), fingerprint({ ...REAL, about: `  ${REAL.about}  ` }))).toEqual([]);
  });

  it("catches a website being added", () => {
    const d = diff(fingerprint(REAL), fingerprint({ ...REAL, websites: [...REAL.websites, "https://phish.example"] }));
    expect(d.map(c => c.field)).toEqual(["websites"]);
  });
});

describe("baseline lifecycle", () => {
  it("adopts on first sight rather than alerting for every existing number", async () => {
    const v = await verifyProfile("105143282358005", REAL);
    expect(v.adopted).toBe(true);
    expect(v.changes).toEqual([]);
  });

  it("flags the hijack on the next sweep", async () => {
    await verifyProfile("105143282358005", REAL);
    const v = await verifyProfile("105143282358005", { ...SWAPPED, description: "Booking.com Reservations Team" });
    expect(v.adopted).toBe(false);
    expect(v.changes.map(c => c.field).sort()).toEqual(["description", "photo"]);
    expect(describeChanges(v.changes)).toContain("profile photo replaced");
    expect(describeChanges(v.changes)).toContain("Booking.com");
  });

  it("stays quiet across repeated sweeps of an unchanged profile", async () => {
    await verifyProfile("105143282358005", REAL);
    for (let i = 0; i < 5; i++) {
      expect((await verifyProfile("105143282358005", RESIGNED)).changes).toEqual([]);
    }
  });

  it("keeps alerting until someone adopts the new state — one sweep does not clear it", async () => {
    await verifyProfile("105143282358005", REAL);
    expect((await verifyProfile("105143282358005", SWAPPED)).changes).toHaveLength(1);
    expect((await verifyProfile("105143282358005", SWAPPED)).changes).toHaveLength(1);
    await adoptProfile("105143282358005", SWAPPED);       // what the portal's own edit does
    expect((await verifyProfile("105143282358005", SWAPPED)).changes).toEqual([]);
  });

  it("tracks numbers independently — one number's edit does not bless another's", async () => {
    await verifyProfile("105143282358005", REAL);
    await verifyProfile("100343472848953", REAL);
    await adoptProfile("105143282358005", SWAPPED);
    expect((await verifyProfile("100343472848953", SWAPPED)).changes).toHaveLength(1);
  });

  it("forgetting a number re-adopts instead of firing on the next sweep", async () => {
    await verifyProfile("105143282358005", REAL);
    await forgetProfile("105143282358005");
    expect((await verifyProfile("105143282358005", SWAPPED)).adopted).toBe(true);
  });

  it("a profile cleared to nothing is reported, not treated as no reading", async () => {
    await verifyProfile("105143282358005", REAL);
    const v = await verifyProfile("105143282358005", null);
    expect(v.changes.length).toBeGreaterThan(0);
    expect(describeChanges(v.changes)).toContain("cleared");
  });
});
