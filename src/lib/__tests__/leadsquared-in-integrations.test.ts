// LeadSquared is an integration, not a setting: its keys and its two switches
// (pause sync, follow ownership) live in Integrations → LeadSquared. Settings
// keeps only the AI keys.
import { describe, it, expect, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../supabase", () => ({ db: () => ({}), serviceDb: () => ({}) }));
vi.mock("@/components/confirm-dialog", () => ({ useConfirm: () => async () => true }));

const ROOT = process.cwd();
const src = (p: string) => readFileSync(`${ROOT}/${p}`, "utf8");
const PAGE = src("src/app/admin/page.tsx");
const settings = PAGE.slice(PAGE.indexOf("function SettingsTab("), PAGE.indexOf("<SettingsRail goTo={goTo} />"));

describe("each saved key has one home", () => {
  it("the LeadSquared keys belong to LeadSquared, the AI keys to AI", async () => {
    const { SECRETS } = await import("../tenantsecrets");
    expect(Object.fromEntries(SECRETS.map(s => [s.key, s.group]))).toEqual({
      LSQ_ACCESS_KEY: "leadsquared", LSQ_SECRET_KEY: "leadsquared", LSQ_API_HOST: "leadsquared",
      GEMINI_API_KEY: "ai", AI_ANTHROPIC_API_KEY: "ai", AI_OPENAI_API_KEY: "ai",
    });
  });

  it("the LeadSquared drawer asks for every LeadSquared key", async () => {
    const { SECRETS } = await import("../tenantsecrets");
    const { CATALOG } = await import("../integrations/catalog");
    const lsq = CATALOG.find(e => e.id === "leadsquared")!;
    expect((lsq.fields ?? []).map(f => f.key).sort())
      .toEqual(SECRETS.filter(s => s.group === "leadsquared").map(s => s.key).sort());
  });
});

describe("Settings keeps only the AI keys", () => {
  it("the section is called AI keys, and an old ?section=crm link still opens it", () => {
    expect(PAGE).toMatch(/\{ key: "keys", label: "AI keys", adminOnly: true \}/);
    expect(PAGE).toMatch(/raw === "crm" \? "keys"/);
  });

  it("no LeadSquared card or switch is left in Settings", () => {
    expect(settings).not.toMatch(/LeadSquared sync|LeadSquared ownership|crmPaused|crmOwnerSync|CredentialsPanel/);
    expect(settings).toMatch(/\{section === "keys" && isAdmin && <AiKeysPanel \/>\}/);
  });

  it("the key panel lists only the AI keys", () => {
    const panel = PAGE.slice(PAGE.indexOf("function AiKeysPanel("), PAGE.indexOf("// ── Settings sections"));
    expect(panel).toMatch(/\.filter\(s => s\.group === "ai"\)/);
    expect(panel).not.toMatch(/LSQ_|LeadSquared/);
  });

  it("someone looking for LeadSquared in Settings is pointed to Integrations", () => {
    const keys = settings.slice(settings.indexOf('{section === "keys"'));
    expect(keys).toMatch(/goTo\("integrations"\)/);
  });
});

describe("Integrations → LeadSquared holds the keys and the switches", () => {
  const tab = src("src/components/integrations-tab.tsx");
  const setup = src("src/components/leadsquared-setup.tsx");

  it("the LeadSquared drawer is its own setup, not the generic connect form", () => {
    expect(tab).toMatch(/if \(entry\.id === "leadsquared"\) return \([\s\S]{0,600}<LeadSquaredSetup /);
    // The generic form no longer writes LeadSquared keys itself.
    expect(tab).not.toMatch(/\/api\/admin\/settings\/secrets/);
  });

  it("the switches save the same settings Settings used to", () => {
    expect(setup).toMatch(/crmPaused: \{ enabled/);
    expect(setup).toMatch(/crmOwnerSync: \{ enabled/);
    expect(setup).toMatch(/\/api\/admin\/settings\/secrets/);
    // Removing saved keys asks first, through the one confirmation dialog.
    expect(setup).toMatch(/useConfirm\(\)/);
    expect(setup).not.toMatch(/window\.confirm/);
  });
});

type Key = { key: string; label: string; hint: string; group: "leadsquared"; set: boolean; source: "tenant" | "server" | "platform" | "none"; updatedBy: string | null };
const key = (k: string, label: string, source: Key["source"]): Key =>
  ({ key: k, label, hint: "", group: "leadsquared", set: source === "tenant", source, updatedBy: null });
const keys = (a: Key["source"], s: Key["source"], h: Key["source"]) => [
  key("LSQ_ACCESS_KEY", "LeadSquared access key", a),
  key("LSQ_SECRET_KEY", "LeadSquared secret key", s),
  key("LSQ_API_HOST", "LeadSquared API host", h),
];

describe("what the LeadSquared drawer says", async () => {
  const { CATALOG } = await import("../integrations/catalog");
  const { LeadSquaredSetupView } = await import("../../components/leadsquared-setup");
  const fields = CATALOG.find(e => e.id === "leadsquared")!.fields!;
  const noop = async () => {};
  const render = (state: { keys: Key[]; connected: boolean; paused: boolean | null; ownerOn: boolean | null; buffered: number | null }) =>
    renderToStaticMarkup(createElement(LeadSquaredSetupView, {
      state, fields, busy: false, msg: null,
      onSaveKeys: noop, onRemoveKeys: noop, onTogglePause: noop, onToggleOwner: noop,
    }));

  it("connected: says so, shows where each key comes from, and shows both switches", () => {
    const html = render({ keys: keys("server", "server", "tenant"), connected: true, paused: false, ownerOn: false, buffered: null });
    expect(html).toContain("LeadSquared: connected");
    expect(html).toContain("set on the server");
    expect(html).toContain("saved here");
    expect(html).toContain("Pause LeadSquared sync");
    expect(html).toContain("Follow LeadSquared ownership");
  });

  it("missing keys: names exactly what to add, and hides switches that would do nothing", () => {
    const html = render({ keys: keys("tenant", "none", "none"), connected: false, paused: false, ownerOn: false, buffered: null });
    expect(html).toContain("LeadSquared: not connected");
    expect(html).toContain("Add your secret key and API host below.");
    expect(html).not.toContain("Pause LeadSquared sync");
    expect(html).not.toContain("Follow LeadSquared ownership");
  });

  it("a key set on the server counts as present, not missing", () => {
    const html = render({ keys: keys("server", "none", "tenant"), connected: false, paused: false, ownerOn: false, buffered: null });
    expect(html).toContain("Add your secret key below.");
  });

  it("a paused sync is never hidden, even when the keys are not working", () => {
    const html = render({ keys: keys("none", "none", "none"), connected: false, paused: true, ownerOn: false, buffered: 12 });
    expect(html).toContain("Pause LeadSquared sync");
    expect(html).toContain("12 message(s) are waiting");
  });

  it("all three keys but still not connected: says it plainly, with no internal names", () => {
    const html = render({ keys: keys("tenant", "tenant", "tenant"), connected: false, paused: false, ownerOn: false, buffered: null });
    expect(html).toContain("LeadSquared: not connected");
    expect(html).not.toMatch(/LSQ_|ACTIVITY_CODE|environment/);
  });

  it("offers to remove keys only when some are saved here", () => {
    expect(render({ keys: keys("tenant", "tenant", "tenant"), connected: true, paused: false, ownerOn: false, buffered: null }))
      .toContain("Remove saved keys");
    expect(render({ keys: keys("server", "server", "server"), connected: true, paused: false, ownerOn: false, buffered: null }))
      .not.toContain("Remove saved keys");
  });

  it("a saved key is never shown, only replaced", () => {
    const html = render({ keys: keys("tenant", "tenant", "tenant"), connected: true, paused: false, ownerOn: false, buffered: null });
    expect(html).toContain("Saved — leave blank to keep");
    expect(html.match(/type="password"/g)?.length).toBe(2);
  });
});

describe("nothing still points at the old place", () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) { if (f !== "__tests__") walk(p); }
      else if (/\.(ts|tsx)$/.test(f)) files.push(p);
    }
  };
  walk(join(ROOT, "src"));

  it("no copy says 'CRM & keys' or 'Settings → CRM/LeadSquared'", () => {
    const stale = files.filter(f => /Settings (→|>|&gt;) ?(CRM|LeadSquared)|CRM (&|&amp;) keys/.test(readFileSync(f, "utf8")));
    expect(stale.map(f => f.slice(ROOT.length + 1))).toEqual([]);
  });

  it("the Personal chat card and its route send people to Integrations → LeadSquared", () => {
    expect(PAGE).toContain("Connect LeadSquared first, in Integrations → LeadSquared.");
    expect(src("src/app/api/admin/personal-chat/route.ts")).toContain("Connect LeadSquared first, in Integrations → LeadSquared.");
  });
});
