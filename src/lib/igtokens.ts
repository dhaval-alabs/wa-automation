// Keeping connected Instagram accounts alive.
//
// An Instagram long-lived token lasts 60 days, and nothing about its death is
// visible from the portal: the channel row still says active, outbound starts
// failing with an OAuth error in a log nobody reads, and inbound simply stops
// arriving. Before self-serve connect that was survivable — an admin had pasted
// the token by hand and could paste a new one. Now that an account is connected
// by clicking a button, nobody will know a token expired until someone notices
// the DMs went quiet weeks ago.
//
// Meta's own answer is /refresh_access_token: call it periodically and the token
// never expires. Meta refuses a token younger than 24 hours, so a freshly
// connected account is skipped on its first day — harmless, the sweep runs every
// minute and has 59 days of slack.
import { listChannels, updateChannelToken } from "./channels";
import { getSetting, setSetting } from "./store";
import { refreshIgToken, igTokenRefreshedKey } from "./iglogin";

// Refresh at most once a day per channel. The cron fires every minute, so the
// gate — not the schedule — is what stops this hammering Meta.
const REFRESH_EVERY_MS = 24 * 60 * 60_000;

export interface IgRefreshResult { checked: number; refreshed: number; failed: number }

export async function drainIgTokenRefresh(now = Date.now()): Promise<IgRefreshResult> {
  const out: IgRefreshResult = { checked: 0, refreshed: 0, failed: 0 };
  let channels;
  try { channels = await listChannels(); }
  catch (e) { console.error("[ig-tokens] could not list channels:", e); return out; }

  for (const ch of channels) {
    if (ch.kind !== "instagram" || !ch.active || !ch.token) continue;
    const last = await getSetting<string | null>(igTokenRefreshedKey(ch.id), null).catch(() => null);
    const lastMs = last ? Date.parse(last) : NaN;
    // An unparseable or absent stamp means "never refreshed" — do it now rather
    // than skipping forever on a bad value.
    if (Number.isFinite(lastMs) && now - lastMs < REFRESH_EVERY_MS) continue;
    out.checked++;

    const r = await refreshIgToken(ch.token);
    if (!r.ok || !r.token) {
      // Not fatal and not silent: a token inside its first 24h is refused by
      // design, so this is expected noise on a new channel and a real warning
      // on an old one.
      out.failed++;
      console.warn(JSON.stringify({ tag: "ig_token_refresh_failed", channelId: ch.id, name: ch.name, error: r.error }));
      continue;
    }
    try {
      await updateChannelToken(ch.id, r.token);
      await setSetting(igTokenRefreshedKey(ch.id), new Date(now).toISOString());
      out.refreshed++;
      console.log(JSON.stringify({ tag: "ig_token_refreshed", channelId: ch.id, expiresIn: r.expiresIn ?? null }));
    } catch (e) {
      // The stamp is written only after the token is stored, so a failure here
      // means the next sweep retries rather than believing it succeeded.
      out.failed++;
      console.error("[ig-tokens] could not store refreshed token", { channelId: ch.id, error: e });
    }
  }
  return out;
}
