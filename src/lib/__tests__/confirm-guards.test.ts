// Every consequential action in the admin portal must go through the shared
// confirmation dialog.
//
// A static check rather than a rendering one, deliberately. What went wrong was
// not that a dialog behaved badly — it was that the widest button on the page
// ("Send broadcast", a marketing template to every contact in the workspace)
// had no dialog at all, and nothing in the codebase noticed. Component tests
// cover a dialog that exists; this covers the one that is missing.
//
// It also catches the two ways this pattern breaks silently on reintroduction:
//
//   • window.confirm() creeping back in — a different look on every OS, unable
//     to show WHAT is about to happen, and so read by nobody.
//   • ask({...}) written without `await`. That returns a Promise, which is
//     always truthy, so `if (!(ask({...}))) return;` never returns and the
//     guard is decoration. Type-checking does not catch it: the condition is
//     legal, just wrong.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PAGE = join(process.cwd(), "src/app/admin/page.tsx");
const src = readFileSync(PAGE, "utf8");

// Strip line comments so prose about confirm() in a comment can't fail a test.
const code = src.replace(/^\s*\/\/.*$/gm, "");

describe("admin portal confirmation guards", () => {
  it("routes every confirmation through the shared dialog, never window.confirm", () => {
    // Excludes useConfirm / ConfirmProvider, which legitimately contain the word.
    const native = code.match(/(?<![A-Za-z.])confirm\s*\(/g) ?? [];
    expect(native).toEqual([]);
  });

  it("awaits every dialog call", () => {
    // Every `ask({` must be preceded by `await `. Without it the call returns a
    // Promise — always truthy — and the action proceeds unguarded.
    const total = (code.match(/\bask\(\{/g) ?? []).length;
    const awaited = (code.match(/await\s+ask\(\{/g) ?? []).length;
    expect(total).toBeGreaterThan(20);          // the guards exist at all
    expect(awaited).toBe(total);
  });

  it("guards the broadcast send, the action with the widest blast radius", () => {
    // Anchored on the real function so moving or renaming it fails loudly
    // rather than quietly passing on some other file's send().
    const fn = src.slice(src.indexOf("  async function send() {"));
    expect(fn.startsWith("  async function send() {")).toBe(true);
    const body = fn.slice(0, fn.indexOf("\n  }\n"));

    expect(body).toContain("await ask({");
    // Typed confirmation, because a single click is what went wrong.
    expect(body).toContain('typeToConfirm: "SEND"');
    // And the facts that make the dialog worth reading: how many people, which
    // template, which number. The wrong number is the mistake this catches.
    for (const fact of ["Sending to", "Template", "From"]) {
      expect(body).toContain(fact);
    }
    // The guard must come BEFORE the request, not alongside it.
    expect(body.indexOf("await ask({")).toBeLessThan(body.indexOf("/api/admin/broadcast"));
  });

  it("mounts the provider, or every dialog silently degrades to window.confirm", () => {
    // useConfirm() falls back to the native dialog with no provider above it —
    // deliberately, so an isolated component still asks. That fallback must
    // never be what the real portal uses.
    expect(src).toContain("<ConfirmProvider>");
    expect(src).toContain("</ConfirmProvider>");
  });
});
