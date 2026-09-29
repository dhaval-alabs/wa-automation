// Escaping a value that is about to become an HTML ATTRIBUTE.
//
// ── Why the widget's own esc() is not enough ────────────────────────────────
//
// loader.js already had an escape, and it is a good one for the job it was
// written for:
//
//   function esc(s){ var d=document.createElement('div'); d.textContent=s; return d.innerHTML; }
//
// Round-tripping through textContent is the standard trick, and for TEXT it is
// exactly right. But the HTML serialisation of a text node escapes `&`, `<`,
// `>` and U+00A0 — and nothing else. A double quote is not special in text
// position, so it comes back untouched.
//
// Seven places in the loader then dropped that "escaped" value inside a quoted
// attribute:
//
//   '<img alt="" src="' + esc(mediaUrl) + '">'
//
// A value containing a double quote closes `src` early and everything after it
// is parsed as further attributes — `onerror=`, `onmouseover=`, whichever the
// payload chose. The escape ran, the review saw an escape, and the attribute
// was still injectable. That is the worst shape a defect can have.
//
// ── Where the untrusted values come from ────────────────────────────────────
//
//   • message bodies — fmt() linkifies URLs matched with /https?:\/\/[^\s<]+/,
//     a character class that excludes `<` and therefore admits `"`. A visitor
//     or an agent can put one in a message.
//   • media URLs returned by /poll.
//   • the channel's widget icon URL, which sanitizeWidgetConfig accepted as
//     /^https:\/\/\S+$/ — no whitespace, quotes fine.
//
// And this renders on the CUSTOMER'S OWN WEBSITE, not in our portal, so the
// origin it executes on is theirs.
//
// ── One definition, two runtimes ────────────────────────────────────────────
//
// The loader is a JavaScript string assembled on the server, so it cannot
// import this module — the browser gets text, not a bundle. Keeping a second
// copy of the escape inside that string is how the two drift apart, so the
// source is defined here ONCE, embedded verbatim, and a test evaluates the
// embedded source and checks it agrees with the function below on every input
// it is given. Neither can change without the other.

/** Escape a value for use inside a double-quoted HTML attribute. */
export function escAttr(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * The same function, as source, for embedding in the generated loader.
 *
 * `&` FIRST, or the ampersands introduced by the later replacements get
 * double-escaped and `"` renders as `&amp;quot;`.
 */
export const ESC_ATTR_JS =
  "function escAttr(s){ return String(s==null?'':s)" +
  ".replace(/&/g,'&amp;').replace(/\"/g,'&quot;').replace(/'/g,'&#39;')" +
  ".replace(/</g,'&lt;').replace(/>/g,'&gt;'); }";

/**
 * Is this a URL we are willing to put in an href/src at all?
 *
 * Escaping stops the attribute being escaped OUT of. It does nothing about a
 * `javascript:` scheme, which needs no quote to be dangerous — so schemes are
 * allowlisted separately rather than being assumed safe because the value was
 * escaped.
 */
export function safeUrl(u: unknown): string {
  // An ALLOWLIST anchored at ^, which is what makes this immune to the
  // leading-junk bypasses that defeat denylists. "\njavascript:…" does not
  // need its newline stripped first: it simply fails to match, and so does
  // every other prefix somebody puts in front of a scheme.
  //
  // An earlier draft stripped control characters before testing, on the
  // reflex that browsers ignore them before a scheme. Mutation testing showed
  // why that was wrong here — it could only ever make the check MORE
  // permissive (accepting "\u0001https://…"), never less, so it added a line
  // of security-shaped code that bought nothing. Identical to SAFE_URL_JS.
  const s = String(u ?? "").trim();
  return /^https?:\/\//i.test(s) ? s : "";
}

export const SAFE_URL_JS =
  "function safeUrl(u){ var s=String(u==null?'':u).trim(); " +
  "return /^https?:\\/\\//i.test(s) ? s : ''; }";
