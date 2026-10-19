// What the contextual help bubble says, and what it refuses to say.
//
// The timer is the easy half. The risky half is CHOOSING the text: the
// obvious implementation shows whatever is on the element, and in this
// portal that includes phone numbers, message bodies, an API key somebody
// just minted and the contents of a token field. So this is a allow-list
// shaped function — it explains controls it can describe safely and
// returns null for everything else.
//
// Returning null is the common case and that is fine. A bubble on every
// pixel is noise; a bubble on the dozen controls that genuinely need one is
// help.

/** Hover, or keyboard focus, for this long before anything appears. */
export const HELP_DELAY_MS = 4000;

/** The smallest element-ish shape this needs. Keeps it testable without a DOM. */
export interface HelpTarget {
  getAttribute(name: string): string | null;
  textContent?: string | null;
  tagName?: string;
  type?: string;
}

/** Anything that might hold a secret, however it is labelled. */
const SECRET = /\b(password|passcode|token|secret|api[\s_-]?key|access[\s_-]?key|private[\s_-]?key|otp|pin|cvv)\b/i;

/** Verbs we can describe honestly without knowing the feature. */
const VERBS: [RegExp, (label: string) => string][] = [
  [/^delete\b|\bdelete$/i, l => `Removes this permanently. ${l} cannot be undone from here.`],
  [/^remove\b/i, l => `${l}. The item stays in your account unless it says otherwise.`],
  [/^(add|new|create)\b/i, l => `Opens a form to ${l.toLowerCase()}. Nothing is saved until you confirm.`],
  [/^(edit|rename)\b/i, l => `${l}. Changes apply when you save.`],
  [/^(export|download)\b/i, l => `${l} as a file you can open in a spreadsheet.`],
  [/^(search|filter)\b/i, () => "Narrows what is listed below. It does not change any data."],
  [/^(refresh|reload|re-?check)\b/i, l => `${l}. Reads the latest values; nothing is sent.`],
  [/^(save|apply|update)\b/i, l => `${l}. Takes effect immediately.`],
  [/^(send|broadcast)\b/i, l => `${l}. This reaches real people — check the audience first.`],
  [/^(close|cancel|back)\b/i, () => "Closes this without saving."],
];

/** Strip anything that could become markup downstream, and collapse space. */
const clean = (s: string): string =>
  s.replace(/[<>&"'`]/g, "").replace(/\s+/g, " ").trim();

/**
 * The help text for one control, or null for "say nothing".
 *
 * Order matters: the refusals come first, so a control that is both
 * labelled and secret is refused rather than described.
 */
export function helpFor(el: HelpTarget): string | null {
  const tag = (el.tagName ?? "").toUpperCase();

  // 1. Never read a value back. An input's content is the user's data —
  //    a phone number, a message, a key they just pasted.
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    const type = (el.type ?? el.getAttribute("type") ?? "").toLowerCase();
    if (type === "password") return null;
    const label = el.getAttribute("aria-label") ?? el.getAttribute("placeholder") ?? "";
    if (!label.trim() || SECRET.test(label)) return null;
    // A field may describe its PURPOSE, never its contents.
    const written = el.getAttribute("data-help");
    return written && written.trim() ? clean(written) : null;
  }

  // 2. An explicit opt-out: data-help="" means "this one needs no bubble".
  const written = el.getAttribute("data-help");
  if (written !== null && !written.trim()) return null;
  if (written) return clean(written);

  // 3. Never duplicate the browser's own tooltip.
  if (el.getAttribute("title")) return null;

  const label = clean(el.getAttribute("aria-label") ?? el.textContent ?? "");
  if (!label || SECRET.test(label)) return null;
  // Whitespace, icons and single glyphs are not labels.
  if (label.length < 3 || label.length > 60) return null;

  for (const [re, make] of VERBS) {
    if (re.test(label)) return clean(make(label));
  }
  return null;
}
