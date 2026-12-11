// What happens when a lead taps a "Personal chat" button: read, decide (the
// rules are in personalchat.ts), and hand back the WhatsApp link to open.
//
// The tap arrives on the public /r/<code> route with no session. The code is
// the only thing that says whose lead this is and which business it belongs
// to, so the work runs inside that business's own context (as /s/<slug> does),
// never as whoever happens to be the default.
//
// A lead is waiting on a blank screen while this runs, so LeadSquared gets a
// few seconds at most. If it has not answered, the lead still gets a chat and
// nobody's owner is changed (choosePersonalLine never changes an owner on a
// guess). The owner change itself runs after the redirect (followUp), so the
// lead is never kept waiting on a write.
import { linkRecipient } from "./links";
import { withTenantIfEnabled } from "./tenantcontext";
import { getSetting, setSetting, getContactByPhoneLoose, getConversationByPhone, setContactAttributes } from "./store";
import { lookupLeadOwner, lsqUsers, lsqPaused, setLeadOwner } from "./leadsquared";
import { choosePersonalLine, chatLink, prefillOf, type PersonalLine } from "./personalchat";
import { loadPersonalLines, TURN_SETTING } from "./personallines";
/** The member we gave this lead, so a second tap finds the same person. */
const STICKY_ATTR = "personal_chat_email";
/** The LeadSquared owner last acted on — the same key handover.ts keeps. */
const OWNER_ATTR = "lsq_owner_email";

const LSQ_WAIT_MS = 3000;

function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback), ms); });
  return Promise.race([p.catch(() => fallback), late]).finally(() => clearTimeout(timer));
}

// A person tapping twice, or WhatsApp's link preview fetching the URL, must not
// take a second turn or ask LeadSquared again. Per instance; the sticky
// attribute covers the rest.
const memo = new Map<string, { url: string; at: number }>();
const MEMO_MS = 10 * 60_000;
export function resetPersonalChatMemo(): void { memo.clear(); }

export interface TapResult {
  url: string | null;                       // null → the caller falls back to the site
  followUp: (() => Promise<void>) | null;   // run after the redirect
}

export async function personalChatTap(code: string, target: string, opts: { waitMs?: number } = {}): Promise<TapResult> {
  const none: TapResult = { url: null, followUp: null };
  const seen = memo.get(code);
  if (seen && Date.now() - seen.at < MEMO_MS) return { url: seen.url, followUp: null };

  const who = await linkRecipient(code).catch(() => null);
  if (!who?.tenantId || !who.phone) return none;
  const tenantId = who.tenantId;
  const wait = opts.waitMs ?? LSQ_WAIT_MS;

  return withTenantIfEnabled(tenantId, async () => {
    const lines = await loadPersonalLines().catch(() => [] as PersonalLine[]);
    if (!lines.length) return none;

    const [contact, conv, lead, users, turnRaw] = await Promise.all([
      getContactByPhoneLoose(who.phone).catch(() => null),
      getConversationByPhone(who.phone).catch(() => null),
      within(lookupLeadOwner(who.phone), wait, { reached: false, leadId: null, ownerEmail: null }),
      within(lsqUsers(), wait, null),
      getSetting<number>(TURN_SETTING, 0).catch(() => 0),
    ]);
    const turn = Number(turnRaw) || 0;
    const attrs = contact?.attributes ?? {};
    const pick = choosePersonalLine({
      lines,
      chatChannelId: conv?.channelId ?? null,
      owner: { reached: lead.reached, email: lead.ownerEmail },
      storedEmail: attrs[STICKY_ATTR] || attrs[OWNER_ATTR] || null,
      activeEmails: users ? new Set(users.filter(u => u.active).map(u => u.email)) : null,
      turn,
      phone: who.phone,
    });
    if (!pick) return none;
    const url = chatLink(pick.line.number, prefillOf(target), contact?.name || conv?.name || null);
    if (!url) return none;

    const canonical = contact?.phone ?? who.phone;
    if (pick.why === "assigned") {
      await setSetting(TURN_SETTING, turn + 1).catch(() => undefined);
      await setContactAttributes(canonical, { [STICKY_ATTR]: pick.line.email }).catch(() => undefined);
    }
    console.log(JSON.stringify({ tag: "personal_chat_tap", why: pick.why, line: pick.line.channelId, phone: `…${who.phone.slice(-4)}` }));
    memo.set(code, { url, at: Date.now() });

    const leadId = lead.leadId;
    const userId = users?.find(u => u.active && u.email === pick.line.email.toLowerCase())?.id ?? null;
    const followUp = pick.setOwner && leadId && userId
      ? () => withTenantIfEnabled(tenantId, async () => {
          // An automatic write, so the operator's pause holds it like every other.
          if (await lsqPaused()) return;
          const ok = await setLeadOwner(leadId, userId);
          if (ok) await setContactAttributes(canonical, { [OWNER_ATTR]: pick.line.email }).catch(() => undefined);
          console.log(JSON.stringify({ tag: "personal_chat_owner", ok, why: pick.why, phone: `…${who.phone.slice(-4)}` }));
        })
      : null;
    return { url, followUp };
  });
}
