// The web-chat visitor id is the only thing between a visitor's chat history
// and anybody who asks /poll for it. There is no account, no cookie and no
// signature — the id IS the credential.
//
// Two separate things are being held here, and it is worth keeping them apart
// because only one of them is security:
//
//   • entropy, in the LOADER. A guessable id is a readable conversation, and
//     the old one was Math.random() plus Date.now(). That is the real fix.
//
//   • validation, here. It does not stop guessing and is not pretending to.
//     It stops the rest: control characters in a conversation key, a
//     three-character id chosen to collide, punctuation travelling into logs.
//
// The constraint that shapes the rule: ids minted by earlier loaders are
// sitting in real visitors' localStorage right now, and they are not UUIDs.
// Rejecting them would end every open conversation mid-sentence.
import { describe, it, expect } from "vitest";
import { validVisitorId, webchatConvId } from "../webchat";

describe("ids already in the wild", () => {
  it("accepts what earlier loaders minted", () => {
    // 'v_' + Math.random().toString(36).slice(2) + Date.now().toString(36)
    for (const id of ["v_k3j4h5g6f7d8s9a", "v_abc123xyz0lm8n2p3", "v_0k8m2n3p4q5r6s7t8u"]) {
      expect(validVisitorId(id), id).toBe(true);
    }
  });

  it("accepts what the current loader mints", () => {
    expect(validVisitorId("3f2504e0-4f89-11d3-9a0c-0305e82c3301")).toBe(true);   // randomUUID
    expect(validVisitorId(`v_${"a1b2c3d4".repeat(4)}`)).toBe(true);              // getRandomValues hex
  });
});

describe("what it refuses", () => {
  it("refuses anything that is not a plain identifier", () => {
    for (const bad of [
      "has space", "new\nline", "tab\there", "semi;colon", "slash/es", "back\\slash",
      "quote'", 'double"', "angle<br>", "nul\u0000byte", "emoji🙂", "per%cent", "amp&and",
    ]) {
      expect(validVisitorId(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("refuses ids short enough to collide with on purpose", () => {
    for (const bad of ["", "a", "1234567"]) expect(validVisitorId(bad), bad).toBe(false);
    expect(validVisitorId("12345678")).toBe(true);     // eight is the floor
  });

  it("refuses an id longer than the key it would produce", () => {
    // webchatConvId truncates at 80. An id longer than that would silently
    // become a DIFFERENT visitor's key — two people, one conversation.
    expect(validVisitorId("a".repeat(80))).toBe(true);
    expect(validVisitorId("a".repeat(81))).toBe(false);
  });

  it("refuses a value whose only content is whitespace", () => {
    expect(validVisitorId("   ")).toBe(false);
    expect(validVisitorId("\n\t")).toBe(false);
  });

  it("judges the trimmed value, matching what the conversation key uses", () => {
    // Otherwise " abc12345 " is refused here and accepted by webchatConvId,
    // or worse, the reverse.
    expect(validVisitorId("  abc12345  ")).toBe(true);
    expect(webchatConvId("  abc12345  ")).toBe("web:abc12345");
  });
});

describe("the conversation key it feeds", () => {
  it("cannot be truncated into somebody else's", () => {
    // The pair that matters: every id the validator accepts survives the
    // 80-character truncation intact, so two accepted ids can never collapse
    // onto one key.
    const a = "a".repeat(80);
    const b = `${"a".repeat(80)}b`;
    expect(validVisitorId(a)).toBe(true);
    expect(validVisitorId(b)).toBe(false);
    expect(webchatConvId(a)).toBe(webchatConvId(b));   // why b has to be refused
  });
});
