import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { resolveModel, isModelAllowed, ALLOWED_CHAT_MODELS, ALLOWED_EMBED_MODELS } from "../model-allowlist";

// Model names reach the SDK from env, from wa_ai_agents.model (portal-editable),
// and from code literals. Two of those three are not code, so "which models can
// this app spend money on?" had no enforced answer — anyone with portal access
// could point a reply at any model Google offers, including the image models.
//
// In Aug 2026 the Gemini project was flagged for suspicious activity and the
// usage showed four Gemini 3.x models plus Nano Banana Pro (Gemini 3 Pro Image)
// burning 228K output tokens in a day. That traffic was NOT this app — but
// nothing here would have stopped it either.

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { warn = vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { warn.mockRestore(); });

describe("approved models pass through untouched", () => {
  it.each([...ALLOWED_CHAT_MODELS])("chat: %s", (m) => {
    expect(resolveModel(m, "chat", "gemini-2.5-flash", "test")).toBe(m);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([...ALLOWED_EMBED_MODELS])("embed: %s", (m) => {
    expect(resolveModel(m, "embed", "gemini-embedding-001", "test")).toBe(m);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("the models from the incident are refused", () => {
  // Exactly the names Google's usage console showed against this project.
  it.each([
    "gemini-3-pro-image-preview",
    "gemini-3-pro-image",
    "gemini-3.7-flash",
    "gemini-3.1-pro",
    "gemini-3-flash",
    "gemini-3.1-flash-lite",
    "imagen-3.0-generate-001",
  ])("%s falls back to the approved model", (m) => {
    expect(resolveModel(m, "chat", "gemini-2.5-flash", "wa_ai_agents.model")).toBe("gemini-2.5-flash");
  });

  it("logs the rejection with a greppable tag, naming the source to go fix", () => {
    resolveModel("gemini-3-pro-image-preview", "chat", "gemini-2.5-flash", "wa_ai_agents.model");
    expect(warn).toHaveBeenCalledTimes(1);
    const payload = JSON.parse((warn.mock.calls[0] as unknown as string[])[0]);
    expect(payload).toMatchObject({
      tag: "model_not_allowed",
      requested: "gemini-3-pro-image-preview",
      source: "wa_ai_agents.model",
      usedInstead: "gemini-2.5-flash",
    });
  });

  it("falls back rather than throwing — one bad portal character must not silence the bot", () => {
    expect(() => resolveModel("gemini-2.5-flashh", "chat", "gemini-2.5-flash", "test")).not.toThrow();
    expect(resolveModel("gemini-2.5-flashh", "chat", "gemini-2.5-flash", "test")).toBe("gemini-2.5-flash");
  });
});

describe("empty means 'use the default', not 'rejected'", () => {
  it.each([null, undefined, "", "   "])("%p resolves to the fallback silently", (v) => {
    expect(resolveModel(v as string | null, "chat", "gemini-3.5-flash", "test")).toBe("gemini-3.5-flash");
    expect(warn).not.toHaveBeenCalled();   // an unset agent model is normal, not a fault
  });

  it("trims before matching, so a pasted value with whitespace still works", () => {
    expect(resolveModel("  gemini-2.5-flash  ", "chat", "gemini-3.5-flash", "test")).toBe("gemini-2.5-flash");
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("chat and embed lists are separate", () => {
  it("an embedding model is not usable for chat", () => {
    expect(resolveModel("gemini-embedding-001", "chat", "gemini-2.5-flash", "test")).toBe("gemini-2.5-flash");
  });

  it("a chat model is not usable for embeddings — wrong dimensions corrupt the KB", () => {
    expect(resolveModel("gemini-2.5-flash", "embed", "gemini-embedding-001", "test")).toBe("gemini-embedding-001");
  });
});

describe("isModelAllowed, for validating at the edge", () => {
  it("accepts an approved chat model", () => expect(isModelAllowed("gemini-2.5-flash")).toBe(true));
  it("rejects an image model", () => expect(isModelAllowed("gemini-3-pro-image-preview")).toBe(false));
  it("rejects blank — an empty field is not a model", () => {
    expect(isModelAllowed("")).toBe(false);
    expect(isModelAllowed(null)).toBe(false);
    expect(isModelAllowed(undefined)).toBe(false);
  });
  it("scopes by kind", () => {
    expect(isModelAllowed("gemini-embedding-001", "embed")).toBe(true);
    expect(isModelAllowed("gemini-embedding-001", "chat")).toBe(false);
  });
});

describe("the list itself", () => {
  it("never contains an image-generation model", () => {
    // The only hard rule. Which text model is current is a judgement call that
    // changes; "this app never generates images" is a property.
    for (const m of [...ALLOWED_CHAT_MODELS, ...ALLOWED_EMBED_MODELS]) {
      expect(m).not.toMatch(/image|imagen|banana/i);
    }
  });

  it("matches the models we deliberately approved, exactly", () => {
    // Pinned on purpose: widening the allowlist should require editing this
    // test too, so no model starts costing money without someone deciding it.
    expect([...ALLOWED_CHAT_MODELS].sort()).toEqual([
      "gemini-2.5-flash",
      "gemini-2.5-flash-lite",
      "gemini-3.5-flash",
      "gemini-3.5-flash-lite",
    ]);
    expect([...ALLOWED_EMBED_MODELS].sort()).toEqual(["gemini-embedding-001"]);
  });

  it("is non-empty for both kinds, or nothing could ever run", () => {
    expect(ALLOWED_CHAT_MODELS.length).toBeGreaterThan(0);
    expect(ALLOWED_EMBED_MODELS.length).toBeGreaterThan(0);
  });
});
