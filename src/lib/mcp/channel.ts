// Which WhatsApp number a tool sends from — and never the platform's.
//
// ── The hole this closes ───────────────────────────────────────────────────
//
// credsFor() answers `undefined` for two completely different questions:
// "no channel was asked for" and "that channel id does not resolve". Under
// RLS, another tenant's channel id is exactly the second one. The senders
// then read `undefined` as "use META_WA_ACCESS_TOKEN" — the environment
// credentials, which health.ts calls "the company's own primary line".
//
// So a tenant holding the templates scope could enumerate, create on, and
// DELETE templates from the PLATFORM OPERATOR's WhatsApp Business Account,
// and be told it succeeded. Leaving channel_id out did the same, and that is
// the default path for an agent that does not know a channel id.
//
// ── The rule ───────────────────────────────────────────────────────────────
//
// A tool may only ever send from a number this tenant owns. A named channel
// that does not resolve is an error. No named channel means the tenant's own
// default. Neither case may produce undefined creds, because undefined is
// the thing that reaches for the environment.
import { getChannel, explicitDefaultChannel } from "../channels";
import type { ChannelCreds } from "../channels";

export interface ResolvedChannel {
  creds?: ChannelCreds;
  /** The number's name, for messages a person will read. */
  name?: string;
  /** Set when nothing usable was found. Callers MUST check this first. */
  error?: string;
}

export async function resolveToolChannel(channelId: string | null | undefined): Promise<ResolvedChannel> {
  const asked = (channelId ?? "").trim();

  if (asked) {
    const c = await getChannel(asked).catch(() => null);
    // Not a downgrade. An id that does not resolve here is either a typo or
    // a number belonging to somebody else, and both deserve the same answer.
    if (!c) return { error: `No such number on this account: ${asked}. Use channels_list to see the numbers you can send from.` };
    return { creds: c, name: c.name };
  }

  const def = await explicitDefaultChannel().catch(() => undefined);
  if (!def) {
    return { error: "This account has no WhatsApp number set as its default, so there is nothing to send from. Connect one, or pass channel_id." };
  }
  return { creds: def, name: def.name };
}
