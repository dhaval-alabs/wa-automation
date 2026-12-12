// A key saved in the portal that the server can no longer read (11 Dec).
//
// AnalytixLabs saved its Gemini key on 3 Nov. The server's sign-in secret
// changed afterwards, and saved keys are locked with a key derived from it, so
// that row could not be opened any more. Two things then went wrong silently:
//   • the server quietly used its own backup key instead (which Google
//     refused), so the Test button said "The AI key was refused" about a key
//     the admin never typed;
//   • Settings still said "saved here", so nothing looked wrong.
//
// What is pinned here: an unreadable key is never swapped for another key, it
// is reported as unreadable (not "saved here"), and the error says what to do.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { readFileSync } from "fs";
import { join } from "path";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const OTHER = "22222222-2222-2222-2222-222222222222";
const OLD_SECRET = "o".repeat(48);
const NEW_SECRET = "n".repeat(48);

let tenantId: string | null = null;
let rows: { tenant_id: string; key: string; value_enc: string; updated_at: string; updated_by: string }[] = [];
let settings: Record<string, unknown> = {};
const genaiClients: string[] = [];

vi.mock("../tenantstore", () => ({ currentTenantId: () => tenantId, callerTenantId: () => tenantId }));
vi.mock("../supabase", () => ({
  db: () => ({
    from: () => {
      const f: Record<string, string> = {};
      const hits = () => rows.filter(r => r.tenant_id === f.tenant_id && (!f.key || r.key === f.key));
      const api: Record<string, unknown> = {
        select: () => api,
        eq: (c: string, v: string) => { f[c] = v; return api; },
        maybeSingle: () => Promise.resolve({ data: hits()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve({ data: hits(), error: null }).then(ok, bad),
      };
      return api;
    },
  }),
  serviceDb: () => ({
    rpc: async () => ({ data: [{ allowed: true, reason: null, used_micros: 0 }], error: null }),
  }),
}));
vi.mock("../store", () => ({ getSetting: async (k: string, d: unknown) => (k in settings ? settings[k] : d), setSetting: async () => {} }));
vi.mock("../planlimits", () => ({ aiCreditsFor: async () => 1000 }));
vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    constructor(o: { apiKey: string }) { genaiClients.push(o.apiKey); }
    models = { generateContent: async () => ({ text: "ready" }), embedContent: async () => ({}) };
  },
}));

/** A row saved under the OLD sign-in secret: the 3 Nov situation. */
async function savedBeforeTheChange(tenant: string, key: string, value: string) {
  process.env.ADMIN_JWT_SECRET = OLD_SECRET;
  vi.resetModules();
  const { encryptValue } = await import("../tenantsecrets");
  rows.push({ tenant_id: tenant, key, value_enc: encryptValue(value), updated_at: "2026-11-03T07:27:00Z", updated_by: "admin@example.com" });
  process.env.ADMIN_JWT_SECRET = NEW_SECRET;
  vi.resetModules();
}

async function savedNow(tenant: string, key: string, value: string) {
  const { encryptValue } = await import("../tenantsecrets");
  rows.push({ tenant_id: tenant, key, value_enc: encryptValue(value), updated_at: "2026-12-11T10:23:00Z", updated_by: "admin@example.com" });
}

beforeEach(() => {
  process.env.ADMIN_JWT_SECRET = NEW_SECRET;
  tenantId = null;
  rows = [];
  settings = {};
  genaiClients.length = 0;
  vi.resetModules();
  process.env.GEMINI_API_KEY = "server-backup-key";
  process.env.LSQ_ACCESS_KEY = "server-lsq-key";
  process.env.MANAGED_GEMINI_API_KEY = "managed-key";
});

describe("reading a saved key the server can't unlock", () => {
  it("the company's unreadable Gemini key is NOT swapped for the server's backup key", async () => {
    await savedBeforeTheChange(COMPANY, "GEMINI_API_KEY", "their-old-key");
    const { tenantSecret, readTenantSecret } = await import("../tenantsecrets");
    tenantId = COMPANY;
    expect(await tenantSecret("GEMINI_API_KEY")).toBe("");
    expect(await readTenantSecret("GEMINI_API_KEY")).toEqual({ value: "", unreadable: true });
  });

  it("the company's unreadable LeadSquared key is not swapped for the server's either", async () => {
    await savedBeforeTheChange(COMPANY, "LSQ_ACCESS_KEY", "their-old-lsq");
    const { tenantSecret } = await import("../tenantsecrets");
    tenantId = COMPANY;
    expect(await tenantSecret("LSQ_ACCESS_KEY")).toBe("");
  });

  it("stays unreadable on the second read (the cache keeps the state, not just the value)", async () => {
    await savedBeforeTheChange(COMPANY, "GEMINI_API_KEY", "their-old-key");
    const { readTenantSecret } = await import("../tenantsecrets");
    tenantId = COMPANY;
    await readTenantSecret("GEMINI_API_KEY");
    expect(await readTenantSecret("GEMINI_API_KEY")).toEqual({ value: "", unreadable: true });
  });

  it("a key saved after the change reads normally", async () => {
    await savedNow(OTHER, "GEMINI_API_KEY", "their-new-key");
    const { readTenantSecret } = await import("../tenantsecrets");
    tenantId = OTHER;
    expect(await readTenantSecret("GEMINI_API_KEY")).toEqual({ value: "their-new-key", unreadable: false });
  });

  it("no row at all is not 'unreadable': the company still falls back to its own server key", async () => {
    const { readTenantSecret } = await import("../tenantsecrets");
    tenantId = COMPANY;
    expect(await readTenantSecret("GEMINI_API_KEY")).toEqual({ value: "server-backup-key", unreadable: false });
  });
});

describe("what Settings is told", () => {
  it("an unreadable key shows as unreadable, not 'saved here'", async () => {
    await savedBeforeTheChange(COMPANY, "GEMINI_API_KEY", "their-old-key");
    const { secretStates } = await import("../tenantsecrets");
    const states = await secretStates(COMPANY);
    const g = states.find(s => s.key === "GEMINI_API_KEY")!;
    expect(g.source).toBe("unreadable");
    // Still a saved row: it can be removed, and who saved it is still shown.
    expect(g.set).toBe(true);
    expect(g.updatedBy).toBe("admin@example.com");
  });

  it("a readable saved key is still 'tenant', next to an unreadable one", async () => {
    await savedBeforeTheChange(OTHER, "AI_OPENAI_API_KEY", "old-openai");
    await savedNow(OTHER, "GEMINI_API_KEY", "new-gemini");
    const { secretStates } = await import("../tenantsecrets");
    const states = await secretStates(OTHER);
    expect(states.find(s => s.key === "GEMINI_API_KEY")!.source).toBe("tenant");
    expect(states.find(s => s.key === "AI_OPENAI_API_KEY")!.source).toBe("unreadable");
  });

  it("never sends a key value, readable or not", async () => {
    await savedBeforeTheChange(OTHER, "AI_OPENAI_API_KEY", "old-openai");
    await savedNow(OTHER, "GEMINI_API_KEY", "new-gemini");
    const { secretStates } = await import("../tenantsecrets");
    const json = JSON.stringify(await secretStates(OTHER));
    expect(json).not.toContain("new-gemini");
    expect(json).not.toContain("old-openai");
    expect(json).not.toContain("value_enc");
  });
});

describe("the message a person sees", () => {
  it("says what happened and where to fix it, in plain words that survive errorBody", async () => {
    const { unreadableSecretMessage } = await import("../tenantsecrets");
    const { errorBody } = await import("../plainerror");
    const ai = unreadableSecretMessage("GEMINI_API_KEY");
    expect(ai).toMatch(/Gemini API key/);
    expect(ai).toMatch(/can't be read/);
    expect(ai).toMatch(/Settings → AI keys/);
    expect(errorBody(ai).error).toBe(ai);
    const lsq = unreadableSecretMessage("LSQ_ACCESS_KEY");
    expect(lsq).toMatch(/Integrations → LeadSquared/);
    expect(errorBody(lsq).error).toBe(lsq);
    for (const m of [ai, lsq]) expect(m).not.toMatch(/[A-Z]+_[A-Z_]+|environment|ADMIN|secret key/i);
  });
});

describe("AI calls never switch to another key", () => {
  it("the company: genai() stops with the plain message instead of using the server's key", async () => {
    await savedBeforeTheChange(COMPANY, "GEMINI_API_KEY", "their-old-key");
    const { genai } = await import("../genai");
    const { unreadableSecretMessage } = await import("../tenantsecrets");
    tenantId = COMPANY;
    await expect(genai("classify")).rejects.toThrow(unreadableSecretMessage("GEMINI_API_KEY"));
    expect(genaiClients).toEqual([]);
  });

  it("another business: no silent move onto Mindbird AI credits either", async () => {
    await savedBeforeTheChange(OTHER, "GEMINI_API_KEY", "their-old-key");
    const { genai } = await import("../genai");
    tenantId = OTHER;
    await expect(genai("reply")).rejects.toThrow(/can't be read/);
    expect(genaiClients).toEqual([]);
  });

  it("a chosen provider whose key can't be read does not fall back to Gemini", async () => {
    await savedBeforeTheChange(OTHER, "AI_ANTHROPIC_API_KEY", "old-anthropic");
    await savedNow(OTHER, "GEMINI_API_KEY", "new-gemini");
    settings.ai_provider = { provider: "anthropic", model: null };
    const { genai } = await import("../genai");
    tenantId = OTHER;
    await expect(genai("reply")).rejects.toThrow(/Anthropic API key can't be read/);
    expect(genaiClients).toEqual([]);
  });

  it("a business with no key of its own still gets Mindbird AI (unchanged)", async () => {
    const { resolveGeminiKey } = await import("../genai");
    tenantId = OTHER;
    expect(await resolveGeminiKey()).toMatchObject({ apiKey: "managed-key", keySource: "platform" });
  });
});

describe("Settings > AI: what it says is running", () => {
  const none = { gemini: false, anthropic: false, openai: false };
  it("an unreadable Gemini key means nothing is answering, not 'on your own key'", async () => {
    const { runningAi } = await import("../aiproviders");
    const choice = { provider: "gemini" as const, model: null };
    expect(runningAi({ choice, keys: none, unreadable: { ...none, gemini: true }, company: true })).toBe("key-unreadable");
    expect(runningAi({ choice, keys: none, unreadable: { ...none, gemini: true }, company: false })).toBe("key-unreadable");
  });

  it("the chosen provider's unreadable key, too", async () => {
    const { runningAi } = await import("../aiproviders");
    const choice = { provider: "anthropic" as const, model: "x" };
    expect(runningAi({ choice, keys: none, unreadable: { ...none, anthropic: true }, company: false })).toBe("key-unreadable");
  });

  it("everything else is as before", async () => {
    const { runningAi } = await import("../aiproviders");
    const gem = { provider: "gemini" as const, model: null };
    const ant = { provider: "anthropic" as const, model: "x" };
    expect(runningAi({ choice: gem, keys: none, unreadable: none, company: true })).toBe("company");
    expect(runningAi({ choice: gem, keys: { ...none, gemini: true }, unreadable: none, company: false })).toBe("own-gemini");
    expect(runningAi({ choice: gem, keys: none, unreadable: none, company: false })).toBe("mindbird");
    expect(runningAi({ choice: ant, keys: { ...none, anthropic: true }, unreadable: { ...none, gemini: true }, company: false })).toBe("anthropic");
    expect(runningAi({ choice: ant, keys: none, unreadable: none, company: false })).toBe("mindbird");
  });
});

describe("the screens", () => {
  const page = readFileSync(join(process.cwd(), "src/app/admin/page.tsx"), "utf8");

  it("AI keys: an unreadable key gets its own badge, words and placeholder", () => {
    const panel = page.slice(page.indexOf("function AiKeysPanel"), page.indexOf("// ── Settings sections"));
    expect(panel).toMatch(/s\.source === "unreadable"/);
    expect(panel).toMatch(/can't be read/);
    expect(panel).toMatch(/Paste your key again/);
  });

  it("Settings > AI: says nothing is answering when the key can't be read", () => {
    expect(page).toMatch(/info\.running === "key-unreadable"/);
  });

  it("Integrations → LeadSquared: an unreadable key is flagged, asked for again, and removable", async () => {
    const { LeadSquaredSetupView } = await import("../../components/leadsquared-setup");
    const key = (k: string, label: string, source: string) => ({ key: k, label, hint: "", group: "leadsquared", set: source !== "none", source, updatedBy: null });
    const html = renderToStaticMarkup(createElement(LeadSquaredSetupView as never, {
      state: {
        keys: [key("LSQ_ACCESS_KEY", "LeadSquared access key", "unreadable"), key("LSQ_SECRET_KEY", "LeadSquared secret key", "tenant"), key("LSQ_API_HOST", "LeadSquared API host", "tenant")],
        connected: false, paused: null, ownerOn: null, buffered: null,
      },
      fields: [
        { key: "LSQ_ACCESS_KEY", label: "Access key", secret: true },
        { key: "LSQ_SECRET_KEY", label: "Secret key", secret: true },
        { key: "LSQ_API_HOST", label: "API host" },
      ],
      busy: false, msg: null,
      onSaveKeys: async () => {}, onRemoveKeys: async () => {}, onTogglePause: async () => {}, onToggleOwner: async () => {},
    }));
    expect(html).toContain("can&#x27;t be read");
    expect(html).toMatch(/Paste your access key again/);
    expect(html).toContain("Remove saved keys");
    expect(html).not.toContain("All three keys are saved");
  });
});
