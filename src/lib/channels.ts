// Multi-number / multi-WABA channels. Every sender accepts an optional
// ChannelCreds; when omitted (or when wa_channels is empty / migration 0013
// not applied) the META_WA_* env credentials are used — so single-number
// setups keep working with zero configuration.

import { randomBytes } from "crypto";
import { sealToken, openToken } from "./channeltoken";
import { db, serviceDb } from "./supabase";
import { currentTenantId, callerTenantId } from "./tenantstore";
import { asTeam, type Team } from "./teams";
import { asTenantId, COMPANY_TENANT_ID } from "./tenant";

export interface ChannelCreds {
  token: string;
  phoneId: string;
  wabaId: string;
  appId?: string | null;
}

export type ChannelKind = "whatsapp" | "instagram" | "messenger" | "webchat";

// Web-chat widget look & feel (kind="webchat"), injected into the embed loader.
export interface WebchatConfig {
  color?: string;                 // brand hex, e.g. "#0f7a4d" — bubble + header + visitor msgs
  title?: string;                 // header text, e.g. "Chat with us"
  welcome?: string;               // greeting shown when the panel first opens
  position?: "right" | "left";    // launcher corner (default right)
  iconUrl?: string;               // custom launcher icon (uploaded logo); default = chat bubble
  subtitle?: string;              // header sub-line under the title, e.g. "Typically replies instantly"
  logoFit?: "cover" | "contain"; // "cover" = crop to circle (default); "contain" = show the whole logo, any shape
  badgeColor?: string;            // launcher circle colour behind a contain-fit logo (default white)
  logoScale?: number;             // % of the launcher the logo fills (30-200; >100 zoom-crops logos with built-in padding)
  offsetSide?: number;            // px gap from the left/right edge (default 20) — dodge the site's own floating buttons
  offsetBottom?: number;          // px gap from the bottom edge (default 20) — e.g. 100 clears a scroll-to-top button
}

export interface Channel extends ChannelCreds {
  id: string;
  kind: ChannelKind;
  name: string;
  igUserId: string | null;    // IG professional account id (Messaging API), null for WA
  pageId: string | null;      // connected Facebook Page id (IG / Messenger)
  agentId: string | null;     // default AI persona for conversations on this number
  kbTag: string | null;       // default KB topic for AI answers on this number (null = global KB)
  crmSource: string | null;   // CRM lead Source for NEW leads that arrive on this number (null = "WhatsApp"); e.g. "ppc-whatsapp" so per-number campaigns are attributable
  // "manual" = counselor line: no AI/flow/welcome/sequence/follow-up, and a
  // customer writing to it moves their chat to it (store.autoHandoverToCounselorLine).
  // "broadcast" = campaign number: just as quiet, but SHARED, so a reply to a
  // campaign never pulls a lead away from the counsellor working it.
  mode: ChannelMode;
  coex: boolean;              // coexistence: number is ALSO active on the WhatsApp Business phone app
  team: Team | null;          // which team works this number (0073); null = unassigned, visible to everyone
  active: boolean;
  isDefault: boolean;
  // Which business owns this number (0083). Every inbound webhook resolves a
  // channel before it does anything else, so this is where tenant identity
  // enters the system for traffic that never signs in.
  tenantId: string;
  createdAt: string;
  // Web-chat widget (kind="webchat"): public embed key + CORS origin allowlist.
  siteKey: string | null;
  allowedOrigins: string[];
  widgetConfig: WebchatConfig;   // look & feel (color, title, welcome, position)
}

export type ChannelMode = "full" | "manual" | "broadcast";

export function channelModeOf(v: unknown): ChannelMode {
  return v === "manual" || v === "broadcast" ? v : "full";
}

/**
 * Nothing automatic answers on this number: a counsellor line, a broadcast-only
 * line, or a number that is switched off. A switched-off number's messages are
 * still saved (nobody's message is lost, and the team sees it in Live Chat),
 * but no AI, flow, welcome or reminder answers there. The webhook never checked
 * `active`, so "OFF" in Settings used to change nothing for incoming messages.
 */
export function noAutomation(c: { mode?: string | null; active?: boolean | null } | null | undefined): boolean {
  return c?.mode === "manual" || c?.mode === "broadcast" || c?.active === false;
}

function mapChannel(r: Record<string, unknown>): Channel {
  return {
    id: r.id as string,
    kind: ((r.kind as ChannelKind) ?? "whatsapp"),
    name: r.name as string,
    // Sealed at rest when CHANNEL_TOKEN_KEY is set (channeltoken.ts, audit WABA-012).
    token: openToken(r.access_token as string),
    phoneId: (r.phone_number_id as string) ?? "",
    wabaId: (r.waba_id as string) ?? "",
    igUserId: (r.ig_user_id as string | null) ?? null,
    pageId: (r.page_id as string | null) ?? null,
    appId: (r.app_id as string | null) ?? null,
    agentId: (r.agent_id as string | null) ?? null,
    kbTag: (r.kb_tag as string | null) ?? null,
    crmSource: (r.crm_source as string | null) ?? null,
    team: asTeam(r.team),
    mode: channelModeOf(r.mode),
    coex: (r.coex as boolean) ?? false,
    active: (r.active as boolean) ?? true,
    isDefault: (r.is_default as boolean) ?? false,
    tenantId: asTenantId(r.tenant_id),
    createdAt: r.created_at as string,
    siteKey: (r.site_key as string | null) ?? null,
    allowedOrigins: (r.allowed_origins as string[] | null) ?? [],
    widgetConfig: (r.widget_config as WebchatConfig | null) ?? {},
  };
}

// ── Whose numbers ────────────────────────────────────────────────────────────
//
// The business a channel lookup answers for: the context's tenant when one is
// open (isolation on, or the company's own context), else the business the
// request was recorded for (routescope.ts scoped(), withTenantIfEnabled — set
// whether or not isolation is switched on). Null only for work with nobody
// asking: the cron's single pass, the company's webhooks, the owner console.
//
// With isolation OFF db() is the service client for everybody, so a channel id
// taken from a request body — templates/media, channels/profile, ig-media — used
// to resolve ANY business's number. getChannel() returning the company's row to
// business B handed B the company's Meta token for that call. Filtering here
// rather than at each route is what makes a forgotten route check harmless.
export function channelBusiness(): string | null {
  return currentTenantId() ?? callerTenantId();
}

/** `q.eq("tenant_id", <asking business>)` when one is recorded; `q` unchanged otherwise. */
function ownedBy<Q>(q: Q): Q {
  const t = channelBusiness();
  return t ? (q as unknown as { eq: (column: string, value: string) => Q }).eq("tenant_id", t) : q;
}

/**
 * The asking business's channels.
 *
 * Filtered by the asking business (channelBusiness). Unfiltered, the company
 * runs on the unconfined client, so the cron's company pass refreshed and
 * resumed bots on every business's numbers and company screens listed them —
 * and with isolation off a second business's screens listed the company's.
 *
 * `allBusinesses` is for the health sweep alone, which checks every number on
 * the platform on purpose ("is this number covered by a channel row" is a fact
 * about the database — health.ts). Inside a real tenant's context the confined
 * client still limits it to that tenant.
 */
export async function listChannels(opts: { allBusinesses?: boolean } = {}): Promise<Channel[]> {
  try {
    const q = db().from("wa_channels").select("*");
    const { data, error } = await (opts.allBusinesses ? q : ownedBy(q)).order("created_at", { ascending: true });
    if (error) throw error;
    return (data ?? []).map(mapChannel);
  } catch { return []; }     // table missing → env single-number mode
}

// WhatsApp channel rows, THROWING on query failure — unlike listChannels'
// catch→[]. Callers making consequential decisions ("does this phone id
// already exist → update in place, don't duplicate") must fail closed rather
// than trust an empty answer produced by a transient outage.
export async function listWhatsappChannelsStrict(): Promise<Channel[]> {
  const { data, error } = await ownedBy(db().from("wa_channels").select("*"));
  if (error) throw error;
  return (data ?? []).map(mapChannel).filter(c => c.kind === "whatsapp");
}

/**
 * One channel by id — the asking business's only. Another business's id reads
 * as "no such channel", the same answer as an id that does not exist, so a
 * request cannot learn which ids belong to somebody else either.
 */
export async function getChannel(id: string): Promise<Channel | null> {
  try {
    const { data } = await ownedBy(db().from("wa_channels").select("*").eq("id", id)).maybeSingle();
    return data ? mapChannel(data as Record<string, unknown>) : null;
  } catch { return null; }
}

/**
 * Is this Facebook Page / Instagram account / WhatsApp number already connected
 * somewhere, and may the asking business connect it?
 *
 * Looked up across EVERY business on the service client, on purpose: the
 * connect flows used to look for "the existing row" through db(), which with
 * isolation off sees every business — so business B connecting a Page the
 * company already had UPDATED the company's row in place, rewriting its token
 * and moving the company's Messenger inbox onto B's login. Now the existing row
 * is reused only when it is the asking business's own; anyone else's is a
 * refusal. Fails closed: if the lookup itself fails nothing is saved.
 */
export type ConnectClaim =
  | { ok: true; prior: Channel | null }
  | { ok: false; status: number; error: string };

export const CONNECTED_ELSEWHERE: Record<"messenger" | "instagram" | "whatsapp", string> = {
  messenger: "This Facebook Page is connected to another workspace. Disconnect it there first.",
  instagram: "This Instagram account is connected to another workspace. Disconnect it there first.",
  whatsapp: "This WhatsApp number is connected to another workspace. Disconnect it there first.",
};

export async function claimForConnect(kind: "messenger" | "instagram" | "whatsapp", ids: (string | null | undefined)[]): Promise<ConnectClaim> {
  const wanted = [...new Set(ids.map(v => (v ?? "").trim()).filter(Boolean))];
  if (!wanted.length) return { ok: true, prior: null };
  const column = kind === "messenger" ? "page_id" : kind === "instagram" ? "ig_user_id" : "phone_number_id";
  let rows: Channel[];
  try {
    let q = serviceDb().from("wa_channels").select("*").in(column, wanted);
    // An Instagram channel can carry its linked Page id too, so a Page is only
    // "taken" by a Messenger row.
    if (kind === "messenger") q = q.eq("kind", "messenger");
    const { data, error } = await q;
    if (error) throw error;
    rows = ((data ?? []) as Record<string, unknown>[]).map(mapChannel);
  } catch {
    return { ok: false, status: 503, error: "Could not check whether this is already connected (database hiccup) — nothing was saved. Try again." };
  }
  const me = channelBusiness() ?? COMPANY_TENANT_ID;
  if (rows.some(r => r.tenantId !== me)) return { ok: false, status: 409, error: CONNECTED_ELSEWHERE[kind] };
  // The first id is the canonical one (Instagram: the webhook id before the
  // app-scoped alias), so a row saved under it is the one to keep.
  const idOf = (c: Channel) => kind === "messenger" ? c.pageId : kind === "instagram" ? c.igUserId : c.phoneId;
  return { ok: true, prior: rows.find(r => idOf(r) === wanted[0]) ?? rows[0] ?? null };
}

// ── Writing a channel row ────────────────────────────────────────────────────

/** Which business a save is for: the asking one, else the row's own (by id), else the company. */
async function savingBusiness(id?: string): Promise<string> {
  const t = channelBusiness();
  if (t) return t;
  if (id) {
    const { data } = await db().from("wa_channels").select("tenant_id").eq("id", id).maybeSingle();
    if (data) return asTenantId((data as Record<string, unknown>).tenant_id);
  }
  return COMPANY_TENANT_ID;
}

/**
 * "Only one default at a time" — within ONE business. The bare
 * `.eq("is_default", true)` cleared every business's default number, so one
 * workspace marking its number default silently moved every other workspace's
 * unpinned broadcasts onto their env/first-number fallback.
 */
async function clearOtherDefaults(id?: string): Promise<void> {
  const tenantId = await savingBusiness(id);
  await db().from("wa_channels").update({ is_default: false }).eq("is_default", true).eq("tenant_id", tenantId);
}

/**
 * Update the asking business's row by id, or insert one attributed to it.
 *
 * The update is filtered by business so a client-supplied id of another
 * business's channel matches nothing (and .single() errors) instead of
 * overwriting it. The insert names its business: with isolation off the
 * column default is the company, so a second business's new number was
 * otherwise filed as the company's.
 */
function writeChannel(id: string | undefined, row: Record<string, unknown>) {
  if (id) return ownedBy(db().from("wa_channels").update(row).eq("id", id)).select().single();
  const t = channelBusiness();
  return db().from("wa_channels").insert(t ? { ...row, tenant_id: t } : row).select().single();
}

// Inbound routing: Meta puts the receiving number's phone_number_id in every webhook.
export async function getChannelByPhoneNumberId(phoneNumberId: string): Promise<Channel | null> {
  if (!phoneNumberId) return null;
  try {
    const { data } = await db().from("wa_channels").select("*").eq("phone_number_id", phoneNumberId).maybeSingle();
    return data ? mapChannel(data as Record<string, unknown>) : null;
  } catch { return null; }
}

/**
 * The WhatsApp number to send an automatic message from, given a channel id
 * that may be null. Null means the message was saved with no number: it came in
 * on the main number from the environment. If that number has an entry in
 * Settings → Numbers, return the entry, so its settings (switched off,
 * broadcast-only) apply to it too. Without this, "OFF" held for new messages but
 * a reminder for one saved earlier still went out from the switched-off number.
 */
export async function whatsappChannelOrMain(id: string | null | undefined): Promise<Channel | undefined> {
  if (id) return (await getChannel(id)) ?? undefined;
  const mainId = process.env.META_WA_PHONE_NUMBER_ID ?? "";
  return mainId ? (await getChannelByPhoneNumberId(mainId)) ?? undefined : undefined;
}

// Inbound IG routing: the webhook entry id is the IG professional account id.
export async function getChannelByIgId(igUserId: string): Promise<Channel | null> {
  if (!igUserId) return null;
  try {
    const { data } = await db().from("wa_channels").select("*").eq("ig_user_id", igUserId).maybeSingle();
    return data ? mapChannel(data as Record<string, unknown>) : null;
  } catch { return null; }
}

// Inbound Messenger routing: the page webhook's entry.id is the Facebook Page id.
// Filtered by kind so it never matches an Instagram channel that has the same
// linked Page (IG channels also store page_id).
export async function getChannelByPageId(pageId: string): Promise<Channel | null> {
  if (!pageId) return null;
  try {
    const { data } = await db().from("wa_channels").select("*").eq("page_id", pageId).eq("kind", "messenger").maybeSingle();
    return data ? mapChannel(data as Record<string, unknown>) : null;
  } catch { return null; }
}

// Inbound web-chat routing: the widget carries its public site key.
export async function getChannelBySiteKey(siteKey: string): Promise<Channel | null> {
  if (!siteKey) return null;
  try {
    const { data } = await db().from("wa_channels").select("*").eq("site_key", siteKey).eq("kind", "webchat").maybeSingle();
    return data ? mapChannel(data as Record<string, unknown>) : null;
  } catch { return null; }
}

// The channel used when a send doesn't specify one: the explicit default, else
// the first active channel, else null (= env credentials).
export async function getDefaultChannel(): Promise<Channel | null> {
  const all = (await listChannels()).filter(c => c.active);
  return all.find(c => c.isDefault) ?? all[0] ?? null;
}

// The WhatsApp number an UNPINNED BROADCAST should leave from: the channel an
// admin explicitly marked "default for sends". No explicit default → undefined,
// so the env credentials are used (unchanged single-number behavior). Deliberately
// does NOT fall back to "the first channel" the way getDefaultChannel does — that
// would silently reroute sends the moment a 2nd number is added.
//
// IMPORTANT: only broadcast/campaign paths use this. A conversation reply keys on
// conv.channelId, where null means "an env-era chat — reply from the env number
// the customer actually messaged", NOT "use the default number". So credsFor()
// stays pure (null → env); the default fallback lives at the broadcast call site.
export async function explicitDefaultChannel(): Promise<Channel | undefined> {
  return (await listChannels()).find(c =>
    c.isDefault && c.active && (c.kind ?? "whatsapp") === "whatsapp" && !!c.token && !!c.phoneId) ?? undefined;
}

// Resolve a channel reference (id | Channel | null/undefined) to creds-or-undefined.
// `undefined` tells the senders to use env credentials.
export async function credsFor(ref?: string | Channel | null): Promise<ChannelCreds | undefined> {
  if (!ref) return undefined;
  const c = typeof ref === "string" ? await getChannel(ref) : ref;
  return c ?? undefined;
}

// ── Per-channel AI allocation ─────────────────────────────────────────────────
// One resolution chain for every reply pipeline (WhatsApp, IG, Messenger, web
// chat): the conversation's own override wins (a flow-stamped KB tag / a pinned
// agent), then the channel's default, then global (null → whole KB / the active
// agent). Pure so the precedence is unit-testable without a database.
export function effectiveAgentId(
  conv: { agentId?: string | null } | null | undefined,
  channel?: { agentId?: string | null } | null,
): string | null {
  return conv?.agentId ?? channel?.agentId ?? null;
}

export function effectiveKbTag(
  conv: { primaryKbTag?: string | null } | null | undefined,
  channel?: { kbTag?: string | null } | null,
): string | null {
  return conv?.primaryKbTag ?? channel?.kbTag ?? null;
}

// phoneId/wabaId are hand-typed on the manual "add a number" admin form (the
// embedded-signup flow gets them straight from Meta's own callback instead) —
// verify the pairing against Graph at save time. Unlike Instagram's account id
// (which Meta silently aliases, so a wrong id only breaks INBOUND routing),
// WhatsApp has no aliasing: a wrong/inaccessible phoneId usually breaks
// outbound sends immediately too — but failing loudly HERE, with a clear
// message, beats discovering it via a cryptic Graph error on the first send.
export async function verifyWhatsappPhoneId(phoneId: string, token: string): Promise<{ ok: boolean; displayPhone?: string; error?: string }> {
  try {
    const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v22.0"}`;
    const res = await fetch(`${GRAPH}/${encodeURIComponent(phoneId)}?fields=id,display_phone_number&access_token=${encodeURIComponent(token)}`);
    const data = (await res.json().catch(() => null)) as { id?: string; display_phone_number?: string; error?: { message?: string } } | null;
    if (res.ok && data?.id) return { ok: true, displayPhone: data.display_phone_number };
    return { ok: false, error: data?.error?.message || `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * The number a lead will actually see this channel's messages arrive from.
 *
 * Not stored on wa_channels — only the phone NUMBER ID is, and that is
 * meaningless to a human. It matters because a counsellor pressing "Send
 * WhatsApp" on a lead they have been chatting to from their own line gets a
 * message sent from a DIFFERENT number: the RNR campaign's. On 13 October
 * that cost an afternoon, because the message arrived in a chat nobody was
 * looking at and everyone concluded it had not been sent.
 *
 * A number is cached for the life of the process: it changes about never, and
 * a Graph round trip on every button press is not worth it. A failure is
 * cached only for a few minutes (11 Dec 2026: kept for good, one bad moment
 * at Meta blanked a line until the next deploy). Failure is silent and
 * returns null — naming the number is a courtesy, and must never be the
 * reason a send cannot be reported.
 */
const displayNumbers = new Map<string, { n: string | null; at: number }>();
const DISPLAY_RETRY_MS = 5 * 60_000;

export async function displayNumberFor(creds: ChannelCreds | undefined): Promise<string | null> {
  const id = creds?.phoneId?.trim();
  if (!id || !creds?.token) return null;
  const hit = displayNumbers.get(id);
  if (hit && (hit.n || Date.now() - hit.at < DISPLAY_RETRY_MS)) return hit.n;
  const r = await verifyWhatsappPhoneId(id, creds.token).catch(() => null);
  const n = r?.ok ? (r.displayPhone ?? null) : null;
  displayNumbers.set(id, { n, at: Date.now() });
  return n;
}

export async function saveChannel(input: Partial<Channel> & { name: string; phoneId: string; wabaId: string; token: string }): Promise<Channel> {
  const row = {
    name: input.name.trim(),
    phone_number_id: input.phoneId.trim(),
    waba_id: input.wabaId.trim(),
    access_token: sealToken(input.token),
    app_id: input.appId?.trim() || null,
    agent_id: input.agentId || null,
    // Only written when the caller sends it (widgetConfig precedent): callers
    // that predate the kb_tag column (embedded-signup onboarding, older UIs)
    // must keep saving even before the migration is applied — an unconditional
    // write would 500 every channel save with PGRST204 until then.
    ...(input.kbTag !== undefined ? { kb_tag: input.kbTag?.trim() || null } : {}),
    ...(input.crmSource !== undefined ? { crm_source: input.crmSource?.trim() || null } : {}),
    ...(input.team !== undefined ? { team: asTeam(input.team) } : {}),
    ...(input.mode !== undefined ? { mode: channelModeOf(input.mode) } : {}),
    ...(input.coex !== undefined ? { coex: input.coex } : {}),
    active: input.active ?? true,
    is_default: input.isDefault ?? false,
  };
  // Only one default at a time — per business (clearOtherDefaults).
  if (row.is_default) await clearOtherDefaults(input.id);
  const runSave = (r: Record<string, unknown>) => writeChannel(input.id, r);
  let { data, error } = await runSave(row);
  // Pre-migration safety: crm_source (0064) is the newest optional column and,
  // unlike kb_tag/coex, the channel editor sends it on EVERY save — so before
  // the migration is applied an unconditional write would 500 every save with
  // 42703/PGRST204. Drop just that key and retry so channels stay editable; the
  // source simply isn't persisted until the column exists.
  if (error && (error.code === "42703" || error.code === "PGRST204") && "team" in row) {
    // 0073 not applied yet — keep the number saveable; it stays unassigned.
    delete row.team;
    ({ data, error } = await runSave(row));
  }
  if (error && (error.code === "42703" || error.code === "PGRST204") && "crm_source" in row) {
    delete row.crm_source;
    ({ data, error } = await runSave(row));
  }
  if (error) throw error;
  return mapChannel(data as Record<string, unknown>);
}

// Save an Instagram channel (no phone/WABA; IG account id + page instead).
export async function saveInstagramChannel(input: {
  id?: string; name: string; igUserId: string; pageId?: string | null;
  token: string; agentId?: string | null; kbTag?: string | null; active?: boolean; isDefault?: boolean;
}): Promise<Channel> {
  const row = {
    kind: "instagram",
    name: input.name.trim(),
    ig_user_id: input.igUserId.trim(),
    page_id: input.pageId?.trim() || null,
    access_token: sealToken(input.token),
    agent_id: input.agentId || null,
    // Only written when the caller sends it (widgetConfig precedent): callers
    // that predate the kb_tag column (embedded-signup onboarding, older UIs)
    // must keep saving even before the migration is applied — an unconditional
    // write would 500 every channel save with PGRST204 until then.
    ...(input.kbTag !== undefined ? { kb_tag: input.kbTag?.trim() || null } : {}),
    active: input.active ?? true,
    is_default: input.isDefault ?? false,
  };
  if (row.is_default) await clearOtherDefaults(input.id);
  const { data, error } = await writeChannel(input.id, row);
  if (error) throw error;
  return mapChannel(data as Record<string, unknown>);
}

// Save a Facebook Messenger channel (Page id + Page access token; no WABA/IG).
export async function saveMessengerChannel(input: {
  id?: string; name: string; pageId: string;
  token: string; agentId?: string | null; kbTag?: string | null; active?: boolean; isDefault?: boolean;
}): Promise<Channel> {
  const row = {
    kind: "messenger",
    name: input.name.trim(),
    page_id: input.pageId.trim(),
    access_token: sealToken(input.token),
    agent_id: input.agentId || null,
    // Only written when the caller sends it (widgetConfig precedent): callers
    // that predate the kb_tag column (embedded-signup onboarding, older UIs)
    // must keep saving even before the migration is applied — an unconditional
    // write would 500 every channel save with PGRST204 until then.
    ...(input.kbTag !== undefined ? { kb_tag: input.kbTag?.trim() || null } : {}),
    active: input.active ?? true,
    is_default: input.isDefault ?? false,
  };
  if (row.is_default) await clearOtherDefaults(input.id);
  const { data, error } = await writeChannel(input.id, row);
  if (error) throw error;
  return mapChannel(data as Record<string, unknown>);
}

// Validate/clamp widget look-&-feel before storing. The color is later injected
// into the loader's CSS, so it MUST be a strict hex (no CSS-injection escape).
export function sanitizeWidgetConfig(c: WebchatConfig | null | undefined): WebchatConfig {
  const out: WebchatConfig = {};
  const color = (c?.color ?? "").trim();
  if (/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(color)) out.color = color;
  const title = (c?.title ?? "").trim();
  if (title) out.title = title.slice(0, 40);
  const welcome = (c?.welcome ?? "").trim();
  if (welcome) out.welcome = welcome.slice(0, 300);
  if (c?.position === "left") out.position = "left";
  // Custom launcher icon: must be an https URL (it becomes an <img src> in the
  // loader). Reject anything else so the embed can't be coerced into a bad src.
  //
  // \S+ was not enough. It excludes whitespace and nothing else, so a quote
  // passed — and the loader dropped the value straight inside src="…", where a
  // quote closes the attribute and whatever follows is parsed as more
  // attributes. The loader now escapes at the point of use, which is the real
  // fix; this rejects the value on the way IN as well, so a stored config can
  // never contain a payload waiting for somewhere that forgets to escape.
  const iconUrl = (c?.iconUrl ?? "").trim();
  if (/^https:\/\/[^\s"'<>\\`]+$/i.test(iconUrl) && iconUrl.length <= 600) out.iconUrl = iconUrl;
  const subtitle = (c?.subtitle ?? "").trim();
  if (subtitle) out.subtitle = subtitle.slice(0, 60);
  if (c?.logoFit === "contain") out.logoFit = "contain";
  // Launcher badge colour: strict hex only — it is injected into widget CSS.
  const badge = (c?.badgeColor ?? "").trim();
  if (/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(badge)) out.badgeColor = badge;
  // Logo size inside the circular launcher, % clamped so it stays a number.
  const ls = Math.round(Number(c?.logoScale));
  if (Number.isFinite(ls)) out.logoScale = Math.min(200, Math.max(30, ls));
  // Launcher offsets: clamped ints so the CSS injection is always a plain number.
  const off = (v: unknown) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(600, Math.max(0, n)) : undefined; };
  const os = off(c?.offsetSide); if (os !== undefined) out.offsetSide = os;
  const ob = off(c?.offsetBottom); if (ob !== undefined) out.offsetBottom = ob;
  return out;
}

// Save a website web-chat channel. A public site_key is minted once on create
// (used in the embed script + to route inbound). allowedOrigins is the CORS
// allowlist (empty = allow any origin). No external creds / token.
export async function saveWebchatChannel(input: {
  id?: string; name: string; allowedOrigins?: string[];
  agentId?: string | null; kbTag?: string | null; active?: boolean; widgetConfig?: WebchatConfig;
}): Promise<Channel> {
  const origins = (input.allowedOrigins ?? []).map(o => o.trim().replace(/\/$/, "")).filter(Boolean);
  const row: Record<string, unknown> = {
    kind: "webchat",
    name: input.name.trim(),
    // A website widget has no Meta token, but wa_channels.access_token is NOT NULL
    // (only phone_number_id/waba_id were made nullable in 0019). Store an empty
    // string so the insert succeeds without depending on a schema change.
    access_token: "",
    allowed_origins: origins,
    agent_id: input.agentId || null,
    // Only written when the caller sends it (widgetConfig precedent): callers
    // that predate the kb_tag column (embedded-signup onboarding, older UIs)
    // must keep saving even before the migration is applied — an unconditional
    // write would 500 every channel save with PGRST204 until then.
    ...(input.kbTag !== undefined ? { kb_tag: input.kbTag?.trim() || null } : {}),
    active: input.active ?? true,
  };
  if (input.widgetConfig !== undefined) row.widget_config = sanitizeWidgetConfig(input.widgetConfig);
  // Mint a stable public key once, on create only.
  if (!input.id) row.site_key = `wc_${randomBytes(16).toString("hex")}`;
  const { data, error } = await writeChannel(input.id, row);
  if (error) throw error;
  return mapChannel(data as Record<string, unknown>);
}

// Upgrade a pasted credential to the PAGE's own token. Admins routinely paste
// their user / Business-Manager system-user token — Meta answers page endpoints
// with (#210) "A page access token is required". When the supplied token has
// access to the Page, GET /{pageId}?fields=access_token returns the Page token;
// otherwise null and the caller keeps what it was given.
export async function derivePageToken(pageId: string, token: string): Promise<string | null> {
  try {
    const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v22.0"}`;
    const res = await fetch(`${GRAPH}/${encodeURIComponent(pageId)}?fields=access_token&access_token=${encodeURIComponent(token)}`);
    const data = (await res.json().catch(() => null)) as { access_token?: string } | null;
    return res.ok && data?.access_token ? data.access_token : null;
  } catch { return null; }
}

// pageId is hand-typed on the manual "add a Page" admin form. Inbound Messenger
// webhooks match entry.id against wa_channels.page_id with an EXACT string
// match (getChannelByPageId) — a pasted typo/stale id silently drops every
// inbound event while sends (keyed off the same pasted id + its own token)
// keep working, same masking effect as the Instagram account-id bug. Ask the
// PAGE token's own /me for its id instead of trusting the pasted value.
export async function resolvePageId(pageToken: string): Promise<{ id?: string; name?: string; error?: string }> {
  try {
    const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v22.0"}`;
    const res = await fetch(`${GRAPH}/me?fields=id,name&access_token=${encodeURIComponent(pageToken)}`);
    const data = (await res.json().catch(() => null)) as { id?: string; name?: string; error?: { message?: string } } | null;
    if (res.ok && data?.id) return { id: data.id, name: data.name };
    return { error: data?.error?.message || `HTTP ${res.status}` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// Meta only delivers Page webhooks (Messenger messages, feed comments) after
// the Page is SUBSCRIBED to the app — saving a channel from the portal used to
// skip this, so a freshly added Facebook Page stored its creds but never
// received a single event ("added it but it didn't work"). Called on every
// Messenger channel save; idempotent (re-subscribing is a no-op for Meta).
export async function subscribePageToApp(pageId: string, pageToken: string): Promise<{ ok: boolean; detail: string; degraded?: boolean }> {
  const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v22.0"}`;
  const MESSAGING = "messages,messaging_postbacks,messaging_optins,message_deliveries";
  const attempt = async (fields: string) => {
    const res = await fetch(`${GRAPH}/${encodeURIComponent(pageId)}/subscribed_apps?subscribed_fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(pageToken)}`, { method: "POST" });
    const data = (await res.json().catch(() => null)) as { success?: boolean; error?: { message?: string } } | null;
    return { ok: res.ok && !!data?.success, detail: data?.error?.message || `HTTP ${res.status}` };
  };
  try {
    // Meta rejects the WHOLE subscription when one field isn't permitted, so the
    // messaging fields are retried alone rather than letting a `feed` problem
    // take Messenger DMs down with it — the thing the Page was connected for.
    //
    // `feed` (comment events) leans on pages_read_user_content, which is not
    // approved on this app. Subscribing to feed can also succeed and still
    // deliver nothing, so treat the subscription as necessary-not-sufficient and
    // don't infer a permission answer from it either way.
    const full = await attempt(`${MESSAGING},feed`);
    if (full.ok) return { ok: true, detail: "Page subscribed to messages and comments." };
    const messaging = await attempt(MESSAGING);
    if (messaging.ok) {
      return { ok: true, degraded: true, detail: `Messenger DMs are on. Comment events are not — Meta refused the "feed" field (${full.detail}). That needs pages_read_user_content; replying to comments additionally needs pages_manage_engagement.` };
    }
    return { ok: false, detail: full.detail };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

// Meta's inbound IG webhooks stamp entry.id with the account's CANONICAL id —
// which, for accounts that have moved onto "Instagram API with Instagram
// Login", is a different (longer) id than the classic Facebook-Page-linked
// Instagram Business Account id an admin is likely to have pasted into the
// form. Sends still work with either id (Meta aliases them on the send path),
// but getChannelByIgId does an exact match on inbound — so a stale/wrong id
// here means every DM/comment silently fails to match and gets dropped. Ask
// Graph directly instead of trusting hand-typed input.
export async function resolveIgAccountId(igToken: string): Promise<{ id?: string; appScopedId?: string; username?: string; error?: string }> {
  try {
    const GRAPH = `https://graph.instagram.com/${process.env.META_GRAPH_VERSION || "v22.0"}`;
    // /me returns TWO ids on the Instagram-login API and they are NOT the same:
    //   id      — app-scoped, unique to this app+user pairing (28135…)
    //   user_id — the Instagram professional account id (17841…)
    // Inbound webhooks stamp entry.id with user_id, and getChannelByIgId matches
    // it EXACTLY. Asking only for `id` stored the app-scoped one, so every DM
    // arrived, matched no channel and was dropped with a warning — the account
    // read as connected and stayed silent. Prefer user_id; keep the app-scoped
    // id so a row saved under the wrong one can be repaired in place.
    const res = await fetch(`${GRAPH}/me?fields=user_id,id,username&access_token=${encodeURIComponent(igToken)}`);
    const data = (await res.json().catch(() => null)) as { user_id?: string | number; id?: string; username?: string; error?: { message?: string } } | null;
    const webhookId = data?.user_id != null ? String(data.user_id) : undefined;
    if (res.ok && (webhookId || data?.id)) {
      return { id: webhookId ?? (data!.id as string), appScopedId: data?.id, username: data?.username };
    }
    return { error: data?.error?.message || `HTTP ${res.status}` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// Self-repair for channels saved with the APP-SCOPED id instead of the Instagram
// professional account id (see resolveIgAccountId). Those rows can never match an
// inbound webhook, so the account looks connected and silently receives nothing —
// and nobody has any way to know a reconnect would fix it.
//
// Called ONLY when a webhook found no channel, and capped at 25 candidates, so it
// costs nothing on the normal path and is self-terminating: a repaired row matches
// the incoming id directly and never reaches this again.
export async function repairIgChannelId(webhookIgId: string): Promise<Channel | null> {
  if (!webhookIgId) return null;
  const GRAPH = `https://graph.instagram.com/${process.env.META_GRAPH_VERSION || "v22.0"}`;
  try {
    // Any active Instagram row that ISN'T already the incoming id is a candidate.
    const { data } = await db().from("wa_channels").select("*")
      .eq("kind", "instagram").eq("active", true)
      .neq("ig_user_id", webhookIgId).limit(25);
    for (const row of (data ?? []) as Record<string, unknown>[]) {
      const ch = mapChannel(row);
      if (!ch.token) continue;
      // Ask whether THIS token can read THAT account — a direct authorization
      // test, not a comparison of ids. That matters because the whole bug is not
      // knowing which id /me hands back, so identifying the channel with the very
      // call that was wrong would just repeat the mistake. Graph answers 200 only
      // for the account the token belongs to.
      const probe = await fetch(`${GRAPH}/${encodeURIComponent(webhookIgId)}?fields=id,username&access_token=${encodeURIComponent(ch.token)}`)
        .then(r => r.json().catch(() => null) as Promise<{ id?: string; error?: unknown } | null>)
        .catch(() => null);
      if (!probe?.id) continue;
      const { error } = await db().from("wa_channels").update({ ig_user_id: webhookIgId }).eq("id", ch.id);
      if (error) { console.error("[ig repair] could not rewrite ig_user_id", { channelId: ch.id, error: error.message }); return null; }
      console.log("[ig repair] channel id corrected", { channelId: ch.id, from: ch.igUserId, to: webhookIgId });
      return { ...ch, igUserId: webhookIgId };
    }
    console.warn("[ig repair] no stored Instagram token can read account", webhookIgId, "— candidates checked:", (data ?? []).length);
  } catch (err) {
    console.error("[ig repair] failed", err);
  }
  return null;
}

// Instagram flavour of the same requirement (Instagram-login API): the IG
// professional account itself must be subscribed to the app for DM/comment
// webhooks to flow.
export async function subscribeIgToApp(igUserId: string, igToken: string): Promise<{ ok: boolean; detail: string; degraded?: boolean }> {
  const GRAPH = `https://graph.instagram.com/${process.env.META_GRAPH_VERSION || "v22.0"}`;
  const attempt = async (fields: string) => {
    const res = await fetch(`${GRAPH}/${encodeURIComponent(igUserId)}/subscribed_apps?subscribed_fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(igToken)}`, { method: "POST" });
    const data = (await res.json().catch(() => null)) as { success?: boolean; error?: { message?: string } } | null;
    return { ok: res.ok && !!data?.success, detail: data?.error?.message || `HTTP ${res.status}` };
  };
  try {
    // `comments` needs instagram_business_manage_comments — a separate App Review
    // from instagram_business_manage_messages. Meta rejects the WHOLE subscription
    // when one field isn't permitted, so asking for both at once meant a missing
    // comments permission silently cost the account its DMs too. Fall back to
    // messages alone: DMs work now, comments when the review clears.
    const full = await attempt("messages,comments");
    if (full.ok) return { ok: true, detail: "Instagram account subscribed to messages and comments." };
    const messages = await attempt("messages");
    if (messages.ok) {
      return { ok: true, degraded: true, detail: `Instagram DMs are on. Comment automations are not — Meta refused the "comments" field (${full.detail}); that needs instagram_business_manage_comments approved.` };
    }
    return { ok: false, detail: full.detail };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

// Rotate just the access token, leaving every other column alone.
//
// Deliberately not saveInstagramChannel(): that builds a whole row, so it would
// need every existing value passed back in and would silently reset anything
// forgotten — the persona, the KB topic, the default flag. A refresh sweep must
// touch one column.
export async function updateChannelToken(id: string, token: string): Promise<void> {
  const { error } = await ownedBy(db().from("wa_channels").update({ access_token: sealToken(token) }).eq("id", id));
  if (error) throw error;
}

/** Delete the asking business's channel; another business's id deletes nothing. */
export async function deleteChannel(id: string): Promise<void> {
  const { error } = await ownedBy(db().from("wa_channels").delete().eq("id", id));
  if (error) throw error;
}

/**
 * Does any OTHER number still use this WhatsApp account? Decides whether
 * Mindbird may unsubscribe from it (wabarelease.ts) when a number is deleted or
 * moves to another account on reconnect.
 *
 * Across EVERY business on the service client, on purpose: unsubscribing is per
 * account, not per business, so another workspace's number on the same account
 * would be cut off too. The env number (META_WA_*) has no row and counts as a
 * user of its account. Throws when it can't tell, so the caller can fail closed
 * rather than read a failed lookup as "unused".
 */
export async function wabaStillUsed(wabaId: string, exceptChannelId: string): Promise<boolean> {
  const id = wabaId.trim();
  if (!id) return false;
  if ((process.env.META_WA_WABA_ID ?? "").trim() === id) return true;
  const { data, error } = await serviceDb().from("wa_channels").select("id").eq("waba_id", id).neq("id", exceptChannelId);
  if (error) throw error;
  return (data ?? []).length > 0;
}
