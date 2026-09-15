import { describe, it, expect, vi, beforeEach } from "vitest";

// Before the 14 Sep 2026 blast, the attacker had to create templates and wait
// for Meta to approve them: 35 of them, confirm_v2_<lang>_<domain>_<n>, in six
// languages, all filed as UTILITY. They sat approved on the WABA before a
// single message went out. That waiting period is the earliest moment this
// attack is visible, and nothing was watching the template list.

const h = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));
vi.mock("../store", () => ({
  getSetting: async (k: string, d: unknown) => (k in h.settings ? h.settings[k] : d),
  setSetting: async (k: string, v: unknown) => { h.settings[k] = v; },
}));

import { templateNames, verifyTemplates, adoptTemplates, forgetTemplates, describeTemplates } from "../templateguard";

const WABA = "107044055497182";
const OURS = ["offer__independence_dayy", "login_otp", "webinar_update", "batch_notification", "hello_world"];
// Real names from the incident.
const PHISH = [
  "confirm_v2_en_er7642_h4zasz_com_1", "confirm_v2_de_derhm1i64642_h46h4asz_com_4",
  "confirm_v2_es_642_h4ergadf56h4asz_com_3", "confirm_v2_fr_derh642_hsa4_456h4asz_com_1",
  "confirm_v2_nl_derhm1i64642_h46h4asz_com_1", "confirm_v2_pt_br_642_h4ergadf56h4asz_com_2",
  "confirm_v2_en_derh642_hsa4_456h4asz_com_20",
];

beforeEach(() => { h.settings = {}; });

describe("template name extraction", () => {
  it("collapses the language variants Meta lists separately", () => {
    expect(templateNames([{ name: "login_otp" }, { name: "login_otp" }, { name: "hello_world" }]))
      .toEqual(["hello_world", "login_otp"]);
  });
  it("is order-independent, so Meta reshuffling its list is not a finding", () => {
    expect(templateNames([{ name: "b" }, { name: "a" }])).toEqual(templateNames([{ name: "a" }, { name: "b" }]));
  });
  it("ignores blank and missing names rather than baselining an empty string", () => {
    expect(templateNames([{ name: "" }, {}, { name: "  " }, { name: " ok " }])).toEqual(["ok"]);
  });
  it("survives a null list", () => {
    expect(templateNames(null)).toEqual([]);
  });
});

describe("drift detection", () => {
  it("adopts the existing library on first sight instead of alerting on all 115", async () => {
    const v = await verifyTemplates(WABA, OURS);
    expect(v.adopted).toBe(true);
    expect(v.added).toEqual([]);
  });

  it("flags the 35 phishing templates appearing afterwards", async () => {
    await verifyTemplates(WABA, OURS);
    const v = await verifyTemplates(WABA, [...OURS, ...PHISH]);
    expect(v.adopted).toBe(false);
    expect(v.added.sort()).toEqual([...PHISH].sort());
    expect(describeTemplates(v.added)).toContain("7 TEMPLATES THIS PORTAL DID NOT CREATE");
  });

  it("keeps flagging them until someone acts — a second sweep does not clear it", async () => {
    await verifyTemplates(WABA, OURS);
    expect((await verifyTemplates(WABA, [...OURS, ...PHISH])).added).toHaveLength(7);
    expect((await verifyTemplates(WABA, [...OURS, ...PHISH])).added).toHaveLength(7);
  });

  it("does NOT flag deletions — cleaning up 35 templates must not read as 35 findings", async () => {
    await verifyTemplates(WABA, [...OURS, ...PHISH]);
    const v = await verifyTemplates(WABA, OURS);
    expect(v.added).toEqual([]);
  });

  it("a template the portal creates never alerts", async () => {
    await verifyTemplates(WABA, OURS);
    await adoptTemplates(WABA, ["new_campaign_oct"]);          // what the create route does
    expect((await verifyTemplates(WABA, [...OURS, "new_campaign_oct"])).added).toEqual([]);
  });

  it("adopting never shrinks the baseline, so an adopt during an outage cannot hide earlier templates", async () => {
    await verifyTemplates(WABA, OURS);
    await adoptTemplates(WABA, ["x"]);
    expect((await verifyTemplates(WABA, [...OURS, "x"])).added).toEqual([]);
    expect((await verifyTemplates(WABA, [OURS[0]])).added).toEqual([]);
  });

  it("tracks WABAs separately — one account's templates do not bless another's", async () => {
    await verifyTemplates(WABA, OURS);
    await verifyTemplates("106360085568558", OURS);
    await adoptTemplates(WABA, PHISH);
    expect((await verifyTemplates("106360085568558", [...OURS, ...PHISH])).added).toHaveLength(7);
  });

  it("re-arming after a cleanup: forget, then the purged list becomes the baseline", async () => {
    await verifyTemplates(WABA, [...OURS, ...PHISH]);   // first sight adopted the phish too
    await forgetTemplates(WABA);
    await verifyTemplates(WABA, OURS);                  // re-baseline on the CLEAN list
    expect((await verifyTemplates(WABA, [...OURS, ...PHISH])).added.sort()).toEqual([...PHISH].sort());
  });

  it("forgetting a WABA re-adopts rather than firing on everything", async () => {
    await verifyTemplates(WABA, OURS);
    await forgetTemplates(WABA);
    expect((await verifyTemplates(WABA, [...OURS, ...PHISH])).adopted).toBe(true);
  });
});

describe("wording", () => {
  it("truncates a long list instead of sending 35 names to a phone", () => {
    const many = Array.from({ length: 35 }, (_, i) => `confirm_v2_en_x_${i}`);
    const d = describeTemplates(many);
    expect(d).toContain("35 TEMPLATES");
    expect(d).toContain("+29 more");
    expect(d.length).toBeLessThan(400);
  });
  it("uses the singular for one", () => {
    expect(describeTemplates(["a"])).toContain("1 TEMPLATE THIS");
  });
});
