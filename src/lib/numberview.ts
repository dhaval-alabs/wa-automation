// Which WhatsApp number a READ-ONLY view describes when the caller named none.
//
// With no number named, getCreds() falls back to the deployment's own number —
// the company's — and refuses it to every other business (platformcreds.ts).
// That is right for SENDING, but it left every other business's limits panel,
// template list and daily cap describing nothing (MindBird.in, 10 Dec):
// "WhatsApp's limit for this number: couldn't check".
//
// So a view resolves to the business's OWN number: its primary, else its first
// active WhatsApp number. Only its own — listChannels()/credsFor() are scoped
// to the calling business, so another business's number id resolves to nothing.
//
// Not for replies or sends: credsFor() stays pure there (a null channel on an
// old chat means "the number the customer wrote to", see channels.ts).
import { listChannels, credsFor, type ChannelCreds } from "./channels";
import { platformCredsAllowed } from "./platformcreds";

export async function viewNumber(channelId?: string | null): Promise<ChannelCreds | undefined> {
  if (channelId) return credsFor(channelId);
  // The company keeps the deployment's own number, exactly as before.
  if (platformCredsAllowed()) return undefined;
  const own = (await listChannels()).filter(c => (c.kind ?? "whatsapp") === "whatsapp" && c.active && c.token && c.phoneId);
  return own.find(c => c.isDefault) ?? own[0];
}

/** Said to a business whose view has no number behind it. */
export const NO_NUMBER = "No WhatsApp number is connected yet. Connect one under Numbers, then check again.";
