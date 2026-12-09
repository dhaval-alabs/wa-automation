// Finding one chat among all of them, not just the page Live Chat loaded.
//
// The inbox loads the 150 most recently active chats; on 9 Dec 2026 that page
// reached back only 7 hours. Searching (and "Open chat" from Contacts) used to
// look inside that page in the browser, so an older chat could not be found.
// This builds the database filter instead. Pure, so it is tested directly
// (livechat-find-any-chat.test.ts) and safe to import in the browser.
import { pgILikeContains } from "./pgfilter";

const MAX_SEARCH = 80;

/** The last 10 digits: the same number typed with or without +91, spaces or dashes. */
function tail10(v: string): string {
  return v.replace(/\D/g, "").slice(-10);
}

/**
 * A PostgREST `.or(...)` filter for the inbox search box, or null for no search.
 *
 * A number (digits and separators only, at least 4 digits) is matched by its
 * last 10 digits against the chat's number and the number a web/Instagram chat
 * captured. Anything else is matched against the name and both numbers as typed.
 * Values are quoted (pgfilter.ts), so a comma is text, not a new condition.
 */
export function conversationSearchOr(raw: string): string | null {
  const text = raw.trim().slice(0, MAX_SEARCH);
  if (!text) return null;
  const digits = tail10(text);
  if (digits.length >= 4 && /^[\d\s+()\-.]+$/.test(text)) {
    const pat = pgILikeContains(digits);
    return `phone.ilike.${pat},lead_phone.ilike.${pat}`;
  }
  const pat = pgILikeContains(text);
  return `name.ilike.${pat},phone.ilike.${pat},lead_phone.ilike.${pat}`;
}

/** Whether two numbers are the same person (last 10 digits). Empty never matches. */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = tail10(a ?? "");
  return x.length > 0 && x === tail10(b ?? "");
}
