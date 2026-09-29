// Values that are safe to drop into a PostgREST filter EXPRESSION.
//
// ── The thing this prevents is not SQL injection ─────────────────────────────
//
// PostgREST parameterises the value before it reaches Postgres, so a quote in a
// search box has never been able to reach the SQL planner. What it CAN reach is
// the filter expression itself, which is a comma-separated language parsed
// before any of that happens:
//
//   .or(`name.ilike.%${search}%,phone.ilike.%${search}%`)
//
// A comma in `search` does not widen the pattern — it ENDS the first disjunct
// and starts a third one of the attacker's choosing. Searching for
//
//   a,tenant_id.not.is.null
//
// adds a disjunct that is true for every row, and because the tree is an OR,
// the whole filter becomes "everything". Parentheses nest it, and the left-hand
// side of an injected disjunct can name any column in the table, which turns a
// contact search into a way to ask questions about columns the screen never
// shows.
//
// RLS still stands behind this: on a tenant-claimed connection Postgres refuses
// the other tenant's rows whatever the filter tree says. So this is not a
// cross-tenant hole today, and with one tenant it is not a data-exposure hole
// at all. It is an injection primitive sitting one schema change away from
// being one, and it is also a plain bug — searching for "Smith, Jones" today
// does not search for "Smith, Jones".
//
// ── Quoting rather than stripping ────────────────────────────────────────────
//
// Deleting the reserved characters would also work and would be shorter. It
// would also silently change what the user asked for: a search for "Smith,
// Jones" would become a search for "Smith Jones" and quietly return the wrong
// rows, which is the kind of fix that gets rediscovered a year later as a bug.
//
// PostgREST's own answer is to wrap the value in double quotes, and inside
// those quotes a literal double quote or backslash is backslash-escaped. That
// is lossless: every character the user typed still reaches ILIKE.
//
// `%` and `_` are deliberately NOT escaped. They are ILIKE wildcards rather
// than PostgREST syntax, so they cannot alter the filter tree, and a search box
// that treats `%` as "anything" is the behaviour this app has always had.

/**
 * Quote a user-supplied value for use inside a PostgREST filter expression
 * (`.or(...)`, `.and(...)`, and the string form of `.filter(...)`).
 *
 * Returns the value wrapped in double quotes with `\` and `"` escaped, so
 * commas, parentheses and dots inside it are data rather than syntax.
 */
export function pgFilterValue(v: string): string {
  return `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * The same, for an ILIKE "contains" search: wraps the value in `%` wildcards
 * and then quotes the whole pattern.
 *
 * The wildcards go INSIDE the quotes because they are part of the pattern
 * ILIKE receives, not part of PostgREST's syntax.
 */
export function pgILikeContains(v: string): string {
  return pgFilterValue(`%${v}%`);
}
