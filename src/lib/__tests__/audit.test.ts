import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the model client + the persistence/escalation so the auditor's CONTRACT is
// tested deterministically (no network, no DB): given a verdict, does it flag /
// gate / record / fail-open correctly per mode?
// vi.mock is hoisted above the file, so the mock fns must come from vi.hoisted.
const { generateContent, recordGroundingAudit, escalateConversation } = vi.hoisted(() => ({
  generateContent: vi.fn(),
  recordGroundingAudit: vi.fn(async () => {}),
  escalateConversation: vi.fn(async () => {}),
}));
vi.mock("../llm", () => ({ genai: () => ({ models: { generateContent } }), AUDIT_MODEL: "test-model" }));
vi.mock("../store", () => ({ recordGroundingAudit, escalateConversation }));

import { auditReply } from "../guard/audit";

const verdict = (o: Record<string, unknown>) => generateContent.mockResolvedValue({ text: JSON.stringify(o) });
const LONG_REPLY = "It is a 3.5-4 month weekend program and the fee is great value for everything covered.";

describe("auditReply — grounding auditor contract", () => {
  beforeEach(() => { generateContent.mockReset(); recordGroundingAudit.mockReset(); escalateConversation.mockReset(); });

  it("active mode flags + escalates + blocks cache on a confident hallucination", async () => {
    process.env.GROUNDING_AUDIT = "active";
    verdict({ grounded: false, unsupportedClaims: ["3.5-4 months"], droppedSubquestions: [], confidence: 0.9 });
    const v = await auditReply({ conversationId: "c1", question: "duration and fees?", reply: LONG_REPLY, context: "" });
    expect(v).toMatchObject({ grounded: false, shouldCache: false });
    expect(escalateConversation).toHaveBeenCalledWith("c1");
    expect(recordGroundingAudit).toHaveBeenCalledTimes(1);
  });

  it("active mode passes a grounded reply (no escalate, cache allowed)", async () => {
    process.env.GROUNDING_AUDIT = "active";
    verdict({ grounded: true, unsupportedClaims: [], droppedSubquestions: [], confidence: 0.9 });
    const v = await auditReply({ conversationId: "c1", question: "duration?", reply: "The Data Science course runs for six months, as covered in the brochure.", context: "[1] six-month duration" });
    expect(v).toMatchObject({ grounded: true, shouldCache: true });
    expect(escalateConversation).not.toHaveBeenCalled();
  });

  it("shadow mode records the verdict but never escalates or gates the cache", async () => {
    process.env.GROUNDING_AUDIT = "shadow";
    verdict({ grounded: false, confidence: 0.95 });
    const v = await auditReply({ conversationId: "c1", question: "fees?", reply: "The fee is exactly 99,999 rupees for this comprehensive program.", context: "" });
    expect(v?.shouldCache).toBe(true);
    expect(escalateConversation).not.toHaveBeenCalled();
    expect(recordGroundingAudit).toHaveBeenCalledTimes(1);
  });

  it("off mode skips entirely — no model call", async () => {
    process.env.GROUNDING_AUDIT = "off";
    const v = await auditReply({ conversationId: "c1", question: "fees?", reply: LONG_REPLY, context: "" });
    expect(v).toBeNull();
    expect(generateContent).not.toHaveBeenCalled();
  });

  it("fails open on malformed JSON — never throws, never escalates", async () => {
    process.env.GROUNDING_AUDIT = "active";
    generateContent.mockResolvedValue({ text: "this is not json" });
    const v = await auditReply({ conversationId: "c1", question: "fees?", reply: LONG_REPLY, context: "" });
    expect(v).toBeNull();
    expect(escalateConversation).not.toHaveBeenCalled();
  });

  it("low-confidence negative does NOT flag (avoids false alarms)", async () => {
    process.env.GROUNDING_AUDIT = "active";
    verdict({ grounded: false, confidence: 0.3 });
    const v = await auditReply({ conversationId: "c1", question: "fees?", reply: LONG_REPLY, context: "" });
    expect(v).toMatchObject({ grounded: true, shouldCache: true });
    expect(escalateConversation).not.toHaveBeenCalled();
  });

  it("skips trivial short replies (greetings) without a model call", async () => {
    process.env.GROUNDING_AUDIT = "active";
    const v = await auditReply({ conversationId: "c1", question: "hi", reply: "Hi! 👋", context: "" });
    expect(v).toBeNull();
    expect(generateContent).not.toHaveBeenCalled();
  });
});
