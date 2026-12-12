// The step from a model Google has retired for a key to its newer version,
// driven through genai(): the one place every AI call gets its client.
//
// The failures worth driving:
//   • a business on a new key gets the fallback reply on every message (11 Dec)
//   • the step is applied to every key, moving the company onto pricier models
//   • any other refusal (bad key, overload) is retried on another model
//   • the spend is recorded against the model that was not actually used
import { describe, it, expect, beforeEach, vi } from "vitest";

const COMPANY = "00000000-0000-0000-0000-000000000001";
const ACME = "22222222-2222-2222-2222-222222222222";

let tenant: string | null = ACME;
let ownKey = "acme-new-key";
const calls: { apiKey: string; model: string; config: unknown }[] = [];
const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
/** Keys Google treats as "new users": the older models are refused to them. */
let newKeys = new Set<string>(["acme-new-key"]);
let failWith: Error | null = null;

const RETIRED = ["gemini-2.5-flash", "gemini-2.5-flash-lite"];
const googleRetired = (model: string) => Object.assign(
  new Error(`{"error":{"code":404,"message":"This model models/${model} is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features and improvements.","status":"NOT_FOUND"}}`),
  { status: 404 },
);

vi.mock("../supabase", () => ({
  serviceDb: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      return fn === "ai_spend_record" ? { data: null, error: null } : { data: [{ allowed: true, reason: null, used_micros: 1 }], error: null };
    },
  }),
  db: () => ({}),
}));
vi.mock("../tenantstore", () => ({ currentTenantId: () => tenant, callerTenantId: () => tenant }));
vi.mock("../tenantsecrets", () => ({
  readTenantSecret: async () => ({ value: !tenant || tenant === COMPANY ? "company-old-key" : ownKey, unreadable: false }),
  UnreadableSecretError: class extends Error {},
}));
vi.mock("../planlimits", () => ({ aiCreditsFor: async () => 1000 }));
vi.mock("../store", () => ({ getSetting: async () => null, setSetting: async () => {} }));
vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    apiKey: string;
    constructor(o: { apiKey: string }) { this.apiKey = o.apiKey; }
    models = {
      generateContent: async (params: { model: string; config?: unknown }) => {
        calls.push({ apiKey: this.apiKey, model: params.model, config: params.config });
        if (failWith) throw failWith;
        if (newKeys.has(this.apiKey) && RETIRED.includes(params.model)) throw googleRetired(params.model);
        return { text: "ok", usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } };
      },
      embedContent: async () => ({ embeddings: [{ values: [0.1] }] }),
    };
  },
}));

const spentOn = () => rpcCalls.filter(c => c.fn === "ai_spend_record").map(c => c.args.p_model);
const flush = () => new Promise(r => setTimeout(r, 0));

beforeEach(() => {
  tenant = ACME; ownKey = "acme-new-key"; newKeys = new Set(["acme-new-key"]); failWith = null;
  calls.length = 0; rpcCalls.length = 0;
  vi.resetModules();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("a key Google treats as new", () => {
  it("gets an answer from the newer model instead of an error", async () => {
    const { genai } = await import("../genai");
    const res = await (await genai("reply")).models.generateContent({ model: "gemini-2.5-flash", contents: "what is mindbird" });
    expect(res.text).toBe("ok");
    expect(calls.map(c => c.model)).toEqual(["gemini-2.5-flash", "gemini-3.5-flash"]);
  });

  it("goes straight to the newer model after the first refusal", async () => {
    const { genai } = await import("../genai");
    await (await genai("reply")).models.generateContent({ model: "gemini-2.5-flash", contents: "one" });
    calls.length = 0;
    await (await genai("reply")).models.generateContent({ model: "gemini-2.5-flash", contents: "two" });
    expect(calls.map(c => c.model)).toEqual(["gemini-3.5-flash"]);
  });

  it("is charged for the model that answered", async () => {
    const { genai } = await import("../genai");
    await (await genai("reply")).models.generateContent({ model: "gemini-2.5-flash", contents: "hi" });
    await flush();
    expect(spentOn()).toEqual(["gemini-3.5-flash"]);
  });

  it("runs small jobs on 3.5 Flash-Lite with the thinking setting it accepts", async () => {
    const { genai } = await import("../genai");
    await (await genai("classify")).models.generateContent({
      model: "gemini-2.5-flash-lite", contents: "yes or no", config: { maxOutputTokens: 5, thinkingConfig: { thinkingBudget: 0 } },
    });
    expect(calls[1]).toMatchObject({ model: "gemini-3.5-flash-lite", config: { maxOutputTokens: 5, thinkingConfig: { thinkingLevel: "minimal" } } });
  });
});

describe("only where Google says so", () => {
  it("a key that still has the older model keeps it, even after another key stepped up", async () => {
    const { genai } = await import("../genai");
    await (await genai("reply")).models.generateContent({ model: "gemini-2.5-flash", contents: "acme" });
    tenant = COMPANY; calls.length = 0;
    await (await genai("reply")).models.generateContent({ model: "gemini-2.5-flash", contents: "company" });
    expect(calls).toEqual([expect.objectContaining({ apiKey: "company-old-key", model: "gemini-2.5-flash" })]);
  });

  it.each([
    ["a refused key", Object.assign(new Error('{"error":{"code":401,"message":"API key not valid.","status":"UNAUTHENTICATED"}}'), { status: 401 })],
    ["an overloaded model", Object.assign(new Error('{"error":{"code":503,"message":"The model is overloaded.","status":"UNAVAILABLE"}}'), { status: 503 })],
  ])("%s is passed on as it is, not tried on another model", async (_label, err) => {
    failWith = err;
    const { genai } = await import("../genai");
    await expect((await genai("reply")).models.generateContent({ model: "gemini-2.5-flash", contents: "hi" })).rejects.toBe(err);
    expect(calls).toHaveLength(1);
  });

  it("a refusal of the newer model too is passed on, with no third try", async () => {
    newKeys = new Set(["acme-new-key"]);
    const { genai } = await import("../genai");
    const g = await genai("reply");
    // First call steps up; now make the newer model fail as well.
    await g.models.generateContent({ model: "gemini-2.5-flash", contents: "one" });
    failWith = googleRetired("gemini-3.5-flash"); calls.length = 0;
    await expect(g.models.generateContent({ model: "gemini-2.5-flash", contents: "two" })).rejects.toBe(failWith);
    expect(calls.map(c => c.model)).toEqual(["gemini-3.5-flash"]);
  });
});
