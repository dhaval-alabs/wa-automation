// When an API key should be replaced or removed (the API keys screen and the
// OTP card). Pure, so the screens and the tests read the same rules.
//
// A key never expires on its own: switching one off by date would break a
// business's website without warning, and a broken OTP login is worse than an
// old key. So age is a reminder, not a cut-off:
//   · older than KEY_REPLACE_DAYS → make a new key, switch to it, revoke this one;
//   · not used for KEY_IDLE_DAYS (or never, once that old) → probably nothing
//     needs it; an unused key is risk with no benefit.
// "Last used" is written at most every five minutes (apikeys.ts touchKey), far
// finer than these thresholds.

export const KEY_REPLACE_DAYS = 90;
export const KEY_IDLE_DAYS = 60;
const DAY = 86_400_000;

export interface KeyAgeInput { createdAt: string; lastUsedAt: string | null; revokedAt: string | null }
export interface KeyWarning { kind: "replace" | "idle"; text: string }

export function keyAgeDays(k: KeyAgeInput, now = Date.now()): number | null {
  const t = Date.parse(k.createdAt);
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / DAY)) : null;
}

export function keyWarnings(k: KeyAgeInput, now = Date.now()): KeyWarning[] {
  if (k.revokedAt) return [];
  const out: KeyWarning[] = [];
  const age = keyAgeDays(k, now);
  if (age !== null && age >= KEY_REPLACE_DAYS) {
    out.push({ kind: "replace", text: `${age} days old. Make a new key, switch your system to it, then revoke this one.` });
  }
  const used = k.lastUsedAt ? Date.parse(k.lastUsedAt) : NaN;
  const idleSince = Number.isFinite(used) ? used : Date.parse(k.createdAt);
  if (Number.isFinite(idleSince) && now - idleSince >= KEY_IDLE_DAYS * DAY) {
    out.push({ kind: "idle", text: Number.isFinite(used)
      ? `Not used for ${Math.floor((now - used) / DAY)} days. If nothing needs it, revoke it.`
      : `Never used in ${age ?? KEY_IDLE_DAYS} days. If nothing needs it, revoke it.` });
  }
  return out;
}
