import { describe, it, expect } from "vitest";
import { messageText, formAnswers, findMessageBody } from "../wa-message";

// Every type below is a real Meta Cloud API inbound/echo payload shape.
// Before this, messageText handled only text/button/interactive/reaction and
// fell through to "[<type> message]" for everything else — so Live Chat showed
// counselors opaque labels like "[unsupported message]" and "[edit message]"
// with no way to tell what the lead had actually sent, and a document's
// filename was discarded entirely.
describe("messageText", () => {
  it("reads plain text, buttons and quick replies", () => {
    expect(messageText({ type: "text", text: { body: "  Fees please " } })).toBe("Fees please");
    expect(messageText({ type: "button", button: { text: "Yes, call me" } })).toBe("Yes, call me");
    expect(messageText({ type: "interactive", interactive: { button_reply: { title: "Data Science" } } })).toBe("Data Science");
    expect(messageText({ type: "interactive", interactive: { list_reply: { title: "Weekend batch" } } })).toBe("Weekend batch");
  });

  it("keeps the bare placeholder for uncaptioned media, and the caption when there is one", () => {
    // llm.ts swaps this EXACT shape for "look at the attached file", and the
    // Live Chat bubble treats a fully-bracketed body as "not a caption".
    expect(messageText({ type: "image", image: { id: "1" } })).toBe("[image message]");
    expect(messageText({ type: "video", video: { id: "1" } })).toBe("[video message]");
    expect(messageText({ type: "sticker", sticker: { id: "1" } })).toBe("[sticker message]");
    expect(messageText({ type: "image", image: { id: "1", caption: "My marksheet" } })).toBe("My marksheet");
  });

  it("surfaces a document's filename, which was previously thrown away", () => {
    expect(messageText({ type: "document", document: { id: "1", filename: "Aadhaar.pdf" } }))
      .toBe("📄 Aadhaar.pdf");
    expect(messageText({ type: "document", document: { id: "1", filename: "fees.pdf", caption: "Receipt attached" } }))
      .toBe("Receipt attached · 📄 fees.pdf");
    // No filename at all → still the placeholder the AI/UI expect.
    expect(messageText({ type: "document", document: { id: "1" } })).toBe("[document message]");
  });

  // Meta sends type "unsupported" with an errors[] entry and NO message body.
  // There is nothing to render, so the only thing that can be got right is what
  // the counsellor is told. The old bubble showed Meta's diagnostic text
  // verbatim ("Unsupported message — Message type unknown"), which named
  // neither what arrived nor what to do about it.
  describe("a message Meta withheld", () => {
    it("prefers real content when the payload happens to carry any", () => {
      expect(messageText({
        type: "unsupported",
        text: { body: "can you share the fee structure" },
        errors: [{ code: 131051, title: "Message type unknown" }],
      })).toBe("can you share the fee structure");
    });

    it("never shows Meta's error text as if it were the customer's words", () => {
      const out = messageText({ type: "unsupported", errors: [{ code: 131051, title: "Message type unknown" }] });
      expect(out).not.toContain("Message type unknown");
      expect(out).not.toContain("Unsupported");
    });

    it("says what kind of thing arrived, in words a counsellor can act on", () => {
      const out = messageText({ type: "unsupported", errors: [{ code: 131051, title: "Message type unknown" }] });
      expect(out).toContain("poll");
      expect(out).toContain("resend");
    });

    it("distinguishes content WhatsApp could not FETCH from a format it cannot carry", () => {
      // "unavailable" is what arrives for view-once media, which is gone the
      // moment it is opened — telling someone to look for a poll would be wrong.
      const gone = messageText({ type: "unsupported", errors: [{ code: 131051, title: "This message is unavailable." }] });
      expect(gone).toContain("view-once");
      expect(gone).not.toContain("poll");
    });

    it("sends a counsellor to the phone app only on a coexistence line", () => {
      const payload = { type: "unsupported", errors: [{ code: 131051, title: "Message type unknown" }] };
      expect(messageText(payload, { coex: true })).toContain("WhatsApp app on this number");
      // An API-only number has no app to open, so promising one would be a lie.
      expect(messageText(payload, { coex: false })).not.toContain("WhatsApp app");
      expect(messageText(payload)).not.toContain("WhatsApp app");
    });

    it("still says something useful with no errors[] at all", () => {
      const out = messageText({ type: "unsupported" });
      expect(out).toContain("The customer sent");
    });
  });

  describe("an inbound type nobody has documented yet", () => {
    it("shows the customer's words when the payload has them, whatever the type is called", () => {
      expect(messageText({ type: "some_future_type", text: { body: "hello?" } })).toBe("hello?");
    });

    it("falls back to naming the type only when there is genuinely no content", () => {
      expect(messageText({ type: "some_future_type" })).toBe("[some_future_type message]");
    });
  });

  it("shows the new text of an edited message, whichever shape Meta uses", () => {
    expect(messageText({ type: "edit", edit: { body: "Fees are 80,240" } })).toBe("✏️ (edited) Fees are 80,240");
    expect(messageText({ type: "edit", text: { body: "corrected" } })).toBe("✏️ (edited) corrected");
    expect(messageText({ type: "edit" })).toBe("✏️ (edited an earlier message — content not provided by WhatsApp)");
  });

  it("renders location, contacts, orders and system notices readably", () => {
    expect(messageText({ type: "location", location: { latitude: 28.5, longitude: 77.3, name: "Noida Centre" } }))
      .toBe("📍 Noida Centre — https://maps.google.com/?q=28.5,77.3");
    expect(messageText({ type: "location", location: {} })).toBe("📍 Location shared");
    expect(messageText({
      type: "contacts",
      contacts: [{ name: { formatted_name: "Ravi" }, phones: [{ phone: "+91 98765 43210" }] }],
    })).toBe("👤 Contact shared: Ravi +91 98765 43210");
    expect(messageText({ type: "order", order: { product_items: [{}, {}], text: "Course bundle" } }))
      .toBe("🛒 Order — 2 item(s): Course bundle");
    expect(messageText({ type: "system", system: { body: "Ravi changed their phone number" } }))
      .toBe("Ravi changed their phone number");
  });

  it("labels a voice note and handles reactions in both directions", () => {
    expect(messageText({ type: "audio", audio: { id: "1" } })).toBe("🎤 Voice note");
    expect(messageText({ type: "reaction", reaction: { emoji: "👍" } })).toBe("👍");
    // Meta omits "emoji" when a reaction is REMOVED, not only when added.
    expect(messageText({ type: "reaction", reaction: {} })).toBe("(removed a reaction)");
  });

  it("still falls back for a genuinely unknown future type", () => {
    expect(messageText({ type: "hologram" })).toBe("[hologram message]");
  });

  it("never throws on a malformed payload", () => {
    for (const m of [{}, { type: "text" }, { type: "document" }, { type: "contacts", contacts: "nope" },
                     { type: "order" }, { type: "location" }, { type: "unsupported", errors: [] }]) {
      expect(() => messageText(m as Record<string, unknown>)).not.toThrow();
    }
  });
});

describe("formAnswers", () => {
  it("parses a Flows submission and strips choice-id prefixes", () => {
    const m = { type: "interactive", interactive: { nfm_reply: { response_json: JSON.stringify({
      flow_token: "tok", Full_Name: "Asha Rao", Course: "1_Data_Science", Modes: ["0_Weekend", "1_Online"],
    }) } } };
    expect(formAnswers(m)).toEqual({ Full_Name: "Asha Rao", Course: "Data Science", Modes: "Weekend, Online" });
  });

  it("renders a form submission through messageText", () => {
    const m = { type: "interactive", interactive: { nfm_reply: { response_json: JSON.stringify({
      flow_token: "t", Full_Name: "Asha", City: "Noida",
    }) } } };
    expect(messageText(m)).toBe("[form] Full Name: Asha · City: Noida");
  });

  it("returns null for non-form interactives and malformed json", () => {
    expect(formAnswers({ type: "interactive", interactive: { button_reply: { title: "Hi" } } })).toBeNull();
    expect(formAnswers({ type: "interactive", interactive: { nfm_reply: { response_json: "{oops" } } })).toBeNull();
  });
});

// Edited and deleted messages, reported from a real inbox: the bubble read
// "✏️ (edited an earlier message)" and "[revoke message]" with no content, so a
// counselor could see that something changed but not what it now said.
//
// Meta has moved the edited text between fields more than once, and the response
// to that was to add another guessed field name each time. These tests pin the
// behaviour that replaced guessing: try the known paths, then scan the payload,
// and if the text genuinely isn't there, say so instead of implying it is.
describe("edited and deleted messages", () => {
  it("shows the new text from the shape Meta documents today", () => {
    expect(messageText({ type: "edit", edit: { body: "fees are 45,000" } }))
      .toBe("✏️ (edited) fees are 45,000");
  });

  it("finds the new text when it arrives somewhere unpredicted", () => {
    // The reported case: none of the known paths matched, so the counselor got a
    // bare placeholder. Nesting here is deliberately NOT one of the hard-coded
    // paths — that is the whole point.
    expect(messageText({ type: "edit", message_edit: { new_message: { text: { body: "kal 5 baje" } } } }))
      .toBe("✏️ (edited) kal 5 baje");
  });

  it("admits when WhatsApp really did not send the new text", () => {
    // Better than "(edited an earlier message)", which reads as though the text
    // exists and the app chose not to show it.
    expect(messageText({ type: "edit", context: { id: "wamid.ORIGINAL" } }))
      .toContain("content not provided by WhatsApp");
  });

  it("never mistakes an id or metadata for the customer's words", () => {
    // A wamid in a bubble is worse than an honest placeholder.
    const out = messageText({ type: "edit", context: { id: "wamid.HBgMOTE4MzY4ODcyMTA4" }, errors: [{ title: "x" }] });
    expect(out).not.toContain("wamid");
    expect(out).not.toContain("x");
  });

  it("says a message was deleted instead of leaking Meta's word for it", () => {
    // "[revoke message]" is internal vocabulary reaching a counselor's inbox.
    expect(messageText({ type: "revoke" })).toBe("🚫 (this message was deleted)");
    expect(messageText({ type: "message_revoke" })).toBe("🚫 (this message was deleted)");
  });
});

describe("findMessageBody", () => {
  it("prefers a content field at the shallowest depth", () => {
    expect(findMessageBody({ text: { body: "deep" }, caption: "shallow" })).toBe("shallow");
  });

  it("refuses ids, and keeps looking past them", () => {
    expect(findMessageBody({ context: { body: "should be skipped" }, text: { body: "real" } })).toBe("real");
    expect(findMessageBody({ text: { body: "wamid.ABC123_=-" } })).toBe("");
  });

  it("returns empty rather than digging forever", () => {
    let deep: Record<string, unknown> = { text: { body: "buried" } };
    for (let i = 0; i < 8; i++) deep = { nested: deep };
    expect(findMessageBody(deep)).toBe("");
  });
});
