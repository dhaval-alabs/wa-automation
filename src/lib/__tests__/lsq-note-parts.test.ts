// LeadSquared refuses an activity whose Notes are over 8,000 characters:
//   {"ExceptionType":"MXInvalidDataTypeException","ExceptionMessage":"'Notes' cannot be more than 8000 characters."}
//
// The real case, 25 Nov 2026: a WhatsApp chat of 118 lines (12,721 characters)
// was cut to its last 8,000 characters and then had a 31-character
// "[earlier messages truncated]" line put in FRONT of it, so the note was 8,031
// characters and every retry was refused. Long logs are now split into parts.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { notePartsFor, NOTE_PART_CAP } from "../leadsquared";

const LSQ_LIMIT = 8000;
const line = (i: number, len = 100) => `→ Lead: ${String(i).padStart(4, "0")} ${"x".repeat(Math.max(0, len - 14))}`;

describe("a chat log becomes LeadSquared notes that fit", () => {
  it("a short log is one note, unchanged", () => {
    const lines = ["← Lead: hi", "→ Bot: hello"];
    expect(notePartsFor(lines)).toEqual([{ text: "← Lead: hi\n→ Bot: hello", lines: 2 }]);
  });

  it("the 25 Nov case: 118 lines, 12,721 characters, every part under the limit and nothing lost", () => {
    const lines = Array.from({ length: 118 }, (_, i) => line(i, i === 50 ? 1800 : 92));
    const parts = notePartsFor(lines);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.text.length).toBeLessThanOrEqual(NOTE_PART_CAP);
    expect(NOTE_PART_CAP).toBeLessThan(LSQ_LIMIT);
    // every message is in exactly one part, in order
    expect(parts.reduce((n, p) => n + p.lines, 0)).toBe(118);
    const joined = parts.map(p => p.text.replace(/^\(Part \d+ of \d+\)\n/, "")).join("\n");
    expect(joined).toBe(lines.join("\n"));
  });

  it("parts say where they sit, and messages are never split across parts", () => {
    const parts = notePartsFor(Array.from({ length: 200 }, (_, i) => line(i)));
    expect(parts[0].text.startsWith(`(Part 1 of ${parts.length})\n`)).toBe(true);
    expect(parts[parts.length - 1].text.startsWith(`(Part ${parts.length} of ${parts.length})\n`)).toBe(true);
    for (const p of parts) expect(p.text.split("\n").slice(1).every(l => l.startsWith("→ Lead: "))).toBe(true);
  });

  it("a single over-long line (older rows had no line cap) is cut to fit rather than refused for ever", () => {
    const parts = notePartsFor(["→ Lead: " + "y".repeat(20_000)]);
    expect(parts).toHaveLength(1);
    expect(parts[0].text.length).toBeLessThanOrEqual(NOTE_PART_CAP);
  });

  it("an empty session posts nothing", () => {
    expect(notePartsFor([])).toEqual([]);
  });
});

describe("the flush", () => {
  const src = readFileSync(`${process.cwd()}/src/lib/leadsquared.ts`, "utf8");
  const fn = src.slice(src.indexOf("export async function flushCrmSessions"), src.indexOf("// HOLD, never delete."));

  it("posts every part, and never builds one note by cutting the log", () => {
    expect(fn).toContain("const parts = notePartsFor(row.lines ?? []);");
    expect(fn).not.toContain("earlier messages truncated");
  });

  it("after a part fails, keeps only the lines not yet in LeadSquared, so a retry never posts a part twice", () => {
    expect(fn).toContain('await db().from("wa_crm_session").update({ lines: remaining }).eq("id", row.id).eq("last_message_at", lease);');
  });
});
