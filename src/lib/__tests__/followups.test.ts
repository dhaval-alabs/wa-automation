import { describe, it, expect, vi, beforeEach } from "vitest";

// composeFollowup is the AI nudge generator behind the "follow up when a lead goes
// quiet" feature. Its CONTRACT: produce ONE short re-engagement line, run it through
// the SAME grounding firewall as a live reply (so a nudge can never invent a price /
// email / link), and fail safe (return null) when the model is empty or unavailable.
// vi.mock is hoisted, so the model fn comes from vi.hoisted.
const { generateContent } = vi.hoisted(() => ({ generateContent: vi.fn() }));
vi.mock("@google/genai", () => ({
  GoogleGenAI: class { models = { generateContent }; },
}));

import { composeFollowup } from "../llm";

const TRANSCRIPT = [
  { role: "user" as const, body: "Tell me about the Data Science course" },
  { role: "assistant" as const, body: "It's a hands-on program. Which background are you coming from?" },
];

describe("composeFollowup — quiet-lead re-engagement nudge", () => {
  beforeEach(() => {
    process.env.GEMINI_API_KEY = "test-key";
    generateContent.mockReset();
  });

  it("returns the model's nudge text for an ongoing chat", async () => {
    generateContent.mockResolvedValue({ text: "Just checking in — happy to share more about the Data Science course whenever you're ready!" });
    const r = await composeFollowup(TRANSCRIPT);
    expect(r?.text).toContain("Data Science");
    expect(generateContent).toHaveBeenCalledTimes(1);
  });

  it("strips wrapping quotes the model sometimes adds", async () => {
    generateContent.mockResolvedValue({ text: '"Did you still want details on the course?"' });
    const r = await composeFollowup(TRANSCRIPT);
    expect(r?.text).toBe("Did you still want details on the course?");
  });

  it("grounding firewall removes an invented fee that isn't in the transcript", async () => {
    generateContent.mockResolvedValue({ text: "Just following up! The course fee is ₹49,999 — want me to enroll you?" });
    const r = await composeFollowup(TRANSCRIPT);
    // The ungrounded amount is deferred/stripped by the firewall — it must not ship.
    expect(r?.text ?? "").not.toContain("49,999");
  });

  it("grounding firewall rewrites a hallucinated company-domain email to the approved one", async () => {
    // The exact past bug: the bot invents a departmental address. The firewall must
    // rewrite a same-domain, non-approved email to the approved public contact.
    generateContent.mockResolvedValue({ text: "Still keen? Reach us at training@analytixlabs.co.in to continue." });
    const r = await composeFollowup(TRANSCRIPT);
    expect(r?.text ?? "").not.toContain("training@analytixlabs.co.in");
  });

  it("returns null when the model produces nothing usable", async () => {
    generateContent.mockResolvedValue({ text: "   " });
    const r = await composeFollowup(TRANSCRIPT);
    expect(r).toBeNull();
  });

  it("returns null when the model is unavailable (never throws into the cron)", async () => {
    generateContent.mockRejectedValue(new Error("boom"));
    const r = await composeFollowup(TRANSCRIPT);
    expect(r).toBeNull();
  });

  it("returns null for an empty transcript (nothing to follow up on)", async () => {
    const r = await composeFollowup([]);
    expect(r).toBeNull();
    expect(generateContent).not.toHaveBeenCalled();
  });
});
