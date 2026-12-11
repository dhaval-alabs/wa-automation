// 11 Dec 2026: MindBird.in saved a Gemini key made that day and every AI reply
// came back as the "a team member will get back to you" fallback. The key was
// fine. Google refuses the older models to keys made after its cut-off:
//
//   404 NOT_FOUND "This model models/gemini-2.5-flash is no longer available
//   to new users. Please update your code to use models/gemini-3.5-flash-lite…"
//
// Analytix Labs' older key still gets them. So the step to the newer model has
// to happen per key, only when Google says so: moving everyone would change
// the company's bill for no reason.
import { describe, it, expect } from "vitest";
import { successorRequest, isRetiredForKey, MODEL_SUCCESSOR } from "../modelsuccessor";
import { isModelAllowed } from "../model-allowlist";

const GOOGLE_RETIRED = Object.assign(
  new Error('{"error":{"code":404,"message":"This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features and improvements.","status":"NOT_FOUND"}}'),
  { status: 404 },
);

describe("successorRequest", () => {
  it("moves gemini-2.5-flash to gemini-3.5-flash and keeps every setting", () => {
    const config = { temperature: 0.4, maxOutputTokens: 2048, thinkingConfig: { thinkingBudget: -1 }, systemInstruction: "Be brief." };
    const next = successorRequest({ model: "gemini-2.5-flash", contents: "hi", config });
    expect(next).toEqual({ model: "gemini-3.5-flash", contents: "hi", config });
  });

  it("moves gemini-2.5-flash-lite to gemini-3.5-flash-lite", () => {
    expect(successorRequest({ model: "gemini-2.5-flash-lite", contents: "hi" })?.model).toBe("gemini-3.5-flash-lite");
  });

  // 3.5 Flash-Lite answers 400 INVALID_ARGUMENT to thinkingBudget 0 (tested
  // with a real key on 11 Dec), and most small jobs send exactly that.
  it("turns 'no thinking' into the setting 3.5 Flash-Lite accepts", () => {
    const next = successorRequest({
      model: "gemini-2.5-flash-lite",
      contents: "hi",
      config: { temperature: 0, maxOutputTokens: 5, responseMimeType: "application/json", thinkingConfig: { thinkingBudget: 0 } },
    });
    expect(next?.config).toEqual({ temperature: 0, maxOutputTokens: 5, responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "minimal" } });
  });

  it("leaves a thinking budget alone where the newer model takes it", () => {
    const next = successorRequest({ model: "gemini-2.5-flash", contents: "hi", config: { thinkingConfig: { thinkingBudget: 0 } } });
    expect(next?.config).toEqual({ thinkingConfig: { thinkingBudget: 0 } });
  });

  it("does not change the request it was given", () => {
    const config = { thinkingConfig: { thinkingBudget: 0 } };
    const req = { model: "gemini-2.5-flash-lite", contents: "hi", config };
    successorRequest(req);
    expect(req).toEqual({ model: "gemini-2.5-flash-lite", contents: "hi", config: { thinkingConfig: { thinkingBudget: 0 } } });
  });

  it.each(["gemini-3.5-flash", "gemini-embedding-001", "", "gpt-5-mini"])("has nothing newer for %p", (model) => {
    expect(successorRequest({ model, contents: "hi" })).toBeNull();
  });
});

describe("every newer model is one this app may spend on", () => {
  it.each(Object.values(MODEL_SUCCESSOR))("%s is on the allowlist", (m) => {
    expect(isModelAllowed(m, "chat")).toBe(true);
  });
});

describe("isRetiredForKey", () => {
  it("is true for Google's 'no longer available to new users'", () => {
    expect(isRetiredForKey(GOOGLE_RETIRED)).toBe(true);
  });

  it.each([
    ["a refused key", Object.assign(new Error('{"error":{"code":401,"message":"API key not valid.","status":"UNAUTHENTICATED"}}'), { status: 401 })],
    ["an overloaded model", Object.assign(new Error('{"error":{"code":503,"message":"The model is overloaded.","status":"UNAVAILABLE"}}'), { status: 503 })],
    ["a mistyped model", Object.assign(new Error('{"error":{"code":404,"message":"models/gemini-2.5-flashh is not found for API version v1beta","status":"NOT_FOUND"}}'), { status: 404 })],
    ["our own timeout", new Error("AI_TIMEOUT")],
    ["not an error at all", "no longer available"],
    ["nothing", null],
  ])("is false for %s", (_label, err) => {
    expect(isRetiredForKey(err)).toBe(false);
  });
});
