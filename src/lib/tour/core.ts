// The decisions the product tour makes before it draws anything.
//
// Kept pure and separate from Driver.js on purpose. "Has this person seen
// it?" and "how fast do the letters appear?" are the parts that go wrong
// quietly — a tour that re-runs on every login, or one that reveals a long
// paragraph a letter at a time for nine seconds while somebody waits — and
// neither needs a browser to get right.

/**
 * Bump when the tour's steps change enough that people should see it again.
 *
 * It is part of the storage key, so raising it shows the new tour once to
 * everybody and leaves the old flag harmlessly behind.
 */
export const TOUR_VERSION = 1;

/** The longest the typing effect may run, however much text there is. */
export const MAX_TYPING_MS = 1800;

/** Smallest gap worth scheduling; below this the browser coalesces frames anyway. */
const MIN_INTERVAL_MS = 16;

/**
 * A short, stable, non-reversible id for a person.
 *
 * The key is readable by anything on the origin and shows up on a support
 * screen share, so the email is hashed rather than written in. Not a
 * security boundary — just no reason to print somebody's address there.
 */
function fingerprint(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/**
 * Which flag belongs to this person in this workspace.
 *
 * Scoped to BOTH. One browser signing into two accounts is an ordinary
 * agency setup, and each account deserves its own first run.
 */
export const tourKey = (email: string, tenantId: string): string =>
  `mb.tour.v${TOUR_VERSION}.${fingerprint(`${email}|${tenantId}`)}`;

export interface AutoStartState {
  /** The flag says this person has already been shown the tour. */
  seen: boolean;
  /** localStorage could be read AND written. */
  storageWorks: boolean;
  /** Support is inside a customer's account. */
  impersonating: boolean;
  /** The shell has rendered and the targets exist. */
  uiReady: boolean;
}

/**
 * Should the tour start by itself?
 *
 * Every "no" here has a reason it is not simply an edge case:
 *
 *   seen          — the flag is written when the tour STARTS, not when it
 *                   finishes, so closing it immediately still counts.
 *   uiReady       — highlighting a control that has not rendered puts the
 *                   popup in a corner pointing at nothing.
 *   impersonating — support looking at a problem must not spend the
 *                   customer's one first run.
 *   storageWorks  — a private window cannot remember, and a tour that
 *                   reappears on every page load is worse than no tour.
 *                   Manual replay still works; only the automatic start is
 *                   withheld.
 */
export function shouldAutoStart(s: AutoStartState): boolean {
  return !s.seen && s.storageWorks && !s.impersonating && s.uiReady;
}

export interface TypingPlan {
  /** How many reveals to schedule. 0 means show it all at once. */
  steps: number;
  intervalMs: number;
  /** The text visible at step `i`. Always a whole-character prefix. */
  sliceAt(i: number): string;
}

/**
 * How to reveal a description.
 *
 * Measured in CHARACTERS, not code units: slicing a string by index splits
 * an emoji or a combining mark into invalid halves, which render as a
 * replacement glyph for one frame. `[...text]` iterates code points, so a
 * prefix is always something a font can draw.
 *
 * The number of steps is capped rather than the interval, so a long
 * paragraph reveals in chunks within the same 1.8 seconds instead of
 * finishing late.
 */
export function typingPlan(text: string, opts: { reducedMotion?: boolean } = {}): TypingPlan {
  const chars = [...String(text ?? "")];
  const whole = chars.join("");

  if (opts.reducedMotion || chars.length === 0) {
    return { steps: 0, intervalMs: 0, sliceAt: () => whole };
  }

  const maxSteps = Math.floor(MAX_TYPING_MS / MIN_INTERVAL_MS);
  const steps = Math.min(chars.length, maxSteps);
  const intervalMs = Math.max(MIN_INTERVAL_MS, Math.floor(MAX_TYPING_MS / steps));
  const perStep = chars.length / steps;

  return {
    steps,
    intervalMs,
    sliceAt(i: number): string {
      if (i >= steps) return whole;
      const count = Math.min(chars.length, Math.round(i * perStep));
      return chars.slice(0, count).join("");
    },
  };
}
