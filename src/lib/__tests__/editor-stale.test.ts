// Deleting a row must close the editor that was editing it.
//
// Deleting a sequence left its form on screen, filled in, for something that
// no longer existed — and pressing Save then wrote to a deleted row and
// reported success. Every delete handler in the portal had the same shape:
// confirm, DELETE, reload the list, and never touch the open editor.
//
// The fix has to be CONDITIONAL on the id. An unconditional setForm(null)
// would close the editor whatever was deleted, so deleting row B while halfway
// through editing row A would throw away the edits to A — a stale form traded
// for silent data loss, which is the worse of the two.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const SRC = readFileSync("src/app/admin/page.tsx", "utf8");
const LINES = SRC.split("\n");

/** Every line that deletes something through the admin API. */
function deleteCalls(): { line: number; text: string }[] {
  return LINES
    .map((text, i) => ({ line: i + 1, text }))
    .filter(l => /method:\s*"DELETE"/.test(l.text));
}

/** Does this delete belong to a component that also edits a row by id? */
function componentOf(line: number): string {
  for (let i = line - 1; i >= 0; i--) {
    const m = /^function ([A-Za-z0-9_]+)/.exec(LINES[i]);
    if (m) return m[1];
  }
  return "?";
}

// The components that hold an editor keyed by row id. AdRulesPanel is absent on
// purpose: its draft has no id because it only ever creates, so a deleted rule
// cannot be the thing it is editing.
const EDITORS_WITH_ID = [
  "ApiBroadcasting", "TeamManager", "ChannelsManager", "SequencesTab",
  "CatalogTab", "GrowthTab", "InstagramManager", "MessengerCard", "WebchatCard",
];

describe("deleting a row closes its editor", () => {
  it("every editor component's delete clears the form for that id", () => {
    const missing: string[] = [];
    for (const call of deleteCalls()) {
      const comp = componentOf(call.line);
      if (!EDITORS_WITH_ID.includes(comp)) continue;
      // The close must follow within a couple of lines of the delete.
      const after = LINES.slice(call.line, call.line + 3).join("\n");
      if (!after.includes("closeIfDeleted(")) missing.push(`${comp} (line ${call.line})`);
    }
    expect(missing, "a deleted row leaves its editor open, and Save then writes to a row that is gone").toEqual([]);
  });

  it("the close is conditional on the id, never a blanket reset", () => {
    // The mistake worth guarding: closing the editor whatever was deleted.
    const helper = SRC.slice(SRC.indexOf("function closeIfDeleted"), SRC.indexOf("function closeIfDeleted") + 400);
    expect(helper).toMatch(/f\.id === deletedId/);
    expect(helper).toMatch(/: f\)/);            // otherwise the form is left alone
  });

  it("found the delete calls at all — the scan is not matching nothing", () => {
    expect(deleteCalls().length).toBeGreaterThanOrEqual(15);
    const covered = deleteCalls().filter(c => EDITORS_WITH_ID.includes(componentOf(c.line)));
    expect(covered.length).toBeGreaterThanOrEqual(9);
  });
});
