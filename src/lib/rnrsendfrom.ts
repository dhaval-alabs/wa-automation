// Which number the RNR panel's "Send from" picker shows.
//
// An explicit pick wins; otherwise the number the drip already goes out from,
// so a rebuild cannot silently move it to a different WABA — where the
// templates are not approved and every step would fail at send time. Only
// with no drip at all does it fall back to the default WhatsApp number.
//
// Pure and recomputed every render: the channel list and the sequences load
// independently, and a choice latched from whichever arrived first showed
// the default number on refresh while the drip ran on another.
export function rnrSendFrom(o: {
  picked: string;
  liveChannelId: string | null | undefined;
  channels: { id: string; kind?: string | null; active: boolean; isDefault?: boolean }[];
}): string {
  if (o.picked) return o.picked;
  if (o.liveChannelId) return o.liveChannelId;
  const wa = o.channels.filter(c => (c.kind ?? "whatsapp") === "whatsapp" && c.active);
  return wa.find(c => c.isDefault)?.id ?? wa[0]?.id ?? "";
}
