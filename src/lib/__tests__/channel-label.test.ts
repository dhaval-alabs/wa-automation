// Channel wording must follow the channel.
//
// This app was WhatsApp-only and grew three more channels around the same code
// without the words following. The assistant opened every conversation with
// "You are a helpful WhatsApp assistant", told customers "This is a WhatsApp
// chat" and asked them for "your WhatsApp number" — on Instagram, in Messenger,
// and inside a browser window. Nothing failed; it just said the wrong thing to
// real customers, which no type or test could see.
//
// So the checks here are about the WORDS, not the plumbing: that each channel
// is named as itself, that WhatsApp-only markup is only requested on WhatsApp,
// and that the prompt actually varies when the platform does.
import { describe, it, expect, vi } from "vitest";
import {
  channelLabel, channelShort, channelPlace,
  supportsAsteriskBold, identityIsPhone, type Platform,
} from "../channel-label";

const ALL: Platform[] = ["whatsapp", "instagram", "messenger", "webchat"];

describe("channel labels", () => {
  it("names every channel as itself", () => {
    expect(ALL.map(channelLabel)).toEqual([
      "WhatsApp", "Instagram", "Facebook Messenger", "the website chat",
    ]);
    expect(ALL.map(channelShort)).toEqual([
      "WhatsApp", "Instagram", "Messenger", "Web chat",
    ]);
  });

  it("never calls a non-WhatsApp channel WhatsApp", () => {
    for (const p of ALL.filter(p => p !== "whatsapp")) {
      for (const label of [channelLabel(p), channelShort(p), channelPlace(p)]) {
        expect(label.toLowerCase()).not.toContain("whatsapp");
      }
    }
  });

  it("falls back to WhatsApp for a missing platform rather than throwing", () => {
    // Conversations predating the platform column read back as null, and the
    // reply path must not break on one.
    expect(channelLabel(null)).toBe("WhatsApp");
    expect(channelLabel(undefined)).toBe("WhatsApp");
    expect(channelLabel("carrier-pigeon" as Platform)).toBe("WhatsApp");
  });

  it("claims asterisk bold only on WhatsApp", () => {
    // *Asterisks* are WhatsApp markup. Anywhere else the customer reads the
    // punctuation, so asking the model for bold actively damages the reply.
    expect(ALL.filter(supportsAsteriskBold)).toEqual(["whatsapp"]);
  });

  it("treats the identity as a phone number only on WhatsApp", () => {
    // This is what makes "never ask for their number" right on WhatsApp and
    // wrong on Instagram, where a phone number has to be volunteered.
    expect(ALL.filter(identityIsPhone)).toEqual(["whatsapp"]);
  });
});

// The prompt is assembled inside llm.ts, so reach it the way a caller does and
// read what comes out. Stubbing the model keeps this a wording test, not a
// network one.
describe("assistant system prompt", () => {
  async function promptFor(platform: Platform): Promise<string> {
    vi.resetModules();
    const seen: string[] = [];
    vi.doMock("@google/genai", () => ({
      GoogleGenAI: class {
        models = {
          generateContent: async (req: { config?: { systemInstruction?: string } }) => {
            seen.push(req.config?.systemInstruction ?? "");
            return { text: "ok" };
          },
        };
      },
    }));
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    const { generateReply } = await import("../llm");
    await generateReply([{ role: "user", body: "what are the fees?" }], "919876543210", null, null, false, platform);
    return seen.join("\n\n");
  }

  it("tells an Instagram customer they are on Instagram", async () => {
    const p = await promptFor("instagram");
    expect(p).toContain("Instagram");
    // The specific sentence that used to reach Instagram customers verbatim.
    expect(p).not.toContain("This is a WhatsApp chat");
    expect(p).not.toContain("WhatsApp assistant");
  });

  it("still says WhatsApp on WhatsApp", async () => {
    const p = await promptFor("whatsapp");
    expect(p).toContain("WhatsApp");
  });

  it("forbids asterisk bold off WhatsApp and allows it on", async () => {
    expect(await promptFor("messenger")).toContain("does not support bold");
    expect(await promptFor("whatsapp")).not.toContain("does not support bold");
  });
});
