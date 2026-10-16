"use client";

import { useState, useEffect, useCallback, useRef, Fragment, type Dispatch, type SetStateAction } from "react";
import { useRouter } from "next/navigation";
import { startRegistration, browserSupportsWebAuthn } from "@simplewebauthn/browser";
import dynamic from "next/dynamic";
import { areaChoices } from "@/lib/kblibrary";
import { Loader2, Send, Users, History, Zap, Ban, LogOut, UploadCloud, Check, Trash2, Plus, Bot, MessageSquare, Facebook, Database, Sparkles, ShieldCheck, ArrowRight, Globe, FileText, BarChart3, LayoutTemplate, FlaskConical, Home, CircleCheck, Settings, Tag, UserCheck, RefreshCw, Image as ImageIcon, Video, Phone, Smartphone, Link2, Copy, X, GalleryHorizontalEnd, Star, Filter, Download, ChevronLeft, ChevronRight, ArrowLeft, MousePointerClick, Reply, AlertTriangle, ClipboardList, ExternalLink, Search, Megaphone, Heart, MessageCircle, Bookmark, MoreHorizontal, ThumbsUp, MapPin, Instagram, Workflow, ShoppingBag, TrendingUp, Mic, Paperclip, KanbanSquare, GripVertical, SmilePlus, KeyRound, Building2} from "lucide-react";
import { templatePlaceholders, paramCount, isNamedFormat } from "@/lib/template-params";
import { getJson, postJson, apiErrorText, newGeneration } from "@/lib/apicall";
import { SEQ_TRIGGERS, SEQ_TRIGGERS_DEAD, triggerSpec, triggerLabel } from "@/lib/seqtriggers";
import { KNOWN_SCORES } from "@/lib/scoredrips";
import { audienceFingerprint, describeAudience as describeSeqAudience } from "@/lib/seqaudience";
import { LANES, AIDA_STAGES, AIDA_LABELS, type Lane, type AidaStage } from "@/lib/lanes";
import { crmChatKey, type ChatCrmStatus } from "@/lib/crmkey";
import { RANGES, DEFAULT_RANGE, type RangeKey } from "@/lib/analytics-range";
import { channelLabel, channelShort, type Platform } from "@/lib/channel-label";
import { TEAMS, TEAM_LABELS, TEAM_SHORT, ROLES, ROLE_LABELS, ROLE_SHORT, nextTeam, type Team, type Role } from "@/lib/teams";
import { canOpenTab, tabsFor, type Tab } from "@/lib/portal-tabs";
import { previewParts, type TemplateComponent } from "@/lib/templatepreview";
import { ConfirmProvider, useConfirm } from "@/components/confirm-dialog";
import { mapCsvRows, readTable, type ImportRow } from "@/lib/csv-import";
import { launchWhatsAppSignup, whatsappSignupReady, whatsappSignupMissing, launchFacebookSignup, facebookSignupReady, facebookSignupMissing, metaPreview } from "@/lib/embedded-signup-client";



// A deep-link "intent" carried alongside a tab switch, so Home stat cards, the
// Sales Pipeline, and Contacts can open Live Chat already focused on a specific
// person and/or a filter. LiveChatTab consumes it once, then it's cleared.
type ChatIntent = {
  openPhone?: string;                                                              // open this person's chat once it loads
  filter?: "all" | "needs_reply" | "escalated" | "bot_off";                        // pre-apply a status filter
  platform?: "all" | "whatsapp" | "instagram" | "messenger" | "webchat";          // pre-apply a channel filter
  view?: "chats" | "comments";
};
type GoTo = (t: Tab, intent?: ChatIntent) => void;

const NAV_GROUPS: { group: string; items: { key: Tab; label: string; icon: React.ReactNode }[] }[] = [
  {
    group: "Main Menu",
    items: [
      { key: "home", label: "Home", icon: <Home className="w-[18px] h-[18px]" /> },
      { key: "livechat", label: "Live Chat", icon: <MessageSquare className="w-[18px] h-[18px]" /> },
      { key: "broadcast", label: "Broadcast", icon: <Send className="w-[18px] h-[18px]" /> },
      { key: "contacts", label: "Contacts", icon: <Users className="w-[18px] h-[18px]" /> },
      { key: "pipeline", label: "Sales Pipeline", icon: <KanbanSquare className="w-[18px] h-[18px]" /> },
      { key: "campaigns", label: "History", icon: <History className="w-[18px] h-[18px]" /> },
      { key: "analytics", label: "Analytics", icon: <BarChart3 className="w-[18px] h-[18px]" /> },
      { key: "team", label: "Team Progress", icon: <UserCheck className="w-[18px] h-[18px]" /> },
      { key: "ads", label: "Meta Ads", icon: <Megaphone className="w-[18px] h-[18px]" /> },
      { key: "instagram", label: "Instagram", icon: <Instagram className="w-[18px] h-[18px]" /> },
      { key: "facebook", label: "Facebook", icon: <Facebook className="w-[18px] h-[18px]" /> },
      { key: "webchat", label: "Web Chat", icon: <MessageSquare className="w-[18px] h-[18px]" /> },
    ],
  },
  {
    group: "Features",
    items: [
      { key: "assistant", label: "AI Knowledge Base", icon: <Bot className="w-[18px] h-[18px]" /> },
      { key: "flows", label: "Chatbot Flows", icon: <Zap className="w-[18px] h-[18px]" /> },
      { key: "sequences", label: "Sequences", icon: <Workflow className="w-[18px] h-[18px]" /> },
      { key: "catalog", label: "Catalog", icon: <ShoppingBag className="w-[18px] h-[18px]" /> },
      { key: "growth", label: "Growth Tools", icon: <TrendingUp className="w-[18px] h-[18px]" /> },
      { key: "handlehub", label: "Tracked Links", icon: <Link2 className="w-[18px] h-[18px]" /> },
      { key: "aihub", label: "AI Hub", icon: <Sparkles className="w-[18px] h-[18px]" /> },
      { key: "templates", label: "Templates", icon: <LayoutTemplate className="w-[18px] h-[18px]" /> },
      { key: "forms", label: "WhatsApp Forms", icon: <ClipboardList className="w-[18px] h-[18px]" /> },
    ],
  },
  {
    group: "General",
    items: [
      { key: "security", label: "Sign-in security", icon: <ShieldCheck className="w-[18px] h-[18px]" /> },
      { key: "optouts", label: "Opt-outs", icon: <Ban className="w-[18px] h-[18px]" /> },
      { key: "settings", label: "Settings", icon: <Settings className="w-[18px] h-[18px]" /> },
    ],
  },
];
const TAB_TITLES: Record<Tab, string> = {
  home: "Home", livechat: "Live Chat", broadcast: "Broadcast", ads: "Meta Ads", instagram: "Instagram", facebook: "Facebook", webchat: "Web Chat", assistant: "AI Knowledge Base", flows: "Chatbot Flows",
  sequences: "Sequences", catalog: "Catalog", growth: "Growth Tools", handlehub: "Tracked Links",
  aihub: "AI Hub", templates: "Templates", forms: "WhatsApp Forms", analytics: "Analytics",
  contacts: "Contacts", pipeline: "Sales Pipeline", campaigns: "History", team: "Team Progress", optouts: "Opt-outs", settings: "Settings", security: "Sign-in security",
};

export default function Admin() {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("home");
  // A pending deep-link for Live Chat (set by Home cards / Pipeline / Contacts,
  // consumed by LiveChatTab on arrival). goTo switches tab and carries it along.
  const [chatIntent, setChatIntent] = useState<ChatIntent | null>(null);
  const goTo = useCallback<GoTo>((t, intent) => { setChatIntent(intent ?? null); setTab(t); }, []);
  const clearChatIntent = useCallback(() => setChatIntent(null), []);
  const [me, setMe] = useState<{ email: string; name: string; role: Role; team?: Team | null } | null>(null);
  // Platform owner, reported by the server — NOT inferred from the email here.
  // The browser has no way to know which account this deployment treats as the
  // owner, and a second copy of that rule is a second thing to get wrong.
  const [isOwner, setIsOwner] = useState(false);
  useEffect(() => { fetch("/api/admin/me").then(r => r.json()).then(d => { setMe(d.user ?? null); setIsOwner(d.isOwner === true); }).catch(() => {}); }, []);

  // Restricted until proven otherwise. While /me is in flight the role is
  // unknown, and the two guesses are not symmetric: guessing "admin" would
  // flash the full admin nav at a member — and let them click it — whereas
  // guessing "member" only means an admin sees the nav expand a moment later.
  const isAdmin = me?.role === "admin";
  // tabsFor, not tabsForMember: a team lead's nav has one entry a member's does
  // not, and deriving it separately here is how the nav and canOpenTab drift.
  const allowedTabs = tabsFor(me);
  const canOpen = useCallback((t: Tab) => canOpenTab(me, t), [me]);
  const navGroups = allowedTabs === null
    ? NAV_GROUPS
    : NAV_GROUPS.map(g => ({ ...g, items: g.items.filter(n => allowedTabs.has(n.key)) }))
                .filter(g => g.items.length > 0);

  async function logout() {
    await fetch("/api/admin/logout", { method: "POST" });
    router.push("/login");
  }

  return (
    <ConfirmProvider>
    <div className="min-h-screen flex bg-canvas">
      <aside className="w-64 shrink-0 bg-white border-r border-line flex flex-col h-screen sticky top-0">
        {/* Logo block */}
        <div className="px-5 py-5 flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-control bg-gradient-to-br from-brand-600 to-brand-900 flex items-center justify-center shrink-0">
            <MessageSquare className="w-[18px] h-[18px] text-white" />
          </div>
          <div className="min-w-0">
            <p className="text-[15px] font-bold text-ink-900 leading-tight truncate">Mindbird</p>
            <p className="text-[11px] text-ink-400 leading-tight">WhatsApp Platform</p>
          </div>
        </div>

        {/* Grouped nav */}
        <nav className="flex-1 px-3 py-2 overflow-y-auto">
          {navGroups.map(g => (
            <div key={g.group} className="mb-4">
              <p className="px-3 mb-1.5 text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em]">{g.group}</p>
              <div className="space-y-0.5">
                {g.items.map(n => {
                  const active = tab === n.key;
                  return (
                    <button key={n.key} onClick={() => goTo(n.key)}
                      className={`w-full flex items-center gap-3 h-10 px-3 rounded-full text-[13px] font-medium text-left transition-colors ${active ? "bg-ink-950 text-white" : "text-ink-600 hover:bg-canvas"}`}>
                      {n.icon}{n.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="p-3 border-t border-line space-y-1">
          {me && (
            <div className="flex items-center gap-2.5 px-3 py-1.5">
              <div className="w-7 h-7 rounded-full bg-brand-50 text-brand-700 flex items-center justify-center text-[11px] font-bold shrink-0">
                {(me.name || me.email).slice(0, 1).toUpperCase()}
              </div>
              <div className="min-w-0">
                <p className="text-[12px] font-semibold text-ink-900 truncate leading-tight">{me.name || me.email}</p>
                <p className="text-[10px] text-ink-400 leading-tight">{ROLE_SHORT[me.role] ?? "Member"}{me.role === "lead" && me.team ? ` · ${TEAM_SHORT[me.team]}` : ""}</p>
              </div>
            </div>
          )}
          {isAdmin && (
            <a href="/admin/setup" className="w-full flex items-center gap-3 h-9 px-3 rounded-full text-[12px] font-medium text-ink-400 hover:bg-canvas hover:text-ink-700 transition-colors" title="Internal setup & diagnostics">
              <Settings className="w-4 h-4" /> System setup
            </a>
          )}
          {isAdmin && (
            <a href="/admin/apikeys" className="w-full flex items-center gap-3 h-9 px-3 rounded-full text-[12px] font-medium text-ink-400 hover:bg-canvas hover:text-ink-700 transition-colors" title="Keys for calling Mindbird from your own systems">
              <KeyRound className="w-4 h-4" /> API keys
            </a>
          )}
          {/* Only for the platform owner, never for an admin of a business on
              the platform — so nobody is shown a door that redirects them. */}
          {isOwner && (
            <a href="/admin/owner" className="w-full flex items-center gap-3 h-9 px-3 rounded-full text-[12px] font-medium text-ink-400 hover:bg-canvas hover:text-ink-700 transition-colors" title="Mindbird — every business on the platform">
              <Building2 className="w-4 h-4" /> Mindbird owner
            </a>
          )}
          <button onClick={logout} className="w-full flex items-center gap-3 h-10 px-3 rounded-full text-[13px] font-medium text-ink-600 hover:bg-red-50 hover:text-red-600 transition-colors">
            <LogOut className="w-[18px] h-[18px]" /> Log out
          </button>
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        {/* Topbar */}
        <header className="h-16 shrink-0 bg-white border-b border-line flex items-center justify-between px-6 sticky top-0 z-10">
          <p className="text-[13px] text-ink-400">
            Mindbird <span className="mx-1">/</span> <span className="text-ink-900 font-medium">{TAB_TITLES[tab]}</span>
          </p>
          <button onClick={() => setTab("broadcast")} className={btnPrimary}>
            <Send className="w-4 h-4" /> New broadcast
          </button>
        </header>

        <main className="flex-1 p-6 overflow-x-hidden">
          {/* One guard for every route into a tab — goTo, the topbar button, and
              anything added later. Hiding the nav item is presentation; this is
              what actually stops a member rendering an admin screen. */}
          {!canOpen(tab) ? (
            <div className="bg-white rounded-card border border-line p-8 text-center">
              <p className="text-sm font-semibold text-ink-900">{TAB_TITLES[tab]} isn&apos;t part of your portal</p>
              <p className="text-xs text-ink-400 mt-1.5 max-w-md mx-auto">This screen is managed by an admin. Your portal covers the screens in the menu on the left.</p>
              <button onClick={() => goTo("home")} className="mt-4 px-4 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold">Back to Home</button>
            </div>
          ) : (<>
          {tab === "home" && <HomeTab goTo={goTo} />}
          {tab === "livechat" && <LiveChatTab goTo={goTo} intent={chatIntent} clearIntent={clearChatIntent} />}
          {tab === "broadcast" && <BroadcastTab goTo={goTo} />}
          {tab === "ads" && <AdsTab goTo={goTo} />}
          {tab === "instagram" && <InstagramTab />}
          {tab === "facebook" && <FacebookTab />}
          {tab === "webchat" && <WebchatTab />}
          {tab === "assistant" && <AssistantTab goTo={goTo} />}
          {tab === "flows" && <FlowsTab />}
          {tab === "sequences" && <SequencesTab />}
          {tab === "catalog" && <CatalogTab />}
          {tab === "growth" && <GrowthTab />}
          {tab === "handlehub" && <HandleHubTab />}
          {tab === "aihub" && <AiHubTab goTo={goTo} />}
          {tab === "templates" && <TemplatesTab />}
          {tab === "forms" && <FormsTab goTo={goTo} />}
          {tab === "analytics" && <AnalyticsTab />}
          {tab === "team" && <TeamProgressTab me={me} goTo={goTo} />}
          {tab === "contacts" && <ContactsTab goTo={goTo} />}
          {tab === "pipeline" && <PipelineTab goTo={goTo} />}
          {tab === "campaigns" && <CampaignsTab goTo={goTo} />}
          {tab === "security" && <SecurityTab />}
          {tab === "optouts" && <OptoutsTab />}
          {tab === "settings" && <SettingsTab goTo={goTo} />}
          </>)}
        </main>
      </div>
    </div>
    </ConfirmProvider>
  );
}

// ── Team Progress ────────────────────────────────────────────────────────────
//
// What a team lead opens to answer one question: is my team keeping up, and who
// is behind. A super admin gets the same board across every team, with a filter.
//
// Rows are per NUMBER, because that is how work is actually attributable — see
// the note at the top of teamprogress.ts. A number with somebody attached shows
// their name; a shared line shows the line, so the totals still add up instead
// of quietly dropping chats nobody owns.
type ProgressRow = {
  key: string; team: Team; who: string; channelName: string; shared: boolean;
  open: number; waiting: number; escalated: number; activeInRange: number;
  repliedInRange: number; humanReplies: number; won: number; lost: number;
};
type ProgressResp = {
  scope?: "all" | "team"; team?: Team | null; rows?: ProgressRow[];
  totals?: Omit<ProgressRow, "key" | "team" | "who" | "channelName" | "shared">;
  days?: number; canFilter?: boolean; teams?: Team[]; note?: string | null; error?: string;
};

function TeamProgressTab({ me, goTo }: { me: { role: Role; team?: Team | null } | null; goTo: (t: Tab) => void }) {
  const isSuper = me?.role === "admin";
  const [scope, setScope] = useState<"all" | Team>(isSuper ? "all" : (me?.team ?? "sales"));
  const [days, setDays] = useState(7);
  const [data, setData] = useState<ProgressResp | null>(null);
  const [loading, setLoading] = useState(true);

  // A lead's scope follows their team once /me lands — the initial guess above
  // runs before the role is known.
  useEffect(() => { if (!isSuper && me?.team) setScope(me.team); }, [isSuper, me?.team]);

  const load = useCallback(() => {
    setLoading(true);
    fetch(`/api/admin/team/progress?team=${scope}&days=${days}`)
      .then(r => r.json()).then(setData).catch(() => setData({ error: "Could not reach the server" }))
      .finally(() => setLoading(false));
  }, [scope, days]);
  useEffect(() => { load(); }, [load]);

  const rows = data?.rows ?? [];
  const t = data?.totals;

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-lg font-semibold text-ink-900">Team Progress</h2>
          <p className="text-xs text-ink-400 mt-0.5">
            {isSuper
              ? "Every team, or one at a time. Each row is a number — with the person who works it, when one is attached."
              : `Your team's numbers over the last ${days} days. Each row is one line and the person who works it.`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {data?.canFilter && (
            <select value={scope} onChange={e => setScope(e.target.value as "all" | Team)}
              className="border border-line rounded-control px-2.5 py-1.5 text-xs bg-white font-semibold text-ink-900">
              <option value="all">All teams</option>
              {(data.teams ?? TEAMS).map(tm => <option key={tm} value={tm}>{TEAM_LABELS[tm]}</option>)}
            </select>
          )}
          <select value={days} onChange={e => setDays(Number(e.target.value))}
            className="border border-line rounded-control px-2.5 py-1.5 text-xs bg-white font-semibold text-ink-900">
            {[1, 7, 14, 30, 90].map(d => <option key={d} value={d}>Last {d} {d === 1 ? "day" : "days"}</option>)}
          </select>
        </div>
      </div>

      {data?.error && <p className="text-xs font-semibold text-red-600 bg-red-50 border border-red-200 rounded-control px-3 py-2">{data.error}</p>}

      {t && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {/* Waiting leads first — it is the only number on this board that is
              somebody's problem right now. */}
          <StatCard label="Waiting on us" value={t.waiting} tone={t.waiting > 0 ? "warn" : "plain"} hint="Customer spoke last and nobody has replied" />
          <StatCard label="Open chats" value={t.open} hint="Conversations still active" />
          <StatCard label="Human replies" value={t.humanReplies} hint={`Sent by a person in the last ${days} days — bot replies excluded`} />
          <StatCard label="Won / lost" value={`${t.won} / ${t.lost}`} hint={`Moved to a won or lost stage in the last ${days} days`} />
        </div>
      )}

      <div className="bg-white rounded-card border border-line overflow-x-auto">
        <table className="w-full text-sm min-w-[820px]">
          <thead>
            <tr className="text-left text-[11px] font-bold text-ink-400 uppercase tracking-[0.06em] border-b border-line">
              <th className="px-4 py-2.5">Who</th>
              {scope === "all" && <th className="px-3 py-2.5">Team</th>}
              <th className="px-3 py-2.5 text-right" title="Customer spoke last and nobody has replied">Waiting</th>
              <th className="px-3 py-2.5 text-right">Open</th>
              <th className="px-3 py-2.5 text-right">Escalated</th>
              <th className="px-3 py-2.5 text-right" title={`Heard from the customer in the last ${days} days`}>Active</th>
              <th className="px-3 py-2.5 text-right" title="Messages a person sent, bot replies excluded">Replies</th>
              <th className="px-3 py-2.5 text-right">Won</th>
              <th className="px-3 py-2.5 text-right">Lost</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.key} className="border-b border-line last:border-0 hover:bg-canvas">
                <td className="px-4 py-2.5">
                  <p className="font-semibold text-ink-900">{r.who}</p>
                  <p className="text-[11px] text-ink-400">
                    {r.shared ? "Shared line — nobody assigned" : r.channelName}
                  </p>
                </td>
                {scope === "all" && <td className="px-3 py-2.5 text-[11px] font-bold text-blue-600">{TEAM_SHORT[r.team]}</td>}
                <td className={`px-3 py-2.5 text-right font-bold ${r.waiting > 0 ? "text-amber-600" : "text-ink-400"}`}>{r.waiting}</td>
                <td className="px-3 py-2.5 text-right text-ink-900">{r.open}</td>
                <td className={`px-3 py-2.5 text-right ${r.escalated > 0 ? "text-red-600 font-bold" : "text-ink-400"}`}>{r.escalated}</td>
                <td className="px-3 py-2.5 text-right text-ink-600">{r.activeInRange}</td>
                <td className="px-3 py-2.5 text-right text-ink-600">{r.humanReplies}</td>
                <td className="px-3 py-2.5 text-right text-brand-700 font-semibold">{r.won}</td>
                <td className="px-3 py-2.5 text-right text-ink-400">{r.lost}</td>
              </tr>
            ))}
            {!rows.length && !loading && (
              <tr><td colSpan={9} className="px-4 py-8 text-center text-xs text-ink-400">
                {data?.note ?? "No numbers on this team yet."}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      {loading && <p className="text-xs text-ink-400 flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…</p>}

      {data?.note && !!rows.length && (
        <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-control px-3 py-2">{data.note}</p>
      )}

      <p className="text-[11px] text-ink-400 leading-relaxed">
        Work is counted by <b>number</b>, not by the &ldquo;Assigned to&rdquo; label — that label is matched by display
        name and is empty on most chats. Attach each counsellor to their own line in Settings → Team and their name
        appears here.{" "}
        <button onClick={() => goTo("livechat")} className="text-brand-700 font-semibold hover:underline">Open Live Chat</button>
      </p>
    </div>
  );
}

// ── Shared component grammar (Emerald Fintech theme) ──
const inp = "border border-line rounded-control px-3 py-2 text-sm bg-white text-ink-900 placeholder:text-ink-400";

/**
 * Bring an edit panel into view when it opens.
 *
 * Every editor in this file renders where it sits in the layout, which is
 * routinely far below the button that opened it — the Sequences editor sits
 * under five configuration panels, so clicking Edit on the first row looked
 * like nothing had happened. The form was open; it was just off-screen.
 *
 * Scrolling rather than reordering eleven components, because it is correct
 * wherever the panel happens to be — including the cases where the button is
 * BELOW it and reordering would only move the problem.
 */
// A list that visibly belongs to the card above it.
//
// Tracked Links read as one flat stream: each number was a white card with a
// white bordered row per link, same border, same weight, so you could not tell
// where one number's links ended and the next number began. The fix is depth
// rather than more lines — white card, tinted well, white rows — and it lives
// here as two names so the next grouped list inherits it instead of inventing
// a fifth look.
const groupWell = "rounded-control bg-canvas p-2.5 space-y-2.5";
const groupRow = "bg-white border border-line rounded-control p-3";

/**
 * Close an open editor when the row it is editing has just been deleted.
 *
 * Deleting a sequence left its form on screen, filled in, for something that
 * no longer existed — and Save would then write to a deleted row and report
 * success. The same handler shape is repeated for rules, people, numbers,
 * products, growth tools and Instagram accounts; none of them closed the
 * editor.
 *
 * Conditional on the id, NOT an unconditional setForm(null). Deleting row B
 * while halfway through editing row A must not throw away the edits to A —
 * that trades a stale form for silent data loss, which is the worse of the
 * two.
 */
function closeIfDeleted<T extends { id?: string }>(
  set: Dispatch<SetStateAction<T | null>>,
  deletedId: string,
) {
  set(f => (f && f.id === deletedId ? null : f));
}

function useRevealOnOpen<T extends HTMLElement = HTMLDivElement>(open: boolean) {
  const ref = useRef<T | null>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    // Only on the transition into open. Reacting to every render would drag
    // the page back to the top of the form on every keystroke.
    if (open && !wasOpen.current && ref.current) {
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      ref.current.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    }
    wasOpen.current = open;
  }, [open]);
  return ref;
}
const btnPrimary = "px-4 py-2 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-[13px] font-semibold flex items-center gap-2 transition-colors disabled:opacity-60";

// ── Multi-number channels (shared) ──
type ChannelRow = { id: string; kind?: "whatsapp" | "instagram" | "messenger" | "webchat"; name: string; phoneId: string; wabaId: string; igUserId?: string | null; pageId?: string | null; token: string; appId: string | null; agentId: string | null; kbTag?: string | null; crmSource?: string | null; team?: Team | null; mode?: "full" | "manual"; coex?: boolean; active: boolean; isDefault: boolean; siteKey?: string | null; allowedOrigins?: string[] };
let CHANNELS_CACHE: ChannelRow[] | null = null;
async function loadChannelList(force = false): Promise<ChannelRow[]> {
  if (!CHANNELS_CACHE || force) {
    CHANNELS_CACHE = await fetch("/api/admin/channels").then(r => r.json()).then(d => d.channels ?? []).catch(() => []);
  }
  return CHANNELS_CACHE ?? [];
}
function useChannelList() {
  const [channels, setChannels] = useState<ChannelRow[]>([]);
  useEffect(() => { loadChannelList().then(setChannels); }, []);
  return channels;
}
// Small pill naming the channel a conversation lives on (Live Chat header).
// Renders nothing while the list loads or if the channel row is gone.
// Best-known lead source from what we have locally, BEFORE (or absent) a CRM
// lookup: Meta ad referral > Handle Hub link label > web-chat UTM. Same
// priority chain used when this attribution is pushed to LeadSquared, so the
// fallback always agrees with what the CRM will eventually show.
function localSourceLabel(attrs?: Record<string, string>): string | undefined {
  if (!attrs) return undefined;
  if (attrs.ad_headline || attrs.ad_source) return attrs.ad_headline || attrs.ad_source;
  if (attrs.handle_source) return attrs.handle_source;
  const utm = [attrs.utm_source, attrs.utm_medium, attrs.utm_campaign].filter(Boolean).join(" / ");
  return utm || undefined;
}

function ChannelNameBadge({ channelId }: { channelId: string }) {
  const channels = useChannelList();
  const c = channels.find(x => x.id === channelId);
  if (!c) return null;
  return <span className="shrink-0 px-2 py-0.5 rounded-full bg-canvas border border-line text-[10px] font-bold text-ink-500" title="This chat's number/account — replies go out from it">{c.name}</span>;
}

// Channel picker — renders nothing when no channel of that kind exists (e.g.
// single-number env mode). `kind` scopes the options so an Instagram sequence
// lists IG accounts, not WhatsApp numbers (default stays "whatsapp" for the
// WA-only surfaces: broadcasts, templates, forms, API rules).
function ChannelSelect({ value, onChange, allLabel, className, kind = "whatsapp" }: { value: string | null; onChange: (v: string | null) => void; allLabel?: string; className?: string; kind?: "whatsapp" | "instagram" | "messenger" | "webchat" }) {
  const all = useChannelList();
  const channels = all.filter(c => (c.kind ?? "whatsapp") === kind);
  if (!channels.length) return null;
  // "Default number" never said WHICH number, and the answer is not obvious:
  // it is the one flagged primary if there is one, otherwise the number in the
  // environment config — which on this account is a DIFFERENT WhatsApp Business
  // Account from every number in the list, holding its own, much shorter set of
  // templates. Someone leaving the picker alone had no way to know that, so a
  // template chosen from one list went out from an account that never had it.
  const primary = channels.find(c => c.isDefault && c.active);
  const defaultLabel = kind !== "whatsapp"
    ? (allLabel ?? "Default")
    : primary
      ? `Default: ${primary.name} (primary)`
      : `${allLabel ?? "Default number"} — set up in System setup`;
  return (
    <select
      className={className ?? inp}
      value={value ?? ""}
      onChange={e => onChange(e.target.value || null)}
      title={kind === "instagram" ? "Instagram account" : kind === "messenger" ? "Facebook Page" : kind === "webchat" ? "Web-chat site"
        : primary ? `Default sends go out from ${primary.name}` : "No primary number is set, so sends use the number in the environment config — a different WhatsApp Business Account with its own templates. Pick a number explicitly to be sure."}
    >
      <option value="">{defaultLabel}</option>
      {channels.map(c => <option key={c.id} value={c.id}>{c.name}{c.isDefault ? " · primary" : ""}</option>)}
    </select>
  );
}

// ── Home: setup checklist + how the platform works ───────────────────────────
interface SetupStep { ok: boolean; label: string; detail: string }
interface SystemStatus {
  steps: Record<string, SetupStep>;
  completed: number;
  totalRequired: number;
  live: boolean;
  router: { enabled: boolean; faqEntries: number };
  counts: { contacts: number; kbDocuments: number; conversations: number; needsAttention: number };
}

function HomeTab({ goTo }: { goTo: GoTo }) {
  const [s, setS] = useState<SystemStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  // A 500 from this endpoint answers with `{ error: "…" }`, which is valid
  // JSON — so the old code stored it as the status and the first read of
  // `s.counts.contacts` took the whole dashboard down. The shape is checked
  // here because a 200 carrying the wrong body would do exactly the same.
  const loadStatus = useCallback(() => {
    setStatusError(null);
    getJson<SystemStatus>("/api/admin/system/status")
      .then(d => {
        if (!d || typeof d !== "object" || !d.counts) throw new Error("The server sent a status we could not read.");
        setS(d);
      })
      .catch(e => { setS(null); setStatusError(apiErrorText(e)); });
  }, []);
  useEffect(() => { loadStatus(); }, [loadStatus]);

  const guide: { icon: React.ReactNode; title: string; text: string; cta: string; tab: Tab }[] = [
    { icon: <Database className="w-5 h-5" />, title: "1 · Teach the AI", text: "Upload your business docs (PDF, text, website URL) so the assistant can answer customer questions.", cta: "Add knowledge", tab: "assistant" },
    { icon: <FlaskConical className="w-5 h-5" />, title: "2 · Test it", text: "Ask the assistant questions in the test box — no WhatsApp needed. See whether the answer came from FAQ, cache, or AI.", cta: "Test assistant", tab: "assistant" },
    { icon: <Users className="w-5 h-5" />, title: "3 · Add contacts", text: "Import an Excel or CSV file (a Batch Name column becomes a broadcast batch), or add contacts with tags and attributes for targeted broadcasts.", cta: "Import contacts", tab: "contacts" },
    { icon: <Send className="w-5 h-5" />, title: "4 · Broadcast", text: "Pick an approved template, choose an audience (all / tag / attribute), and send. Replies land in Live Chat where the AI answers automatically.", cta: "Send a broadcast", tab: "broadcast" },
  ];

  return (
    <div className="flex gap-6 items-start">
    <div className="flex-1 min-w-0 max-w-4xl space-y-6">
      <div>
        <h2 className="text-xl font-bold">Welcome 👋</h2>
        <p className="text-sm text-slate-500 mt-1">This platform sends WhatsApp broadcasts, and an AI assistant answers replies automatically using your knowledge base. Humans take over anytime from Live Chat.</p>
      </div>

      {/* At a glance */}
      {statusError && (
        <div role="alert" className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-bold text-amber-900">Could not load your numbers</p>
            <p className="text-xs text-amber-800 mt-0.5">{statusError}</p>
          </div>
          <button onClick={loadStatus} className="shrink-0 px-3 py-1.5 rounded-lg bg-amber-900 text-white text-xs font-bold">Try again</button>
        </div>
      )}
      {s && (
        <div className="grid grid-cols-4 gap-3">
          {([
            { label: "Contacts", value: s.counts.contacts, tab: "contacts" },
            { label: "Knowledge docs", value: s.counts.kbDocuments, tab: "assistant" },
            { label: "Conversations", value: s.counts.conversations, tab: "livechat" },
            // "Need attention" counts escalated chats — open Live Chat already
            // filtered to exactly that set.
            { label: "Need attention", value: s.counts.needsAttention, tab: "livechat", intent: { filter: "escalated" } },
          ] as { label: string; value: number; tab: Tab; intent?: ChatIntent }[]).map(c => (
            <button key={c.label} onClick={() => goTo(c.tab, c.intent)} className="bg-white border border-line rounded-2xl p-4 text-left hover:border-brand-500">
              <p className={`text-2xl font-extrabold ${c.label === "Need attention" && c.value > 0 ? "text-red-500" : ""}`}>{c.value}</p>
              <p className="text-xs text-slate-500 font-medium">{c.label}</p>
            </button>
          ))}
        </div>
      )}

      {/* How to use */}
      <section>
        <h3 className="font-bold text-sm mb-3">How to use this platform</h3>
        <div className="grid grid-cols-2 gap-3">
          {guide.map(g => (
            <div key={g.title} className="bg-white border border-line rounded-2xl p-4 flex flex-col">
              <div className="flex items-center gap-2 text-brand-600 mb-1.5">{g.icon}<p className="font-bold text-sm">{g.title}</p></div>
              <p className="text-xs text-slate-500 flex-1">{g.text}</p>
              <button onClick={() => goTo(g.tab)} className="mt-3 self-start text-xs font-bold text-brand-700 flex items-center gap-1 hover:gap-2 transition-all">{g.cta} <ArrowRight className="w-3.5 h-3.5" /></button>
            </div>
          ))}
        </div>
      </section>

      {s?.router.enabled && (
        <p className="text-xs text-slate-400 flex items-center gap-1.5"><Sparkles className="w-3.5 h-3.5" /> Knowledge Router active — {s.router.faqEntries} FAQs answer instantly before the AI is called.</p>
      )}
    </div>
    <HomeRail goTo={goTo} />
    </div>
  );
}

// ── Right-rail insights ───────────────────────────────────────────────────────
// Contextual insight rails that fill the right side of Home, Broadcast, and
// AI Knowledge Base — live numbers + jump-offs to the deeper feature screens.

// (AnalyticsData type is declared above AnalyticsTab — same payload shape.)
function useAnalytics(range: RangeKey = DEFAULT_RANGE): AnalyticsData | null {
  const [a, setA] = useState<AnalyticsData | null>(null);
  useEffect(() => {
    // Clear on range change so the previous window's numbers can't sit under a
    // new label while the fetch is in flight — a dashboard briefly showing 7-day
    // figures headed "All time" is worse than showing a spinner.
    setA(null);
    fetch(`/api/admin/analytics?range=${range}`).then(r => r.json()).then(d => setA(d.analytics ?? null)).catch(() => {});
  }, [range]);
  return a;
}

// The dashboard's date-window control. One component so Home and Analytics can
// never offer different options or label the same window differently.
// X-axis label for one chart bucket. Weeks are labelled by their Monday, which
// is why they read as a date rather than a week number.
function bucketAxisLabel(key: string, g: "day" | "week" | "month"): string {
  if (g === "month") {
    const [y, m] = key.split("-");
    const name = new Date(Number(y), Number(m) - 1, 1).toLocaleString(undefined, { month: "short" });
    return Number(m) === 1 ? `${name} ${y.slice(2)}` : name;   // mark the year turn
  }
  return key.slice(5);
}

function RangePicker({ value, onChange, className }: { value: RangeKey; onChange: (r: RangeKey) => void; className?: string }) {
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value as RangeKey)}
      title="Which period these figures cover"
      className={className ?? "border border-line rounded-control px-2.5 py-1.5 text-[12px] font-semibold bg-white text-ink-900"}
    >
      {RANGES.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
    </select>
  );
}

function RailCard({ title, action, onAction, children }: { title: string; action?: string; onAction?: () => void; children: React.ReactNode }) {
  return (
    <section className="bg-white rounded-card border border-line p-4 space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-bold text-slate-400 uppercase tracking-[0.06em]">{title}</p>
        {action && <button onClick={onAction} className="text-[11px] font-bold text-brand-700 hover:underline flex items-center gap-0.5">{action} <ArrowRight className="w-3 h-3" /></button>}
      </div>
      {children}
    </section>
  );
}

function StatRow({ label, value, tone, onClick }: { label: string; value: React.ReactNode; tone?: "warn" | "bad"; onClick?: () => void }) {
  return (
    <div onClick={onClick} className={`flex items-center justify-between py-0.5 ${onClick ? "cursor-pointer hover:bg-canvas rounded-md px-1 -mx-1" : ""}`}>
      <span className="text-xs text-slate-500">{label}</span>
      <span className={`text-sm font-bold ${tone === "bad" ? "text-red-600" : tone === "warn" ? "text-amber-600" : "text-ink-900"}`}>{value}</span>
    </div>
  );
}

// Headline number on a card, with the definition attached. The hint is not
// decoration: "waiting" and "open" are easy to read as the same thing, and a
// lead acting on the wrong one chases the wrong people.
function StatCard({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: string; tone?: "warn" | "bad" | "plain" }) {
  return (
    <div className="bg-white rounded-card border border-line p-4">
      <p className="text-[11px] font-bold text-ink-400 uppercase tracking-[0.06em]">{label}</p>
      <p className={`text-2xl font-semibold mt-1 ${tone === "bad" ? "text-red-600" : tone === "warn" ? "text-amber-600" : "text-ink-900"}`}>{value}</p>
      {hint && <p className="text-[11px] text-ink-400 mt-1 leading-snug">{hint}</p>}
    </div>
  );
}

function RailBar({ label, pct, count, color }: { label: string; pct: number; count: number; color: string }) {
  return (
    <div>
      <div className="flex items-center justify-between text-[11px] mb-0.5">
        <span className="font-semibold text-ink-700">{label}</span>
        <span className="text-slate-400">{count.toLocaleString()} · {pct}%</span>
      </div>
      <div className="h-1.5 rounded-full bg-canvas overflow-hidden"><div className={`h-full rounded-full ${color}`} style={{ width: `${Math.min(100, pct)}%` }} /></div>
    </div>
  );
}

const railLoading = <Loader2 className="w-4 h-4 animate-spin text-slate-300" />;

// Home: inbox pulse, 14-day delivery funnel, audience health, quick actions.
function HomeRail({ goTo }: { goTo: GoTo }) {
  const [range, setRange] = useState<RangeKey>(DEFAULT_RANGE);
  const a = useAnalytics(range);
  const t = a?.messaging.totals;
  // Delivered and Read are SUBSETS of sent, so they are a share of sent.
  // Failed is not: a failed message never counted as sent (see getAnalytics —
  // "failed" increments only `failed`). Dividing it by sent produced bars over
  // 100% — 5 sent with 7 failed rendered as "140%". Its denominator is everything
  // that was ATTEMPTED.
  const pctOfSent = (n: number) => t && t.sent ? Math.round((n / t.sent) * 100) : 0;
  const attempted = t ? t.sent + t.failed : 0;
  const pctFailed = attempted ? Math.round((t!.failed / attempted) * 100) : 0;
  return (
    <aside className="hidden xl:flex flex-col gap-4 w-80 shrink-0">
      <RailCard title="Inbox pulse" action="Live Chat" onAction={() => goTo("livechat")}>
        {!a ? railLoading : <>
          <StatRow label="Awaiting your reply" value={a.conversations.needsReply} tone={a.conversations.needsReply > 0 ? "warn" : undefined} onClick={() => goTo("livechat", { filter: "needs_reply" })} />
          <StatRow label="Escalated to humans" value={a.conversations.escalated} tone={a.conversations.escalated > 0 ? "bad" : undefined} onClick={() => goTo("livechat", { filter: "escalated" })} />
          <StatRow label="Active conversations" value={a.conversations.active} onClick={() => goTo("livechat", { filter: "all" })} />
        </>}
      </RailCard>
      <GroundingRail goTo={goTo} range={range} />
      <RailCard title="Delivery" action="Analytics" onAction={() => goTo("analytics")}>
        {/* The range control lives on the delivery card because that is the one
            people question first, and it drives every window-scoped figure in
            the rail — one period for the whole dashboard, not per card. */}
        <RangePicker value={range} onChange={setRange} className="w-full border border-line rounded-control px-2 py-1.5 text-[11px] font-semibold bg-white text-ink-900 mb-1" />
        {!t ? railLoading : attempted === 0
          ? <p className="text-xs text-slate-400">No sends in this period{range === "all" ? " yet — this fills in after your first broadcast" : " — try a longer range"}.</p>
          : <div className="space-y-2">
              <RailBar label="Sent" count={t.sent} pct={t.sent ? 100 : 0} color="bg-ink-900" />
              <RailBar label="Delivered" count={t.delivered} pct={pctOfSent(t.delivered)} color="bg-brand-500" />
              <RailBar label="Read" count={t.read} pct={pctOfSent(t.read)} color="bg-brand-700" />
              <RailBar label="Failed" count={t.failed} pct={pctFailed} color="bg-red-400" />
              {t.failed > 0 && (
                <p className="text-[10px] text-ink-400 pt-0.5">Failed is a share of all {attempted.toLocaleString()} attempted; delivered and read are shares of sent.</p>
              )}
            </div>}
      </RailCard>
      <RailCard title="Audience" action="Contacts" onAction={() => goTo("contacts")}>
        {!a ? railLoading : <>
          <StatRow label="Active contacts" value={a.contacts.active} onClick={() => goTo("contacts")} />
          <StatRow label="Opted out" value={a.contacts.optedOut} onClick={() => goTo("optouts")} />
          <StatRow label={`New (${a.range.short})`} value={a.contacts.newInRange} onClick={() => goTo("contacts")} />
          <StatRow label="Sent today" value={a.messaging.sentToday} />
        </>}
      </RailCard>
      <RailCard title="Quick actions">
        <div className="grid grid-cols-2 gap-1.5">
          {([["New broadcast", "broadcast"], ["Templates", "templates"], ["Chatbot Flows", "flows"], ["Import contacts", "contacts"], ["WhatsApp Forms", "forms"], ["AI Hub", "aihub"]] as [string, Tab][]).map(([label, tab]) => (
            <button key={tab + label} onClick={() => goTo(tab)} className="px-2.5 py-2 rounded-control border border-line text-[11px] font-bold text-ink-600 hover:border-brand-500 hover:text-brand-700 text-left">{label}</button>
          ))}
        </div>
      </RailCard>
    </aside>
  );
}

// Grounding health — the anti-hallucination feedback loop. Shows how often the
// firewall had to defer a specific (a KB-gap signal) and the AI replies the async
// auditor flagged as likely-ungrounded, each opening the chat for review.
type GroundingData = {
  stats: { deferred: number; flagged: number; audited: number };
  flagged: { id: string; conversationId: string; question: string; reply: string; coverageBand: string | null; unsupportedClaims: unknown; createdAt: string; contactName: string | null; phone: string | null }[];
};
function GroundingRail({ goTo, range }: { goTo: GoTo; range: RangeKey }) {
  const [g, setG] = useState<GroundingData | null>(null);
  useEffect(() => {
    setG(null);
    // Silent on failure BY CHOICE — this is a side rail, not the page. What it
    // must not do is store an error body and then read `g.stats` off it.
    getJson<GroundingData>(`/api/admin/grounding?range=${range}`)
      .then(d => setG(d && typeof d === "object" && d.stats ? d : null))
      .catch(() => setG(null));
  }, [range]);
  if (!g?.stats) return null;
  const claims = (c: unknown): string[] => Array.isArray(c) ? c.filter(x => typeof x === "string") : [];
  return (
    <RailCard title={`Grounding health · ${RANGES.find(r => r.key === range)?.short ?? ""}`} action="Live Chat" onAction={() => goTo("livechat", { filter: "escalated" })}>
      <StatRow label="Specifics deferred" value={g.stats.deferred} tone={g.stats.deferred > 0 ? "warn" : undefined} />
      <StatRow label="Replies flagged" value={g.stats.flagged} tone={g.stats.flagged > 0 ? "bad" : undefined} />
      {g.stats.audited === 0 && g.stats.deferred === 0 && (
        <p className="text-[11px] text-slate-400 pt-1">No grounding issues — or the auditor isn’t enabled yet (set <code className="text-[10px]">GROUNDING_AUDIT</code>).</p>
      )}
      {g.flagged.length > 0 && (
        <div className="pt-1.5 mt-1 border-t border-line space-y-1.5">
          <p className="text-[10px] font-bold text-slate-400 uppercase">Flagged replies</p>
          {g.flagged.slice(0, 4).map(f => (
            <button key={f.id} onClick={() => goTo("livechat", { filter: "all" })} className="block w-full text-left rounded-md px-1.5 py-1 hover:bg-canvas">
              <p className="text-[11px] font-semibold text-ink-800 truncate">{f.question || "(reply)"}</p>
              {claims(f.unsupportedClaims).length > 0 && (
                <p className="text-[10px] text-rose-600 truncate">⚠ {claims(f.unsupportedClaims)[0]}</p>
              )}
            </button>
          ))}
        </div>
      )}
    </RailCard>
  );
}

// Tier values Meta returns on the phone number node → plain language.
const TIER_LABELS: Record<string, string> = {
  TIER_50: "50 / day", TIER_250: "250 / day", TIER_1K: "1,000 / day",
  TIER_10K: "10,000 / day", TIER_100K: "100,000 / day", TIER_UNLIMITED: "Unlimited",
};

// Broadcast: daily limit & number status, sending health, templates, campaigns.
function BroadcastRail({ goTo, preview }: { goTo: (t: Tab) => void; preview?: React.ReactNode }) {
  const a = useAnalytics();
  const [tpls, setTpls] = useState<{ name: string; status: string }[] | null>(null);
  const [camps, setCamps] = useState<{ id: string; name?: string | null; templateName: string; status: string; sentCount: number; totalRecipients: number }[] | null>(null);
  const [limits, setLimits] = useState<{ dailyCap: number; sentToday: number; quality: string | null; tier: string | null; metaTierCap: number | null; safetyPct: number; capSource: string; capReason?: string; throughput?: string | null; envFallback?: number; capClamped?: boolean; displayPhone: string | null; metaError: string | null; sendBlocked?: { blocked: boolean; reasons: { code: number; description: string; fix: string }[] } | null } | null>(null);
  useEffect(() => { fetch("/api/admin/templates").then(r => r.json()).then(d => setTpls(d.templates ?? [])).catch(() => setTpls([])); }, []);
  useEffect(() => { fetch("/api/admin/campaigns").then(r => r.json()).then(d => setCamps((d.campaigns ?? []).slice(0, 4))).catch(() => setCamps([])); }, []);
  const loadLimits = useCallback(() => {
    fetch("/api/admin/broadcast/limits").then(r => r.json()).then(setLimits).catch(() => {});
  }, []);
  useEffect(() => { loadLimits(); }, [loadLimits]);
  const [capEdit, setCapEdit] = useState<string | null>(null);   // null = not editing
  const [capBusy, setCapBusy] = useState(false);
  async function saveCap(value: number | null) {
    setCapBusy(true);
    try {
      const r = await fetch("/api/admin/broadcast/limits", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dailyCap: value }),
      });
      if (r.ok) { setCapEdit(null); loadLimits(); }
    } finally { setCapBusy(false); }
  }
  const byStatus = (s: string) => (tpls ?? []).filter(t => t.status === s).length;
  const usedPct = limits && limits.dailyCap > 0 ? Math.round((limits.sentToday / limits.dailyCap) * 100) : 0;
  const quality = limits?.quality?.toUpperCase() ?? null;
  return (
    <aside className="hidden xl:flex flex-col gap-4 w-80 shrink-0">
      {preview}
      <RailCard title="Daily sending limit">
        {!limits ? railLoading : <>
          {/* Meta says this number cannot start conversations at all. That
              outranks every other number in this card, so it goes first — a
              blocked WABA with a GREEN quality rating gives no other clue. */}
          {limits.sendBlocked?.blocked && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 space-y-1">
              <p className="text-[12px] font-bold text-red-700">Meta has blocked business-initiated messages on this number</p>
              {limits.sendBlocked.reasons.slice(0, 2).map((r, i) => (
                <p key={i} className="text-[11px] text-red-700/90 leading-snug">
                  {r.description}{r.fix ? <> <span className="text-red-600/80">{r.fix}</span></> : null}
                </p>
              ))}
              <p className="text-[11px] text-red-600/80">Replies inside the 24-hour window still work; templates and broadcasts will fail.</p>
            </div>
          )}
          <RailBar label="Used today" count={limits.sentToday} pct={usedPct} color={usedPct >= 90 ? "bg-red-400" : usedPct >= 70 ? "bg-amber-400" : "bg-brand-500"} />
          <StatRow label="Platform cap" value={`${limits.sentToday.toLocaleString()} / ${limits.dailyCap.toLocaleString()}`} tone={usedPct >= 90 ? "bad" : usedPct >= 70 ? "warn" : undefined} />
          {/* Editable here because Meta will not tell us the real ceiling — the
              operator reads it in WhatsApp Manager, so they must be able to set
              it without a redeploy. */}
          {capEdit === null ? (
            <button onClick={() => setCapEdit(String(limits.dailyCap))} className="text-[11px] font-bold text-brand-700 underline self-start">
              Change daily cap
            </button>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <input autoFocus type="number" min={1} value={capEdit} onChange={e => setCapEdit(e.target.value)}
                  className="w-24 px-2 py-1 rounded-lg border border-line text-[12px]" />
                <button disabled={capBusy} onClick={() => { const n = parseInt(capEdit, 10); if (n > 0) saveCap(n); }}
                  className="px-2 py-1 rounded-lg bg-brand-700 text-white text-[11px] font-bold disabled:opacity-50">Save</button>
                <button disabled={capBusy} onClick={() => setCapEdit(null)} className="text-[11px] text-slate-400">Cancel</button>
              </div>
              {limits.capSource === "portal" && (
                <button disabled={capBusy} onClick={() => saveCap(null)} className="text-[11px] text-slate-400 underline">
                  Clear — go back to the Meta/env value
                </button>
              )}
              <p className="text-[10px] text-slate-400 leading-snug">
                Meta shows your real limit under WhatsApp Manager › Account tools › Messaging limits, per number.
                A value above Meta&apos;s limit is capped to it.
              </p>
            </div>
          )}
          <StatRow label="Meta tier limit" value={
            limits.tier ? (TIER_LABELS[limits.tier] ?? limits.tier)
            : limits.metaError ? "unavailable"
            : "not published"
          } />
          {/* Meta retired per-number daily tiers for verified accounts; throughput
              (messages per second) is what it publishes now, so show that instead
              of leaving a permanently blank row. */}
          {limits.throughput && <StatRow label="Meta throughput" value={limits.throughput === "HIGH" ? "HIGH (≈1000 msg/s)" : `${limits.throughput} (≈80 msg/s)`} />}
          <StatRow label="Number quality" value={
            quality === "GREEN" ? <span className="text-brand-700">● GREEN</span>
            : quality === "YELLOW" ? <span className="text-amber-600">● YELLOW</span>
            : quality === "RED" ? <span className="text-red-600">● RED</span>
            : limits.metaError ? "unavailable" : (quality ?? "—")
          } />
          {limits.metaError && <p className="text-[11px] text-amber-600">Meta status check failed — {limits.metaError.length > 60 ? "Meta API unreachable right now (likely their outage)." : limits.metaError}</p>}
          <p className="text-[11px] text-slate-400">{
            limits.capSource === "portal"
              ? <>Cap of <b>{limits.dailyCap.toLocaleString()}/day</b> was set here in the portal{limits.capClamped ? <> (capped to Meta&apos;s limit)</> : null}. Meta doesn&apos;t expose the real ceiling through its API, so this is the number the app enforces.</>
            : limits.capSource === "meta" && limits.metaTierCap
              ? <>Cap = <b>{limits.safetyPct}%</b> of your Meta tier ({limits.metaTierCap.toLocaleString()}/day) — kept low for safety, and it rises automatically as Meta lifts your tier.</>
            : limits.capReason === "no_tier_published"
              /* The steady state for a verified, approved WABA — not a failure.
                 Saying "your own limit" stops the number looking Meta-issued. */
              ? <>Meta no longer publishes a daily tier for this number, so <b>{limits.dailyCap.toLocaleString()}/day</b> is <b>your own</b> limit (<code>WA_DAILY_LIMIT</code>), not Meta&apos;s. Meta now governs sending by number quality and throughput instead. When the cap is reached, sends queue and resume after midnight.</>
              : <>Couldn&apos;t reach Meta, so using your fallback cap of <b>{limits.dailyCap.toLocaleString()}/day</b>. When the cap is reached, sends queue and resume after midnight.</>
          }</p>
        </>}
      </RailCard>
      <RailCard title="Sending health" action="Analytics" onAction={() => goTo("analytics")}>
        {!a ? railLoading : <>
          <StatRow label="Active contacts" value={a.contacts.active} onClick={() => goTo("contacts")} />
          <StatRow label="Opted out (auto-skipped)" value={a.contacts.optedOut} onClick={() => goTo("optouts")} />
          <StatRow label={`Failed (${a.range.short})`} value={a.messaging.totals.failed} tone={a.messaging.totals.failed > 0 ? "warn" : undefined} />
        </>}
      </RailCard>
      <RailCard title="Templates" action="Manage" onAction={() => goTo("templates")}>
        {!tpls ? railLoading : <>
          <StatRow label="Approved — ready to send" value={byStatus("APPROVED")} />
          <StatRow label="Pending Meta review" value={byStatus("PENDING")} tone={byStatus("PENDING") > 0 ? "warn" : undefined} />
          <StatRow label="Rejected" value={byStatus("REJECTED")} tone={byStatus("REJECTED") > 0 ? "bad" : undefined} />
          {tpls.filter(t => t.status === "APPROVED").slice(0, 3).map(t => (
            <p key={t.name} className="text-[11px] font-mono text-ink-600 truncate border-t border-line pt-1.5">{t.name}</p>
          ))}
        </>}
      </RailCard>
      <RailCard title="Recent campaigns" action="History" onAction={() => goTo("campaigns")}>
        {!camps ? railLoading : camps.length === 0
          ? <p className="text-xs text-slate-400">No campaigns yet — your first send shows up here with its delivery funnel.</p>
          : camps.map(c => (
            <div key={c.id} className="flex items-center justify-between gap-2 py-0.5 cursor-pointer hover:bg-canvas rounded-md px-1 -mx-1" onClick={() => goTo("campaigns")}>
              <span className="text-xs font-semibold text-ink-900 truncate">{c.name || c.templateName}</span>
              <span className="text-[11px] text-slate-400 shrink-0">{c.sentCount}/{c.totalRecipients} · {c.status}</span>
            </div>
          ))}
      </RailCard>
      <RailCard title="Good to know">
        <ul className="space-y-1.5 text-[11px] text-slate-500 list-disc pl-4">
          <li>Marketing templates need Meta approval — submit from <b>Templates</b>, status updates here.</li>
          <li>Opted-out numbers are skipped automatically on every send.</li>
          <li>Use <b>Test before sending</b> to preview the exact message on your own phone.</li>
          <li>Event-driven sends (e.g. from your website/CRM) live in <b>API broadcasting</b> with rules and frequency caps.</li>
        </ul>
      </RailCard>
    </aside>
  );
}

// AI Knowledge Base: answer-engine split, latency/savings, personas, inbox.
type RouterStatsData = {
  total: number;
  counts: Record<string, number>;
  faqHitRate: number; cacheHitRate: number; memoryResolvedRate: number; ragUsageRate: number;
  avgLatencyMs: Record<string, number>;
  estTokensSaved: number;
  faqEntries?: number;
};

function KnowledgeRail({ goTo }: { goTo: GoTo }) {
  const a = useAnalytics();
  const [rs, setRs] = useState<RouterStatsData | null>(null);
  const [agents, setAgents] = useState<{ id: string; name: string; active: boolean }[] | null>(null);
  useEffect(() => { fetch("/api/admin/router/stats?days=7").then(r => r.json()).then(d => setRs(d.error ? null : d)).catch(() => {}); }, []);
  useEffect(() => { fetch("/api/admin/ai/agents").then(r => r.json()).then(d => setAgents(d.agents ?? [])).catch(() => setAgents([])); }, []);
  const answered = rs ? (rs.counts.MEMORY_HIT ?? 0) + (rs.counts.FAQ_MATCH ?? 0) + (rs.counts.CACHE_HIT ?? 0) + (rs.counts.RAG_USED ?? 0) : 0;
  return (
    <aside className="hidden xl:flex flex-col gap-4 w-80 shrink-0">
      <RailCard title="Answer engine — 7 days">
        {!rs || answered === 0
          ? <p className="text-xs text-slate-400">No customer questions answered yet. Once chats flow in, you&apos;ll see how many were answered instantly (FAQ/cache) vs. by the full AI.</p>
          : <div className="space-y-2">
              <RailBar label="Instant — FAQ" count={rs.counts.FAQ_MATCH ?? 0} pct={rs.faqHitRate} color="bg-brand-700" />
              <RailBar label="Instant — cache" count={rs.counts.CACHE_HIT ?? 0} pct={rs.cacheHitRate} color="bg-brand-500" />
              <RailBar label="Remembered answer" count={rs.counts.MEMORY_HIT ?? 0} pct={rs.memoryResolvedRate} color="bg-brand-300" />
              <RailBar label="Full AI (RAG)" count={rs.counts.RAG_USED ?? 0} pct={rs.ragUsageRate} color="bg-ink-900" />
              <p className="text-[11px] text-slate-400 pt-1">{answered.toLocaleString()} answered · ~{rs.estTokensSaved.toLocaleString()} AI tokens saved{rs.avgLatencyMs.RAG_USED ? ` · AI avg ${rs.avgLatencyMs.RAG_USED}ms` : ""}</p>
            </div>}
      </RailCard>
      <RailCard title="AI personas" action="AI Hub" onAction={() => goTo("aihub")}>
        {!agents ? railLoading : agents.length === 0
          ? <p className="text-xs text-slate-400">No personas yet — create agents in AI Hub (e.g. Sales, Support) and the router switches between them per question.</p>
          : agents.map(ag => (
            <div key={ag.id} className="flex items-center gap-2 py-0.5">
              <span className={`w-1.5 h-1.5 rounded-full ${ag.active ? "bg-brand-500" : "bg-slate-300"}`} />
              <span className="text-xs font-semibold text-ink-900 truncate">{ag.name}</span>
              {ag.active && <span className="text-[10px] font-bold text-brand-700 ml-auto">DEFAULT</span>}
            </div>
          ))}
      </RailCard>
      <RailCard title="Conversations" action="Live Chat" onAction={() => goTo("livechat")}>
        {!a ? railLoading : <>
          <StatRow label="Awaiting your reply" value={a.conversations.needsReply} tone={a.conversations.needsReply > 0 ? "warn" : undefined} onClick={() => goTo("livechat", { filter: "needs_reply" })} />
          <StatRow label="Escalated" value={a.conversations.escalated} tone={a.conversations.escalated > 0 ? "bad" : undefined} onClick={() => goTo("livechat")} />
          <StatRow label="Total" value={a.conversations.total} />
        </>}
      </RailCard>
      <RailCard title="Make answers better">
        <ul className="space-y-1.5 text-[11px] text-slate-500 list-disc pl-4">
          <li>Add course/brochure <b>URLs</b> to the knowledge base — the AI turns them into tappable buttons.</li>
          <li>Short FAQ-style docs answer fastest; the router serves them without calling the AI.</li>
          <li>Tune personas, functions, and auto-routing in <b>AI Hub</b>.</li>
          <li>Watch real replies land in <b>Live Chat</b> — toggle the bot off per chat to take over.</li>
        </ul>
      </RailCard>
    </aside>
  );
}

// Chatbot Flows: live flow stats + plain-language building guide.
function FlowsRail({ flows }: { flows: FlowSummary[] }) {
  const active = flows.filter(f => f.active).length;
  return (
    <aside className="hidden xl:flex flex-col gap-4 w-80 shrink-0">
      <RailCard title="Flow status">
        <StatRow label="Active flows" value={active} />
        <StatRow label="Inactive" value={flows.length - active} tone={flows.length - active > 0 ? "warn" : undefined} />
        <StatRow label="Trigger keywords" value={flows.reduce((n, f) => n + f.triggerKeywords.length, 0)} />
      </RailCard>
      <RailCard title="How a flow runs">
        <ol className="space-y-1.5 text-[11px] text-slate-500 list-decimal pl-4">
          <li><b>Trigger</b> — a customer message matches a keyword (e.g. &quot;hi&quot;, &quot;menu&quot;).</li>
          <li><b>Steps</b> — menus, questions, forms, and messages run in order.</li>
          <li><b>Fallback</b> — anything off-script is answered by the AI, then the menu resumes.</li>
        </ol>
      </RailCard>
      <RailCard title="Blocks you can use">
        <ul className="space-y-1 text-[11px] text-slate-500">
          {([["Buttons / List", "tap-to-choose menus"], ["Ask & save", "store the answer on the contact"], ["WhatsApp form", "multi-field native form"], ["Send template", "approved template mid-flow"], ["Reminder", "nudge when there's no reply"], ["Business hours", "different paths day vs. night"], ["Webhook", "notify your other systems"]] as [string, string][]).map(([n, d]) => (
            <li key={n}><b className="text-ink-700">{n}</b> — {d}</li>
          ))}
        </ul>
      </RailCard>
      <RailCard title="Tips">
        <ul className="space-y-1.5 text-[11px] text-slate-500 list-disc pl-4">
          <li>Every waiting block can send a <b>no-reply reminder</b> (inside WhatsApp&apos;s 24h window).</li>
          <li>Problems show as a <b>red outline</b> on the block, in plain English.</li>
          <li>Keep one flow per job — a menu flow, a lead flow — easier to test and edit.</li>
        </ul>
      </RailCard>
    </aside>
  );
}

// WhatsApp Forms: publish pipeline + where the answers land.
function FormsRail({ goTo, forms }: { goTo: (t: Tab) => void; forms: { status: string }[] }) {
  const c = (s: string) => forms.filter(f => f.status === s).length;
  return (
    <aside className="hidden xl:flex flex-col gap-4 w-80 shrink-0">
      <RailCard title="Form status">
        <StatRow label="Published — live" value={c("PUBLISHED")} />
        <StatRow label="Drafts" value={c("DRAFT")} tone={c("DRAFT") > 0 ? "warn" : undefined} />
        <StatRow label="Deprecated" value={c("DEPRECATED")} />
      </RailCard>
      <RailCard title="From build to lead">
        <ol className="space-y-1.5 text-[11px] text-slate-500 list-decimal pl-4">
          <li><b>Build</b> — name, title, and fields (text, phone, email, dropdown, date…).</li>
          <li><b>Publish</b> — pushed to Meta; the form opens natively inside WhatsApp.</li>
          <li><b>Use</b> — drag the <b>WhatsApp form</b> block into a chatbot flow.</li>
          <li><b>Collect</b> — every answer saves to the contact&apos;s attributes automatically.</li>
        </ol>
        <button onClick={() => goTo("flows")} className="text-[11px] font-bold text-brand-700 flex items-center gap-1">Open Chatbot Flows <ArrowRight className="w-3 h-3" /></button>
      </RailCard>
      <RailCard title="Where answers show up">
        <ul className="space-y-1.5 text-[11px] text-slate-500 list-disc pl-4">
          <li><b>Live Chat</b> — right panel, under &quot;Details collected&quot;.</li>
          <li><b>Contacts</b> — as attributes you can filter and broadcast by.</li>
        </ul>
      </RailCard>
      <RailCard title="Tips">
        <ul className="space-y-1.5 text-[11px] text-slate-500 list-disc pl-4">
          <li>Short forms convert best — 3–5 fields.</li>
          <li>Published forms can&apos;t be edited — create a new version, deprecate the old.</li>
          <li>Mark only truly essential fields as required.</li>
        </ul>
      </RailCard>
    </aside>
  );
}

// AI Hub: setup status + how the pieces fit together.
function AiHubRail({ goTo, agents, fns, prompts, autoRoute, tone }: { goTo: (t: Tab) => void; agents: AiAgentT[]; fns: AiFunctionT[]; prompts: AiPromptT[]; autoRoute: boolean | null; tone: boolean | null }) {
  return (
    <aside className="hidden xl:flex flex-col gap-4 w-80 shrink-0">
      <RailCard title="Hub status">
        <StatRow label="AI agents" value={agents.length} />
        <StatRow label="Default agent" value={agents.find(a => a.active)?.name ?? "—"} />
        <StatRow label="Auto-routing" value={autoRoute === null ? "…" : autoRoute ? "ON" : "OFF"} tone={autoRoute === false ? "warn" : undefined} />
        <StatRow label="Persona tone" value={tone === null ? "…" : tone ? "ON" : "OFF"} />
        <StatRow label="Lead-capture functions" value={fns.length} />
        <StatRow label="Writing tools" value={prompts.length} />
      </RailCard>
      <RailCard title="How it fits together">
        <ol className="space-y-1.5 text-[11px] text-slate-500 list-decimal pl-4">
          <li>A customer asks something on WhatsApp.</li>
          <li><b>Auto-routing</b> picks the best agent for that topic.</li>
          <li>The agent answers using your <b>AI Knowledge Base</b>.</li>
          <li>Mid-chat, <b>lead capture</b> quietly saves details — name, course, city…</li>
        </ol>
        <button onClick={() => goTo("assistant")} className="text-[11px] font-bold text-brand-700 flex items-center gap-1">Open AI Knowledge Base <ArrowRight className="w-3 h-3" /></button>
      </RailCard>
      <RailCard title="Starter setup">
        <ul className="space-y-1.5 text-[11px] text-slate-500 list-disc pl-4">
          <li>Two agents: <b>Sales</b> (courses, fees, admission) and <b>Support</b> (existing students).</li>
          <li>One <b>capture_lead</b> function saving name, course interest, and city.</li>
          <li>Writing tools: Friendly tone, Translate to Hindi, Shorten.</li>
        </ul>
      </RailCard>
    </aside>
  );
}

// Settings: workspace counts, roles, and go-live reminders.
function SettingsRail({ goTo }: { goTo: (t: Tab) => void }) {
  const [teamCount, setTeamCount] = useState<number | null>(null);
  const [qrCount, setQrCount] = useState<number | null>(null);
  useEffect(() => { fetch("/api/admin/team/members").then(r => r.json()).then(d => setTeamCount((d.members ?? []).length)).catch(() => setTeamCount(0)); }, []);
  useEffect(() => { fetch("/api/admin/quick-replies").then(r => r.json()).then(d => setQrCount((d.quickReplies ?? []).length)).catch(() => setQrCount(0)); }, []);
  return (
    <aside className="hidden xl:flex flex-col gap-4 w-80 shrink-0">
      <RailCard title="Workspace">
        <StatRow label="People with portal access" value={teamCount ?? "…"} />
        <StatRow label="Quick replies" value={qrCount ?? "…"} />
      </RailCard>
      <RailCard title="Who can do what">
        <ul className="space-y-1.5 text-[11px] text-slate-500 list-disc pl-4">
          <li><b>Admins</b> — everything, including numbers, team, and settings.</li>
          <li><b>Members</b> — Live Chat, broadcasts, flows, templates, contacts.</li>
          <li>Every action is recorded in the <b>activity log</b> on this page.</li>
        </ul>
      </RailCard>
      <RailCard title="Message automations">
        <ul className="space-y-1.5 text-[11px] text-slate-500 list-disc pl-4">
          <li><b>Welcome</b> — sent once, the first time a contact ever messages you.</li>
          <li><b>Away</b> — sent outside your business hours.</li>
          <li><b>Quick replies</b> — type <b>/</b> in the Live Chat composer to use them.</li>
        </ul>
      </RailCard>
      <RailCard title="Go-live reminders" action="Checklist" onAction={() => goTo("home")}>
        <ul className="space-y-1.5 text-[11px] text-slate-500 list-disc pl-4">
          <li>Keep your WhatsApp two-step PIN recorded somewhere safe.</li>
          <li>Rotate the admin password once setup is done.</li>
          <li>The cron heartbeat sends queued broadcasts every 5 minutes.</li>
        </ul>
      </RailCard>
    </aside>
  );
}

// ── Broadcast ────────────────────────────────────────────────────────────────
// ── Broadcast section: manual sends + API broadcasting + auto-sends ───────────
function BroadcastTab({ goTo }: { goTo: (t: Tab) => void }) {
  const [sub, setSub] = useState<"now" | "api" | "auto">("now");
  const seg = (active: boolean) => `px-4 py-2 rounded-lg text-sm font-bold flex items-center gap-1.5 ${active ? "bg-brand-700 text-white" : "bg-white border border-line text-slate-500 hover:bg-slate-50"}`;
  return (
    <div className="space-y-5">
      <div className="flex gap-2">
        <button className={seg(sub === "now")} onClick={() => setSub("now")}><Send className="w-4 h-4" />Broadcast now</button>
        <button className={seg(sub === "api")} onClick={() => setSub("api")}><Globe className="w-4 h-4" />API broadcasting</button>
        <button className={seg(sub === "auto")} onClick={() => setSub("auto")}><Zap className="w-4 h-4" />Auto-sends</button>
      </div>
      {sub === "now" && <BroadcastNow goTo={goTo} />}
      {sub === "api" && <ApiBroadcasting />}
      {sub === "auto" && <AutomationsTab />}
    </div>
  );
}

// A named broadcast audience (wa_batches). Distinct from BatchRow further down,
// which is a campaign SEND batch — same word, unrelated thing.
type BatchDetail = {
  batch: AudienceBatch;
  size: number;
  noConsent: number | null;
  marketingReach: number | null;
  members: { id: string; name: string; phone: string; optinAt: string | null; addedAt: string | null }[];
  memberTotal: number;
  offset: number;
  limit: number;
};

type AudienceBatch = {
  id: string; name: string; description: string | null;
  kind: "static" | "dynamic"; size: number; archivedAt: string | null;
};

function BroadcastNow({ goTo }: { goTo: (t: Tab) => void }) {
  const ask = useConfirm();
  // Needed only to name the sending number in the confirmation. Picking the
  // wrong number is the single most expensive broadcast mistake on this
  // account — templates are WABA-scoped, four of the numbers are payment
  // blocked — so the confirmation shows it by name, not by id.
  const channelRows = useChannelList();
  const [audMode, setAudMode] = useState<"all" | "tag" | "attribute" | "batch" | "recipients">("all");
  const [tag, setTag] = useState("");
  const [batches, setBatches] = useState<AudienceBatch[]>([]);
  const [batchId, setBatchId] = useState("");
  // How many of the resolved audience have no opt-in on record. Shown BEFORE
  // sending, because "500 selected, 320 will actually receive it" is the number
  // the sender needs — finding it out from the delivery report afterwards is too
  // late to do anything about.
  const [noConsent, setNoConsent] = useState<number | null>(null);
  const [attrKey, setAttrKey] = useState("");
  const [attrValue, setAttrValue] = useState("");
  const [recipientsText, setRecipientsText] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [languageCode, setLanguageCode] = useState("en_US");
  const [variables, setVariables] = useState("{name}");
  const [headerImageUrl, setHeaderImageUrl] = useState("");
  const [channelId, setChannelId] = useState<string | null>(null);
  const [replyFlowId, setReplyFlowId] = useState("");
  const [flows, setFlows] = useState<{ id: string; name: string; active: boolean; triggerKeywords?: string[] }[]>([]);
  const [templates, setTemplates] = useState<{ name: string; status: string; language: string; category: string; components?: { type: string; format?: string; text?: string }[] }[]>([]);
  const [templatesLoaded, setTemplatesLoaded] = useState(false);
  const [manualTemplate, setManualTemplate] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retargetNote, setRetargetNote] = useState<string | null>(null);
  const [testPhone, setTestPhone] = useState("");
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    // Reset first: while the new number's list is in flight the OLD list is
    // still in state, so a stale selection would look valid for a moment and
    // the warning below would flicker off exactly when it matters.
    setTemplatesLoaded(false);
    fetch(`/api/admin/templates${channelId ? `?channelId=${channelId}` : ""}`)
      .then(r => r.json())
      .then(d => { setTemplates(d.templates ?? []); setTemplatesLoaded(true); })
      .catch(() => setTemplatesLoaded(true));
  }, [channelId]);

  // Flows available to start when a recipient replies ("bot on broadcast").
  useEffect(() => {
    fetch("/api/admin/flows").then(r => r.json()).then(d => setFlows(d.flows ?? [])).catch(() => {});
  }, []);

  // A "Retarget →" click in Campaign history lands here with the segment prefilled.
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem("wa_retarget");
      if (!raw) return;
      sessionStorage.removeItem("wa_retarget");
      const { note, recipients } = JSON.parse(raw) as { note: string; recipients: { phone: string; fullName: string }[] };
      setAudMode("recipients");
      setRecipientsText(recipients.map(r => `${r.phone}${r.fullName ? "," + r.fullName : ""}`).join("\n"));
      setRetargetNote(note);
    } catch { /* malformed payload — start blank */ }
  }, []);
  useEffect(() => {
    fetch("/api/admin/batches").then(r => r.json()).then(d => setBatches(d.batches ?? [])).catch(() => setBatches([]));
  }, []);
  useEffect(() => {
    if (audMode === "recipients") { setCount(null); setNoConsent(null); return; }
    if (audMode === "batch" && !batchId) { setCount(null); setNoConsent(null); return; }
    fetch(`/api/admin/broadcast?mode=${audMode}&tag=${encodeURIComponent(tag)}&key=${encodeURIComponent(attrKey)}&value=${encodeURIComponent(attrValue)}&batchId=${encodeURIComponent(batchId)}`)
      .then(r => r.json())
      .then(d => { setCount(d.count ?? null); setNoConsent(d.noConsent ?? null); })
      .catch(() => { setCount(null); setNoConsent(null); });
  }, [audMode, tag, attrKey, attrValue, batchId]);

  function parseRecipients() {
    return recipientsText.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(line => {
      const [phone, ...rest] = line.split(",");
      return { phone: phone.trim(), name: rest.join(",").trim() };
    }).filter(r => r.phone);
  }

  async function send() {
    setError(null); setResult(null);
    const problem = templateProblem();
    if (problem) { setError(problem); return; }

    // Last stop before real messages leave. This button used to fire straight
    // from the click, so a stray click on the widest control on the page sent a
    // marketing template to the entire contact list — no undo, a cost per
    // message, and the Meta quality rating attached to the number.
    //
    // The typed word is the smaller half of the guard. The facts are the bigger
    // one: 1,739 duplicate sends and a wrong-WABA template both reached
    // production because nothing ever restated WHAT was about to be sent and
    // FROM WHERE before it went.
    const typed = audMode === "recipients" ? parseRecipients().length : count;
    const reach = typed == null ? "not counted yet" : `${typed.toLocaleString()} ${typed === 1 ? "person" : "people"}`;
    const from = channelId
      ? (channelRows.find(c => c.id === channelId)?.name ?? "selected number")
      : "default number";
    const facts = [
      { label: "Sending to", value: reach },
      { label: "Template", value: `${templateName.trim() || "—"} · ${languageCode.trim() || "en_US"}` },
      { label: "From", value: from },
    ];
    // A shortfall is the thing most worth seeing here: "500 selected, 320 will
    // actually receive it" is a reason to stop, and it is invisible on the form.
    if (noConsent && noConsent > 0) {
      facts.push({ label: "No opt-in", value: `${noConsent.toLocaleString()} will be skipped` });
    }
    const ok = await ask({
      title: "Send this broadcast now?",
      message: "Messages start going out immediately and cannot be recalled. Each one is charged by Meta and counts towards this number's quality rating.",
      facts,
      tone: "caution",
      typeToConfirm: "SEND",
      confirmLabel: "Send broadcast",
    });
    if (!ok) return;

    setSending(true);
    try {
      const body: Record<string, unknown> = {
        mode: audMode === "recipients" ? "recipients" : "audience",
        templateName: templateName.trim(),
        languageCode: languageCode.trim() || "en_US",
        variables: variables.split(/\r?\n/).map(v => v.trim()).filter(Boolean),
        headerImageUrl: headerImageUrl.trim() || null,
        channelId,
        replyFlowId: replyFlowId || null,
      };
      if (audMode === "recipients") body.recipients = parseRecipients();
      else body.audience = {
        mode: audMode,
        tag: audMode === "tag" ? tag.trim() : undefined,
        key: audMode === "attribute" ? attrKey.trim() : undefined,
        value: audMode === "attribute" ? attrValue.trim() : undefined,
        batchId: audMode === "batch" ? batchId : undefined,
      };
      const res = await fetch("/api/admin/broadcast", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await res.json();
      // d.error carries the real reason (Meta rejection, opt-in shortfall, cap).
      // Falling back to d.message matters: a failed send used to surface as the
      // bland "Sent to 0 recipients." with the actual cause left in the log.
      if (!res.ok || !d.success) setError(d.error || d.message || "Failed");
      else setResult(d.error ? `${d.message} — ${d.error}` : d.message);
    } catch { setError("Connection error"); }
    finally { setSending(false); }
  }

  // One-off test send — exact same template/variables/header as the real
  // broadcast, but to a single typed-in number with nothing recorded.
  async function sendTest() {
    setTestMsg(null);
    const problem = templateProblem();
    if (problem) { setTestMsg({ ok: false, text: problem }); return; }
    const [phone, ...rest] = testPhone.split(",");
    if (phone.replace(/\D/g, "").length < 10) { setTestMsg({ ok: false, text: "Enter a number with country code, e.g. 919876543210" }); return; }
    setTesting(true);
    try {
      const res = await fetch("/api/admin/broadcast/test", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: phone.trim(), name: rest.join(",").trim() || undefined,
          templateName: templateName.trim(), languageCode: languageCode.trim() || "en_US",
          variables: variables.split(/\r?\n/).map(v => v.trim()).filter(Boolean),
          headerImageUrl: headerImageUrl.trim() || null, channelId,
        }),
      });
      const d = await res.json();
      // Meta ACCEPTING a template is not Meta DELIVERING it. A marketing
      // template is dropped per-recipient once that person has had too many
      // ("healthy ecosystem engagement", error 131049), and the drop arrives by
      // webhook seconds later. A test send records nothing, so there is no row
      // for that webhook to update and the failure is invisible — saying
      // "check WhatsApp" on its own sent people hunting for an app bug.
      // `selected` is declared below in the same component body; sendTest only
      // ever runs after render, so it is initialised by then.
      const isMarketing = (selected?.category ?? "MARKETING").toUpperCase() === "MARKETING";
      setTestMsg(res.ok && d.success
        ? {
            ok: true,
            text: `Accepted by Meta ✓ — check WhatsApp on that number.${isMarketing
              ? " If it doesn't arrive, Meta most likely capped it: a MARKETING template is dropped for a recipient who has had too many recently. A utility template to the same number is not capped."
              : ""}`,
          }
        : { ok: false, text: d.error || "Test send failed" });
    } catch { setTestMsg({ ok: false, text: "Connection error" }); }
    finally { setTesting(false); }
  }

  const recipientCount = audMode === "recipients" ? parseRecipients().length : count;

  // Selected template details — drive the variable inputs and header field so
  // the form can only produce payloads Meta will accept (no #132018).
  const approved = templates.filter(t => t.status === "APPROVED");
  const selected = !manualTemplate ? approved.find(t => t.name === templateName && t.language === languageCode) : undefined;
  const comps = selected?.components ?? [];
  const headerFormat = comps.find(c => c.type === "HEADER")?.format ?? null;
  const needsImage = headerFormat === "IMAGE";
  const bodyPreview = comps.find(c => c.type === "BODY")?.text ?? "";
  // Placeholders may be positional ({{1}}) or NAMED ({{customer_name}}). Only
  // digits were matched before, so a named template read as having no variables
  // and the send went out with no body parameters — Meta answers (#132000).
  const varTokens = selected ? templatePlaceholders(bodyPreview) : [];
  const varCount = paramCount(varTokens);
  const varsArr = Array.from({ length: varCount }, (_, i) => variables.split(/\r?\n/)[i] ?? "");
  // A named placeholder is labelled by its name; a positional one by its index.
  const varLabel = (i: number) => isNamedFormat(varTokens) ? `{{${varTokens[i] ?? ""}}}` : `{{${i + 1}}}`;
  const setVar = (i: number, val: string) => setVariables(varsArr.map((v, j) => (j === i ? val : v)).join("\n"));

  // Is the chosen template actually on the chosen number's WhatsApp Business
  // Account? Templates are account-scoped, and the picker reloads when the
  // number changes — but templateName does NOT reset, so choosing a template
  // and then switching numbers leaves a name the target account never had.
  //
  // Meta rejects those with (#132001) per message, during the queue drain,
  // minutes after the composer said "Sent to 1,224 recipients." Nothing arrives
  // and nothing on screen admits it. Caught here it is a sentence, before a send.
  //
  // Skipped in manual mode (where not being in the list is the entire point —
  // the server re-checks that against Meta) and while the list is loading.
  const templateOffAccount = !manualTemplate && templatesLoaded && !!templateName.trim() && !selected;
  // Named separately from the blocking check so the banner can name the number.
  const sendingFromName = channelId
    ? (channelRows.find(c => c.id === channelId)?.name ?? "the selected number")
    : "the default number";

  function pickTemplate(value: string) {
    if (value === "__manual") { setManualTemplate(true); setTemplateName(""); return; }
    setManualTemplate(false);
    const [n, l] = value.split("|");
    setTemplateName(n ?? ""); setLanguageCode(l || "en_US");
    setHeaderImageUrl("");                       // never carry a header into a template that lacks one
    const t = approved.find(x => x.name === n && x.language === l);
    const bt = t?.components?.find(c => c.type === "BODY")?.text ?? "";
    const nVars = paramCount(templatePlaceholders(bt));
    setVariables(Array.from({ length: nVars }, (_, i) => (i === 0 ? "{name}" : "")).join("\n"));
  }

  // Shared pre-send validation for both real sends and tests.
  function templateProblem(): string | null {
    if (!templateName.trim()) return "Pick an approved template first.";
    if (templateOffAccount) {
      return `"${templateName.trim()}" isn't an approved template on ${sendingFromName}. Templates belong to one WhatsApp Business Account, so Meta would reject every message. Pick a template from this number's list, or change the number back.`;
    }
    if (selected && needsImage && !headerImageUrl.trim()) return "This template has an image header — add or upload the image first.";
    if (selected && varCount > 0 && varsArr.some(v => !v.trim())) {
      return `Fill all ${varCount} variable value(s) — this template's text uses ${varTokens.map(t => `{{${t}}}`).join(", ")}.`;
    }
    return null;
  }

  // Live WhatsApp-style preview of the selected template, mirrored into the rail.
  const filledBody = bodyPreview.replace(/\{\{(\d+)\}\}/g, (_, d) => varsArr[Number(d) - 1]?.trim() || `{{${d}}}`);
  const previewFooter = comps.find(c => c.type === "FOOTER")?.text ?? "";
  const previewButtons = ((comps.find(c => c.type === "BUTTONS") as { buttons?: { text?: string }[] } | undefined)?.buttons) ?? [];
  const previewCard = (
    <div className="bg-white rounded-card border border-line p-4">
      <p className="text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-2">Preview</p>
      {selected ? (
        <div className="bg-[#e5ddd5] rounded-control p-3">
          <div className="bg-white rounded-lg shadow-sm overflow-hidden">
            {needsImage && (headerImageUrl.trim()
              ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={headerImageUrl} alt="" className="w-full h-32 object-cover" />
              )
              : <div className="h-32 bg-slate-200 flex items-center justify-center text-slate-400"><ImageIcon className="w-6 h-6" /></div>)}
            <p className="px-3 py-2 text-[13px] text-slate-800 whitespace-pre-wrap break-words">{filledBody || "Your message appears here…"}</p>
            {previewFooter.trim() && <p className="px-3 pb-1 text-[11px] text-slate-400">{previewFooter}</p>}
            <p className="px-3 pb-1.5 text-right text-[10px] text-slate-300">10:30</p>
            {previewButtons.map((b, i) => (
              <div key={i} className="border-t border-slate-100 py-1.5 text-center text-[12px] font-semibold text-sky-600">{b.text || "Button"}</div>
            ))}
          </div>
        </div>
      ) : <p className="text-xs text-ink-400">Pick a template above to preview the message your contacts will see.</p>}
    </div>
  );

  return (
    <div className="flex gap-6 items-start">
    <div className="flex-1 min-w-0 max-w-2xl space-y-5">
      <h2 className="text-xl font-extrabold text-brand-dark">Broadcast</h2>

      {retargetNote && (
        <div className="bg-brand-50 border border-brand-100 rounded-card px-4 py-3 text-sm text-brand-700 flex items-center justify-between">
          <span><b>{retargetNote}</b> — recipients prefilled below. Pick a template and send.</span>
          <button onClick={() => { setRetargetNote(null); setRecipientsText(""); setAudMode("all"); }} className="text-brand-600 font-bold">×</button>
        </div>
      )}

      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <p className="text-xs font-bold text-slate-400 uppercase">Who</p>
        <div className="flex gap-2 flex-wrap">
          {(["all", "batch", "tag", "attribute", "recipients"] as const).map(m => (
            <button key={m} onClick={() => setAudMode(m)} className={`px-3 py-1.5 rounded-lg text-sm font-semibold border ${audMode === m ? "border-brand-dark bg-brand-700 text-white" : "border-line text-slate-600"}`}>
              {m === "all" ? "All contacts" : m === "batch" ? "Batch" : m === "tag" ? "By tag" : m === "attribute" ? "By attribute" : "Paste list"}
            </button>
          ))}
        </div>
        {audMode === "batch" && (
          <div className="space-y-2">
            <select className={`${inp} w-full`} value={batchId} onChange={e => setBatchId(e.target.value)}>
              <option value="">{batches.length ? "Choose a batch…" : "No batches yet — create one in Contacts › Batches"}</option>
              {batches.map(b => (
                <option key={b.id} value={b.id}>
                  {b.name} · {b.size.toLocaleString()} {b.kind === "dynamic" ? "(live filter)" : "contacts"}
                </option>
              ))}
            </select>
            {!batches.length && (
              <button onClick={() => goTo("contacts")} className="text-xs font-bold text-brand-700 underline">Create a batch →</button>
            )}
          </div>
        )}
        {audMode === "tag" && <input className={`${inp} w-full`} placeholder="tag (e.g. webinar-june)" value={tag} onChange={e => setTag(e.target.value)} />}
        {audMode === "attribute" && (
          <div className="grid grid-cols-2 gap-2">
            <input className={inp} placeholder="attribute key (e.g. city)" value={attrKey} onChange={e => setAttrKey(e.target.value)} />
            <input className={inp} placeholder="value (e.g. Mumbai)" value={attrValue} onChange={e => setAttrValue(e.target.value)} />
          </div>
        )}
        {audMode === "recipients"
          ? <textarea className={`${inp} w-full font-mono`} rows={4} placeholder={"919876543210, Asha\n919812345678, Ravi"} value={recipientsText} onChange={e => setRecipientsText(e.target.value)} />
          : (
            <div className="space-y-1">
              <p className="text-sm text-slate-600">{recipientCount === null ? "—" : <><b className="text-brand-dark">{recipientCount.toLocaleString()}</b> active contacts selected.</>}</p>
              {/* Meta requires opt-in before a marketing template, so recipients
                  with no consent on record are held back at send time. Say so
                  here rather than letting the delivery report explain it later. */}
              {!!noConsent && recipientCount !== null && (
                <p className="text-[12px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                  <b>{noConsent.toLocaleString()}</b> have no opt-in on record and will be skipped on a marketing template —
                  {" "}<b>{Math.max(0, recipientCount - noConsent).toLocaleString()}</b> will actually receive it.
                  {" "}Record consent in Contacts, or send a utility/authentication template.
                </p>
              )}
            </div>
          )}
      </section>

      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs font-bold text-slate-400 uppercase">Message (approved template)</p>
          <ChannelSelect value={channelId} onChange={setChannelId} allLabel="Send from: default number" className={`${inp} !py-1.5 text-xs`} />
        </div>
        {!manualTemplate ? (
          <select className={`${inp} w-full`} value={selected ? `${selected.name}|${selected.language}` : ""} onChange={e => pickTemplate(e.target.value)}>
            <option value="">{approved.length ? "Choose an approved template…" : "No approved templates yet — create one in Templates"}</option>
            {approved.map(t => (
              <option key={`${t.name}-${t.language}`} value={`${t.name}|${t.language}`}>
                {t.name} · {t.language} · {t.category}{t.components?.some(c => c.type === "HEADER" && c.format === "IMAGE") ? " · 🖼 image" : ""}
              </option>
            ))}
            <option value="__manual">Other — type a template name manually…</option>
          </select>
        ) : (
          <div className="grid grid-cols-[1fr_7rem_auto] gap-2 items-center">
            <input className={inp} placeholder="template name" value={templateName} onChange={e => setTemplateName(e.target.value)} />
            <input className={inp} placeholder="en_US" value={languageCode} onChange={e => setLanguageCode(e.target.value)} />
            <button onClick={() => { setManualTemplate(false); setTemplateName(""); }} className="text-xs font-bold text-brand-700 hover:underline">use list</button>
          </div>
        )}

        {/* The wrong-number trap, called out where it happens rather than at
            send time. Red, not amber: this is not a warning about something
            risky, it is a send that cannot possibly arrive. */}
        {templateOffAccount && (
          <div className="rounded-control border border-red-200 bg-red-50 px-3 py-2.5 space-y-1">
            <p className="text-[12px] font-bold text-red-700 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              This template isn&apos;t approved on {sendingFromName}
            </p>
            <p className="text-[11.5px] text-red-700/90 leading-relaxed">
              <span className="font-mono font-semibold">{templateName.trim()}</span> belongs to a different
              WhatsApp Business Account. Meta would accept the broadcast and then reject every
              message (#132001) — it would report as sent and arrive nowhere.
              Pick a template from this number&apos;s list above, or switch the number back.
            </p>
          </div>
        )}

        {/* Manual mode can't be checked against the list — that's its purpose —
            so say what will check it instead of implying nothing does. */}
        {manualTemplate && !!templateName.trim() && (
          <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-control px-3 py-2">
            Typed by hand, so it isn&apos;t checked against this number&apos;s list. It&apos;s verified against Meta when you send — if it isn&apos;t approved on {sendingFromName}, the send is refused rather than silently failing.
          </p>
        )}

        {selected && bodyPreview && (
          <div className="bg-canvas rounded-control px-3 py-2 text-xs text-ink-600 whitespace-pre-wrap">{bodyPreview}</div>
        )}

        {selected ? (
          varCount === 0 ? (
            <p className="text-[11px] text-slate-400">This template has no variables — nothing else to fill in.</p>
          ) : (
            <div className="space-y-1.5">
              {varsArr.map((v, i) => (
                <div key={i} className="flex items-center gap-2">
                  <span className="text-xs font-mono text-slate-400 max-w-[9rem] truncate shrink-0" title={varLabel(i)}>{varLabel(i)}</span>
                  <input className={`${inp} flex-1`} placeholder={i === 0 ? "{name} — fills each contact's first name" : `Value for ${varLabel(i)}`} value={v} onChange={e => setVar(i, e.target.value)} />
                </div>
              ))}
              <p className="text-[11px] text-slate-400">Tip: <b>{"{name}"}</b> is replaced with each recipient&apos;s first name automatically.</p>
            </div>
          )
        ) : (
          <textarea className={`${inp} w-full font-mono`} rows={2} placeholder={"Variables, one per line\n{name}"} value={variables} onChange={e => setVariables(e.target.value)} />
        )}

        {(!selected || needsImage) && (
          <div className="space-y-1">
            {needsImage && <p className="text-[11px] font-bold text-amber-600">This template has an image header — an image is required.</p>}
            <div className="flex items-center gap-3">
              <input className={`${inp} flex-1`} placeholder={needsImage ? "Header image URL (required)" : "Header image URL (only if the template has an image header)"} value={headerImageUrl} onChange={e => setHeaderImageUrl(e.target.value)} />
              <ImageUpload onUploaded={setHeaderImageUrl} />
            </div>
          </div>
        )}
        {selected && headerFormat && headerFormat !== "IMAGE" && headerFormat !== "TEXT" && (
          <p className="text-[11px] text-amber-600">This template has a {headerFormat.toLowerCase()} header — broadcasting that header type isn&apos;t supported yet.</p>
        )}
      </section>

      <section className="bg-white rounded-card border border-line p-5 space-y-2">
        <p className="text-xs font-bold text-slate-400 uppercase">When they reply — start a flow <span className="text-slate-300 normal-case font-normal">(optional)</span></p>
        <p className="text-xs text-slate-500">Pick a chatbot flow to run automatically when a recipient replies to this broadcast — a tap on a template button or any message. Their first reply starts it (no trigger keyword needed); it stays armed for 7 days.</p>
        <select className={`${inp} w-full`} value={replyFlowId} onChange={e => setReplyFlowId(e.target.value)}>
          <option value="">No flow — replies go to Live Chat / AI as usual</option>
          {flows.filter(f => f.active).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        {replyFlowId && (() => {
          const f = flows.find(x => x.id === replyFlowId);
          return f ? <p className="text-[11px] text-brand-700 font-semibold">▶ Replies to this broadcast will start <b>{f.name}</b> from its first step.</p> : null;
        })()}
        {flows.filter(f => f.active).length === 0 && <p className="text-[11px] text-amber-600">No active flows yet — build one in the Flows tab first.</p>}
      </section>

      <section className="bg-white rounded-card border border-line p-5 space-y-2">
        <p className="text-xs font-bold text-slate-400 uppercase">Test before sending</p>
        <p className="text-xs text-slate-500">Sends this exact template to one WhatsApp number — not saved as a campaign, contact, or log entry.</p>
        <div className="flex items-center gap-2">
          <input
            className={`${inp} flex-1`} placeholder="919876543210, Name (optional)"
            value={testPhone} onChange={e => setTestPhone(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") sendTest(); }}
          />
          <button onClick={sendTest} disabled={testing} className="shrink-0 px-4 py-2 rounded-control border border-brand-700 text-brand-700 hover:bg-brand-50 text-sm font-bold flex items-center gap-1.5 disabled:opacity-60">
            {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Send test
          </button>
        </div>
        {testMsg && <p className={`text-xs font-semibold ${testMsg.ok ? "text-brand-700" : "text-red-600"}`}>{testMsg.text}</p>}
      </section>

      {error && <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-700">{error}</div>}
      {result && <div className="bg-brand-green/10 border border-brand-green/40 rounded-lg px-4 py-3 text-sm text-brand-dark font-semibold">{result}</div>}

      <button onClick={send} disabled={sending} className="w-full py-3 rounded-card bg-brand-green text-brand-dark font-bold flex items-center justify-center gap-2 disabled:opacity-60">
        {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Send broadcast
      </button>
    </div>
    <BroadcastRail goTo={goTo} preview={previewCard} />
    </div>
  );
}

function ImageUpload({ onUploaded }: { onUploaded: (url: string) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <label className={`flex items-center gap-1.5 px-3 py-2 rounded-lg border border-dashed border-slate-300 text-sm cursor-pointer ${busy ? "opacity-60" : ""}`}>
      {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />} Upload
      <input type="file" accept="image/*" className="hidden" onChange={async e => {
        const f = e.target.files?.[0]; if (!f) return; setBusy(true);
        try { const fd = new FormData(); fd.append("file", f); const r = await fetch("/api/upload", { method: "POST", body: fd }); const d = await r.json(); if (d.url) onUploaded(d.url); } finally { setBusy(false); e.currentTarget.value = ""; }
      }} />
    </label>
  );
}

// ── AI Assistant ───────────────────────────────────────────────────────────────
type KbDoc = { id: string; title: string; sourceType: "pdf" | "docx" | "text" | "url"; status: "processing" | "ready" | "failed"; chunkCount: number; error?: string | null; createdAt: string; lastSyncedAt?: string | null; tag?: string | null };
// Mirrors CrmPushHealth in lib/leadsquared.ts (DB counters, no network probe).
type CrmHealth = {
  configured: boolean;
  state: "ok" | "syncing" | "failing" | "off";
  pending: number; dead: number; held: number;
  lastOkAt: string | null; lastError: string; detail: string;
};
type Conversation = { id: string; phone: string; name?: string | null; status: "active" | "paused" | "escalated"; botEnabled: boolean; lastMessage?: string | null; lastInboundAt?: string | null; lastOutboundAt?: string | null; needsReply?: boolean; labels?: string[]; assignedTo?: string | null; agentId?: string | null; channelId?: string | null; platform?: "whatsapp" | "instagram" | "messenger" | "webchat"; avatarUrl?: string | null; isComment?: boolean; leadPhone?: string | null };

// Avatar that shows the profile image when available, falling back to the
// initial if there's no image or it fails to load (IG image URLs can expire).
function ConvAvatar({ url, label, size = 36 }: { url?: string | null; label: string; size?: number }) {
  const [err, setErr] = useState(false);
  const initial = (label || "?").slice(0, 1).toUpperCase();
  if (url && !err) return <img src={url} alt="" onError={() => setErr(true)} className="rounded-full object-cover bg-canvas" style={{ width: size, height: size }} />;
  return <div className="rounded-full bg-gradient-to-br from-brand-600 to-brand-900 text-white flex items-center justify-center font-bold shrink-0" style={{ width: size, height: size, fontSize: Math.round(size * 0.34) }}>{initial}</div>;
}

const PIPELINE: { icon: React.ReactNode; title: string; desc: string }[] = [
  { icon: <MessageSquare className="w-5 h-5" />, title: "Inbound", desc: "Customer sends a WhatsApp message" },
  { icon: <Database className="w-5 h-5" />, title: "Retrieve", desc: "Search business docs (pgvector) for relevant context" },
  { icon: <Sparkles className="w-5 h-5" />, title: "Draft", desc: "Gemini drafts a reply grounded in that context" },
  { icon: <ShieldCheck className="w-5 h-5" />, title: "Guardrails", desc: "Opt-out, grounding & escalation checks" },
  { icon: <Send className="w-5 h-5" />, title: "Reply", desc: "Delivered on WhatsApp (within 24h window)" },
];

function statusBadge(s: string) {
  const map: Record<string, string> = {
    ready: "bg-brand-green/15 text-brand-dark", active: "bg-brand-green/15 text-brand-dark",
    processing: "bg-amber-100 text-amber-700", paused: "bg-slate-100 text-slate-600",
    failed: "bg-red-100 text-red-700", escalated: "bg-red-100 text-red-700",
  };
  return `px-2 py-0.5 rounded-full text-[11px] font-semibold ${map[s] ?? "bg-slate-100 text-slate-600"}`;
}

function AssistantTab({ goTo }: { goTo: (t: Tab) => void }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [docs, setDocs] = useState<KbDoc[]>([]);
  const [backendReady, setBackendReady] = useState(true);
  // The OKF library. Absent until 0105/0106 are applied, so a failure here is
  // "not set up yet" and must not blank the documents list above it.
  const [review, setReview] = useState<ReviewItem[]>([]);
  const [areas, setAreas] = useState<AreaCount[]>([]);
  const [spine, setSpine] = useState<{ slug: string; title: string }[]>([]);
  const [mismatches, setMismatches] = useState<Mismatch[]>([]);
  const [libraryOn, setLibraryOn] = useState(false);

  const load = useCallback(() => {
    fetch("/api/admin/kb").then(r => { if (!r.ok) throw new Error(); return r.json(); })
      .then(d => { setDocs(d.documents ?? []); setEnabled(d.botEnabled ?? null); setBackendReady(true); })
      .catch(() => setBackendReady(false));
    fetch("/api/admin/kb/concepts").then(r => r.ok ? r.json() : null)
      .then(d => { if (!d || d.error) return; setReview(d.review ?? []); setAreas(d.areas ?? []); setSpine(d.spine ?? []); setLibraryOn(!!d.live); })
      .catch(() => {});
    // Separately, and after: the scan reads every chunk of every document, and
    // the tab should not wait on it to show the documents.
    fetch("/api/admin/kb/concepts?mismatches=1").then(r => r.ok ? r.json() : null)
      .then(d => { if (d && !d.error) setMismatches(d.mismatches ?? []); })
      .catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="flex gap-6 items-start">
    <div className="flex-1 min-w-0 max-w-4xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-extrabold text-brand-dark flex items-center gap-2"><Bot className="w-5 h-5" /> AI Knowledge Base</h2>
          <p className="text-sm text-slate-500">Teach and test the AI here — knowledge base + dry-run testing. Customer conversations live in <b>Live Chat</b>.</p>
        </div>
        <span className={statusBadge(enabled ? "active" : enabled === false ? "paused" : "processing")}>
          {enabled === null ? "status unknown" : enabled ? "● live" : "○ paused"}
        </span>
      </div>

      {!backendReady && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 text-sm text-amber-800">
          <b>Backend not wired yet.</b> This view shows the planned flow. The knowledge base and conversations populate once the assistant backend (migrations + Gemini + webhook) is built — see <code className="bg-amber-100 px-1 rounded">AUTOMATION-PLAN.md</code>.
        </div>
      )}

      {/* Pipeline */}
      <section className="bg-white rounded-card border border-line p-5">
        <p className="text-xs font-bold text-slate-400 uppercase mb-4">How a reply is produced</p>
        <div className="flex items-stretch gap-1 overflow-x-auto">
          {PIPELINE.map((s, i) => (
            <div key={s.title} className="flex items-stretch gap-1 shrink-0">
              <div className="w-36 shrink-0 rounded-lg border border-line bg-slate-50 p-3 flex flex-col gap-1.5">
                <div className="flex items-center gap-2 text-brand-dark font-bold text-sm">{s.icon}{s.title}</div>
                <p className="text-[11px] leading-snug text-slate-500">{s.desc}</p>
              </div>
              {i < PIPELINE.length - 1 && <div className="flex items-center text-slate-300"><ArrowRight className="w-4 h-4" /></div>}
            </div>
          ))}
        </div>
      </section>

      {/* Test the assistant (no WhatsApp send) */}
      <TestAssistantBox />

      {/* The OKF library. Only shown once something has been filed into it —
          before that it is noise on a screen about documents. */}
      {(review.length > 0 || areas.length > 0) && (
        <>
          <KbReviewQueue items={review} onResolved={load} />
          <KbConceptBrowser areas={areas} spine={spine} />
          <KbLibraryActions docs={docs.length} onChanged={load} />
          {!libraryOn && areas.length > 0 && (
            <p className="text-[11px] text-slate-400 -mt-3">
              The library is being built but is not answering yet — replies still come from the documents below.
            </p>
          )}
        </>
      )}

      {review.length === 0 && areas.length === 0 && docs.length > 0 && (
        <KbLibraryActions docs={docs.length} onChanged={load} />
      )}

      {/* Disagreements between uploads exist whether or not the library has
          been built, so this is not gated on it. */}
      {docs.length > 0 && <KbMismatches items={mismatches} />}

      {/* How to organise what you upload — the OKF library's shape */}
      <KbStructureGuide />

      {/* Knowledge base */}
      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-xs font-bold text-slate-400 uppercase">Knowledge base</p>
          <span className="text-xs text-slate-400">{docs.length} document{docs.length === 1 ? "" : "s"}</span>
        </div>
        <KbAddForm onAdded={load} disabled={!backendReady} />
        <div className="divide-y divide-slate-100 border-t border-slate-100 pt-1">
          {docs.map(d => (
            <div key={d.id} className="flex items-center justify-between py-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                {d.sourceType === "url" ? <Globe className="w-4 h-4 text-slate-400 shrink-0" /> : <FileText className="w-4 h-4 text-slate-400 shrink-0" />}
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-brand-dark truncate">{d.title}</p>
                  <p className="text-[11px] text-slate-400">{d.sourceType.toUpperCase()}{d.tag ? ` · #${d.tag}` : ""} · {d.chunkCount} chunks{d.sourceType === "url" ? ` · auto-updates${d.lastSyncedAt ? ` · synced ${new Date(d.lastSyncedAt).toLocaleDateString()}` : ""}` : ""}{d.error ? ` · ${d.error}` : ""}</p>
                </div>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <input className="w-24 border border-line rounded px-1.5 py-0.5 text-[11px] text-ink-700 placeholder:text-ink-300" placeholder="+ topic tag" title="Tag this doc so a flow can use it as primary knowledge (Enter to save)" defaultValue={d.tag ?? ""}
                  onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                  onBlur={e => { const v = e.target.value.trim(); if (v !== (d.tag ?? "")) fetch("/api/admin/kb", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ retag: d.id, tag: v || null }) }).then(load).catch(() => {}); }} />
                <span className={statusBadge(d.status)}>{d.status}</span>
                {d.sourceType === "url" && <button title="Sync now — re-crawl this page" onClick={() => fetch("/api/admin/kb", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ resync: d.id }) }).then(load).catch(() => {})} className="p-1.5 text-slate-400 hover:text-brand-700 hover:bg-brand-50 rounded-lg"><RefreshCw className="w-4 h-4" /></button>}
                <button title="Reprocess — re-chunk &amp; re-embed with the latest smart chunker (no re-upload)" onClick={() => fetch("/api/admin/kb", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reprocess: d.id }) }).then(load).catch(() => {})} className="p-1.5 text-slate-400 hover:text-brand-700 hover:bg-brand-50 rounded-lg"><Sparkles className="w-4 h-4" /></button>
                <button onClick={() => fetch("/api/admin/kb", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: d.id }) }).then(load).catch(() => {})} className="p-1.5 text-red-400 hover:text-red-600 hover:bg-red-50 rounded-lg"><Trash2 className="w-4 h-4" /></button>
              </div>
            </div>
          ))}
          {docs.length === 0 && <p className="text-center text-slate-400 text-sm py-6">No documents yet — add PDFs, text, or a URL above to ground the assistant.</p>}
        </div>
      </section>

    </div>
    <KnowledgeRail goTo={goTo} />
    </div>
  );
}

type ThreadMessage = { id: string; role: "user" | "assistant"; body: string; source: "inbound" | "bot" | "agent"; createdAt: string; channelId?: string | null; mediaUrl?: string | null; mediaType?: string | null; metaMessageId?: string | null };
// One step in a lead's ownership trail (which number owned it, and who moved it).
type OwnerHistoryRow = { id: string; channelId: string | null; changedBy: string; reason: string | null; createdAt: string };
// "20 Aug, 6:21 am" — compact absolute stamp for the ownership trail, where the
// actual date matters more than "3d ago".
const stampShort = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

// WhatsApp's own default quick-react set.
const REACTION_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

// WhatsApp-style day-divider label: Today / Yesterday / weekday (last week) /
// "12 June 2026" for anything older.
function dayLabel(iso: string): string {
  const d = new Date(iso);
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(new Date()) - startOf(d)) / 86400000);
  if (diffDays <= 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return d.toLocaleDateString(undefined, { weekday: "long" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
}
// True when message `i` opens a new calendar day vs. the previous message.
function startsNewDay(messages: { createdAt: string }[], i: number): boolean {
  if (i === 0) return true;
  return new Date(messages[i - 1].createdAt).toDateString() !== new Date(messages[i].createdAt).toDateString();
}

// Turn bare URLs in a plain-text message into clickable links, and let long ones
// wrap instead of overflowing the bubble. Everything else renders verbatim.
// Origin a tracked template button will actually point at. Mirrors
// links.ts#trackingOrigin: the configured site URL when it's a real public
// address, otherwise the host we're being served from — so a stale or
// placeholder NEXT_PUBLIC_SITE_URL never gets shown to the admin as fact.
function trackingPreviewOrigin(): string {
  const configured = (process.env.NEXT_PUBLIC_SITE_URL || "").replace(/\/$/, "");
  const real = configured
    && !/localhost|127\.0\.0\.1/.test(configured)
    && !/your-[a-z-]*(url|broadcaster|domain|app)|example\.com|changeme/i.test(configured);
  if (real) return configured;
  return typeof window === "undefined" ? "https://your-domain" : window.location.origin;
}

const URL_RE = /(https?:\/\/[^\s]+)/g;
function linkify(text: string) {
  const parts = text.split(URL_RE);
  if (parts.length === 1) return text;
  return parts.map((part, i) =>
    /^https?:\/\//.test(part)
      ? <a key={i} href={part} target="_blank" rel="noreferrer" className="underline decoration-1 underline-offset-2 break-all hover:opacity-80">{part}</a>
      : <Fragment key={i}>{part}</Fragment>,
  );
}

// Digits-only phone → a readable "+<digits>" form. Never fabricates a number
// from a sentinel id (wa:<handle> / web:<uuid>) or anything with letters —
// those aren't dialable numbers, so they're returned untouched.
function formatPhone(raw: string): string {
  const s = (raw || "").trim();
  if (/[a-z:]/i.test(s)) return s;
  const d = s.replace(/\D/g, "");
  return d.length >= 8 && d.length <= 15 ? "+" + d : s;
}
// A WhatsApp @username conversation stores its phone as the sentinel "wa:<handle>"
// (see store.ts); show it as @handle.
function isHandle(phone: string): boolean { return (phone || "").startsWith("wa:"); }
// Resolve the channel from the phone sentinel FIRST — a web:<uuid> is web chat
// even if the platform column is null/mis-stored (store.ts defaults null →
// "whatsapp") — then fall back to the platform column.
function contactChannel(c: { phone: string; platform?: string | null }): Platform {
  if ((c.phone || "").startsWith("web:")) return "webchat";
  const p = c.platform ?? "whatsapp";
  return p === "instagram" || p === "messenger" || p === "webchat" ? p : "whatsapp";
}
// A stand-in NAME for someone we have no name for — not a channel name. Kept
// separate from channelLabel() in lib/channel-label.ts, which names the channel
// itself ("WhatsApp", "Facebook Messenger"): the two read almost the same but
// one goes where a person's name goes, and "WhatsApp" is not a person.
function anonymousName(k: Platform): string {
  return k === "instagram" ? "Instagram user" : k === "messenger" ? "Messenger user" : k === "webchat" ? "Website visitor" : "WhatsApp user";
}
// A human name for the contact — never a raw web:<uuid> / IG-scoped id / PSID.
function contactDisplayName(c: { name?: string | null; phone: string; platform?: string | null }): string {
  if (c.name?.trim()) return c.name.trim();
  const k = contactChannel(c);
  if (k === "whatsapp") return isHandle(c.phone) ? "@" + c.phone.slice(3) : formatPhone(c.phone);
  return anonymousName(k);
}
// The sub-line under the name in the chat header: the number / @handle for
// WhatsApp, a friendly channel label (plus any captured phone) otherwise — so
// the raw session id / PSID is never shown to the agent.
function contactSubtitle(c: { phone: string; platform?: string | null; leadPhone?: string | null }): string {
  const k = contactChannel(c);
  if (k === "whatsapp") return isHandle(c.phone) ? "@" + c.phone.slice(3) : formatPhone(c.phone);
  return c.leadPhone ? `${channelShort(k)} · ${formatPhone(c.leadPhone)}` : channelShort(k);
}
// Monospace only when the subtitle is an actual number (a real phone / captured
// lead phone) — not an @handle or a channel label.
function subtitleIsPhone(c: { phone: string; platform?: string | null; leadPhone?: string | null }): boolean {
  const k = contactChannel(c);
  if (k === "whatsapp") return !isHandle(c.phone);
  return !!c.leadPhone;
}

// ── Live Chat: 3-pane chat workspace (list / thread / contact info) ──────────
// LeadSquared push status, shown across the top of Live Chat.
//
// The July 2026 outage ran for a full day before anyone noticed: LeadSquared
// kept answering lead LOOKUPS while rejecting every activity Create, so the
// settings page said "Connected" while nothing reached a single timeline. The
// only honest signal is whether pushes are LANDING, which is what this shows —
// and it shows it where the work happens rather than on a settings page nobody
// opens.
function CrmStatusBar() {
  const [h, setH] = useState<CrmHealth | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch("/api/admin/crm/health").then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setH(d); }).catch(() => {});
  }, []);

  // Once the CRM side is fixed, held conversations are still parked up to 24h
  // out by the permanent-failure backoff. This pulls them all back to due-now so
  // the next cron tick clears the backlog instead of trickling it over a day.
  async function retryNow() {
    setRetrying(true); setNote(null);
    try {
      const d = await fetch("/api/admin/crm/health", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "retry" }),
      }).then(r => r.json());
      if (d.success) {
        setNote(`${d.released} queued for immediate retry`);
        if (d.health) setH(d.health);
      } else setNote(d.error || "Retry failed");
    } catch { setNote("Connection error"); }
    finally { setRetrying(false); }
  }

  useEffect(() => {
    // Slower than the 10s conversation poll: sync state changes on the cron's
    // cadence, not the customer's, so a faster poll would only add load.
    const t = setInterval(() => { if (!document.hidden) load(); }, 30_000);
    return () => clearInterval(t);
  }, []);

  // Nothing to say before the first response, and nothing worth nagging about
  // on a workspace that doesn't use LeadSquared at all.
  if (!h || h.state === "off") return null;

  const tone = {
    ok:      { dot: "bg-emerald-500", text: "text-ink-600",    bg: "bg-emerald-50/60 border-emerald-100" },
    syncing: { dot: "bg-amber-500",   text: "text-amber-800",  bg: "bg-amber-50 border-amber-200" },
    failing: { dot: "bg-red-500",     text: "text-red-800",    bg: "bg-red-50 border-red-200" },
  }[h.state === "ok" ? "ok" : h.state === "syncing" ? "syncing" : "failing"];

  return (
    <div className={`shrink-0 flex items-center gap-2 px-4 py-1.5 border-b text-[12px] ${tone.bg}`}>
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tone.dot} ${h.state === "failing" ? "animate-pulse" : ""}`} />
      <span className="font-bold text-ink-900 shrink-0">LeadSquared</span>
      <span className={`${tone.text} truncate`}>{h.detail}</span>
      {/* Dead pushes never retry themselves — they are the part a person has to
          act on, so they get their own count rather than hiding inside detail. */}
      {note && <span className="shrink-0 text-ink-500">· {note}</span>}
      {h.held > 0 && (
        <button
          onClick={retryNow}
          disabled={retrying}
          title="Release every held conversation so the next sync retries them immediately"
          className="ml-auto shrink-0 px-2 py-0.5 rounded-control border border-current/25 font-bold hover:bg-white/60 disabled:opacity-50"
        >
          {retrying ? "Retrying…" : `Retry ${h.held} now`}
        </button>
      )}
      {h.held === 0 && h.dead > 0 && (
        <span className="ml-auto shrink-0 font-bold text-red-700">{h.dead} gave up</span>
      )}
      {h.held === 0 && h.dead === 0 && h.lastOkAt && (
        <span className="ml-auto shrink-0 text-ink-400" title={new Date(h.lastOkAt).toLocaleString()}>
          last push {agoShort(h.lastOkAt)}
        </span>
      )}
    </div>
  );
}

// Compact relative time for the status bar ("3m", "2h", "4d").
function agoShort(iso: string): string {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (!Number.isFinite(mins) || mins < 0) return "just now";
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  if (mins < 24 * 60) return `${Math.floor(mins / 60)}h ago`;
  return `${Math.floor(mins / (24 * 60))}d ago`;
}

// "in 8m" / "now" — the mirror of agoShort for a deadline that hasn't passed.
// A due time already behind us means the flush just hasn't reached this row
// yet, which is "any moment now", not a negative number.
function untilShort(iso: string | null): string {
  if (!iso) return "";
  const mins = Math.round((new Date(iso).getTime() - Date.now()) / 60000);
  if (!Number.isFinite(mins) || mins <= 0) return "any moment";
  if (mins < 60) return `in ${mins}m`;
  if (mins < 24 * 60) return `in ${Math.floor(mins / 60)}h`;
  return `in ${Math.floor(mins / (24 * 60))}d`;
}

type CrmChatMap = Record<string, ChatCrmStatus>;

// Which buffer row belongs to this conversation.
//
// Tries several identities because one conversation can be reached by more than
// one: a WhatsApp chat is its phone, an Instagram lead who later shared a number
// is buffered under that number, and a phone-less IG lead is buffered under its
// handle. First hit wins; no hit means nothing is waiting, which is the "clear"
// state rather than "unknown".
function crmStatusFor(c: Conversation, map: CrmChatMap): ChatCrmStatus {
  const handle = c.name && c.name.startsWith("@") ? `handle:${c.name}` : null;
  for (const id of [c.phone, c.leadPhone, handle]) {
    const k = crmChatKey(id);
    if (k && map[k]) return map[k];
  }
  return { state: "clear", attempts: 0, dueAt: null };
}

// What each state means in words, so the dot and the pill can never drift apart.
function crmChatCopy(s: ChatCrmStatus, lastError: string): { tone: string; label: string; title: string } {
  switch (s.state) {
    case "held":
      return {
        tone: "bg-red-500", label: "Not syncing",
        title: `This chat is NOT reaching LeadSquared — ${s.attempts} failed attempt${s.attempts === 1 ? "" : "s"}, next try ${untilShort(s.dueAt)}.${lastError ? `\n\n${lastError}` : ""}`,
      };
    case "dead":
      return {
        tone: "bg-red-600", label: "Gave up",
        title: "LeadSquared pushes for this chat were abandoned after repeated failures. Nothing will retry on its own.",
      };
    case "queued":
      return {
        tone: "bg-amber-500", label: "Queued",
        // Not a fault: messages are batched into ONE timeline note per session
        // rather than one per message, so a live chat is SUPPOSED to sit here.
        title: `Waiting to post to LeadSquared. Messages are combined into one timeline note once the chat goes quiet — posts ${untilShort(s.dueAt)}.`,
      };
    default:
      return {
        tone: "bg-emerald-500", label: "Synced",
        title: "Nothing is waiting to reach LeadSquared for this chat — every message has been posted.",
      };
  }
}

// Compact marker for the conversation list: one dot per row, no text, so 100
// chats stay scannable and the eye only stops on the red ones.
function CrmChatDot({ status, lastError }: { status: ChatCrmStatus; lastError: string }) {
  const { tone, title } = crmChatCopy(status, lastError);
  return (
    <span
      title={title}
      className={`w-2 h-2 rounded-full shrink-0 ${tone} ${status.state === "held" || status.state === "dead" ? "animate-pulse" : ""}`}
    />
  );
}

// Spelled-out version for the open chat's header, where there is room to say
// which system this is and there is only one conversation to describe.
function CrmChatPill({ status, lastError }: { status: ChatCrmStatus; lastError: string }) {
  const { tone, label, title } = crmChatCopy(status, lastError);
  const bg = status.state === "clear" ? "bg-emerald-50 text-emerald-800 border-emerald-200"
    : status.state === "queued" ? "bg-amber-50 text-amber-800 border-amber-200"
    : "bg-red-50 text-red-700 border-red-200";
  return (
    <span title={title} className={`shrink-0 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10px] font-bold ${bg}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${tone}`} />
      LSQ · {label}
    </span>
  );
}

function LiveChatTab({ goTo, intent, clearIntent }: { goTo: GoTo; intent: ChatIntent | null; clearIntent: () => void }) {
  const [convos, setConvos] = useState<Conversation[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "needs_reply" | "escalated" | "bot_off">("all");
  const [platform, setPlatform] = useState<"all" | "whatsapp" | "instagram" | "messenger" | "webchat">("all");
  // Narrow further to ONE number/account/Page of the selected platform — only
  // shown when that platform has 2+ connected channels.
  const [channelFilter, setChannelFilter] = useState<string | null>(null);
  // Set when the signed-in member is pinned to one team (0073) — the inbox then
  // only ever contains that team's numbers, and we say so rather than letting it
  // look like chats went missing.
  const [scopedTeam, setScopedTeam] = useState<Team | null>(null);
  // phone → pipeline stage, batched by the conversations endpoint so the inbox
  // can show WHERE each lead is, not only which number it arrived on.
  const [stages, setStages] = useState<Record<string, { name: string; color: string | null; isWon: boolean; isLost: boolean }>>({});
  const [stageFilter, setStageFilter] = useState<string>("");
  const channelList = useChannelList();
  const [view, setView] = useState<"chats" | "comments">("chats");
  const [search, setSearch] = useState("");
  const [pendingPhone, setPendingPhone] = useState<string | null>(null);   // deep-link: open this person once loaded

  // The number filter goes to the SERVER, not the browser. This endpoint
  // returns at most 150 conversations ordered by recency, and two WhatsApp
  // numbers alone hold 700+ — so filtering client-side would search only the
  // newest page and quietly hide the rest of that number's chats. Refetching on
  // change also means the counts and the list agree.
  const load = useCallback(() => {
    const qs = channelFilter ? `?channelId=${encodeURIComponent(channelFilter)}` : "";
    fetch(`/api/admin/conversations${qs}`).then(r => r.ok ? r.json() : { conversations: [] })
      .then(d => { setConvos(d.conversations ?? []); setStages(d.stages ?? {}); setScopedTeam(d.scopedToTeam ?? null); }).catch(() => {});
  }, [channelFilter]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) load(); }, 10_000);
    // The poll skips hidden tabs, so coming back to one left the list showing
    // whatever was true when it was last visible for up to another 10s. Fetch
    // on the way back in: that gap is exactly when the inbox looks frozen.
    const wake = () => { if (!document.hidden) load(); };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, [load]);

  // Per-chat CRM markers. Polled a third as often as the conversations: this
  // state moves on the flush cron's cadence, not the customer's, so matching the
  // 10s message poll would only add load for no extra freshness.
  const [crmChats, setCrmChats] = useState<CrmChatMap>({});
  const [crmOn, setCrmOn] = useState(false);
  const [crmErr, setCrmErr] = useState("");
  useEffect(() => {
    const pull = () => fetch("/api/admin/crm/chat-status").then(r => r.ok ? r.json() : null)
      .then(d => { if (!d) return; setCrmOn(!!d.configured); setCrmChats(d.statuses ?? {}); setCrmErr(d.lastError ?? ""); })
      .catch(() => {});
    pull();
    const t = setInterval(() => { if (!document.hidden) pull(); }, 30_000);
    return () => clearInterval(t);
  }, []);

  // Apply a deep-link intent on arrival (Home cards / Pipeline / Contacts).
  // Opening a specific person clears any filter so their chat can't be hidden.
  useEffect(() => {
    if (!intent) return;
    if (intent.openPhone) { setPendingPhone(intent.openPhone); setView("chats"); setPlatform("all"); setChannelFilter(null); setFilter("all"); }
    else { if (intent.view) setView(intent.view); if (intent.platform) { setPlatform(intent.platform); setChannelFilter(null); } if (intent.filter) setFilter(intent.filter); }
    clearIntent();
  }, [intent, clearIntent]);

  // Once conversations are loaded, open the deep-linked person (match by number).
  useEffect(() => {
    if (!pendingPhone || convos.length === 0) return;
    const norm = (p: string) => (p || "").replace(/\D/g, "").slice(-10);
    const match = convos.find(c => norm(c.phone) === norm(pendingPhone));
    if (match) setSelected(match.id);
    setPendingPhone(null);   // resolved (found or not) — stop retrying on each refresh
  }, [pendingPhone, convos]);

  const q = search.trim().toLowerCase();
  const onPlatform = (c: Conversation, p: "whatsapp" | "instagram" | "messenger" | "webchat") => (c.platform ?? "whatsapp") === p;
  // Split comment threads (IG comment → AI reply) from real DM chats.
  const chatsCount = convos.filter(c => !c.isComment).length;
  const commentsCount = convos.filter(c => !!c.isComment).length;
  const inView = convos.filter(c => view === "comments" ? !!c.isComment : !c.isComment);
  const visible = inView
    .filter(c => platform === "all" ? true : onPlatform(c, platform))
    // Belt-and-braces only: the server already applied this. Kept so a list
    // still in flight from the previous number can't flash the wrong chats.
    .filter(c => !channelFilter || c.channelId === channelFilter)
    .filter(c => !stageFilter || (stageFilter === "__none" ? !stages[c.phone] : stages[c.phone]?.name === stageFilter))
    .filter(c => filter === "all" ? true : filter === "needs_reply" ? !!c.needsReply : filter === "escalated" ? c.status === "escalated" : !c.botEnabled)
    .filter(c => !q || (c.name ?? "").toLowerCase().includes(q) || c.phone.includes(q));
  const platformChannels = platform === "all" ? [] : channelList.filter(c => (c.kind ?? "whatsapp") === platform);
  // The number picker's options: every channel on "All", otherwise just the
  // selected platform's. Built from channelList (what is CONNECTED) rather than
  // from the loaded conversations, so a number with no chats yet is still
  // selectable — otherwise a new ops number would be invisible until its first
  // message, which is exactly when you want to check it.
  const numberOptions = platform === "all" ? channelList : platformChannels;
  // Stage names actually present in the loaded page, so the picker never offers
  // a stage that would return an empty list.
  const stageNames = [...new Set(inView.map(c => stages[c.phone]?.name).filter(Boolean))] as string[];
  const numberGroups = (() => {
    const order: (Team | null)[] = [...TEAMS, null];
    return order
      .map(t => [t, numberOptions.filter(c => (c.team ?? null) === t)] as const)
      .filter(([, chans]) => chans.length > 0);
  })();
  const waCount = inView.filter(c => onPlatform(c, "whatsapp")).length;
  const igCount = inView.filter(c => onPlatform(c, "instagram")).length;
  const fbCount = inView.filter(c => onPlatform(c, "messenger")).length;
  const wcCount = inView.filter(c => onPlatform(c, "webchat")).length;

  // When the chat was last TOUCHED — a message in either direction. Stamping
  // the row with the inbound time alone read as "13h" on a chat a counsellor
  // had replied to twenty minutes earlier, because that was when the customer
  // had last written. The preview line underneath already showed that reply,
  // so the row contradicted itself.
  const lastTouch = (c: Conversation) => {
    const t = Math.max(
      c.lastInboundAt ? Date.parse(c.lastInboundAt) : 0,
      c.lastOutboundAt ? Date.parse(c.lastOutboundAt) : 0,
    );
    return t ? new Date(t).toISOString() : null;
  };

  const timeAgo = (iso: string | null) => {
    if (!iso) return "";
    const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
    if (mins < 1) return "now";
    if (mins < 60) return `${mins}m`;
    if (mins < 24 * 60) return `${Math.floor(mins / 60)}h`;
    return `${Math.floor(mins / (24 * 60))}d`;
  };

  return (
    <div className="-m-6 h-[calc(100vh-64px)] flex flex-col bg-white overflow-hidden">
      <CrmStatusBar />
      <div className="flex-1 flex min-h-0">
      {/* Conversation list */}
      <aside className="w-80 shrink-0 border-r border-line flex flex-col min-h-0">
        <div className="p-4 pb-3 space-y-3 border-b border-line">
          <p className="text-[15px] font-bold text-ink-900">{view === "comments" ? "Comments" : "Live Chat"} <span className="text-xs font-normal text-ink-400">({visible.length})</span></p>
          {/* Chats vs Comments — comment threads (IG comment → AI reply) live in
              their own section so they don't clutter real DM conversations. */}
          <div className="flex gap-1 p-0.5 bg-canvas rounded-control">
            {([["chats", "Chats", chatsCount], ["comments", "Comments", commentsCount]] as const).map(([k, label, n]) => (
              <button key={k} onClick={() => { setView(k); setSelected(null); setPlatform("all"); }} className={`flex-1 px-2 py-1.5 rounded-[7px] text-[12px] font-bold flex items-center justify-center gap-1.5 transition-colors ${view === k ? "bg-white shadow-sm text-ink-900" : "text-ink-400 hover:text-ink-600"}`}>
                {k === "chats" ? <MessageSquare className="w-3 h-3" /> : <MessageCircle className="w-3 h-3 text-ink-500" />}
                {label} <span className="opacity-60">{n}</span>
              </button>
            ))}
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-ink-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input className="w-full border border-line rounded-control pl-8 pr-3 py-2 text-sm bg-canvas text-ink-900 placeholder:text-ink-400" placeholder="Search name or number" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          {/* Platform toggle — only for Chats; comments are Instagram-only. */}
          {view === "chats" && (
          <div className="flex flex-wrap gap-1 p-0.5 bg-canvas rounded-control">
            {([
              ["all", "All", inView.length],
              ["whatsapp", "WhatsApp", waCount],
              ["instagram", "Instagram", igCount],
              // All channels always show (like WhatsApp/Instagram) so a connected
              // channel is visible even before its first conversation lands.
              ["messenger", "Facebook", fbCount],
              ["webchat", "Web chat", wcCount],
            ] as const).map(([k, label, n]) => (
              <button key={k} onClick={() => { setPlatform(k); setChannelFilter(null); }} className={`flex-1 min-w-[68px] px-2 py-1.5 rounded-[7px] text-[11px] font-bold flex items-center justify-center gap-1 transition-colors ${platform === k ? "bg-white shadow-sm text-ink-900" : "text-ink-400 hover:text-ink-600"}`}>
                {k === "whatsapp" && <MessageCircle className="w-3 h-3 text-green-600" />}
                {k === "instagram" && <Instagram className="w-3 h-3 text-pink-600" />}
                {k === "messenger" && <Facebook className="w-3 h-3 text-blue-600" />}
                {k === "webchat" && <MessageSquare className="w-3 h-3 text-brand-700" />}
                {label} <span className="opacity-60">{n}</span>
              </button>
            ))}
          </div>
          )}
          {/* Which specific number/account/Page. Previously this only appeared
              once a platform was selected, so there was no way to jump straight
              to one number from the "All" view — the thing you actually want
              when marketing, sales and ops share an inbox. Now it is always
              available, and grouped by team so the funnel phases are visible. */}
          {numberOptions.length > 1 && (
            <select className={`${inp} w-full !py-1.5 text-xs`} value={channelFilter ?? ""} onChange={e => { setChannelFilter(e.target.value || null); setSelected(null); }}
              title="Show only the chats that arrived on one number, account or Page">
              <option value="">{platform === "instagram" ? "All accounts" : platform === "messenger" ? "All Pages" : platform === "webchat" ? "All sites" : platform === "whatsapp" ? "All numbers" : "All numbers & accounts"}</option>
              {numberGroups.map(([team, chans]) => (
                <optgroup key={team ?? "unassigned"} label={team ? TEAM_LABELS[team] : "No team assigned"}>
                  {chans.map(c => <option key={c.id} value={c.id}>{c.name}{platform === "all" ? ` · ${channelShort((c.kind ?? "whatsapp") as Platform)}` : ""}</option>)}
                </optgroup>
              ))}
            </select>
          )}
          {/* A pinned member's inbox is a subset by design. Saying so stops it
              reading as missing data — the failure mode this whole split risks. */}
          {scopedTeam && (
            <p className="text-[11px] text-blue-700 bg-blue-50 rounded-control px-2.5 py-1.5">
              Showing the <b>{TEAM_SHORT[scopedTeam]}</b> team&apos;s numbers only. Other teams&apos; chats are handled in their own inbox.
            </p>
          )}
          {/* Pipeline stage — the "where is this lead" axis, next to the "which
              number" one. Stages come from the Pipeline tab, so this needs no
              configuration of its own. */}
          {stageNames.length > 0 && (
            <select className={`${inp} w-full !py-1.5 text-xs`} value={stageFilter} onChange={e => { setStageFilter(e.target.value); setSelected(null); }}
              title="Show only leads sitting at one pipeline stage">
              <option value="">All stages</option>
              {stageNames.map(n => <option key={n} value={n}>Stage: {n}</option>)}
              <option value="__none">No stage set</option>
            </select>
          )}
          <div className="flex gap-1 flex-wrap">
            {([["all", "All"], ["needs_reply", "Needs reply"], ["escalated", "Escalated"], ["bot_off", "Human"]] as const).map(([k, label]) => (
              <button key={k} onClick={() => setFilter(k)} className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${filter === k ? "bg-ink-950 text-white" : "bg-canvas text-ink-400 hover:text-ink-600"}`}>{label}</button>
            ))}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">
          {visible.map(c => (
            <button key={c.id} onClick={() => setSelected(c.id)}
              className={`w-full flex items-start gap-3 px-4 py-3 text-left border-b border-line/60 transition-colors ${selected === c.id ? "bg-brand-50" : "hover:bg-canvas"}`}>
              <div className="relative shrink-0 mt-0.5">
                <ConvAvatar url={c.avatarUrl} label={contactDisplayName(c)} size={36} />
                <span className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full bg-white border border-line flex items-center justify-center" title={c.platform === "instagram" ? "Instagram" : c.platform === "messenger" ? "Facebook Messenger" : c.platform === "webchat" ? "Website chat" : "WhatsApp"}>
                  {c.platform === "instagram" ? <Instagram className="w-2.5 h-2.5 text-pink-600" />
                    : c.platform === "messenger" ? <Facebook className="w-2.5 h-2.5 text-blue-600" />
                    : c.platform === "webchat" ? <MessageSquare className="w-2.5 h-2.5 text-brand-700" />
                    : <MessageCircle className="w-2.5 h-2.5 text-green-600" />}
                </span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[13px] font-semibold text-ink-900 truncate">{contactDisplayName(c)}</p>
                  {/* Whether THIS chat's messages are reaching LeadSquared.
                      Hidden entirely when LeadSquared isn't configured, so a
                      workspace that doesn't use it sees no unexplained dots. */}
                  {crmOn && <CrmChatDot status={crmStatusFor(c, crmChats)} lastError={crmErr} />}
                  <span className="text-[10px] text-ink-400 shrink-0">{timeAgo(lastTouch(c))}</span>
                </div>
                <p className="text-[12px] text-ink-400 truncate">{c.lastMessage ?? "—"}</p>
                <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                  {c.needsReply && <span className="w-2 h-2 rounded-full bg-brand-500" title="awaiting reply" />}
                  {c.status === "escalated" && <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-red-50 text-red-600">ESCALATED</span>}
                  {!c.botEnabled && <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-canvas text-ink-400">BOT OFF</span>}
                  {stages[c.phone] && (
                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full"
                      style={{ backgroundColor: `${stages[c.phone].color ?? "#64748b"}1a`, color: stages[c.phone].color ?? "#64748b" }}
                      title={`Pipeline stage: ${stages[c.phone].name}`}>{stages[c.phone].name.toUpperCase()}</span>
                  )}
                  {c.assignedTo && <span className="text-[9px] font-bold text-brand-700 truncate">@{c.assignedTo}</span>}
                </div>
              </div>
            </button>
          ))}
          {visible.length === 0 && <p className="text-center text-ink-400 text-sm py-10">No conversations{q || filter !== "all" ? " match this filter" : " yet"}.</p>}
        </div>
      </aside>

      {selected
        ? <ChatView key={selected} id={selected} onChanged={load} goTo={goTo}
                    crm={crmOn ? crmChats : null} crmError={crmErr} />
        : (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 text-ink-400 bg-canvas/40">
            <div className="w-14 h-14 rounded-full bg-brand-50 text-brand-700 flex items-center justify-center"><MessageSquare className="w-6 h-6" /></div>
            <p className="text-sm font-medium">Select a conversation to start chatting</p>
          </div>
        )}
      </div>
    </div>
  );
}

// Send an approved template from Live Chat — the ONLY message type Meta allows
// outside the 24h window. Scoped to APPROVED templates with no media header and
// no header variable (sendTemplateSingle only fills BODY {{n}}); richer
// templates (media headers etc.) are sent from the Broadcast tab.
function TemplateComposer({ channelId, busy, onSend, onClose }: {
  channelId?: string | null;
  busy: boolean;
  onSend: (p: { templateName: string; languageCode: string; bodyParams: string[]; preview: string }) => void;
  onClose: () => void;
}) {
  type Tpl = { name: string; status: string; language: string; category: string; components?: { type: string; format?: string; text?: string }[] };
  const [tpls, setTpls] = useState<Tpl[]>([]);
  const [loading, setLoading] = useState(true);
  const [selKey, setSelKey] = useState("");          // `${name}|${language}`
  const [vars, setVars] = useState<string[]>([]);

  useEffect(() => {
    setLoading(true);
    fetch(`/api/admin/templates${channelId ? `?channelId=${channelId}` : ""}`)
      .then(r => r.json()).then(d => setTpls(d.templates ?? [])).catch(() => setTpls([]))
      .finally(() => setLoading(false));
  }, [channelId]);

  const bodyText = (t: Tpl) => t.components?.find(c => c.type === "BODY")?.text ?? "";
  const varsOf = (t: Tpl) => Math.max(0, ...(bodyText(t).match(/\{\{(\d+)\}\}/g) ?? []).map(m => parseInt(m.replace(/\D/g, ""), 10)));
  // Quick-sendable: no media header, no header variable (we only fill BODY {{n}}).
  const sendable = (t: Tpl) => {
    const h = t.components?.find(c => c.type === "HEADER");
    if (h?.format && h.format !== "TEXT") return false;
    if (h && /\{\{\d+\}\}/.test(h.text ?? "")) return false;
    return true;
  };
  const approved = tpls.filter(t => t.status === "APPROVED");
  const usable = approved.filter(sendable);
  const hiddenCount = approved.length - usable.length;
  const selected = usable.find(t => `${t.name}|${t.language}` === selKey);
  const varCount = selected ? varsOf(selected) : 0;

  function pick(k: string) {
    setSelKey(k);
    const t = usable.find(x => `${x.name}|${x.language}` === k);
    setVars(Array(t ? varsOf(t) : 0).fill(""));
  }
  function preview(): string {
    if (!selected) return "";
    return bodyText(selected).replace(/\{\{(\d+)\}\}/g, (_, d) => vars[Number(d) - 1]?.trim() || `{{${d}}}`);
  }
  const filled = varCount === 0 || vars.slice(0, varCount).every(v => v.trim());

  return (
    <div className="border border-line rounded-control bg-canvas/60 p-3 space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-bold text-ink-600 uppercase tracking-[0.06em] flex items-center gap-1.5"><LayoutTemplate className="w-3.5 h-3.5" /> Send approved template</p>
        <button onClick={onClose} className="text-ink-400 hover:text-ink-900"><X className="w-4 h-4" /></button>
      </div>
      {loading ? (
        <p className="text-[11px] text-ink-400 flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading templates…</p>
      ) : usable.length === 0 ? (
        <p className="text-[11px] text-ink-400">No quick-sendable approved templates{hiddenCount > 0 ? ` (${hiddenCount} with media headers — use the Broadcast tab)` : ""}. Create one in the <b>Templates</b> tab.</p>
      ) : (
        <>
          <select className={`${inp} w-full`} value={selKey} onChange={e => pick(e.target.value)}>
            <option value="">Choose a template…</option>
            {usable.map(t => <option key={`${t.name}|${t.language}`} value={`${t.name}|${t.language}`}>{t.name} · {t.language} · {t.category}</option>)}
          </select>
          {selected && varCount > 0 && (
            <div className="space-y-1.5">
              {Array.from({ length: varCount }).map((_, i) => (
                <input key={i} className={`${inp} w-full text-xs`} placeholder={`Value for {{${i + 1}}}`} value={vars[i] ?? ""} onChange={e => setVars(prev => { const next = [...prev]; next[i] = e.target.value; return next; })} />
              ))}
            </div>
          )}
          {selected && <p className="text-[12px] text-ink-600 bg-white border border-line rounded-control px-2.5 py-1.5 whitespace-pre-wrap break-words">{preview()}</p>}
          {hiddenCount > 0 && <p className="text-[10px] text-ink-400">{hiddenCount} template{hiddenCount > 1 ? "s" : ""} with media headers hidden — send those from the Broadcast tab.</p>}
          <div className="flex items-center justify-end">
            <button
              onClick={() => selected && onSend({ templateName: selected.name, languageCode: selected.language, bodyParams: vars.slice(0, varCount).map(v => v.trim()), preview: preview() })}
              disabled={busy || !selected || !filled}
              className="px-3.5 py-2 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-sm font-bold disabled:opacity-60 flex items-center gap-1.5">
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <><Send className="w-4 h-4" /> Send template</>}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// Middle thread + right contact-info pane for one conversation.
function ChatView({ id, onChanged, goTo, crm, crmError }: { id: string; onChanged: () => void; goTo: (t: Tab) => void; crm?: CrmChatMap | null; crmError?: string }) {
  const [conv, setConv] = useState<Conversation | null>(null);
  const [showProfile, setShowProfile] = useState(false);
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  // Per-message channel log: when the customer has talked to MORE THAN ONE of
  // our numbers/accounts, label each message with the number it went through.
  const channelList = useChannelList();
  const channelName = (cid?: string | null) => channelList.find(c => c.id === cid)?.name ?? null;
  const multiChannelThread = new Set(messages.map(m => m.channelId).filter(Boolean)).size > 1;
  // Ownership trail: where the lead came from and who has held it since.
  const [ownerHistory, setOwnerHistory] = useState<OwnerHistoryRow[]>([]);
  // Broadcast batches this lead is in, so an agent can add them to one straight
  // from the chat instead of going hunting in Contacts.
  const [leadBatches, setLeadBatches] = useState<{ id: string; name: string }[]>([]);
  const [allBatches, setAllBatches] = useState<AudienceBatch[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  // The customer is free to message any of our numbers, but ownership is sticky
  // — so flag it when their latest message landed somewhere other than the
  // owner, since that's where a reply would NOT go.
  const lastChannelMsg = [...messages].reverse().find(m => m.channelId);
  const offOwnerChannel = conv?.channelId && lastChannelMsg?.channelId && lastChannelMsg.channelId !== conv.channelId
    ? lastChannelMsg.channelId : null;
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [showButtons, setShowButtons] = useState(false);
  const [btns, setBtns] = useState<string[]>(["", "", ""]);
  const [quickReplies, setQuickReplies] = useState<{ id: string; shortcut: string; body: string }[]>([]);
  const [showQuick, setShowQuick] = useState(false);
  const [labelInput, setLabelInput] = useState("");
  const [team, setTeam] = useState<{ name: string; email: string; title: string }[]>([]);
  const [aiPrompts, setAiPrompts] = useState<{ id: string; name: string; active: boolean }[]>([]);
  const [showAssist, setShowAssist] = useState(false);
  const [assisting, setAssisting] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const [aiAgents, setAiAgents] = useState<{ id: string; name: string; active: boolean }[]>([]);
  const [actError, setActError] = useState("");
  // Outcome of a hand-off / CRM owner sync. Kept apart from actError because
  // both succeed loudly: handing a lead to another team REMOVES this chat from
  // the sender's inbox, and a sync that decides to move nothing still has to
  // say why, or it reads as a dead button.
  const [handNotice, setHandNotice] = useState("");
  const [showTemplate, setShowTemplate] = useState(false);
  const [reactMsgId, setReactMsgId] = useState<string | null>(null);
  const [canned, setCanned] = useState<{ id: string; label: string; stage?: string }[]>([]);
  useEffect(() => { fetch("/api/admin/canned").then(r => r.json()).then(d => setCanned(d.canned ?? [])).catch(() => {}); }, []);
  const [contact, setContact] = useState<{ email: string | null; tags: string[]; attributes: Record<string, string> } | null>(null);
  const [crmSourceSnap, setCrmSourceSnap] = useState<{ configured: boolean; lead: { source: string | null } | null } | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const prevCount = useRef(0);

  const load = useCallback(() => {
    fetch(`/api/admin/conversations/${id}`).then(r => r.json()).then(d => { setConv(d.conversation ?? null); setMessages(d.messages ?? []); setOwnerHistory(d.ownerHistory ?? []); setLeadBatches(d.batches ?? []); }).catch(() => {});
  }, [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    fetch("/api/admin/batches").then(r => r.json()).then(d => setAllBatches(d.batches ?? [])).catch(() => {});
  }, []);

  async function leadBatchAction(action: "addToBatch" | "removeFromBatch", batchId: string, label: string) {
    setBatchBusy(true); setActError("");
    try {
      const res = await fetch(`/api/admin/conversations/${id}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, batchId }),
      });
      const d = await res.json();
      if (!res.ok) { setActError(d.error || "That didn't work."); return; }
      // The server owns the truth (and reports "already a member"), so re-read
      // rather than guessing the new state here.
      if (d.alreadyIn) setActError(`Already in ${label}.`);
      load();
    } finally { setBatchBusy(false); }
  }
  // Live thread: poll every 4s so inbound messages, AI replies, and flow
  // sends appear without a manual refresh — and immediately on returning to
  // the tab, since the poll skips hidden ones and the chat is stalest at
  // exactly the moment somebody looks at it again.
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) load(); }, 4_000);
    const wake = () => { if (!document.hidden) load(); };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, [load]);
  // Contact card (tags + attributes collected by flows/forms/AI functions).
  // Web-chat/IG conversations are keyed by an opaque id, not a phone — their
  // contact record lives under the CAPTURED number (lead_phone), so look that
  // up first; WhatsApp chats keep using their own number.
  useEffect(() => {
    const key = conv?.leadPhone || conv?.phone;
    if (!key) return;
    fetch(`/api/admin/contacts?search=${encodeURIComponent(key)}&limit=1`).then(r => r.json())
      .then(d => { const c = (d.contacts ?? [])[0]; setContact(c ? { email: c.email, tags: c.tags ?? [], attributes: c.attributes ?? {} } : null); })
      .catch(() => {});
    setCrmSourceSnap(null);
    fetch(`/api/admin/contacts/crm?phone=${encodeURIComponent(key)}`).then(r => r.json()).then(setCrmSourceSnap).catch(() => {});
  }, [conv?.phone, conv?.leadPhone]);
  // Stick to the bottom when new messages arrive (jump on first paint).
  useEffect(() => {
    if (messages.length !== prevCount.current) {
      bottomRef.current?.scrollIntoView({ behavior: prevCount.current === 0 ? "auto" : "smooth" });
      prevCount.current = messages.length;
    }
  }, [messages.length]);
  useEffect(() => { fetch("/api/admin/quick-replies").then(r => r.json()).then(d => setQuickReplies(d.quickReplies ?? [])).catch(() => {}); }, []);
  useEffect(() => { fetch("/api/admin/team/members").then(r => r.json()).then(d => setTeam(d.members ?? [])).catch(() => {}); }, []);
  useEffect(() => { fetch("/api/admin/ai/prompts").then(r => r.json()).then(d => setAiPrompts((d.prompts ?? []).filter((p: { active: boolean }) => p.active))).catch(() => {}); }, []);
  useEffect(() => { fetch("/api/admin/ai/agents").then(r => r.json()).then(d => setAiAgents(d.agents ?? [])).catch(() => {}); }, []);

  async function applyAssist(promptId: string) {
    if (!reply.trim()) return;
    setAssisting(true);
    try {
      const d = await fetch("/api/admin/ai/transform", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ promptId, text: reply }) }).then(r => r.json());
      if (d.result) setReply(d.result);
    } finally { setAssisting(false); setShowAssist(false); }
  }

  // Draft a fresh reply from the knowledge base + this conversation (the same
  // grounded pipeline the bot uses), and drop it into the box for review/edit.
  // Unlike ✨ (which rewrites what you typed), this writes from scratch.
  async function draftReply() {
    setDrafting(true); setActError("");
    try {
      const res = await fetch(`/api/admin/conversations/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "suggest" }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setActError(d.error ?? `Couldn't draft a reply (HTTP ${res.status})`); return; }
      if (d.suggestion?.trim()) setReply(d.suggestion.trim());
      else setActError("Nothing in the knowledge base to draft from — type your own reply.");
    } catch { setActError("Could not reach the server"); }
    finally { setDrafting(false); }
  }

  async function act(payload: Record<string, unknown>): Promise<boolean> {
    setBusy(true); setActError("");
    try {
      const res = await fetch(`/api/admin/conversations/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setActError(d.error ?? `Failed (HTTP ${res.status})`); return false; }
      load(); onChanged(); return true;
    } catch { setActError("Could not reach the server"); return false; }
    finally { setBusy(false); }
  }
  // Push this lead to the next phase. Its own fetch rather than act(), because
  // the server's answer matters here: which number took it, whether it has left
  // this person's inbox, and — when a team works several numbers — the list to
  // choose from instead of a guess.
  async function handToTeam(team: Team, channelId?: string) {
    setBusy(true); setActError(""); setHandNotice("");
    try {
      const res = await fetch(`/api/admin/conversations/${id}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "handToTeam", team, ...(channelId ? { channelId } : {}) }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setActError(d.error ?? `Failed (HTTP ${res.status})`); return; }
      setHandNotice(d.alreadyThere ? `Already on a ${TEAM_SHORT[team]} number.` : (d.notice ?? "Handed over."));
      load(); onChanged();
    } catch { setActError("Could not reach the server"); }
    finally { setBusy(false); }
  }

  // Ask LeadSquared who owns this lead right now and apply it.
  async function syncCrmOwner() {
    setBusy(true); setActError(""); setHandNotice("");
    try {
      const res = await fetch(`/api/admin/conversations/${id}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "syncCrmOwner" }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setActError(d.error ?? `Failed (HTTP ${res.status})`); return; }
      setHandNotice(d.moved ? `Moved — ${d.note}` : `No change — ${d.note}`);
      load(); onChanged();
    } catch { setActError("Could not reach the server"); }
    finally { setBusy(false); }
  }

  async function sendReply() {
    if (!reply.trim()) return;
    const buttons = btns.map(b => b.trim()).filter(Boolean);
    // Keep the draft on failure so the agent can retry without retyping.
    const ok = await act({ action: "reply", body: reply.trim(), ...(buttons.length ? { buttons } : {}) });
    if (ok) { setReply(""); setBtns(["", "", ""]); setShowButtons(false); }
  }
  // Send a photo/video/file to the customer: upload to public storage, then send
  // it via WhatsApp/IG. Any text in the box rides along as the caption (WhatsApp).
  async function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";                       // allow re-picking the same file
    if (!file) return;
    const kind = file.type.startsWith("image/") ? "image" : file.type.startsWith("video/") ? "video" : "document";
    setUploading(true); setActError("");
    try {
      const fd = new FormData(); fd.append("file", file);
      const up = await fetch("/api/upload", { method: "POST", body: fd }).then(r => r.json()).catch(() => ({}));
      if (!up.url) { setActError(up.error || "Upload failed"); return; }
      const ok = await act({ action: "media", url: up.url, kind, mediaType: file.type, caption: reply.trim() || undefined });
      if (ok) setReply("");
    } finally { setUploading(false); }
  }
  async function sendTemplate(p: { templateName: string; languageCode: string; bodyParams: string[]; preview: string }) {
    const ok = await act({ action: "template", ...p });
    if (ok) setShowTemplate(false);
  }
  // Free-form replies only deliver inside Meta's 24h window. Which channels
  // that applies to, and what re-opens the chat, are two different questions:
  //   WhatsApp  — window applies, and an approved template re-opens it.
  //   Messenger — window applies, but there is no template path at all.
  //   Instagram — no template path either, and no banner today.
  //   Web chat  — OUR OWN widget. There is no window, so warning about one is
  //               simply false; it used to show here because the check was
  //               written as "not Instagram".
  const windowApplies = conv?.platform === "whatsapp" || conv?.platform === "messenger";
  const canReopenWithTemplate = conv?.platform === "whatsapp";
  const windowClosed = !!conv && windowApplies &&
    (!conv.lastInboundAt || Date.now() - new Date(conv.lastInboundAt).getTime() > 24 * 60 * 60 * 1000);
  // Tap-react on a message — WhatsApp only, mirrors what the customer can do.
  const canReact = !!conv && conv.platform !== "instagram" && conv.platform !== "messenger" && conv.platform !== "webchat";
  async function reactTo(metaMessageId: string, emoji: string) {
    setReactMsgId(null);
    await act({ action: "react", targetMessageId: metaMessageId, emoji });
  }

  return (
    <>
      {/* ── Middle: thread ── */}
      <section className="flex-1 flex flex-col min-w-0 min-h-0">
        <div className="h-14 shrink-0 px-5 border-b border-line flex items-center justify-between gap-3 bg-white">
          <div className="min-w-0 flex items-center gap-3">
            <ConvAvatar url={conv?.avatarUrl} label={conv ? contactDisplayName(conv) : "?"} size={36} />
            <div className="min-w-0">
              <p className="text-sm font-bold text-ink-900 truncate leading-tight">{conv ? contactDisplayName(conv) : "Conversation"}</p>
              {conv && <p className={`text-[11px] text-ink-400 leading-tight truncate ${subtitleIsPhone(conv) ? "font-mono" : ""}`}>{contactSubtitle(conv)}</p>}
            </div>
            {conv && <span className={statusBadge(conv.status)}>{conv.status}</span>}
            {/* Which number/account/Page this chat lives on — replies always
                leave from it, so the agent should see it at a glance. */}
            {conv?.channelId && <ChannelNameBadge channelId={conv.channelId} />}
            {/* Has this specific conversation landed on the lead's LeadSquared
                timeline? The bar above answers it for the whole inbox; sales
                asks it about the person they're looking at. */}
            {conv && crm && <CrmChatPill status={crmStatusFor(conv, crm)} lastError={crmError ?? ""} />}
          </div>
          {conv && (
            <div className="flex items-center gap-2 shrink-0 text-xs">
              <button disabled={busy} onClick={() => act({ action: "bot", enabled: !conv.botEnabled })}
                className={`px-2.5 py-1.5 rounded-control border font-semibold ${conv.botEnabled ? "border-line text-ink-600 hover:bg-canvas" : "border-brand-700 bg-brand-700 text-white"}`}>
                {conv.botEnabled ? "Turn bot off" : "Turn bot on"}
              </button>
              {conv.status !== "escalated"
                ? <button disabled={busy} onClick={() => act({ action: "status", status: "escalated" })} className="px-2.5 py-1.5 rounded-control border border-red-200 text-red-600 font-semibold hover:bg-red-50">Escalate</button>
                : <button disabled={busy} onClick={() => act({ action: "status", status: "active" })} className="px-2.5 py-1.5 rounded-control border border-line text-ink-600 font-semibold hover:bg-canvas">Mark active</button>}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-1.5 bg-canvas/60">
          {messages.map((m, i) => {
            // WhatsApp-style centered day divider whenever the calendar day changes.
            const dateDivider = startsNewDay(messages, i)
              ? <div className="flex justify-center my-2"><span className="text-[11px] font-semibold text-ink-500 bg-white border border-line rounded-full px-3 py-1 shadow-sm">{dayLabel(m.createdAt)}</span></div>
              : null;
            // Form lifecycle markers render as status cards, not plain bubbles.
            if (m.body === "[form-abandoned]") {
              return <Fragment key={m.id}>{dateDivider}<div className="flex justify-center"><span className="text-[11px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-3 py-1">⚠️ Form not completed</span></div></Fragment>;
            }
            const isComment = m.body.startsWith("[comment] ");
            const commentIsFb = isComment && conv?.platform === "messenger";
            const body = isComment ? m.body.slice(10) : m.body;
            const submitted = body.startsWith("[form] ");
            const sentMatch = body.match(/^([\s\S]*?)\n\[form:\s*(.+?)\]\s*$/);
            const mt = m.mediaType ?? "";
            const isImage = !!m.mediaUrl && mt.startsWith("image/");
            const isVideo = !!m.mediaUrl && mt.startsWith("video/");
            const isAudio = !!m.mediaUrl && mt.startsWith("audio/");
            const isFile = !!m.mediaUrl && !isImage && !isVideo && !isAudio;
            const isMedia = isImage || isVideo || isAudio || isFile;
            // Show the caption/transcript only when it's real text (not the
            // "[image message]" placeholder kept for messages with no caption).
            const hasCaption = isMedia && !!body.trim() && !/^\[.*\]$/.test(body.trim());
            // Group consecutive messages from the same side (same day, not a
            // centered marker): the timestamp shows only on the last of the run,
            // so a burst of bot bubbles reads as one turn, WhatsApp-style.
            const nextM = messages[i + 1];
            const contNext = !!nextM && nextM.role === m.role
              && nextM.body !== "[form-abandoned]" && m.body !== "[form-abandoned]"
              && !startsNewDay(messages, i + 1);
            const reactable = canReact && !isComment && !!m.metaMessageId;
            const reactButton = reactable && (
              <div className="relative shrink-0 self-end mb-1">
                <button
                  onClick={() => setReactMsgId(reactMsgId === m.id ? null : m.id)}
                  title="React"
                  className="opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded-full text-ink-400 hover:text-brand-700 hover:bg-white"
                >
                  <SmilePlus className="w-4 h-4" />
                </button>
                {reactMsgId === m.id && (
                  <div className={`absolute z-10 bottom-8 ${m.role === "user" ? "left-0" : "right-0"} flex items-center gap-0.5 bg-white border border-line rounded-full shadow-lg px-1.5 py-1`}>
                    {REACTION_EMOJIS.map(e => (
                      <button key={e} onClick={() => reactTo(m.metaMessageId!, e)} className="text-lg leading-none p-1 rounded-full hover:bg-canvas hover:scale-125 transition-transform">{e}</button>
                    ))}
                  </div>
                )}
              </div>
            );
            return (
              <Fragment key={m.id}>
              {dateDivider}
              <div className={`group flex items-end gap-1 ${m.role === "user" ? "justify-start" : "justify-end"}`}>
                {m.role !== "user" && reactButton}
                <div className={`max-w-[78%] sm:max-w-[68%] min-w-[2.75rem] px-3.5 py-2 text-sm shadow-sm rounded-2xl ${m.role === "user" ? "rounded-bl-md" : "rounded-br-md"} ${submitted ? "bg-emerald-50 border border-emerald-200 text-ink-900" : isComment ? (commentIsFb ? "bg-blue-50 border border-blue-200 text-ink-900" : "bg-pink-50 border border-pink-200 text-ink-900") : m.role === "user" ? "bg-white border border-line text-ink-900" : "bg-brand-100 text-ink-900"}`}>
                  {isComment && <p className={`text-[10px] font-bold mb-0.5 flex items-center gap-1 ${commentIsFb ? "text-blue-600" : "text-pink-600"}`}>{commentIsFb ? <Facebook className="w-3 h-3" /> : <Instagram className="w-3 h-3" />} {m.role === "user" ? "comment" : "comment reply"}</p>}
                  {isMedia ? (
                    <div className="space-y-1.5">
                      {isImage && <a href={m.mediaUrl!} target="_blank" rel="noreferrer"><img src={m.mediaUrl!} alt="" className="rounded-lg max-h-72 max-w-full object-cover" /></a>}
                      {isVideo && <video controls preload="metadata" src={m.mediaUrl!} className="rounded-lg max-h-72 max-w-full" />}
                      {isAudio && <>
                        <p className="text-[10px] font-bold text-ink-400 flex items-center gap-1"><Mic className="w-3 h-3" /> Voice note</p>
                        <audio controls preload="none" src={m.mediaUrl!} className="h-10 w-[240px] max-w-full" />
                      </>}
                      {isFile && <a href={m.mediaUrl!} target="_blank" rel="noreferrer" className="flex items-center gap-2 text-brand-700 underline text-[13px] font-semibold"><FileText className="w-4 h-4" /> Download file</a>}
                      {hasCaption && <p className={`whitespace-pre-wrap break-words text-[13px] ${isAudio ? "text-ink-500 italic" : ""}`}>{isAudio ? `“${body}”` : linkify(body)}</p>}
                    </div>
                  ) : submitted ? (
                    <div>
                      <p className="text-[11px] font-bold text-emerald-700 mb-1">✅ Form submitted</p>
                      <div className="space-y-0.5">
                        {body.slice(7).split(" · ").map((pair, i) => {
                          const idx = pair.indexOf(": ");
                          const k = idx > 0 ? pair.slice(0, idx) : pair;
                          const v = idx > 0 ? pair.slice(idx + 2) : "";
                          return <p key={i} className="text-[12px]"><span className="text-ink-400">{k}:</span> <span className="font-medium">{v}</span></p>;
                        })}
                      </div>
                    </div>
                  ) : sentMatch ? (
                    <div>
                      <p className="whitespace-pre-wrap break-words">{linkify(sentMatch[1])}</p>
                      <p className="mt-1 text-[11px] font-bold text-brand-700">📋 Form sent · {sentMatch[2]}</p>
                    </div>
                  ) : (
                    <p className="whitespace-pre-wrap break-words">{linkify(body)}</p>
                  )}
                  {!contNext && (
                    <p className={`text-[10px] mt-1 text-right ${m.role === "user" ? "text-ink-400" : "text-brand-900/50"}`}>
                      {m.role === "user" ? "" : m.source === "bot" ? "AI · " : "agent · "}{new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      {multiChannelThread && m.channelId && channelName(m.channelId) && <span className="ml-1.5 font-semibold opacity-80" title={m.role === "user" ? "The number this message arrived on" : "The number this message was sent from"}>· via {channelName(m.channelId)}</span>}
                    </p>
                  )}
                </div>
                {m.role === "user" && reactButton}
              </div>
              </Fragment>
            );
          })}
          {messages.length === 0 && <p className="text-center text-ink-400 text-sm py-10">No messages yet.</p>}
          <div ref={bottomRef} />
        </div>

        <div className="px-5 py-3 border-t border-line space-y-2 bg-white">
          {actError && (
            <p className="text-xs font-semibold text-red-600 bg-red-50 border border-red-200 rounded-control px-3 py-2">
              ⚠ {actError}{/Invalid OAuth|access token|credentials not configured/i.test(actError) ? ` — ${channelLabel(conv?.platform)} credentials are not set yet, so messages can't actually send.` : ""}
            </p>
          )}
          {/* One-click canned templates (RNR, post-call follow-up…). WhatsApp only —
              they deliver even outside the 24h window and log to the CRM timeline. */}
          {conv?.platform === "whatsapp" && canned.length > 0 && (
            <div className="flex gap-1.5 flex-wrap">
              {canned.map(c => (
                <button key={c.id} disabled={busy} onClick={() => act({ action: "canned", cannedId: c.id })}
                  title={`Send the "${c.label}" template from this number${c.stage ? ` and set the CRM stage to ${c.stage}` : ""}`}
                  className="px-2.5 py-1 rounded-full border border-brand-700 text-brand-700 text-[11px] font-bold hover:bg-brand-50 disabled:opacity-60">
                  {c.label}{c.stage ? ` · ${c.stage}` : ""}
                </button>
              ))}
            </div>
          )}
          {windowClosed && (
            <div className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-control px-3 py-2 flex items-center justify-between gap-2">
              <span>⏱ Outside {channelLabel(conv?.platform)}&apos;s 24-hour window — free-form replies won&apos;t deliver. {canReopenWithTemplate
                ? "Send an approved template to re-open the chat (a paid, business-initiated message)."
                : `${channelLabel(conv?.platform)} has no template path, so the chat can only re-open when this person messages again.`}</span>
              {canReopenWithTemplate && !showTemplate && <button onClick={() => setShowTemplate(true)} className="shrink-0 px-2 py-1 rounded-control bg-amber-600 text-white font-bold hover:bg-amber-700">Send template</button>}
            </div>
          )}
          {showTemplate && conv && (
            <TemplateComposer channelId={conv.channelId} busy={busy} onClose={() => setShowTemplate(false)} onSend={sendTemplate} />
          )}
          {showQuick && quickReplies.length > 0 && (
            <div className="flex gap-1.5 flex-wrap max-h-24 overflow-y-auto">
              {quickReplies.map(q => (
                <button key={q.id} onClick={() => { setReply(q.body); setShowQuick(false); }} title={q.body} className="px-2 py-1 rounded-full border border-line text-[11px] font-bold text-ink-600 hover:border-brand-700">/{q.shortcut}</button>
              ))}
            </div>
          )}
          {showAssist && (
            <div className="flex gap-1.5 flex-wrap">
              {aiPrompts.length === 0 && <p className="text-[11px] text-ink-400">No AI prompts yet — add them in the AI Hub tab.</p>}
              {aiPrompts.map(p => (
                <button key={p.id} onClick={() => applyAssist(p.id)} disabled={assisting || !reply.trim()} className="px-2 py-1 rounded-full border border-brand-100 text-[11px] font-bold text-brand-700 hover:bg-brand-50 disabled:opacity-40">✨ {p.name}</button>
              ))}
            </div>
          )}
          {showButtons && (
            <div className="grid grid-cols-3 gap-2">
              {btns.map((b, i) => (
                <input key={i} className={`${inp} text-xs`} maxLength={20} placeholder={`Button ${i + 1}`} value={b} onChange={e => setBtns(prev => prev.map((v, j) => (j === i ? e.target.value : v)))} />
              ))}
            </div>
          )}
          <div className="flex items-end gap-2">
            <textarea className={`${inp} flex-1 resize-none`} rows={2} placeholder="Type a reply… (type / for quick replies, ⌘↵ to send)" value={reply}
              onChange={e => { setReply(e.target.value); if (e.target.value === "/") setShowQuick(true); }}
              onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) sendReply(); }} />
            <input ref={fileRef} type="file" accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx" hidden onChange={onPickFile} />
            {/* All composer tools live in one menu so the reply box stays roomy. */}
            <div className="relative">
              <button onClick={() => setShowTools(s => !s)} title="Reply tools" className={`px-2.5 py-2 rounded-control border text-sm font-bold ${showTools ? "border-ink-950 bg-ink-950 text-white" : "border-line text-ink-400 hover:bg-canvas"}`}>
                {drafting || assisting || uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className={`w-4 h-4 transition-transform ${showTools ? "rotate-45" : ""}`} />}
              </button>
              {showTools && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setShowTools(false)} />
                  <div className="absolute bottom-full right-0 mb-2 w-52 bg-white border border-line rounded-card shadow-lg p-1 z-20">
                    {[
                      { icon: <Zap className="w-4 h-4" />, label: "Quick replies", on: () => setShowQuick(s => !s) },
                      { icon: <Bot className="w-4 h-4" />, label: "Draft from knowledge base", on: draftReply },
                      { icon: <Sparkles className="w-4 h-4" />, label: "Rewrite my draft", on: () => setShowAssist(s => !s) },
                      { icon: <span className="text-base leading-none">⊞</span>, label: "Add reply buttons", on: () => setShowButtons(s => !s) },
                      ...(conv?.platform !== "instagram" ? [{ icon: <LayoutTemplate className="w-4 h-4" />, label: "Send template", on: () => setShowTemplate(s => !s) }] : []),
                      { icon: <Paperclip className="w-4 h-4" />, label: "Attach photo or file", on: () => fileRef.current?.click() },
                    ].map(t => (
                      <button key={t.label} onClick={() => { setShowTools(false); t.on(); }} className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm text-ink-600 hover:bg-canvas text-left">
                        <span className="text-ink-400 w-4 flex justify-center">{t.icon}</span> {t.label}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
            <button onClick={sendReply} disabled={busy || !reply.trim()} className="px-3.5 py-2 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-sm font-bold disabled:opacity-60 flex items-center gap-1.5">
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <><Send className="w-4 h-4" /> Send</>}
            </button>
          </div>
        </div>
      </section>

      {/* ── Right: contact info ── */}
      <aside className="w-80 shrink-0 border-l border-line overflow-y-auto bg-white">
        <div className="p-5 flex flex-col items-center text-center border-b border-line">
          <ConvAvatar url={conv?.avatarUrl} label={conv ? contactDisplayName(conv) : "?"} size={64} />
          <p className="text-[15px] font-bold text-ink-900 mt-2">{conv ? contactDisplayName(conv) : "Unknown"}</p>
          {conv && <p className={`text-xs text-ink-400 ${subtitleIsPhone(conv) ? "font-mono" : ""}`}>{contactSubtitle(conv)}</p>}
          {contact?.email && <p className="text-xs text-ink-400 mt-0.5">{contact.email}</p>}
          {conv?.phone && (
            <button onClick={() => setShowProfile(true)} className="mt-3 px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" /> Sales brief &amp; full profile
            </button>
          )}
        </div>

        <div className="p-4 space-y-4 text-sm">
          {conv && (
            <>
              <div>
                <p className="text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-1.5 flex items-center gap-1.5"><Tag className="w-3.5 h-3.5" /> Labels</p>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {(conv.labels ?? []).map(l => (
                    <span key={l} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-brand-50 text-brand-700 text-[11px] font-bold">
                      {l}
                      <button disabled={busy} onClick={() => act({ action: "labels", labels: (conv.labels ?? []).filter(x => x !== l) })} className="text-brand-700/50 hover:text-red-500">×</button>
                    </span>
                  ))}
                  <input
                    className="border border-line rounded-full px-2 py-0.5 text-[11px] w-20 focus:outline-none"
                    placeholder="+ label" value={labelInput} onChange={e => setLabelInput(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter" && labelInput.trim()) { act({ action: "labels", labels: [...(conv.labels ?? []), labelInput.trim()] }); setLabelInput(""); } }}
                  />
                </div>
              </div>

              <div>
                <p className="text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-1.5 flex items-center gap-1.5"><UserCheck className="w-3.5 h-3.5" /> Assigned to</p>
                <select
                  disabled={busy}
                  className="w-full border border-line rounded-control px-2.5 py-1.5 text-xs focus:outline-none bg-white"
                  value={conv.assignedTo ?? ""}
                  onChange={e => act({ action: "assign", assignedTo: e.target.value || null })}
                >
                  <option value="">Unassigned</option>
                  {/* Keep a legacy free-text assignee selectable until reassigned */}
                  {conv.assignedTo && !team.some(m => m.name === conv.assignedTo) && (
                    <option value={conv.assignedTo}>{conv.assignedTo}</option>
                  )}
                  {team.map(m => (
                    <option key={m.email} value={m.name}>{m.name}{m.title ? ` — ${m.title}` : ""}</option>
                  ))}
                </select>
                {(() => { const m = team.find(x => x.name === conv.assignedTo); return m?.title ? <p className="text-[11px] text-ink-400 mt-1">{m.title}</p> : null; })()}
              </div>

              {aiAgents.length > 0 && (
                <div>
                  <p className="text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-1.5 flex items-center gap-1.5"><Sparkles className="w-3.5 h-3.5" /> AI persona</p>
                  <select
                    disabled={busy}
                    className="w-full border border-line rounded-control px-2.5 py-1.5 text-xs focus:outline-none bg-white"
                    value={conv.agentId ?? ""}
                    onChange={e => act({ action: "agent", agentId: e.target.value || null })}
                  >
                    <option value="">Auto / default{(() => { const a = aiAgents.find(x => x.active); return a ? ` (${a.name})` : ""; })()}</option>
                    {aiAgents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </div>
              )}

              {/* ── Lead journey: which number owns this lead, and its trail ──
                  Ownership is sticky: the customer can message any of our
                  numbers, but replies always leave from the owner below until
                  someone deliberately hands the lead over. */}
              {(() => {
                const owners = channelList.filter(c => c.active && (c.kind ?? "whatsapp") === (conv.platform ?? "whatsapp"));
                if (owners.length < 2 && !ownerHistory.length) return null;   // single-number portal — nothing to show
                const firstTouch = ownerHistory[0];
                return (
                  <div>
                    <p className="text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-1.5 flex items-center gap-1.5"><History className="w-3.5 h-3.5" /> Lead journey</p>

                    {offOwnerChannel && (
                      <div className="mb-2 rounded-control border border-amber-200 bg-amber-50 px-2.5 py-2">
                        <p className="text-[11px] text-amber-900 leading-relaxed">
                          <AlertTriangle className="w-3 h-3 inline -mt-0.5 mr-1" />
                          Their latest message came in on <b>{channelName(offOwnerChannel) ?? "another number"}</b>, but replies still go out from <b>{channelName(conv.channelId) ?? "the owner"}</b>.
                        </p>
                        <button
                          disabled={busy}
                          onClick={() => act({ action: "reassignChannel", channelId: offOwnerChannel, reason: "Customer moved to this number" })}
                          className="mt-1.5 px-2 py-1 rounded-control bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold disabled:opacity-60">
                          Hand over to {channelName(offOwnerChannel) ?? "that number"}
                        </button>
                      </div>
                    )}

                    {/* Hand the lead to the NEXT PHASE. The funnel is
                        marketing → sales → ops, so this offers only the step
                        forward; sideways or backwards moves stay on the picker
                        below, where the person is choosing a number knowingly. */}
                    {(() => {
                      const curTeam = channelList.find(c => c.id === conv.channelId)?.team ?? null;
                      const to = nextTeam(curTeam);
                      if (!to) return null;
                      const targets = owners.filter(c => c.team === to);
                      if (!targets.length) return null;
                      return (
                        <div className="mb-2">
                          {targets.length === 1 ? (
                            <button
                              disabled={busy}
                              onClick={() => handToTeam(to)}
                              title={`Move this lead onto ${targets[0].name}, the ${TEAM_SHORT[to]} number. Replies then go out from there.`}
                              className="w-full px-2.5 py-1.5 rounded-control bg-ink-900 hover:bg-ink-800 text-white text-[11px] font-bold disabled:opacity-60">
                              Hand to {TEAM_SHORT[to]} → {targets[0].name}
                            </button>
                          ) : (
                            <select
                              disabled={busy}
                              defaultValue=""
                              onChange={e => { if (e.target.value) { void handToTeam(to, e.target.value); e.target.value = ""; } }}
                              className="w-full border border-ink-900 rounded-control px-2.5 py-1.5 text-xs font-bold text-ink-900 bg-white focus:outline-none">
                              <option value="">Hand to {TEAM_SHORT[to]} …</option>
                              {targets.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                            </select>
                          )}
                        </div>
                      );
                    })()}

                    {conv.platform === "whatsapp" && (
                      <button
                        disabled={busy}
                        onClick={() => void syncCrmOwner()}
                        title="Read this lead's owner from LeadSquared and move the chat onto that person's number."
                        className="mb-2 w-full px-2.5 py-1.5 rounded-control border border-line text-[11px] font-semibold text-ink-600 hover:bg-ink-50 disabled:opacity-60">
                        Sync owner from LeadSquared
                      </button>
                    )}

                    {handNotice && (
                      <p className="mb-2 text-[11px] text-ink-600 bg-ink-50 border border-line rounded-control px-2.5 py-1.5 leading-relaxed">{handNotice}</p>
                    )}

                    <label className="text-[11px] text-ink-400">Replies go out from</label>
                    <select
                      disabled={busy}
                      className="w-full border border-line rounded-control px-2.5 py-1.5 text-xs focus:outline-none bg-white mt-0.5"
                      value={conv.channelId ?? ""}
                      onChange={e => e.target.value && act({ action: "reassignChannel", channelId: e.target.value, reason: "Reassigned from Live Chat" })}
                    >
                      {!conv.channelId && <option value="">— not set —</option>}
                      {owners.map(c => <option key={c.id} value={c.id}>{c.name}{c.coex ? " (app+API)" : ""}</option>)}
                    </select>

                    {firstTouch && (
                      <p className="text-[11px] text-ink-400 mt-2">
                        Came in via <span className="font-semibold text-ink-600">{channelName(firstTouch.channelId) ?? "unknown number"}</span> · {stampShort(firstTouch.createdAt)}
                      </p>
                    )}
                    {ownerHistory.length > 1 && (
                      <div className="mt-1.5 border-l border-line pl-2.5 space-y-1">
                        {ownerHistory.slice(1).map(h => (
                          <p key={h.id} className="text-[11px] text-ink-400 leading-snug">
                            <ArrowRight className="w-3 h-3 inline -mt-0.5 mr-0.5" />
                            <span className="font-semibold text-ink-600">{channelName(h.channelId) ?? "unknown number"}</span>
                            {h.changedBy !== "system" && <> by {h.changedBy}</>} · {stampShort(h.createdAt)}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
            </>
          )}

          {(() => {
            const source = crmSourceSnap?.lead?.source || localSourceLabel(contact?.attributes);
            const utmSource = contact?.attributes?.utm_source;
            const utmMedium = contact?.attributes?.utm_medium;
            if (!source && !utmSource && !utmMedium) return null;
            return (
              <div>
                <p className="text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-1.5">Source</p>
                {source && <p className="text-xs font-semibold text-ink-900" title={crmSourceSnap?.lead?.source ? "From LeadSquared" : "From this chat's captured attribution"}>{source}</p>}
                {(utmSource || utmMedium) && (
                  <p className="text-[11px] text-ink-400 mt-1 flex gap-3 flex-wrap">
                    {utmSource && <span>utm_source: <span className="font-semibold text-ink-600">{utmSource}</span></span>}
                    {utmMedium && <span>utm_medium: <span className="font-semibold text-ink-600">{utmMedium}</span></span>}
                  </p>
                )}
              </div>
            );
          })()}

          {/* Broadcast batches. An agent on a live chat is the person who knows
              this lead belongs in "Aug weekend batch" — making them leave, find
              the contact and tick a row is how it never gets done. */}
          <div>
            <p className="text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-1.5">Batches</p>
            {leadBatches.length > 0 && (
              <div className="flex gap-1.5 flex-wrap mb-1.5">
                {leadBatches.map(b => (
                  <span key={b.id} className="pl-2 pr-1 py-0.5 rounded-full bg-brand-green/15 text-brand-dark text-[11px] font-semibold inline-flex items-center gap-1">
                    {b.name}
                    <button disabled={batchBusy} onClick={() => leadBatchAction("removeFromBatch", b.id, b.name)}
                      title={`Remove from ${b.name}`}
                      className="w-3.5 h-3.5 rounded-full hover:bg-black/10 leading-none disabled:opacity-40">×</button>
                  </span>
                ))}
              </div>
            )}
            {(() => {
              // Only static batches — a dynamic one's membership is its filter,
              // so adding one person to it would do nothing at send time.
              const addable = allBatches.filter(b => b.kind === "static" && !leadBatches.some(x => x.id === b.id));
              if (!allBatches.length) {
                return <p className="text-[11px] text-ink-400">No batches yet — create one under Contacts › Batches.</p>;
              }
              if (!addable.length) {
                return <p className="text-[11px] text-ink-400">In every batch available.</p>;
              }
              return (
                <select disabled={batchBusy} value=""
                  onChange={e => {
                    const b = addable.find(x => x.id === e.target.value);
                    if (b) leadBatchAction("addToBatch", b.id, b.name);
                  }}
                  className="w-full px-2 py-1.5 rounded-lg border border-line text-xs text-ink-600 disabled:opacity-50">
                  <option value="">{batchBusy ? "Saving…" : "Add this lead to a batch…"}</option>
                  {addable.map(b => <option key={b.id} value={b.id}>{b.name} · {b.size.toLocaleString()}</option>)}
                </select>
              );
            })()}
          </div>

          {contact && contact.tags.length > 0 && (
            <div>
              <p className="text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-1.5">Contact tags</p>
              <div className="flex gap-1.5 flex-wrap">
                {contact.tags.map(t => <span key={t} className="px-2 py-0.5 rounded-full bg-canvas text-ink-600 text-[11px] font-semibold">{t}</span>)}
              </div>
            </div>
          )}

          {contact && Object.keys(contact.attributes).length > 0 && (
            <div>
              <p className="text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-1.5">Details collected</p>
              {/* A row is label-left / value-right only while the value is
                  SHORT. The drip log holds up to 1,000 characters, and forcing
                  that into a right-aligned half-row produced a ragged column
                  about twelve characters wide running off the panel. Long
                  values get the full width, left-aligned so they read as
                  text, and a ceiling with its own scroll so one attribute
                  cannot push everything else off screen. */}
              <div className="border border-line rounded-control divide-y divide-line">
                {Object.entries(contact.attributes).map(([k, v]) => {
                  const s = String(v ?? "");
                  // Two different things overflow this panel, and length alone
                  // only catches one of them.
                  //
                  //   the drip log      1,000 characters of prose
                  //   an id             sclx_01M3E7Z7SNS5TXYFMWSDNMB313 — only
                  //                     31, but ONE token with nothing to wrap
                  //                     at, so a half-width right-aligned cell
                  //                     either clips it or splits it into a
                  //                     ragged two-line column
                  //
                  // So a value gets its own full-width line when it is long OR
                  // when it is a single unbroken token that will not sit
                  // comfortably beside its label. Ids, emails, signatures and
                  // slugs all read better that way round anyway: left-aligned,
                  // starting at the same column, scannable down the list.
                  const unbrokenToken = !/\s/.test(s) && s.length > 28;
                  const ownLine = s.length > 48 || unbrokenToken;
                  return (
                    <div key={k} className={`px-3 py-1.5 gap-3 ${ownLine ? "" : "flex items-start justify-between"}`}>
                      <span className="text-[11px] text-ink-400 capitalize shrink-0">{k.replaceAll("_", " ")}</span>
                      <span
                        className={
                          ownLine
                            // break-all, not break-words: an id has no spaces,
                            // and break-words leaves it overflowing rather than
                            // splitting a "word" it cannot find a seam in.
                            // max-h caps the drip log so one attribute cannot
                            // push everything below it off the screen.
                            ? "mt-0.5 block max-h-32 overflow-y-auto whitespace-pre-wrap break-all text-[12px] text-ink-900 font-medium"
                            // min-w-0 is what lets a flex child shrink below its
                            // content width — without it the cell simply runs
                            // past the edge of the panel.
                            : "min-w-0 text-[12px] text-ink-900 font-medium text-right break-words"
                        }
                      >
                        {v}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </aside>
      {showProfile && conv?.phone && <ContactProfile phone={conv.leadPhone || conv.phone} onClose={() => setShowProfile(false)} onChanged={() => { load(); onChanged(); }} goTo={goTo} />}
    </>
  );
}

// Filling the library, checking it, and getting it back out.
//
// Three actions that only make sense in this order: convert what is already
// uploaded, compare the result against the index currently answering, and —
// once it is worth keeping — take it with you. The compare is the gate, and
// it says so, because the temptation is to switch on a library that looks
// tidy without checking whether it still answers the questions people ask.
function KbLibraryActions({ docs, onChanged }: { docs: number; onChanged: () => void }) {
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [check, setCheck] = useState<{ ready: boolean; reason: string } | null>(null);

  const post = async (payload: Record<string, unknown>, label: string) => {
    setBusy(label); setNote(null); setCheck(null);
    try {
      const r = await fetch("/api/admin/kb/concepts", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      }).then(x => x.json()).catch(() => ({ error: "request failed" }));
      if (r.error) { setNote(r.error); return; }
      if (r.verdict) setCheck(r.verdict);
      if (r.converting) setNote(`Converting ${r.converting} document${r.converting === 1 ? "" : "s"} in the background. Reload in a minute.`);
      onChanged();
    } finally { setBusy(""); }
  };

  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <p className="text-xs font-bold text-slate-400 uppercase">Library tools</p>

      <div className="flex flex-wrap items-center gap-2">
        <button disabled={!!busy || !docs} onClick={() => post({ convert: "all" }, "convert")}
          className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-line text-slate-700 hover:bg-slate-50 disabled:opacity-50">
          {busy === "convert" ? "Converting…" : `Convert ${docs} document${docs === 1 ? "" : "s"}`}
        </button>
        <button disabled={!!busy} onClick={() => post({ evaluate: true }, "evaluate")}
          className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-line text-slate-700 hover:bg-slate-50 disabled:opacity-50">
          {busy === "evaluate" ? "Comparing…" : "Compare against live answers"}
        </button>
        <a href="/api/admin/kb/concepts/export"
          className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-line text-slate-700 hover:bg-slate-50">
          Download bundle
        </a>
      </div>

      <p className="text-[11px] text-slate-400">
        Converting reads documents already uploaded and files them into the library. It is safe to run twice — a
        document restating itself merges rather than duplicating.
      </p>

      {note && <p className="text-[12px] text-slate-600">{note}</p>}

      {check && (
        <div className={`rounded-lg border px-3 py-2 ${check.ready ? "bg-emerald-50 border-emerald-200" : "bg-amber-50 border-amber-200"}`}>
          <p className={`text-[12px] font-semibold ${check.ready ? "text-emerald-800" : "text-amber-800"}`}>
            {check.ready ? "No coverage lost" : "Not ready to switch"}
          </p>
          <p className="text-[11px] text-slate-600 mt-0.5">{check.reason}</p>
          <p className="text-[10px] text-slate-400 mt-1">
            This compares what each index returns. It cannot say the library is more accurate — there is no answer key —
            so read the flagged cases before switching.
          </p>
        </div>
      )}
    </section>
  );
}

type Mismatch = {
  subject: string; field: string; preferred: string;
  claims: { value: string; source: string; path: string }[];
  stale: { value: string; source: string; path: string }[];
};

// Where two documents state different numbers for the same thing.
//
// This exists because source precedence HIDES disagreements. A brochure that
// contradicts the website is refused automatically, which is right for the
// assistant and wrong for the brochure: nobody learns it is stale, and it
// stays stale in every PDF that goes out. Precedence decides what gets
// answered; this decides what somebody has to go and correct.
function KbMismatches({ items }: { items: Mismatch[] }) {
  const label = (f: string) =>
    f.startsWith("price:") ? f.slice(6).replace(/-/g, " ") : f.replace(/_/g, " ");

  if (!items.length) {
    return (
      <section className="bg-white rounded-card border border-line p-5">
        <p className="text-xs font-bold text-slate-400 uppercase">Source mismatches</p>
        <p className="text-sm text-slate-500 mt-1">
          No disagreements found. Every figure stated by more than one document matches.
        </p>
      </section>
    );
  }

  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs font-bold text-slate-400 uppercase">Source mismatches</p>
        <span className="text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-full px-2 py-0.5">
          {items.length} to fix
        </span>
      </div>
      <p className="text-sm text-slate-500">
        Two documents give different numbers for the same thing. The assistant already uses the
        higher-priority one — these are the documents that still need correcting at source.
      </p>

      <div className="space-y-3">
        {items.map((m, i) => (
          <div key={`${m.subject}-${m.field}-${i}`} className="rounded-lg border border-line overflow-hidden">
            <div className="px-3 py-2 bg-slate-50 border-b border-line flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <span className="text-sm font-semibold text-brand-dark">{m.subject}</span>
              <code className="text-[11px] text-slate-500">{label(m.field)}</code>
            </div>
            <div className="divide-y divide-slate-100">
              {m.claims.map((c, j) => {
                const wins = c.value === m.preferred;
                return (
                  <div key={j} className="px-3 py-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className={`font-mono text-sm font-semibold ${wins ? "text-emerald-700" : "text-red-700"}`}
                          style={{ fontVariantNumeric: "tabular-nums" }}>
                      {m.field.startsWith("price:") ? `₹${Number(c.value).toLocaleString("en-IN")}` : c.value}
                    </span>
                    <span className="text-[12px] text-slate-600 min-w-0 truncate">{c.source || "unknown source"}</span>
                    <span className={`ml-auto text-[10px] font-semibold uppercase tracking-wide ${wins ? "text-emerald-700" : "text-red-700"}`}>
                      {wins ? "in use" : "fix this"}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

type ReviewItem = {
  incoming: { id: string; path: string; area: string; title: string | null; body: string; tags: string[]; reviewNote: string | null; sources: string[] };
  live: { id: string; path: string; title: string | null; body: string; sources: string[] } | null;
};
type AreaCount = { area: string; active: number; pending: number };

// The review queue: every upload that was NOT allowed to go live.
//
// Each row shows the incoming concept beside the published answer it argues
// with, because "Rs 90,000" alone is not a decision anybody can make — the
// reviewer needs the figure currently being quoted to leads next to it. A
// queue of bare assertions makes "reject everything" the only rational
// action, which would waste the whole mechanism.
function KbReviewQueue({ items, onResolved }: { items: ReviewItem[]; onResolved: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (id: string, which: "approve" | "reject") => {
    setBusy(id);
    try {
      await fetch("/api/admin/kb/concepts", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [which]: id }),
      });
      onResolved();
    } finally { setBusy(null); }
  };

  if (!items.length) {
    return (
      <section className="bg-white rounded-card border border-line p-5">
        <p className="text-xs font-bold text-slate-400 uppercase">Review queue</p>
        <p className="text-sm text-slate-500 mt-1">Nothing waiting. Uploads that agree with what is published go live on their own.</p>
      </section>
    );
  }

  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs font-bold text-slate-400 uppercase">Review queue</p>
        <span className="text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5">
          {items.length} waiting
        </span>
      </div>
      <p className="text-sm text-slate-500">
        These were held back. Until one is approved the published answer keeps being used.
      </p>

      <div className="space-y-3">
        {items.map(it => (
          <div key={it.incoming.id} className="rounded-lg border border-line overflow-hidden">
            <div className="px-3 py-2 bg-slate-50 border-b border-line flex items-center justify-between gap-2">
              <code className="text-[11px] text-slate-500 truncate">{it.incoming.path}</code>
              <span className="text-[11px] text-slate-400 shrink-0">from {it.incoming.sources.join(", ") || "unknown"}</span>
            </div>

            {it.incoming.reviewNote && (
              <p className="px-3 pt-2 text-[11px] text-amber-800">{it.incoming.reviewNote}</p>
            )}

            <div className="grid sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-slate-100">
              <div className="p-3">
                <p className="text-[10px] font-bold uppercase text-slate-400 mb-1">
                  {it.live ? "Published now" : "Nothing published yet"}
                </p>
                <p className="text-[12px] leading-relaxed text-slate-600 whitespace-pre-wrap">
                  {it.live ? it.live.body.slice(0, 600) : "—"}
                </p>
              </div>
              <div className="p-3 bg-amber-50/40">
                <p className="text-[10px] font-bold uppercase text-amber-700 mb-1">Incoming</p>
                <p className="text-[12px] leading-relaxed text-slate-700 whitespace-pre-wrap">
                  {it.incoming.body.slice(0, 600)}
                </p>
              </div>
            </div>

            <div className="px-3 py-2 border-t border-line flex items-center justify-end gap-2">
              <button disabled={busy === it.incoming.id}
                onClick={() => act(it.incoming.id, "reject")}
                className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-line text-slate-600 hover:bg-slate-50 disabled:opacity-50">
                Keep published
              </button>
              <button disabled={busy === it.incoming.id}
                onClick={() => act(it.incoming.id, "approve")}
                className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-brand-700 text-white hover:bg-brand-900 disabled:opacity-50">
                {busy === it.incoming.id ? "Saving…" : "Use incoming"}
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

// Browse the library by subject, and edit one concept.
//
// The list is loaded one area at a time. A flat list of every concept was what
// the first index looked like — 130,000 characters — and it is no more usable
// to a person than it was to an agent.
function KbConceptBrowser({ areas, spine }: { areas: AreaCount[]; spine: { slug: string; title: string }[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const [concepts, setConcepts] = useState<{ id: string; path: string; title: string | null; body: string; tags: string[] }[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState("");

  const load = useCallback(async (area: string) => {
    const r = await fetch(`/api/admin/kb/concepts?area=${encodeURIComponent(area)}`).then(x => x.json()).catch(() => null);
    setConcepts(r?.concepts ?? []);
  }, []);

  const pick = (slug: string) => {
    const next = open === slug ? null : slug;
    setOpen(next); setEditing(null); setErr("");
    setConcepts([]);
    if (next) void load(next);
  };

  const save = async (id: string) => {
    setErr("");
    const r = await fetch("/api/admin/kb/concepts", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ save: id, body: draft }),
    }).then(x => x.json()).catch(() => ({ error: "save failed" }));
    if (r.error) { setErr(r.error); return; }
    setEditing(null);
    if (open) void load(open);
  };

  const title = (slug: string) => spine.find(s => s.slug === slug)?.title ?? slug;

  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <p className="text-xs font-bold text-slate-400 uppercase">Library</p>
      {!areas.length && <p className="text-sm text-slate-500">Empty. Nothing has been filed into the library yet.</p>}

      <div className="space-y-1.5">
        {areas.map(a => (
          <div key={a.area} className="rounded-lg border border-line">
            <button onClick={() => pick(a.area)} className="w-full flex items-center justify-between px-3 py-2 text-left">
              <span className="text-sm font-semibold text-brand-dark">{title(a.area)}</span>
              <span className="flex items-center gap-2 text-[11px] text-slate-400">
                {a.pending > 0 && <span className="text-amber-700 font-semibold">{a.pending} waiting</span>}
                <span>{a.active} live</span>
                <ChevronRight className={`w-3.5 h-3.5 transition-transform ${open === a.area ? "rotate-90" : ""}`} />
              </span>
            </button>

            {open === a.area && (
              <div className="border-t border-line divide-y divide-slate-100">
                {!concepts.length && <p className="px-3 py-2 text-[12px] text-slate-400">Loading…</p>}
                {concepts.map(c => (
                  <div key={c.id} className="px-3 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-[13px] font-semibold text-brand-dark truncate">{c.title ?? c.path}</p>
                        <code className="text-[10px] text-slate-400">{c.path}</code>
                      </div>
                      <button onClick={() => { setEditing(editing === c.id ? null : c.id); setDraft(c.body); setErr(""); }}
                        className="text-[11px] font-semibold text-brand-700 hover:underline shrink-0">
                        {editing === c.id ? "Cancel" : "Edit"}
                      </button>
                    </div>

                    {editing === c.id ? (
                      <div className="mt-2 space-y-2">
                        <textarea value={draft} onChange={e => setDraft(e.target.value)} rows={8}
                          className="w-full border border-line rounded-lg p-2 text-[12px] font-mono leading-relaxed" />
                        {err && <p className="text-[11px] text-red-600">{err}</p>}
                        <div className="flex items-center justify-between">
                          <p className="text-[10px] text-slate-400">Saving re-embeds this concept only.</p>
                          <button onClick={() => save(c.id)}
                            className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-brand-700 text-white hover:bg-brand-900">Save</button>
                        </div>
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-500 mt-1 line-clamp-2">{c.body.slice(0, 180)}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

// The shape of the knowledge base, and how to upload into it.
//
// Not decoration. Ten documents were uploaded by different people over several
// months and nine of them restate the same knowledge — fees appear in 9 of 10,
// eligibility in 9, the centres in 8. When a lead asks what the fee is,
// retrieval ranks nine competing passages by similarity and returns whichever
// embeds closest, which is not the same as whichever is correct. Showing the
// intended structure BEFORE the upload button is the cheapest point at which
// that can be prevented.
//
// Areas come from kblibrary.ts, so this panel and the classifier that files
// uploads can never drift apart — if the help text said one thing and the
// backend believed another, uploaders would be actively misled.
function KbStructureGuide() {
  const [open, setOpen] = useState(false);
  const areas = areaChoices();
  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <button onClick={() => setOpen(o => !o)} className="w-full flex items-center justify-between text-left group">
        <div className="min-w-0">
          <p className="text-xs font-bold text-slate-400 uppercase">Recommended structure</p>
          <p className="text-sm text-slate-500 mt-0.5">
            {areas.length} subject areas. Upload against these and the assistant answers from one place per subject instead of nine.
          </p>
        </div>
        <ChevronRight className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${open ? "rotate-90" : ""}`} />
      </button>

      {open && (
        <div className="space-y-4 pt-1">
          <div className="grid gap-2 sm:grid-cols-2">
            {areas.map(a => (
              <div key={a.slug} className="rounded-lg border border-line bg-slate-50 p-3">
                <div className="flex items-baseline gap-2">
                  <span className="text-sm font-bold text-brand-dark">{a.title}</span>
                  <code className="text-[10px] text-slate-400">{a.slug}/</code>
                </div>
                <p className="text-[11px] leading-snug text-slate-500 mt-1">{a.description}</p>
                <p className="text-[11px] text-slate-400 mt-1.5">
                  e.g. {a.examples.slice(0, 3).join(" · ")}
                </p>
              </div>
            ))}
          </div>

          <div className="rounded-lg border border-line p-3 space-y-2">
            <p className="text-xs font-bold text-slate-400 uppercase">Uploading for the best answers</p>
            <ul className="text-[12px] leading-relaxed text-slate-600 space-y-1.5">
              <li><b className="text-brand-dark">Use headings.</b> Every heading becomes one answerable concept. A document with no headings is split mechanically and flagged for review — four of the current ten are in that state.</li>
              <li><b className="text-brand-dark">Prefer Markdown or text over PDF.</b> PDF extraction loses heading structure, which is why one 174,000-character upload could not be split at all.</li>
              <li><b className="text-brand-dark">One subject per heading.</b> Keep a figure and its conditions together — a fee separated from what it covers gets quoted without them.</li>
              <li><b className="text-brand-dark">Do not re-upload the same knowledge in another format.</b> A second copy does not add anything; it gives the assistant a second answer to choose between.</li>
              <li><b className="text-brand-dark">Leave out blog and SEO pages.</b> Articles explaining SQL or statistics are not what a sales assistant should answer from, and they currently outnumber the real knowledge.</li>
              <li><b className="text-brand-dark">Tag by audience, not by source.</b> The tag decides which numbers may use a document. &ldquo;brochure&rdquo; describes where it came from, which the system already records on its own.</li>
            </ul>
          </div>

          <div className="rounded-lg border border-line p-3 space-y-2">
            <p className="text-xs font-bold text-slate-400 uppercase">When two documents disagree</p>
            <ol className="text-[12px] leading-relaxed text-slate-600 space-y-1 list-decimal pl-4">
              <li><b className="text-brand-dark">Website</b> — public and kept current, so it is treated as the most accurate.</li>
              <li><b className="text-brand-dark">Brochure</b> — a snapshot, which goes stale between printings.</li>
              <li><b className="text-brand-dark">Everything else</b> — mail templates, exports, older knowledge bases.</li>
            </ol>
            <p className="text-[11px] text-slate-500">
              A higher-ranked source replaces a lower-ranked one automatically and the old version is kept, so the
              change can be traced. A lower-ranked one never overrides: it is filed away unpublished. Only two
              sources of <em>equal</em> rank reach the review queue, because no ranking can settle those.
            </p>
          </div>

          <div className="flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <p className="text-[11px] leading-snug text-amber-800">
              An upload that <b>contradicts</b> a published answer is held for review rather than going live, and the current
              answer keeps being used until someone decides between them. Uploading can never silently change what the
              assistant tells a lead.
            </p>
          </div>
        </div>
      )}
    </section>
  );
}

function KbAddForm({ onAdded, disabled }: { onAdded: () => void; disabled: boolean }) {
  const [mode, setMode] = useState<"file" | "text" | "url">("file");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [tag, setTag] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function submit(file?: File) {
    setBusy(true); setMsg(null);
    try {
      let res: Response;
      if (mode === "file" && file) {
        const fd = new FormData(); fd.append("file", file); fd.append("title", title || file.name); if (tag.trim()) fd.append("tag", tag.trim());
        res = await fetch("/api/admin/kb", { method: "POST", body: fd });
      } else {
        const body = mode === "url" ? { sourceType: "url", title: title || url, sourceRef: url, tag: tag.trim() || null } : { sourceType: "text", title: title || "Pasted text", content: text, tag: tag.trim() || null };
        res = await fetch("/api/admin/kb", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      }
      if (!res.ok) {
        const d = await res.json().catch(() => ({} as { error?: string }));
        setMsg(d.error ? `Failed: ${d.error}` : "Failed to add.");
        return;
      }
      setTitle(""); setText(""); setUrl(""); setTag(""); onAdded();
    } catch { setMsg("Connection error."); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        {(["file", "text", "url"] as const).map(m => (
          <button key={m} onClick={() => setMode(m)} className={`px-3 py-1.5 rounded-lg text-sm font-semibold border ${mode === m ? "border-brand-dark bg-brand-700 text-white" : "border-line text-slate-600"}`}>
            {m === "file" ? "File" : m === "text" ? "Text" : "URL"}
          </button>
        ))}
      </div>
      <input className={`${inp} w-full`} placeholder="Title (optional)" value={title} onChange={e => setTitle(e.target.value)} />
      <input className={`${inp} w-full`} placeholder="Topic tag (optional, e.g. masterclass-jan) — lets a flow use these docs as its primary knowledge" value={tag} onChange={e => setTag(e.target.value)} />
      {mode === "text" && <textarea className={`${inp} w-full`} rows={3} placeholder="Paste business content (FAQ, policies, product info)…" value={text} onChange={e => setText(e.target.value)} />}
      {mode === "url" && <input className={`${inp} w-full`} placeholder="https://yourbusiness.com/faq" value={url} onChange={e => setUrl(e.target.value)} />}
      <div className="flex items-center gap-3">
        {mode === "file"
          ? <label className={`flex items-center gap-1.5 px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold cursor-pointer ${busy || disabled ? "opacity-60 pointer-events-none" : ""}`}>
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />} Upload & ingest
              <input type="file" accept=".pdf,.doc,.docx,.txt,.md,.markdown,.json" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) submit(f); e.currentTarget.value = ""; }} />
            </label>
          : <button onClick={() => submit()} disabled={busy || disabled} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-60">{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Add & ingest</button>}
        {msg && <span className="text-xs text-slate-500">{msg}</span>}
      </div>
    </div>
  );
}

// ── Test the assistant (dry run, no WhatsApp send) ───────────────────────────
type TestResult = { reply: string | null; escalate: boolean; reason: string | null; usedChunks: number; retrieved: { similarity: number; preview: string }[]; error?: string };

function TestAssistantBox() {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);

  async function run() {
    if (!q.trim()) return;
    setBusy(true); setResult(null);
    try {
      const res = await fetch("/api/admin/assistant/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: q.trim() }) });
      setResult(await res.json());
    } catch { setResult({ reply: null, escalate: true, reason: "connection error", usedChunks: 0, retrieved: [], error: "Connection error" }); }
    finally { setBusy(false); }
  }

  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <p className="text-xs font-bold text-slate-400 uppercase flex items-center gap-1.5"><FlaskConical className="w-3.5 h-3.5" /> Test the assistant (no message is sent)</p>
      <div className="flex gap-2">
        <input className={`${inp} flex-1`} placeholder="Ask like a customer would… e.g. What are your pricing plans?" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === "Enter") run(); }} />
        <button onClick={run} disabled={busy || !q.trim()} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-60">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />} Test
        </button>
      </div>
      {result && (
        <div className="space-y-2">
          {result.error
            ? <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-700">{result.error}</div>
            : result.escalate
              ? <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 text-sm text-amber-800"><b>Would escalate to a human.</b>{result.reason ? ` Reason: ${result.reason}` : ""}</div>
              : <div className="bg-brand-green/10 border border-brand-green/40 rounded-lg px-4 py-3 text-sm whitespace-pre-wrap">{result.reply}</div>}
          {result.retrieved?.length > 0 && (
            <details className="text-xs text-slate-500">
              <summary className="cursor-pointer font-semibold">Retrieved context ({result.usedChunks} used)</summary>
              <div className="mt-1.5 space-y-1">
                {result.retrieved.map((r, i) => (
                  <p key={i} className="bg-slate-50 rounded px-2 py-1.5"><b>{r.similarity}</b> — {r.preview}…</p>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
    </section>
  );
}

// ── Templates ─────────────────────────────────────────────────────────────────
type WaTplComponent = {
  type: string; format?: string; text?: string;
  buttons?: { type: string; text?: string; url?: string; phone_number?: string; example?: unknown }[];
  cards?: { components?: WaTplComponent[] }[];
};
type WaTemplateRow = {
  id?: string; name: string; status: string; language: string; category: string;
  rejected_reason?: string | null;
  components?: WaTplComponent[];
};

type TplBtnType = "QUICK_REPLY" | "URL" | "PHONE_NUMBER" | "COPY_CODE";
type TplButton = { type: TplBtnType; text: string; url: string; phoneNumber: string; example: string };
type TplCard = { headerFormat: "IMAGE" | "VIDEO"; headerHandle: string; fileName: string; previewUrl: string; bodyText: string; buttons: TplButton[]; uploading: boolean };
type TplHeaderType = "NONE" | "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT";

const newTplButton = (type: TplBtnType = "QUICK_REPLY"): TplButton =>
  ({ type, text: type === "URL" ? "Visit website" : type === "PHONE_NUMBER" ? "Call us" : "", url: "", phoneNumber: "", example: "" });
const newTplCard = (): TplCard =>
  ({ headerFormat: "IMAGE", headerHandle: "", fileName: "", previewUrl: "", bodyText: "", buttons: [newTplButton("QUICK_REPLY")], uploading: false });

function serializeTplButtons(btns: TplButton[]) {
  return btns.map(b =>
    b.type === "QUICK_REPLY" ? { type: b.type, text: b.text }
    : b.type === "URL" ? { type: b.type, text: b.text, url: b.url }
    : b.type === "PHONE_NUMBER" ? { type: b.type, text: b.text, phoneNumber: b.phoneNumber }
    : { type: b.type, example: b.example });
}

// Sample media goes to Meta's resumable upload API → header_handle for the submission.
async function uploadTplSample(file: File, channelId?: string | null): Promise<{ handle?: string; error?: string }> {
  const fd = new FormData(); fd.append("file", file);
  if (channelId) fd.append("channelId", channelId);
  try {
    const res = await fetch("/api/admin/templates/media", { method: "POST", body: fd });
    const d = await res.json().catch(() => ({}));
    return res.ok ? { handle: d.handle } : { error: d.error || `HTTP ${res.status}` };
  } catch { return { error: "Could not reach the server" }; }
}

const fillTplVars = (text: string, ex: string[]) =>
  text.replace(/\{\{(\d+)\}\}/g, (_m, n) => ex[Number(n) - 1]?.trim() || `{{${n}}}`);

function SamplePicker({ accept, fileName, uploading, previewUrl, hint, onFile }: {
  accept: string; fileName: string; uploading: boolean; previewUrl: string; hint: string; onFile: (f: File) => void;
}) {
  return (
    <label className="flex items-center gap-3 border border-dashed border-slate-300 rounded-lg px-3 py-2 cursor-pointer hover:border-brand-dark/50 bg-slate-50">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {previewUrl ? <img src={previewUrl} alt="" className="w-10 h-10 rounded object-cover" /> : <UploadCloud className="w-5 h-5 text-slate-400 shrink-0" />}
      <span className="text-xs text-slate-500 flex-1 truncate">
        {uploading ? "Uploading sample to Meta…" : fileName ? `✓ ${fileName} — sample uploaded` : hint}
      </span>
      {uploading && <Loader2 className="w-4 h-4 animate-spin text-slate-400 shrink-0" />}
      <input type="file" accept={accept} className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }} />
    </label>
  );
}

function TplButtonEditor({ btns, max, onChange }: { btns: TplButton[]; max: number; onChange: (b: TplButton[]) => void }) {
  const set = (i: number, patch: Partial<TplButton>) => onChange(btns.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  return (
    <div className="space-y-2">
      {btns.map((b, i) => (
        <div key={i} className="flex gap-2 items-center">
          <select className={`${inp} w-32 shrink-0`} value={b.type} onChange={e => set(i, { ...newTplButton(e.target.value as TplBtnType) })}>
            <option value="QUICK_REPLY">Quick reply</option>
            <option value="URL">URL</option>
            <option value="PHONE_NUMBER">Phone</option>
            <option value="COPY_CODE">Copy code</option>
          </select>
          {b.type === "COPY_CODE"
            ? <input className={`${inp} flex-1`} placeholder="Example code, e.g. SAVE20" maxLength={15} value={b.example} onChange={e => set(i, { example: e.target.value })} />
            : <input className={`${inp} w-40 shrink-0`} placeholder="Button text" maxLength={25} value={b.text} onChange={e => set(i, { text: e.target.value })} />}
          {b.type === "URL" && <input className={`${inp} flex-1`} placeholder="https://example.com" value={b.url} onChange={e => set(i, { url: e.target.value })} />}
          {b.type === "PHONE_NUMBER" && <input className={`${inp} flex-1`} placeholder="+919876543210" value={b.phoneNumber} onChange={e => set(i, { phoneNumber: e.target.value })} />}
          <button onClick={() => onChange(btns.filter((_, j) => j !== i))} className="p-1.5 text-slate-400 hover:text-red-600 shrink-0"><X className="w-4 h-4" /></button>
        </div>
      ))}
      {btns.length < max && (
        <button onClick={() => onChange([...btns, newTplButton()])} className="text-xs font-semibold text-brand-dark flex items-center gap-1 hover:underline">
          <Plus className="w-3.5 h-3.5" /> Add button
        </button>
      )}
    </div>
  );
}

// WhatsApp-style live preview of the template being built.
function TplPreview({ mode, headerType, headerText, headerExample, headerPreviewUrl, headerFileName, bodyText, footerText, examples, buttons, cards }: {
  mode: "standard" | "carousel"; headerType: TplHeaderType; headerText: string; headerExample: string;
  headerPreviewUrl: string; headerFileName: string; bodyText: string; footerText: string; examples: string[];
  buttons: TplButton[]; cards: TplCard[];
}) {
  const btnRow = (b: TplButton, i: number) => (
    <div key={i} className="border-t border-slate-100 py-1.5 text-center text-[12px] font-semibold text-sky-600 flex items-center justify-center gap-1">
      {b.type === "URL" && <Link2 className="w-3 h-3" />}{b.type === "PHONE_NUMBER" && <Phone className="w-3 h-3" />}{b.type === "COPY_CODE" && <Copy className="w-3 h-3" />}
      {b.type === "COPY_CODE" ? "Copy code" : b.text || "Button"}
    </div>
  );
  const mediaBox = (format: string, url: string, name: string) => (
    <div className="bg-slate-200 h-28 flex items-center justify-center overflow-hidden">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {format === "IMAGE" && url ? <img src={url} alt="" className="w-full h-full object-cover" /> :
        <span className="text-slate-400 flex flex-col items-center gap-1 text-[10px]">
          {format === "VIDEO" ? <Video className="w-6 h-6" /> : format === "DOCUMENT" ? <FileText className="w-6 h-6" /> : <ImageIcon className="w-6 h-6" />}
          {name || format.toLowerCase()}
        </span>}
    </div>
  );
  return (
    <div className="bg-[#e5ddd5] rounded-card p-4 sticky top-4">
      <p className="text-[10px] font-bold text-slate-600 uppercase mb-2">Live preview</p>
      <div className="bg-white rounded-lg shadow-sm overflow-hidden max-w-[270px]">
        {mode === "standard" && headerType !== "NONE" && (
          headerType === "TEXT"
            ? <p className="px-3 pt-2 text-[13px] font-bold text-slate-800">{fillTplVars(headerText || "Header", [headerExample])}</p>
            : mediaBox(headerType, headerPreviewUrl, headerFileName)
        )}
        <p className="px-3 py-2 text-[13px] text-slate-800 whitespace-pre-wrap">{fillTplVars(bodyText, examples) || "Your message body appears here…"}</p>
        {footerText.trim() && <p className="px-3 pb-1.5 text-[11px] text-slate-400">{footerText}</p>}
        <p className="px-3 pb-1.5 text-right text-[10px] text-slate-300">10:30</p>
        {mode === "standard" && buttons.map(btnRow)}
      </div>
      {mode === "carousel" && (
        <div className="flex gap-2 mt-2 overflow-x-auto pb-1">
          {cards.map((c, i) => (
            <div key={i} className="bg-white rounded-lg shadow-sm overflow-hidden w-[170px] shrink-0">
              {mediaBox(c.headerFormat, c.previewUrl, c.fileName)}
              <p className="px-2 py-1.5 text-[11px] text-slate-800 min-h-[2rem]">{c.bodyText || `Card ${i + 1} text…`}</p>
              {c.buttons.map(btnRow)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function TemplatesTab() {
  const ask = useConfirm();
  const [templates, setTemplates] = useState<WaTemplateRow[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [mode, setMode] = useState<"standard" | "carousel">("standard");
  const [name, setName] = useState("");
  const [language, setLanguage] = useState("en_US");
  const [category, setCategory] = useState<"MARKETING" | "UTILITY">("MARKETING");
  const [headerType, setHeaderType] = useState<TplHeaderType>("NONE");
  const [headerText, setHeaderText] = useState("");
  const [headerExample, setHeaderExample] = useState("");
  const [headerHandle, setHeaderHandle] = useState("");
  const [headerFileName, setHeaderFileName] = useState("");
  const [headerPreviewUrl, setHeaderPreviewUrl] = useState("");
  const [headerUploading, setHeaderUploading] = useState(false);
  const [bodyText, setBodyText] = useState("");
  const [footerText, setFooterText] = useState("");
  const [examples, setExamples] = useState("");
  const [buttons, setButtons] = useState<TplButton[]>([]);
  const [clickTracking, setClickTracking] = useState(false);
  const [cards, setCards] = useState<TplCard[]>([newTplCard(), newTplCard()]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [showBuilder, setShowBuilder] = useState(false);
  const [query, setQuery] = useState("");
  const [statusTab, setStatusTab] = useState<"ALL" | "PENDING" | "APPROVED" | "ACTION">("ALL");
  const [favs, setFavs] = useState<string[]>([]);
  const [channelId, setChannelId] = useState<string | null>(null);   // which number's WABA

  useEffect(() => { try { setFavs(JSON.parse(localStorage.getItem("wa_tpl_favs") || "[]")); } catch { /* fresh */ } }, []);
  const toggleFav = (n: string) => setFavs(f => {
    const next = f.includes(n) ? f.filter(x => x !== n) : [...f, n];
    localStorage.setItem("wa_tpl_favs", JSON.stringify(next));
    return next;
  });

  // Prefill the builder from an existing template (media samples must be re-uploaded).
  function copyTemplate(t: WaTemplateRow) {
    const comps = t.components ?? [];
    const fromMetaButtons = (bs: NonNullable<WaTplComponent["buttons"]>): TplButton[] => bs.map(b => ({
      ...newTplButton(b.type as TplBtnType), text: b.text ?? "", url: b.url ?? "", phoneNumber: b.phone_number ?? "",
      example: typeof b.example === "string" ? b.example : Array.isArray(b.example) ? String(b.example[0] ?? "") : "",
    }));
    setName(`${t.name}_copy`); setLanguage(t.language);
    setCategory(t.category === "UTILITY" ? "UTILITY" : "MARKETING");
    const body = comps.find(c => c.type === "BODY");
    setBodyText(body?.text ?? "");
    setFooterText(comps.find(c => c.type === "FOOTER")?.text ?? "");
    setExamples("");
    const carousel = comps.find(c => c.type === "CAROUSEL");
    if (carousel?.cards?.length) {
      setMode("carousel");
      setCards(carousel.cards.map(card => {
        const cc = card.components ?? [];
        return { ...newTplCard(),
          headerFormat: (cc.find(x => x.type === "HEADER")?.format === "VIDEO" ? "VIDEO" : "IMAGE") as "IMAGE" | "VIDEO",
          bodyText: cc.find(x => x.type === "BODY")?.text ?? "",
          buttons: fromMetaButtons(cc.find(x => x.type === "BUTTONS")?.buttons ?? []),
        };
      }));
    } else {
      setMode("standard");
      const h = comps.find(c => c.type === "HEADER");
      setHeaderType((h?.format as TplHeaderType) ?? "NONE");
      setHeaderText(h?.format === "TEXT" ? h.text ?? "" : "");
      setHeaderHandle(""); setHeaderFileName(""); setHeaderPreviewUrl("");
      setButtons(fromMetaButtons(comps.find(c => c.type === "BUTTONS")?.buttons ?? []));
      setCards([newTplCard(), newTplCard()]);
    }
    setMsg(`Copied "${t.name}" — media samples need a fresh upload before submitting.`);
    setShowBuilder(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const d = await fetch(`/api/admin/templates${channelId ? `?channelId=${channelId}` : ""}`).then(r => r.json());
      setTemplates(d.templates ?? []); setNotice(d.notice ?? null);
    } catch { /* keep last list */ }
    setRefreshing(false);
  }, [channelId]);
  useEffect(() => { load(); }, [load]);

  async function pickHeaderFile(f: File) {
    setHeaderUploading(true); setMsg(null);
    const preview = headerType === "IMAGE" ? URL.createObjectURL(f) : "";
    const r = await uploadTplSample(f, channelId);
    setHeaderUploading(false);
    if (r.error || !r.handle) { setMsg(r.error ?? "Upload failed"); return; }
    setHeaderHandle(r.handle); setHeaderFileName(f.name); setHeaderPreviewUrl(preview);
  }

  async function pickCardFile(i: number, f: File) {
    setMsg(null);
    setCards(cs => cs.map((c, j) => (j === i ? { ...c, uploading: true } : c)));
    const preview = cards[i].headerFormat === "IMAGE" ? URL.createObjectURL(f) : "";
    const r = await uploadTplSample(f, channelId);
    setCards(cs => cs.map((c, j) => (j === i
      ? { ...c, uploading: false, ...(r.handle ? { headerHandle: r.handle, fileName: f.name, previewUrl: preview } : {}) }
      : c)));
    if (r.error) setMsg(r.error);
  }

  const setCard = (i: number, patch: Partial<TplCard>) => setCards(cs => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const exampleList = examples.split(/\r?\n/).map(v => v.trim()).filter(Boolean);

  async function create() {
    setMsg(null);
    if (!name.trim() || !bodyText.trim()) { setMsg("Name and body are required."); return; }
    const bodyVarCount = Math.max(0, ...[...bodyText.matchAll(/\{\{(\d+)\}\}/g)].map(m => Number(m[1])));
    if (bodyVarCount > 0 && exampleList.length < bodyVarCount) { setMsg(`Body uses {{${bodyVarCount}}} — provide ${bodyVarCount} example value(s), one per line.`); return; }
    const payload: Record<string, unknown> = {
      name: name.trim(), language: language.trim() || "en_US", category,
      bodyText, footerText: footerText.trim() || undefined, exampleValues: exampleList,
      channelId,
    };
    if (mode === "carousel") {
      if (cards.length < 2) { setMsg("A carousel needs at least 2 cards."); return; }
      for (const [i, c] of cards.entries()) {
        if (!c.headerHandle) { setMsg(`Card ${i + 1}: upload its ${c.headerFormat.toLowerCase()} first.`); return; }
        if (!c.bodyText.trim()) { setMsg(`Card ${i + 1}: body text is required.`); return; }
        if (c.buttons.some(b => b.type !== "COPY_CODE" && !b.text.trim())) { setMsg(`Card ${i + 1}: every button needs text.`); return; }
      }
      payload.carouselCards = cards.map(c => ({ headerFormat: c.headerFormat, headerHandle: c.headerHandle, bodyText: c.bodyText, buttons: serializeTplButtons(c.buttons) }));
    } else {
      payload.headerType = headerType;
      if (headerType === "TEXT") {
        if (!headerText.trim()) { setMsg("Header text is required for a text header."); return; }
        payload.headerText = headerText; payload.headerExample = headerExample;
      }
      if (headerType === "IMAGE" || headerType === "VIDEO" || headerType === "DOCUMENT") {
        if (!headerHandle) { setMsg(`Upload a sample ${headerType.toLowerCase()} for the header first.`); return; }
        payload.headerHandle = headerHandle;
      }
      if (buttons.some(b => b.type !== "COPY_CODE" && !b.text.trim())) { setMsg("Every button needs text."); return; }
      if (buttons.some(b => b.type === "URL" && !b.url.trim())) { setMsg("URL buttons need a link."); return; }
      if (buttons.length) payload.buttons = serializeTplButtons(buttons);
      if (clickTracking && buttons.some(b => b.type === "URL")) payload.clickTracking = true;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/templates", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || "Failed to submit");
      else {
        setMsg(`Submitted — status ${d.status}. Meta approval usually takes minutes to a few hours; hit Refresh to check.`);
        setName(""); setBodyText(""); setFooterText(""); setExamples(""); setButtons([]); setClickTracking(false);
        setHeaderType("NONE"); setHeaderText(""); setHeaderExample(""); setHeaderHandle(""); setHeaderFileName(""); setHeaderPreviewUrl("");
        setCards([newTplCard(), newTplCard()]);
        load();
      }
    } finally { setBusy(false); }
  }

  async function remove(n: string) {
    if (!(await ask({
      title: "Delete this template?", tone: "danger", confirmLabel: "Delete template",
      message: "Every language variant goes with it, and any broadcast or flow still pointing at this name will start failing.",
      facts: [{ label: "Template", value: n }],
    }))) return;
    await fetch("/api/admin/templates", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: n, channelId }) });
    load();
  }

  const ACTIONABLE = ["REJECTED", "PAUSED", "DISABLED", "IN_APPEAL"];

  const tplType = (t: WaTemplateRow) => {
    const comps = t.components ?? [];
    if (comps.some(c => c.type === "CAROUSEL")) return "Carousel";
    const h = comps.find(c => c.type === "HEADER");
    if (h?.format && h.format !== "TEXT") return h.format.charAt(0) + h.format.slice(1).toLowerCase();
    return "Text";
  };

  const visibleTemplates = templates
    .filter(t => statusTab === "ALL" ? true : statusTab === "ACTION" ? ACTIONABLE.includes(t.status) : t.status === statusTab)
    .filter(t => {
      const q = query.trim().toLowerCase();
      return !q || t.name.includes(q) || t.status.toLowerCase().includes(q) || t.category.toLowerCase().includes(q) || tplType(t).toLowerCase().includes(q);
    })
    .sort((a, b) => Number(favs.includes(b.name)) - Number(favs.includes(a.name)));

  const segBtn = (active: boolean) =>
    `px-3 py-1.5 rounded-lg text-xs font-bold ${active ? "bg-brand-700 text-white" : "bg-slate-100 text-slate-500 hover:bg-slate-200"}`;

  return (
    <div className="max-w-5xl space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-extrabold text-brand-dark">Template Messages</h2>
          <p className="text-sm text-slate-500">Build templates per Meta&apos;s guidelines — text, media headers, buttons, or carousels. Only APPROVED templates can be broadcast.</p>
        </div>
        <div className="flex gap-2 shrink-0 items-center">
          <ChannelSelect value={channelId} onChange={setChannelId} allLabel="Number: default" className={`${inp} !py-2 text-xs`} />
          <button onClick={load} disabled={refreshing} className="px-4 py-2 rounded-lg border border-brand-dark text-brand-dark text-sm font-bold flex items-center gap-2 disabled:opacity-60 hover:bg-brand-600/5">
            <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} /> Sync Status
          </button>
          <button onClick={() => setShowBuilder(v => !v)} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold flex items-center gap-2">
            {showBuilder ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />} {showBuilder ? "Close" : "New"}
          </button>
        </div>
      </div>

      {notice && <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 text-sm text-amber-800">{notice}</div>}

      {showBuilder && <div className="grid lg:grid-cols-[1fr_310px] gap-5 items-start">
        <section className="bg-white rounded-card border border-line p-5 space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-xs font-bold text-slate-400 uppercase">New template</p>
            <div className="flex gap-1.5">
              <button className={segBtn(mode === "standard")} onClick={() => setMode("standard")}><MessageSquare className="w-3.5 h-3.5 inline mr-1" />Standard</button>
              <button className={segBtn(mode === "carousel")} onClick={() => setMode("carousel")}><GalleryHorizontalEnd className="w-3.5 h-3.5 inline mr-1" />Carousel</button>
            </div>
          </div>

          <div className="grid grid-cols-[1fr_7rem_8rem] gap-2">
            <input className={inp} placeholder="name (lowercase_underscores)" value={name} onChange={e => setName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"))} />
            <input className={inp} placeholder="en_US" value={language} onChange={e => setLanguage(e.target.value)} />
            <select className={inp} value={category} onChange={e => setCategory(e.target.value as "MARKETING" | "UTILITY")}>
              <option value="MARKETING">Marketing</option>
              <option value="UTILITY">Utility</option>
            </select>
          </div>

          {mode === "standard" && (
            <div className="space-y-2">
              <p className="text-xs font-bold text-slate-400 uppercase">Header</p>
              <div className="flex gap-1.5 flex-wrap">
                {(["NONE", "TEXT", "IMAGE", "VIDEO", "DOCUMENT"] as TplHeaderType[]).map(h => (
                  <button key={h} className={segBtn(headerType === h)} onClick={() => { setHeaderType(h); setHeaderHandle(""); setHeaderFileName(""); setHeaderPreviewUrl(""); }}>
                    {h === "NONE" ? "None" : h === "TEXT" ? "Text" : h === "IMAGE" ? <><ImageIcon className="w-3.5 h-3.5 inline mr-1" />Image</> : h === "VIDEO" ? <><Video className="w-3.5 h-3.5 inline mr-1" />Video</> : <><FileText className="w-3.5 h-3.5 inline mr-1" />Document</>}
                  </button>
                ))}
              </div>
              {headerType === "TEXT" && (
                <div className="grid grid-cols-2 gap-2">
                  <input className={inp} placeholder="Header text (60 chars, may use {{1}})" maxLength={60} value={headerText} onChange={e => setHeaderText(e.target.value)} />
                  {/\{\{1\}\}/.test(headerText) && <input className={inp} placeholder="Example for {{1}}" value={headerExample} onChange={e => setHeaderExample(e.target.value)} />}
                </div>
              )}
              {(headerType === "IMAGE" || headerType === "VIDEO" || headerType === "DOCUMENT") && (
                <SamplePicker
                  accept={headerType === "IMAGE" ? "image/jpeg,image/png" : headerType === "VIDEO" ? "video/mp4" : "application/pdf"}
                  fileName={headerFileName} uploading={headerUploading} previewUrl={headerPreviewUrl}
                  hint={`Upload a sample ${headerType.toLowerCase()} (${headerType === "IMAGE" ? "JPEG/PNG" : headerType === "VIDEO" ? "MP4" : "PDF"}) — reviewers see this; the actual media is chosen when you broadcast`}
                  onFile={pickHeaderFile}
                />
              )}
            </div>
          )}

          <div className="space-y-3">
            <div className="space-y-1">
              <p className="text-xs font-bold text-slate-400 uppercase">{mode === "carousel" ? "Message bubble (shown above the cards)" : "Message body"}</p>
              <p className="text-[11px] text-slate-500">The main text your customer reads. Put <span className="font-mono text-slate-600">{"{{1}}"}</span>, <span className="font-mono text-slate-600">{"{{2}}"}</span> where you want fill-in-the-blanks (like a name or date) that you set each time you send.</p>
              <textarea className={`${inp} w-full`} rows={4} maxLength={1024} placeholder={"e.g. Hi {{1}}, your {{2}} class starts tomorrow at 7 PM — see you there!"} value={bodyText} onChange={e => setBodyText(e.target.value)} />
            </div>
            {/\{\{\d+\}\}/.test(bodyText) && (
              <div className="space-y-1">
                <p className="text-[11px] font-bold text-slate-600">Sample values <span className="font-normal text-slate-400">— one per line, in order ({"{{1}}"} first). Meta reviews these; your customers never see them.</span></p>
                <textarea className={`${inp} w-full font-mono`} rows={2} placeholder={"Asha\ntomorrow 7 PM"} value={examples} onChange={e => setExamples(e.target.value)} />
              </div>
            )}
            {mode === "standard" && (
              <div className="space-y-1">
                <p className="text-[11px] font-bold text-slate-600">Footer <span className="font-normal text-slate-400">(optional)</span></p>
                <p className="text-[11px] text-slate-500">A small grey line under the message — usually a sign-off or an opt-out note.</p>
                <input className={`${inp} w-full`} placeholder="e.g. Team AnalytixLabs · Reply STOP to opt out" maxLength={60} value={footerText} onChange={e => setFooterText(e.target.value)} />
              </div>
            )}
          </div>

          {mode === "standard" && (
            <div className="space-y-2">
              <p className="text-xs font-bold text-slate-400 uppercase">Buttons <span className="font-normal normal-case">(up to 10 — max 2 URL, 1 phone)</span></p>
              <TplButtonEditor btns={buttons} max={10} onChange={setButtons} />
              {buttons.some(b => b.type === "URL") && (
                <div className="flex items-start gap-3 bg-brand-50 border border-brand-100 rounded-lg px-3 py-2.5">
                  <label className="flex items-center gap-2 shrink-0 cursor-pointer pt-0.5">
                    <input type="checkbox" checked={clickTracking} onChange={e => setClickTracking(e.target.checked)} className="accent-brand-700" />
                    <span className="text-xs font-bold text-brand-700 flex items-center gap-1"><MousePointerClick className="w-3.5 h-3.5" />Enable Click Tracking</span>
                  </label>
                  <p className="text-[11px] text-brand-700">
                    {/* Show the origin that will ACTUALLY be baked in — the
                        configured value when it's real, else this host — rather
                        than echoing a placeholder NEXT_PUBLIC_SITE_URL. */}
                    To track clicks we send users a link of the format {trackingPreviewOrigin()}/r/xxxx which redirects to your URL on click. Click stats show on the campaign dashboard.
                  </p>
                </div>
              )}
            </div>
          )}

          {mode === "carousel" && (
            <div className="space-y-3">
              <p className="text-xs font-bold text-slate-400 uppercase">Cards ({cards.length}/10) <span className="font-normal normal-case">— Meta requires every card to have the same structure</span></p>
              {cards.map((c, i) => (
                <div key={i} className="border border-line rounded-lg p-3 space-y-2 bg-slate-50/60">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-slate-500">Card {i + 1}</p>
                    <div className="flex items-center gap-2">
                      <select className={`${inp} text-xs py-1`} value={c.headerFormat} onChange={e => setCard(i, { headerFormat: e.target.value as "IMAGE" | "VIDEO", headerHandle: "", fileName: "", previewUrl: "" })}>
                        <option value="IMAGE">Image</option>
                        <option value="VIDEO">Video</option>
                      </select>
                      {cards.length > 2 && <button onClick={() => setCards(cs => cs.filter((_, j) => j !== i))} className="p-1 text-slate-400 hover:text-red-600"><X className="w-4 h-4" /></button>}
                    </div>
                  </div>
                  <SamplePicker
                    accept={c.headerFormat === "IMAGE" ? "image/jpeg,image/png" : "video/mp4"}
                    fileName={c.fileName} uploading={c.uploading} previewUrl={c.previewUrl}
                    hint={`Upload card ${c.headerFormat.toLowerCase()} (${c.headerFormat === "IMAGE" ? "JPEG/PNG" : "MP4"})`}
                    onFile={f => pickCardFile(i, f)}
                  />
                  <input className={`${inp} w-full`} placeholder="Card text (160 chars)" maxLength={160} value={c.bodyText} onChange={e => setCard(i, { bodyText: e.target.value })} />
                  <TplButtonEditor btns={c.buttons} max={2} onChange={b => setCard(i, { buttons: b })} />
                </div>
              ))}
              {cards.length < 10 && (
                <button onClick={() => setCards(cs => [...cs, newTplCard()])} className="text-xs font-semibold text-brand-dark flex items-center gap-1 hover:underline">
                  <Plus className="w-3.5 h-3.5" /> Add card
                </button>
              )}
            </div>
          )}

          <div className="flex items-center gap-3 pt-1">
            <button onClick={create} disabled={busy} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-60">
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Submit to Meta for approval
            </button>
            {msg && <span className="text-xs text-slate-500">{msg}</span>}
          </div>
        </section>

        <TplPreview
          mode={mode} headerType={headerType} headerText={headerText} headerExample={headerExample}
          headerPreviewUrl={headerPreviewUrl} headerFileName={headerFileName}
          bodyText={bodyText} footerText={footerText} examples={exampleList} buttons={buttons} cards={cards}
        />
      </div>}

      <div className="bg-white rounded-card border border-line overflow-hidden">
        <div className="px-4 pt-4 space-y-3">
          <input className={`${inp} w-full max-w-sm`} placeholder="Search templates (status, name etc.)" value={query} onChange={e => setQuery(e.target.value)} />
          <div className="flex gap-6 text-sm font-semibold border-b border-slate-100">
            {([["ALL", "All"], ["PENDING", "Pending"], ["APPROVED", "Approved"], ["ACTION", "Action Required"]] as const).map(([k, label]) => {
              const count = k === "ALL" ? templates.length
                : k === "ACTION" ? templates.filter(t => ACTIONABLE.includes(t.status)).length
                : templates.filter(t => t.status === k).length;
              return (
                <button key={k} onClick={() => setStatusTab(k)}
                  className={`pb-2 -mb-px border-b-2 flex items-center gap-1.5 ${statusTab === k ? "border-brand-dark text-brand-dark" : "border-transparent text-slate-400 hover:text-slate-600"}`}>
                  {label}<span className="text-[10px] bg-slate-100 rounded-full px-1.5 py-0.5 font-bold">{count}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="divide-y divide-slate-100">
          {visibleTemplates.map(t => (
            <div key={`${t.name}-${t.language}`} className="px-4 py-3 flex items-center gap-4 hover:bg-slate-50">
              <div className="w-52 min-w-0 shrink-0">
                <p className="font-mono text-xs font-semibold text-brand-dark truncate">{t.name}</p>
                {t.status === "REJECTED" && t.rejected_reason && <p className="text-[11px] text-red-500 truncate">Rejected: {t.rejected_reason.replaceAll("_", " ").toLowerCase()}</p>}
              </div>
              <span className="w-24 shrink-0 text-[11px] font-bold text-slate-400 uppercase">{t.category}</span>
              <span className={`w-24 shrink-0 text-[11px] font-bold ${t.status === "APPROVED" ? "text-brand-600" : ACTIONABLE.includes(t.status) ? "text-red-500" : "text-amber-500"}`}>{t.status}</span>
              <span className="w-20 shrink-0 text-[11px] font-bold text-slate-500 uppercase">{tplType(t)}</span>
              <span className="w-16 shrink-0 text-[11px] text-slate-400">{t.language}</span>
              <div className="flex-1" />
              <button onClick={() => toggleFav(t.name)} title="Favourite" className={`p-1.5 rounded-lg hover:bg-slate-100 ${favs.includes(t.name) ? "text-amber-400" : "text-slate-300 hover:text-slate-500"}`}>
                <Star className="w-4 h-4" fill={favs.includes(t.name) ? "currentColor" : "none"} />
              </button>
              <button onClick={() => copyTemplate(t)} title="Duplicate into builder" className="p-1.5 text-slate-400 hover:text-brand-dark hover:bg-slate-100 rounded-lg"><Copy className="w-4 h-4" /></button>
              <button onClick={() => remove(t.name)} title="Delete" className="p-1.5 text-slate-300 hover:text-red-600 hover:bg-red-50 rounded-lg"><Trash2 className="w-4 h-4" /></button>
            </div>
          ))}
          {visibleTemplates.length === 0 && (
            <p className="px-4 py-8 text-center text-slate-400 text-sm">
              {templates.length === 0 ? "No templates yet — hit + New to build your first one." : "Nothing matches this filter."}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

// ── WhatsApp Forms (Meta Flows — native in-chat forms) ────────────────────────
type WaFormRow = { id: string; name: string; status: string; categories: string[]; validationErrors: string[]; previewUrl: string | null };
type UiFormFieldType = "text" | "email" | "phone" | "number" | "textarea" | "dropdown" | "radio" | "checkbox" | "date" | "optin";
type UiFormField = { type: UiFormFieldType; label: string; required: boolean; options: string };

const FORM_FIELD_TYPES: { v: UiFormFieldType; label: string }[] = [
  { v: "text", label: "Text" }, { v: "email", label: "Email" }, { v: "phone", label: "Phone" },
  { v: "number", label: "Number" }, { v: "textarea", label: "Long text" }, { v: "dropdown", label: "Dropdown" },
  { v: "radio", label: "Single choice" }, { v: "checkbox", label: "Multi choice" },
  { v: "date", label: "Date" }, { v: "optin", label: "Opt-in tick" },
];
const isChoice = (t: UiFormFieldType) => t === "dropdown" || t === "radio" || t === "checkbox";

type FormResp = { id: string; phone: string; formId: string | null; status: string; data: Record<string, string> | null; sentAt: string; submittedAt: string | null };
function FormResponsesPanel() {
  const [responses, setResponses] = useState<FormResp[]>([]);
  const [open, setOpen] = useState(false);
  const load = useCallback(() => { fetch("/api/admin/form-responses").then(r => r.json()).then(d => setResponses(d.responses ?? [])).catch(() => {}); }, []);
  useEffect(() => { if (open) load(); }, [open, load]);
  const submitted = responses.filter(r => r.status === "submitted").length;
  const abandoned = responses.filter(r => r.status === "abandoned").length;
  const badge = (s: string) => s === "submitted" ? "bg-emerald-50 text-emerald-700" : s === "abandoned" ? "bg-amber-50 text-amber-700" : "bg-canvas text-ink-400";
  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <button onClick={() => setOpen(o => !o)} className="w-full flex items-center justify-between">
        <span className="text-sm font-bold text-ink-900 flex items-center gap-2"><ClipboardList className="w-4 h-4 text-brand-700" /> Form responses</span>
        <span className="text-[11px] text-ink-400">{submitted} submitted · {abandoned} abandoned · {open ? "hide" : "show"}</span>
      </button>
      {open && (responses.length ? (
        <div className="space-y-1.5 max-h-96 overflow-y-auto">
          {responses.map(r => (
            <div key={r.id} className="border border-line rounded-control px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-ink-900 truncate">{r.phone || "—"}</span>
                <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full shrink-0 ${badge(r.status)}`}>{r.status.toUpperCase()}</span>
              </div>
              {r.data && Object.keys(r.data).length > 0 && <p className="text-[11px] text-ink-500 mt-0.5 break-words">{Object.entries(r.data).map(([k, v]) => `${k}: ${v}`).join(" · ")}</p>}
              <p className="text-[10px] text-ink-400 mt-0.5">{new Date(r.submittedAt ?? r.sentAt).toLocaleString()}</p>
            </div>
          ))}
        </div>
      ) : <p className="text-xs text-ink-400">No form responses yet.</p>)}
    </section>
  );
}

function FormsTab({ goTo }: { goTo: (t: Tab) => void }) {
  const ask = useConfirm();
  const [forms, setForms] = useState<WaFormRow[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [showBuilder, setShowBuilder] = useState(false);
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [fields, setFields] = useState<UiFormField[]>([
    { type: "text", label: "Full name", required: true, options: "" },
    { type: "phone", label: "Mobile number", required: true, options: "" },
  ]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [channelId, setChannelId] = useState<string | null>(null);   // which number's WABA
  const [editingId, setEditingId] = useState<string | null>(null);   // editing a draft in place
  const [cloneNote, setCloneNote] = useState<string | null>(null);   // editing a copy of a published form

  function resetBuilder() {
    setName(""); setTitle(""); setEditingId(null); setCloneNote(null);
    setFields([{ type: "text", label: "Full name", required: true, options: "" }, { type: "phone", label: "Mobile number", required: true, options: "" }]);
  }

  // Open an existing form in the builder. Drafts edit in place; published forms
  // are immutable on Meta, so we pre-fill a COPY that saves as a new form.
  async function openEdit(f: WaFormRow) {
    setMsg(null); setBusy("load:" + f.id);
    try {
      const d = await fetch(`/api/admin/waforms?def=${f.id}${channelId ? `&channelId=${channelId}` : ""}`).then(r => r.json());
      if (d.error) { setMsg(d.error); return; }
      const published = f.status === "PUBLISHED";
      setName(published ? `${f.name} copy` : f.name);
      setTitle(d.title || "");
      setFields((d.fields ?? []).map((x: { type: UiFormFieldType; label: string; required: boolean; options?: string[] }) => ({ type: x.type, label: x.label, required: x.required, options: (x.options ?? []).join(", ") })));
      setEditingId(published ? null : f.id);
      setCloneNote(published ? f.name : null);
      setShowBuilder(true);
    } finally { setBusy(null); }
  }

  // Save edits to an existing draft (re-uploads its Flow JSON).
  async function update(publish: boolean) {
    setMsg(null);
    if (!fields.some(f => f.label.trim())) { setMsg("Add at least one field."); return; }
    setBusy(publish ? "publish" : "draft");
    try {
      const res = await fetch("/api/admin/waforms", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingId, name: name.trim(), title: title.trim() || name.trim(), publish, channelId,
          fields: fields.filter(f => f.label.trim()).map(f => ({ type: f.type, label: f.label.trim(), required: f.required, options: f.options.split(",").map(s => s.trim()).filter(Boolean) })),
        }),
      });
      const d = await res.json();
      if (!res.ok) { setMsg(d.error || "Failed"); return; }
      if (d.validationErrors?.length) setMsg(`Saved as draft, but Meta flagged: ${d.validationErrors.join(" · ")}`);
      else if (d.publishError) setMsg(`Saved — publishing failed: ${d.publishError}`);
      else setMsg(d.status === "PUBLISHED" ? "Updated & published ✓" : "Draft updated ✓");
      resetBuilder();
      load();
    } finally { setBusy(null); }
  }

  // Rename a form (works on published too — only content is locked once live).
  async function renameForm(f: WaFormRow) {
    const next = prompt("Rename form", f.name);
    if (next == null || !next.trim() || next.trim() === f.name) return;
    setBusy("rename:" + f.id); setMsg(null);
    try {
      const res = await fetch("/api/admin/waforms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: f.id, rename: next.trim(), channelId }) });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || "Rename failed"); else { setMsg("Renamed ✓"); load(); }
    } finally { setBusy(null); }
  }

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const d = await fetch(`/api/admin/waforms${channelId ? `?channelId=${channelId}` : ""}`).then(r => r.json());
      setForms(d.forms ?? []); setNotice(d.notice ?? null);
    } catch { /* keep last list */ }
    setRefreshing(false);
  }, [channelId]);
  useEffect(() => { load(); }, [load]);

  const setField = (i: number, patch: Partial<UiFormField>) => setFields(fs => fs.map((f, j) => (j === i ? { ...f, ...patch } : f)));

  async function create(publish: boolean) {
    setMsg(null);
    if (!name.trim()) { setMsg("Give the form a name."); return; }
    if (!fields.some(f => f.label.trim())) { setMsg("Add at least one field."); return; }
    setBusy(publish ? "publish" : "draft");
    try {
      const res = await fetch("/api/admin/waforms", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(), title: title.trim() || name.trim(), publish, channelId,
          fields: fields.filter(f => f.label.trim()).map(f => ({ type: f.type, label: f.label.trim(), required: f.required, options: f.options.split(",").map(s => s.trim()).filter(Boolean) })),
        }),
      });
      const d = await res.json();
      if (!res.ok) { setMsg(d.error || "Failed"); return; }
      if (d.validationErrors?.length) setMsg(`Created as draft, but Meta flagged: ${d.validationErrors.join(" · ")}`);
      else if (d.publishError) setMsg(`Created as draft — publishing failed: ${d.publishError}`);
      else setMsg(d.status === "PUBLISHED" ? "Published — the form is live. Use it from the WhatsApp form block in your chatbot flows." : "Draft created — publish when ready.");
      resetBuilder();
      load();
    } finally { setBusy(null); }
  }

  async function publish(id: string) {
    setBusy(id);
    try {
      const res = await fetch("/api/admin/waforms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, publish: true, channelId }) });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || "Publish failed"); else setMsg("Published — the form is live.");
      load();
    } finally { setBusy(null); }
  }

  // Clone + publish this form onto every OTHER connected number's WABA so a
  // chatbot flow can send it natively from any number (not just the one it was
  // built on). A WhatsApp form is tied to one WABA; this replicates it per WABA.
  async function publishAll(f: WaFormRow) {
    if (!(await ask({
      title: "Publish this form to every number?", tone: "caution", confirmLabel: "Publish to all",
      message: "A separate copy is created on each connected number's WhatsApp Business Account. Forms are account-scoped, so this is what lets a flow send it from any number.",
      facts: [{ label: "Form", value: f.name }],
    }))) return;
    setBusy("all:" + f.id); setMsg(null);
    try {
      const res = await fetch("/api/admin/waforms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: f.id, publishToAll: true, channelId }) });
      const d = await res.json();
      if (!res.ok) { setMsg(d.error || "Publish to all failed"); return; }
      if (!d.total) { setMsg("No other numbers connected — this is the only WABA, so the form already works everywhere it can."); return; }
      const failed = (d.publishedTo ?? []).filter((r: { error?: string }) => r.error);
      setMsg(`Published to ${d.count}/${d.total} other number${d.total !== 1 ? "s" : ""}.`
        + (failed.length ? ` Failed: ${failed.map((r: { channel: string; error: string }) => `${r.channel} — ${r.error}`).join(" · ")}` : " Flows can now send this form natively from any number."));
      load();
    } finally { setBusy(null); }
  }

  async function remove(f: WaFormRow) {
    if (!(await ask({
      title: f.status === "PUBLISHED" ? "Deprecate this form?" : "Delete this form?", tone: "danger",
      confirmLabel: f.status === "PUBLISHED" ? "Deprecate" : "Delete",
      message: f.status === "PUBLISHED"
        ? "Flows that send it will stop being able to. Responses already collected are kept."
        : "It has never been published, so nothing in production is using it yet.",
      facts: [{ label: "Form", value: f.name }],
    }))) return;
    await fetch("/api/admin/waforms", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: f.id, channelId }) });
    load();
  }

  const statusPill = (s: string) =>
    s === "PUBLISHED" ? "bg-brand-100 text-brand-700" : s === "DRAFT" ? "bg-amber-100 text-amber-700"
    : s === "DEPRECATED" ? "bg-canvas text-ink-400" : "bg-red-100 text-red-600";

  return (
    <div className="flex gap-6 items-start">
    <div className="flex-1 min-w-0 max-w-4xl space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-ink-900">WhatsApp Forms</h2>
          <p className="text-[13px] text-ink-400">Native forms that open inside WhatsApp — collect name, email, choices and dates without the customer leaving the chat. Answers save to contact attributes automatically.</p>
        </div>
        <div className="flex gap-2 shrink-0 items-center">
          <ChannelSelect value={channelId} onChange={setChannelId} allLabel="Number: default" className={`${inp} !py-2 text-xs`} />
          <button onClick={load} disabled={refreshing} className="px-4 py-2 rounded-control border border-brand-700 text-brand-700 text-[13px] font-semibold flex items-center gap-2 disabled:opacity-60 hover:bg-brand-50">
            <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} /> Sync
          </button>
          <button onClick={() => { resetBuilder(); setShowBuilder(v => !v); }} className={btnPrimary}>
            {showBuilder ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />} {showBuilder ? "Close" : "New form"}
          </button>
        </div>
      </div>

      <FormResponsesPanel />

      {notice && <div className="bg-amber-50 border border-amber-200 rounded-control px-4 py-3 text-sm text-amber-800">{notice}</div>}
      {msg && <div className="bg-brand-50 border border-brand-100 rounded-control px-4 py-3 text-sm text-brand-900">{msg}</div>}

      {showBuilder && (
        <div className="grid lg:grid-cols-[1fr_290px] gap-4 items-start">
          <section className="bg-white rounded-card border border-line p-5 space-y-4">
            <p className="text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em]">{editingId ? "Edit form" : cloneNote ? "Edit a copy" : "New form"}</p>
            {cloneNote && <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-control px-3 py-2">Editing a copy of <b>{cloneNote}</b>. Published forms can&apos;t be changed on WhatsApp, so this saves as a <b>new</b> form.</p>}
            <div className="grid grid-cols-2 gap-2">
              <input className={inp} placeholder="Form name (internal)" value={name} onChange={e => setName(e.target.value)} />
              <input className={inp} maxLength={30} placeholder="Title shown on the form (30 chars)" value={title} onChange={e => setTitle(e.target.value)} />
            </div>
            <div className="space-y-2">
              <p className="text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em]">Fields</p>
              {fields.map((f, i) => (
                <div key={i} className="flex items-center gap-2">
                  <select className={`${inp} w-32 shrink-0`} value={f.type} onChange={e => setField(i, { type: e.target.value as UiFormFieldType })}>
                    {FORM_FIELD_TYPES.map(t => <option key={t.v} value={t.v}>{t.label}</option>)}
                  </select>
                  <input className={`${inp} flex-1`} maxLength={f.type === "optin" ? 120 : 30} placeholder={f.type === "optin" ? "Opt-in text, e.g. Send me updates on WhatsApp" : "Field label, e.g. Which course?"} value={f.label} onChange={e => setField(i, { label: e.target.value })} />
                  {isChoice(f.type) && <input className={`${inp} flex-1`} placeholder="Options, comma-separated" value={f.options} onChange={e => setField(i, { options: e.target.value })} />}
                  <label className="flex items-center gap-1 text-[11px] text-ink-400 shrink-0 cursor-pointer">
                    <input type="checkbox" className="accent-brand-700" checked={f.required} onChange={e => setField(i, { required: e.target.checked })} /> req
                  </label>
                  <button onClick={() => setFields(fs => fs.filter((_, j) => j !== i))} className="p-1 text-ink-400 hover:text-red-500 shrink-0"><X className="w-4 h-4" /></button>
                </div>
              ))}
              {fields.length < 15 && (
                <button onClick={() => setFields(fs => [...fs, { type: "text", label: "", required: false, options: "" }])} className="text-xs font-semibold text-brand-700 flex items-center gap-1 hover:underline">
                  <Plus className="w-3.5 h-3.5" /> Add field
                </button>
              )}
            </div>
            <div className="flex gap-2 pt-1">
              <button onClick={() => (editingId ? update(true) : create(true))} disabled={!!busy} className={btnPrimary}>
                {busy === "publish" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} {editingId ? "Update & publish" : "Create & publish"}
              </button>
              <button onClick={() => (editingId ? update(false) : create(false))} disabled={!!busy} className="px-4 py-2 rounded-control border border-line text-ink-600 text-[13px] font-semibold flex items-center gap-2 hover:bg-canvas disabled:opacity-60">
                {busy === "draft" ? <Loader2 className="w-4 h-4 animate-spin" /> : null} {editingId ? "Save draft" : "Save as draft"}
              </button>
            </div>
            <p className="text-[11px] text-ink-400">Forms publish instantly (Meta validates — no review queue). Answers land on the contact as attributes named after each field.</p>
          </section>

          {/* Phone-style preview */}
          <div className="bg-[#e5ddd5] rounded-card p-4 sticky top-4">
            <p className="text-[10px] font-bold text-ink-600 uppercase mb-2">Preview</p>
            <div className="bg-white rounded-xl overflow-hidden shadow-sm">
              <div className="bg-brand-700 text-white text-[12px] font-semibold px-3 py-2">{title.trim() || name.trim() || "Form"}</div>
              <div className="p-3 space-y-2.5">
                {fields.filter(f => f.label.trim()).map((f, i) => (
                  <div key={i}>
                    <p className="text-[10px] font-semibold text-ink-600 mb-0.5">{f.label}{f.required && <span className="text-red-500"> *</span>}</p>
                    {isChoice(f.type)
                      ? <div className="space-y-1">{f.options.split(",").map(s => s.trim()).filter(Boolean).slice(0, 4).map(o => (
                          <div key={o} className="flex items-center gap-1.5 text-[10px] text-ink-400">
                            <span className={`inline-block w-3 h-3 border border-line ${f.type === "checkbox" ? "rounded" : "rounded-full"}`} />{o}
                          </div>
                        ))}</div>
                      : f.type === "optin"
                        ? <div className="flex items-center gap-1.5 text-[10px] text-ink-400"><span className="inline-block w-3 h-3 border border-line rounded" />{f.label}</div>
                        : <div className="border border-line rounded-lg px-2 py-1.5 text-[10px] text-ink-400">{f.type === "date" ? "📅 Select date" : f.type === "textarea" ? "Type here…" : `Enter ${f.type}`}</div>}
                  </div>
                ))}
                {!fields.some(f => f.label.trim()) && <p className="text-[10px] text-ink-400 text-center py-4">Add fields to see them here</p>}
                <button className="w-full py-1.5 rounded-full bg-brand-700 text-white text-[11px] font-bold">Submit</button>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="bg-white rounded-card border border-line divide-y divide-line">
        {forms.map(f => (
          <div key={f.id} className="px-4 py-3 flex items-center gap-3">
            <div className="w-9 h-9 rounded-control bg-brand-50 text-brand-700 flex items-center justify-center shrink-0"><ClipboardList className="w-[18px] h-[18px]" /></div>
            <div className="min-w-0 flex-1">
              <button onClick={() => renameForm(f)} disabled={busy === "rename:" + f.id} title="Click to rename" className="text-sm font-semibold text-ink-900 truncate text-left hover:underline disabled:opacity-60">{f.name}</button>
              {f.validationErrors.length > 0 && <p className="text-[11px] text-red-500 truncate">Fix before publishing: {f.validationErrors.join(" · ")}</p>}
            </div>
            <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${statusPill(f.status)}`}>{f.status}</span>
            {f.previewUrl && (
              <a href={f.previewUrl} target="_blank" rel="noreferrer" title="Open Meta's interactive preview"
                className="p-1.5 text-ink-400 hover:text-brand-700 hover:bg-brand-50 rounded-lg shrink-0"><ExternalLink className="w-4 h-4" /></a>
            )}
            {f.status !== "DEPRECATED" && (
              <button onClick={() => openEdit(f)} disabled={busy === "load:" + f.id}
                className="px-3 py-1.5 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0 disabled:opacity-60">
                {busy === "load:" + f.id ? "…" : f.status === "PUBLISHED" ? "Edit a copy" : "Edit"}
              </button>
            )}
            {f.status === "DRAFT" && f.validationErrors.length === 0 && (
              <button onClick={() => publish(f.id)} disabled={busy === f.id}
                className="px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold shrink-0 disabled:opacity-60">
                {busy === f.id ? "…" : "Publish"}
              </button>
            )}
            {f.status === "PUBLISHED" && (
              <button onClick={() => publishAll(f)} disabled={busy === "all:" + f.id}
                title="Publish an identical copy of this form to every other connected number's WABA, so a chatbot flow can send it natively from any number"
                className="px-3 py-1.5 rounded-control border border-brand-700 text-brand-700 text-xs font-bold hover:bg-brand-50 shrink-0 disabled:opacity-60">
                {busy === "all:" + f.id ? "…" : "Publish to all numbers"}
              </button>
            )}
            <button onClick={() => remove(f)} className="p-1.5 text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-lg shrink-0"><Trash2 className="w-4 h-4" /></button>
          </div>
        ))}
        {forms.length === 0 && <p className="px-4 py-8 text-center text-ink-400 text-sm">{notice ? "Forms appear here once Meta credentials are set." : "No forms yet — hit New form to build your first one."}</p>}
      </div>

      <p className="text-[11px] text-ink-400">To send a form in a chatbot: open <b>Chatbot Flows</b> → drag the <b>WhatsApp form</b> block → pick a published form. The flow waits for the submission and then continues.</p>
    </div>
    <FormsRail goTo={goTo} forms={forms} />
    </div>
  );
}

// ── Analytics ─────────────────────────────────────────────────────────────────
type AnalyticsData = {
  // Mirrors Analytics in lib/store.ts. `range` is what every window-scoped label
  // reads from, so a figure and its period can't drift apart.
  range: { key: RangeKey; label: string; short: string; granularity: "day" | "week" | "month" };
  contacts: { active: number; optedOut: number; newInRange: number };
  campaigns: { total: number; automations: number };
  conversations: { total: number; active: number; escalated: number; needsReply: number; botOn: number; whatsapp: number; instagram: number };
  kb: { documents: number; ready: number };
  messaging: { sentToday: number; totals: { sent: number; delivered: number; read: number; failed: number }; repliedInRange: number; aiRepliesInRange: number };
  automation: { flows: number; flowsActive: number; sequences: number; sequencesActive: number; activeEnrollments: number };
  recentCampaigns: { name: string; sent: number; total: number; status: string }[];
  daily: { date: string; sent: number; delivered: number; read: number; failed: number }[];
};

type ExecBrief = { health: "strong" | "steady" | "at-risk"; headline: string; working: string[]; lacking: string[]; steps: { action: string; why: string }[] };

// ── Lead sources ─────────────────────────────────────────────────────────────
// The acquisition question, asked about conversations rather than pageviews.
//
// Coverage leads, and it is not decoration. Measured 14 Oct, 36 of 3,183
// contacts carried any attribution at all. A table reading "Google (paid) 60%"
// over a 4% sample is worse than no table, because it reads as a fact about
// the business when it is a fact about the measurement — so the denominator is
// stated before anything is broken down, and the unattributed remainder is a
// ROW rather than a silent exclusion.
type LeadSourcesData = {
  range: string;
  coverage: { chats: number; attributed: number; percent: number; linkOpens: number };
  bySource: { label: string; source: string; medium: string; chats: number; replied: number; handedOver: number }[];
  byLink: { label: string; chats: number; opens: number }[];
  byCampaign: { campaign: string; chats: number }[];
  funnel: { opens: number; chats: number; replied: number; handedOver: number };
};

function LeadSourcesPanel({ d }: { d: LeadSourcesData }) {
  const unattributed = Math.max(0, d.coverage.chats - d.coverage.attributed);
  const thin = d.coverage.percent < 25 && d.coverage.chats > 0;
  const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);
  return (
    <div className="space-y-4">
      {/* Coverage first. Everything below is a slice of `attributed`. */}
      <div className={`rounded-control border px-4 py-3 ${thin ? "border-amber-200 bg-amber-50" : "border-line bg-canvas"}`}>
        <p className={`text-sm font-semibold ${thin ? "text-amber-900" : "text-ink-900"}`}>
          {d.coverage.attributed.toLocaleString()} of {d.coverage.chats.toLocaleString()} chats attributed ({d.coverage.percent}%)
        </p>
        <p className={`text-[11px] mt-0.5 ${thin ? "text-amber-800" : "text-ink-400"}`}>
          {thin
            ? "Most chats carry no campaign reference — they reached the number directly. Everything below describes the attributed slice only."
            : "Everything below describes the attributed chats."}
          {d.coverage.linkOpens > 0 && ` · ${d.coverage.linkOpens.toLocaleString()} short-link opens (all time)`}
        </p>
      </div>

      {/* Funnel — the part GA cannot do, because the conversation lives here. */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {([
          ["Link opens", d.funnel.opens, null],
          ["Chats started", d.funnel.chats, null],
          ["Replied", d.funnel.replied, pct(d.funnel.replied, d.funnel.chats)],
          ["Handed to sales", d.funnel.handedOver, pct(d.funnel.handedOver, d.funnel.chats)],
        ] as [string, number, number | null][]).map(([label, n, rate]) => (
          <div key={label} className="rounded-control border border-line px-3 py-2">
            <p className="text-[11px] text-ink-400">{label}</p>
            <p className="text-lg font-semibold text-ink-900 tnum">{n.toLocaleString()}</p>
            {rate !== null && <p className="text-[10px] text-ink-400 tnum">{rate}% of chats</p>}
          </div>
        ))}
      </div>

      {/* Source / medium — GA's view, with the spellings collapsed. */}
      <div>
        <p className="text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-1.5">By source &amp; medium</p>
        <div className="border border-line rounded-control overflow-hidden">
          <table className="w-full text-[12px]">
            <thead className="bg-canvas text-ink-400">
              <tr>
                <th className="text-left font-medium px-3 py-1.5">Source</th>
                <th className="text-left font-medium px-3 py-1.5 hidden sm:table-cell">Medium</th>
                <th className="text-right font-medium px-3 py-1.5">Chats</th>
                <th className="text-right font-medium px-3 py-1.5">Replied</th>
                <th className="text-right font-medium px-3 py-1.5">To sales</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {d.bySource.map((r, i) => (
                <tr key={i}>
                  <td className="px-3 py-1.5 text-ink-900 font-medium break-words">{r.label}</td>
                  <td className="px-3 py-1.5 text-ink-400 hidden sm:table-cell">{r.medium}</td>
                  <td className="px-3 py-1.5 text-right tnum text-ink-900">{r.chats.toLocaleString()}</td>
                  <td className="px-3 py-1.5 text-right tnum text-ink-400">{r.replied.toLocaleString()}</td>
                  <td className="px-3 py-1.5 text-right tnum text-ink-400">{r.handedOver.toLocaleString()}</td>
                </tr>
              ))}
              {/* A row, not an omission — the biggest number must stay visible. */}
              {unattributed > 0 && (
                <tr className="bg-canvas">
                  <td className="px-3 py-1.5 text-ink-400 italic">Unattributed</td>
                  <td className="px-3 py-1.5 text-ink-400 hidden sm:table-cell">—</td>
                  <td className="px-3 py-1.5 text-right tnum text-ink-400">{unattributed.toLocaleString()}</td>
                  <td className="px-3 py-1.5 text-right text-ink-400">—</td>
                  <td className="px-3 py-1.5 text-right text-ink-400">—</td>
                </tr>
              )}
              {d.bySource.length === 0 && unattributed === 0 && (
                <tr><td colSpan={5} className="px-3 py-3 text-center text-ink-400">No chats in this period.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* The tracked links themselves — where the volume actually is today. */}
      {d.byLink.length > 0 && (
        <div>
          <p className="text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-1.5">By tracked link <span className="normal-case tracking-normal">(all time)</span></p>
          <div className="border border-line rounded-control divide-y divide-line">
            {d.byLink.slice(0, 12).map(l => (
              <div key={l.label} className="px-3 py-1.5 flex items-center justify-between gap-3">
                <span className="text-[12px] text-ink-900 font-medium min-w-0 break-words">{l.label}</span>
                <span className="text-[11px] text-ink-400 tnum shrink-0">{l.chats.toLocaleString()} chats{l.opens > 0 && ` · ${l.opens} opens`}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {d.byCampaign.length > 0 && (
        <div>
          <p className="text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-1.5">By campaign</p>
          <div className="border border-line rounded-control divide-y divide-line">
            {d.byCampaign.slice(0, 10).map(c => (
              <div key={c.campaign} className="px-3 py-1.5 flex items-center justify-between gap-3">
                <span className="text-[12px] text-ink-900 font-medium min-w-0 break-words">{c.campaign}</span>
                <span className="text-[11px] text-ink-400 tnum shrink-0">{c.chats.toLocaleString()}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function AnalyticsTab() {
  const [range, setRange] = useState<RangeKey>(DEFAULT_RANGE);
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [brief, setBrief] = useState<ExecBrief | null>(null);
  const [briefBusy, setBriefBusy] = useState(false);
  const [briefErr, setBriefErr] = useState<string | null>(null);
  // The cap the app is REALLY enforcing right now, and whether it came from Meta
  // or from our own WA_DAILY_LIMIT.
  const [liveCap, setLiveCap] = useState<number | null>(null);
  const [capIsOurs, setCapIsOurs] = useState(false);
  useEffect(() => {
    // Cleared on range change so a stale window's figures never sit under a new
    // period's heading.
    setData(null);
    fetch(`/api/admin/analytics?range=${range}`).then(r => r.json()).then(d => { setData(d.analytics ?? null); setNotice(d.notice ?? null); }).catch(() => {});
  }, [range]);
  useEffect(() => {
    fetch("/api/admin/broadcast/limits").then(r => r.json()).then(d => {
      if (typeof d?.dailyCap === "number") setLiveCap(d.dailyCap);
      setCapIsOurs(d?.capSource !== "meta");
    }).catch(() => {});
  }, []);
  // Lead sources: its own request, because it pages contacts + conversations
  // and the rest of the dashboard should not wait on it.
  const [sources, setSources] = useState<LeadSourcesData | null>(null);
  useEffect(() => {
    setSources(null);
    fetch(`/api/admin/analytics/sources?range=${range}`)
      .then(r => r.json()).then(d => setSources(d.sources ?? null)).catch(() => {});
  }, [range]);

  async function genBrief() {
    setBriefBusy(true); setBriefErr(null);
    try {
      const d = await fetch("/api/admin/analytics/brief", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ range }),
      }).then(r => r.json());
      if (d.brief) setBrief(d.brief); else setBriefErr(d.error || "Could not generate the brief.");
    } catch { setBriefErr("Connection error."); }
    finally { setBriefBusy(false); }
  }

  const pct = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 100)}%` : "—");
  const maxDay = Math.max(1, ...(data?.daily ?? []).map(d => d.sent));

  // Recent half vs the half before it. This used to hard-code slice(0,7) and
  // slice(7), which only meant anything while the series was always exactly 14
  // daily buckets — on a 90-day or all-time range it silently compared two
  // arbitrary weeks. Splitting down the middle holds for any length, and an odd
  // bucket count drops the middle one rather than double-counting it.
  const sumWeek = (rows: { sent: number; delivered: number; read: number; failed: number }[]) =>
    rows.reduce((a, x) => ({ sent: a.sent + x.sent, delivered: a.delivered + x.delivered, read: a.read + x.read, failed: a.failed + x.failed }), { sent: 0, delivered: 0, read: 0, failed: 0 });
  const wow = data && data.daily.length >= 2 ? (() => {
    const half = Math.floor(data.daily.length / 2);
    const prev = sumWeek(data.daily.slice(0, half)), cur = sumWeek(data.daily.slice(-half));
    const dpct = prev.sent > 0 ? Math.round(((cur.sent - prev.sent) / prev.sent) * 100) : (cur.sent > 0 ? 100 : 0);
    // Name the halves from the real bucket size instead of always saying "week".
    const unit = data.range.granularity === "month" ? "months" : data.range.granularity === "week" ? "weeks" : "days";
    return { prev, cur, dpct, unit, half, label: `Latest ${half} ${unit} vs the ${half} before` };
  })() : null;
  const r0 = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);
  const healthStyle = (h: string) => h === "strong" ? "bg-brand-100 text-brand-700" : h === "at-risk" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700";

  // Secondary KPIs (the first metric is the green hero card below).
  const cards: { label: string; value: string; sub?: string; icon: React.ReactNode }[] = data ? [
    // The cap comes from the live limits endpoint. It used to read
    // NEXT_PUBLIC_WA_DAILY_LIMIT — a BUILD-TIME value that never moved, so this
    // tile could show a cap the running app wasn't actually using.
    { label: "Sent today", value: data.messaging.sentToday.toLocaleString(), sub: liveCap === null ? "cap —" : `cap ${liveCap.toLocaleString()}${capIsOurs ? " (your limit)" : ""}`, icon: <Send className="w-[18px] h-[18px]" /> },
    { label: "Delivery rate", value: pct(data.messaging.totals.delivered, data.messaging.totals.sent), sub: `${data.messaging.totals.delivered.toLocaleString()} delivered · ${data.range.short}`, icon: <CircleCheck className="w-[18px] h-[18px]" /> },
    { label: "Read rate", value: pct(data.messaging.totals.read, data.messaging.totals.sent), sub: `${data.messaging.totals.read.toLocaleString()} read · ${data.range.short}`, icon: <MessageSquare className="w-[18px] h-[18px]" /> },
    { label: "Campaigns", value: data.campaigns.total.toLocaleString(), sub: `${data.campaigns.automations} automations`, icon: <Send className="w-[18px] h-[18px]" /> },
    { label: "Conversations", value: data.conversations.total.toLocaleString(), sub: `${data.conversations.escalated} escalated · ${data.conversations.needsReply} awaiting`, icon: <MessageSquare className="w-[18px] h-[18px]" /> },
    { label: `Failed (${data.range.short})`, value: data.messaging.totals.failed.toLocaleString(), icon: <AlertTriangle className="w-[18px] h-[18px]" /> },
    { label: "KB documents", value: data.kb.documents.toLocaleString(), sub: `${data.kb.ready} ready`, icon: <Database className="w-[18px] h-[18px]" /> },
  ] : [];

  return (
    <div className="max-w-5xl space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-ink-900">Overview</h2>
          <p className="text-[13px] text-ink-400">Messaging performance across your WhatsApp platform{data ? ` · ${data.range.label.toLowerCase()}` : ""}</p>
        </div>
        <RangePicker value={range} onChange={setRange} />
      </div>
      {notice && <div className="bg-amber-50 border border-amber-200 rounded-control px-4 py-3 text-sm text-amber-800">{notice}</div>}
      {data && (
        <>
          {/* ── CEO executive overview: week-over-week + AI brief ── */}
          <section className="rounded-card border border-brand-100 bg-gradient-to-br from-brand-50/60 to-white p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-ink-900 flex items-center gap-1.5"><TrendingUp className="w-4 h-4 text-brand-700" /> Executive overview</p>
                <p className="text-[11px] text-ink-400">{wow ? wow.label : "Period over period"} — with an AI read on what to fix.</p>
              </div>
              <button onClick={genBrief} disabled={briefBusy} className="shrink-0 px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50">
                {briefBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />} {brief ? "Refresh brief" : "Generate brief"}
              </button>
            </div>

            {/* Week-over-week KPI chips (always shown). */}
            {wow && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {[
                  { label: `Sent · latest ${wow.half} ${wow.unit}`, value: wow.cur.sent.toLocaleString(), delta: wow.dpct },
                  { label: "Read rate", value: `${r0(wow.cur.read, wow.cur.sent)}%`, delta: r0(wow.cur.read, wow.cur.sent) - r0(wow.prev.read, wow.prev.sent) },
                  { label: "Delivery rate", value: `${r0(wow.cur.delivered, wow.cur.sent)}%`, delta: r0(wow.cur.delivered, wow.cur.sent) - r0(wow.prev.delivered, wow.prev.sent) },
                  { label: "Failures", value: wow.cur.failed.toLocaleString(), delta: wow.cur.failed - wow.prev.failed, invert: true },
                ].map(k => {
                  const up = k.delta > 0, flat = k.delta === 0;
                  const good = k.invert ? !up : up;
                  return (
                    <div key={k.label} className="bg-white rounded-control border border-line p-3">
                      <p className="text-[19px] font-bold text-ink-900 tnum leading-none">{k.value}</p>
                      <p className="text-[11px] text-ink-500 font-medium mt-1">{k.label}</p>
                      <p className={`text-[10px] font-bold mt-0.5 ${flat ? "text-ink-400" : good ? "text-brand-700" : "text-red-600"}`}>
                        {flat ? "no change" : `${up ? "▲" : "▼"} ${Math.abs(k.delta)}${k.label.includes("rate") ? "pp" : ""} vs last week`}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}

            {/* AI brief. */}
            {briefErr && <p className="text-xs text-red-600">{briefErr}</p>}
            {!brief && !briefBusy && !briefErr && <p className="text-xs text-ink-500">Tap <b>Generate brief</b> for an AI read of the whole platform — what&apos;s working, what&apos;s lacking, and the highest-impact next steps.</p>}
            {briefBusy && !brief && <p className="text-xs text-ink-500 flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Analysing {data.range.short} of performance…</p>}
            {brief && (
              <div className="space-y-3">
                <div className="flex items-start gap-2">
                  <span className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${healthStyle(brief.health)}`}>{brief.health === "strong" ? "🟢 Strong" : brief.health === "at-risk" ? "🔴 At risk" : "🟡 Steady"}</span>
                  <p className="text-sm font-semibold text-ink-900">{brief.headline}</p>
                </div>
                <div className="grid md:grid-cols-2 gap-3">
                  <div className="bg-white rounded-control border border-line p-3">
                    <p className="text-[11px] font-bold text-brand-700 uppercase mb-1.5">What&apos;s working</p>
                    <ul className="list-disc pl-4 space-y-1 text-xs text-ink-700">{brief.working.map((w, i) => <li key={i}>{w}</li>)}{!brief.working.length && <li className="list-none text-ink-400">—</li>}</ul>
                  </div>
                  <div className="bg-white rounded-control border border-line p-3">
                    <p className="text-[11px] font-bold text-red-600 uppercase mb-1.5">What&apos;s lacking</p>
                    <ul className="list-disc pl-4 space-y-1 text-xs text-ink-700">{brief.lacking.map((w, i) => <li key={i}>{w}</li>)}{!brief.lacking.length && <li className="list-none text-ink-400">—</li>}</ul>
                  </div>
                </div>
                {brief.steps.length > 0 && (
                  <div className="bg-white rounded-control border border-line p-3">
                    <p className="text-[11px] font-bold text-ink-500 uppercase mb-1.5">Do next — in priority order</p>
                    <ol className="space-y-2">
                      {brief.steps.map((s, i) => (
                        <li key={i} className="flex gap-2 text-xs">
                          <span className="shrink-0 w-5 h-5 rounded-full bg-brand-700 text-white font-bold flex items-center justify-center text-[10px]">{i + 1}</span>
                          <span><span className="font-semibold text-ink-900">{s.action}</span>{s.why ? <span className="text-ink-500"> — {s.why}</span> : null}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
                <p className="text-[10px] text-ink-400">AI-generated from your metrics — sanity-check before acting.</p>
              </div>
            )}
          </section>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {/* Green hero card — the one signature green surface per the brief. */}
            <div className="relative overflow-hidden rounded-card p-5 bg-gradient-to-br from-brand-600 to-brand-900 text-white">
              <div className="flex items-center justify-between">
                <div className="w-9 h-9 rounded-control bg-white/15 flex items-center justify-center"><Users className="w-[18px] h-[18px]" /></div>
              </div>
              <p className="text-[28px] font-bold mt-3 leading-none tnum">{data.contacts.active.toLocaleString()}</p>
              <p className="text-[13px] font-medium text-white/80 mt-1.5">Active contacts</p>
              <p className="text-[11px] text-white/60 mt-0.5">{data.contacts.optedOut.toLocaleString()} opted out</p>
            </div>
            {cards.map(c => (
              <div key={c.label} className="bg-white rounded-card border border-line p-5 transition-colors hover:border-[#D4D4D8]">
                <div className="w-9 h-9 rounded-control bg-brand-50 text-brand-700 flex items-center justify-center">{c.icon}</div>
                <p className="text-[28px] font-bold text-ink-900 mt-3 leading-none tnum tracking-[-0.02em]">{c.value}</p>
                <p className="text-[13px] font-medium text-ink-600 mt-1.5">{c.label}</p>
                {c.sub && <p className="text-[11px] text-ink-400 mt-0.5">{c.sub}</p>}
              </div>
            ))}
          </div>

          <section className="bg-white rounded-card border border-line p-5">
            <p className="text-sm font-semibold text-ink-900 mb-4">Messages sent <span className="font-normal text-ink-400">— {data.range.short}{data.range.granularity !== "day" ? `, by ${data.range.granularity}` : ""}</span></p>
            <div className="flex items-end gap-1.5 h-36">
              {data.daily.map(d => {
                const h = Math.max(2, (d.sent / maxDay) * 110);
                const peak = d.sent === maxDay && maxDay > 1;
                return (
                  <div key={d.date} className="flex-1 flex flex-col items-center gap-1 group" title={`${d.date}: ${d.sent} sent, ${d.delivered} delivered, ${d.read} read, ${d.failed} failed`}>
                    <span className="text-[9px] text-ink-400 opacity-0 group-hover:opacity-100">{d.sent}</span>
                    {/* Inactive bars: faded green gradient; peak bar: solid deep green. */}
                    <div className={`w-full rounded-t-md ${peak ? "bg-gradient-to-b from-brand-700 to-brand-900" : "bg-gradient-to-b from-brand-100 to-brand-50"}`} style={{ height: `${h}px` }} />
                    {/* Bucket keys are YYYY-MM-DD for days and weeks, YYYY-MM for
                        months, so the axis label has to know which it is — a raw
                        slice(5) turned "2026-01" into a bare "01". */}
                    <span className="text-[9px] text-ink-400">{bucketAxisLabel(d.date, data.range.granularity)}</span>
                  </div>
                );
              })}
            </div>
          </section>

          {/* ── Engagement funnel: sent → delivered → read → replied ── */}
          <section className="bg-white rounded-card border border-line p-5">
            <p className="text-sm font-semibold text-ink-900 mb-1">Engagement funnel <span className="font-normal text-ink-400">— {data.range.short}</span></p>
            <p className="text-[11px] text-ink-400 mb-4">How far your messages travel — and where people drop off.</p>
            {(() => {
              const t = data.messaging.totals;
              const base = Math.max(1, t.sent);
              const stages = [
                { label: "Sent", n: t.sent, color: "bg-brand-700" },
                { label: "Delivered", n: t.delivered, color: "bg-brand-600" },
                { label: "Read", n: t.read, color: "bg-brand-500" },
                { label: "Replied", n: data.messaging.repliedInRange, color: "bg-brand-400" },
              ];
              return (
                <div className="space-y-2">
                  {stages.map((s, i) => (
                    <div key={s.label} className="flex items-center gap-3">
                      <span className="w-20 text-xs text-ink-600 shrink-0">{s.label}</span>
                      <div className="flex-1 bg-canvas rounded-full h-5 overflow-hidden"><div className={`${s.color} h-full rounded-full transition-all`} style={{ width: `${Math.max(2, (s.n / base) * 100)}%` }} /></div>
                      <span className="w-24 text-right text-xs tnum shrink-0">{s.n.toLocaleString()}{i > 0 && <span className="text-ink-400"> · {r0(s.n, base)}%</span>}</span>
                    </div>
                  ))}
                </div>
              );
            })()}
          </section>

          <div className="grid md:grid-cols-2 gap-4">
            {/* ── Conversation & response health ── */}
            <section className="bg-white rounded-card border border-line p-5">
              <p className="text-sm font-semibold text-ink-900 mb-3 flex items-center gap-1.5"><MessageSquare className="w-4 h-4 text-brand-700" /> Conversation health</p>
              <div className="grid grid-cols-2 gap-3 text-sm">
                {[
                  { l: "AI-handled", v: data.conversations.botOn, s: `of ${data.conversations.total} chats` },
                  { l: "Human-handled", v: Math.max(0, data.conversations.total - data.conversations.botOn) },
                  { l: "Escalated", v: data.conversations.escalated, s: `${r0(data.conversations.escalated, data.conversations.total)}%`, warn: true },
                  { l: "Awaiting reply", v: data.conversations.needsReply, warn: data.conversations.needsReply > 0 },
                ].map(x => (
                  <div key={x.l} className="bg-canvas rounded-control p-3">
                    <p className={`text-xl font-bold tnum ${x.warn && x.v > 0 ? "text-amber-600" : "text-ink-900"}`}>{x.v.toLocaleString()}</p>
                    <p className="text-[11px] text-ink-500 font-medium">{x.l}</p>
                    {x.s && <p className="text-[10px] text-ink-400">{x.s}</p>}
                  </div>
                ))}
              </div>
            </section>

            {/* ── Channel split ── */}
            <section className="bg-white rounded-card border border-line p-5">
              <p className="text-sm font-semibold text-ink-900 mb-3 flex items-center gap-1.5"><Send className="w-4 h-4 text-brand-700" /> Channels</p>
              {(() => {
                const wa = data.conversations.whatsapp, ig = data.conversations.instagram, tot = Math.max(1, wa + ig);
                return (
                  <div className="space-y-3">
                    {[{ l: "WhatsApp", n: wa, c: "bg-brand-600" }, { l: "Instagram", n: ig, c: "bg-pink-500" }].map(x => (
                      <div key={x.l}>
                        <div className="flex justify-between text-xs mb-1"><span className="text-ink-600">{x.l}</span><span className="tnum text-ink-900 font-semibold">{x.n.toLocaleString()} · {r0(x.n, tot)}%</span></div>
                        <div className="bg-canvas rounded-full h-2.5 overflow-hidden"><div className={`${x.c} h-full rounded-full`} style={{ width: `${Math.max(2, (x.n / tot) * 100)}%` }} /></div>
                      </div>
                    ))}
                    <p className="text-[11px] text-ink-400">{data.messaging.aiRepliesInRange.toLocaleString()} AI replies sent in the {data.range.short}.</p>
                  </div>
                );
              })()}
            </section>
          </div>

          {/* ── Automation coverage ── */}
          <section className="bg-white rounded-card border border-line p-5">
            <p className="text-sm font-semibold text-ink-900 mb-3 flex items-center gap-1.5"><Zap className="w-4 h-4 text-brand-700" /> Automation coverage</p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
              {[
                { l: "Chatbot flows", v: `${data.automation.flowsActive}/${data.automation.flows}`, s: "active / total" },
                { l: "Drip sequences", v: `${data.automation.sequencesActive}/${data.automation.sequences}`, s: "active / total" },
                { l: "Active drips", v: data.automation.activeEnrollments.toLocaleString(), s: "people enrolled" },
                { l: `AI replies (${data.range.short})`, v: data.messaging.aiRepliesInRange.toLocaleString() },
              ].map(x => (
                <div key={x.l} className="bg-canvas rounded-control p-3">
                  <p className="text-xl font-bold tnum text-ink-900">{x.v}</p>
                  <p className="text-[11px] text-ink-500 font-medium">{x.l}</p>
                  {x.s && <p className="text-[10px] text-ink-400">{x.s}</p>}
                </div>
              ))}
            </div>
          </section>

          <div className="grid md:grid-cols-2 gap-4">
            {/* ── Audience growth ── */}
            <section className="bg-white rounded-card border border-line p-5">
              <p className="text-sm font-semibold text-ink-900 mb-3 flex items-center gap-1.5"><Users className="w-4 h-4 text-brand-700" /> Audience</p>
              <div className="grid grid-cols-3 gap-3 text-sm">
                <div className="bg-canvas rounded-control p-3"><p className="text-xl font-bold tnum text-ink-900">{data.contacts.active.toLocaleString()}</p><p className="text-[11px] text-ink-500 font-medium">Active</p></div>
                <div className="bg-canvas rounded-control p-3"><p className="text-xl font-bold tnum text-brand-700">+{data.contacts.newInRange.toLocaleString()}</p><p className="text-[11px] text-ink-500 font-medium">New ({data.range.short})</p></div>
                <div className="bg-canvas rounded-control p-3"><p className="text-xl font-bold tnum text-ink-900">{r0(data.contacts.optedOut, data.contacts.active + data.contacts.optedOut)}%</p><p className="text-[11px] text-ink-500 font-medium">Opt-out rate</p></div>
              </div>
            </section>

            {/* ── Lead sources ── */}
            <section className="bg-white rounded-card border border-line p-5 md:col-span-2 space-y-4">
              <p className="text-sm font-semibold text-ink-900 flex items-center gap-1.5"><Link2 className="w-4 h-4 text-brand-700" /> Lead sources</p>
              {!sources ? <p className="text-xs text-ink-400">Loading…</p> : <LeadSourcesPanel d={sources} />}
            </section>

            {/* ── Recent campaigns ── */}
            <section className="bg-white rounded-card border border-line p-5">
              <p className="text-sm font-semibold text-ink-900 mb-3 flex items-center gap-1.5"><Send className="w-4 h-4 text-brand-700" /> Recent campaigns</p>
              {data.recentCampaigns.length === 0 ? <p className="text-xs text-ink-400">No campaigns yet.</p> : (
                <div className="divide-y divide-line">
                  {data.recentCampaigns.map((c, i) => (
                    <div key={i} className="py-1.5 flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-ink-900 truncate">{c.name}</span>
                      <span className="text-[11px] text-ink-400 tnum shrink-0">{c.sent.toLocaleString()}/{c.total.toLocaleString()} · {c.status}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      )}
      {!data && !notice && <p className="text-center text-ink-400 text-sm py-8">Loading…</p>}
    </div>
  );
}

// ── Contacts ─────────────────────────────────────────────────────────────────
type ContactRow = { id: string; phone: string; name: string; email: string | null; tags: string[]; status: string; source: string | null; channelId?: string | null; createdAt: string };

// ── Advanced filters (AiSensy-style) ──
type AttrFilter = { key: string; op: "is" | "is_not" | "contains"; value: string };
type AdvFilters = { seenFrom: string; seenTo: string; createdFrom: string; createdTo: string; source: string; attrs: AttrFilter[] };
const EMPTY_ADV: AdvFilters = { seenFrom: "", seenTo: "", createdFrom: "", createdTo: "", source: "", attrs: [] };
const advActive = (a: AdvFilters) => !!(a.seenFrom || a.seenTo || a.createdFrom || a.createdTo || a.source || a.attrs.some(x => x.key.trim()));
// Every value the code writes to contacts.source — where the lead came from.
const LEAD_SOURCES: [string, string][] = [
  ["inbound", "WhatsApp inbound"], ["chat_form", "Chat form"], ["web_chat", "Web chat"],
  ["instagram", "Instagram"], ["messenger", "Facebook"], ["meta_lead_ad", "Meta lead ad"],
  ["import", "CSV import"], ["crm", "CRM"],
];

// ── Lead profile drawer — everything a sales/marketing person needs on one lead ──
type SalesBrief = { temperature: "hot" | "warm" | "cold"; summary: string; interestedIn: string; intent: string; objections: string; nextStep: string; talkingPoints: string[] };
type CrmLead = { id: string; stage: string | null; owner: string | null; score: number | null; source: string | null; fields: { label: string; value: string }[] };
type LeadProfile = {
  contact: { id: string; phone: string; name: string; email: string | null; tags: string[]; attributes: Record<string, string>; status: string; source: string | null; createdAt: string };
  conversation: { id: string; status: string; botEnabled: boolean; assignedTo: string | null; labels: string[]; lastInboundAt: string | null; lastOutboundAt: string | null } | null;
  messages: { role: string; body: string; source: string; platform?: string; createdAt: string }[];
  msgCounts: { inbound: number; outbound: number };
  journey?: { platform: string; name: string; status: string; startedAt: string; lastInboundAt: string | null; lastOutboundAt: string | null }[];
  campaigns: { name: string; status: string; sentAt: string }[];
  clicks: { url: string; clicks: number; at: string | null }[];
};

const CHANNEL_LABEL: Record<string, string> = { whatsapp: "WhatsApp", instagram: "Instagram", messenger: "Messenger", webchat: "Web chat" };
const chanLabel = (p?: string) => CHANNEL_LABEL[p ?? ""] ?? "WhatsApp";

function ContactProfile({ phone, onClose, onChanged, goTo }: { phone: string; onClose: () => void; onChanged: () => void; goTo: GoTo }) {
  const ask = useConfirm();
  const [p, setP] = useState<LeadProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [attrKey, setAttrKey] = useState("");
  const [attrVal, setAttrVal] = useState("");
  const [edit, setEdit] = useState<{ name: string; email: string } | null>(null);
  const [brief, setBrief] = useState<SalesBrief | null>(null);
  const [briefBusy, setBriefBusy] = useState(false);
  const [briefErr, setBriefErr] = useState<string | null>(null);
  const [crm, setCrm] = useState<{ configured: boolean; lead: CrmLead | null } | null>(null);
  const [notFound, setNotFound] = useState(false);

  const load = useCallback(() => {
    setNotFound(false);
    fetch(`/api/admin/contacts/profile?phone=${encodeURIComponent(phone)}`).then(r => r.json())
      .then(d => { if (d.contact) setP(d); else { setP(null); setNotFound(true); } })
      .catch(() => setNotFound(true));
  }, [phone]);
  useEffect(() => { load(); }, [load]);
  // CRM snapshot (LeadSquared) — best-effort, silent when LSQ isn't configured.
  useEffect(() => {
    setCrm(null); setBrief(null); setBriefErr(null);
    fetch(`/api/admin/contacts/crm?phone=${encodeURIComponent(phone)}`).then(r => r.json()).then(setCrm).catch(() => {});
  }, [phone]);

  async function genBrief() {
    setBriefBusy(true); setBriefErr(null);
    try {
      const d = await fetch("/api/admin/contacts/brief", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone }) }).then(r => r.json());
      if (d.brief) setBrief(d.brief); else setBriefErr(d.error || "Could not generate the brief.");
    } catch { setBriefErr("Connection error."); }
    finally { setBriefBusy(false); }
  }

  async function patch(body: Record<string, unknown>) {
    setBusy(true);
    try {
      await fetch("/api/admin/contacts/profile", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone, ...body }) });
      load(); onChanged();
    } finally { setBusy(false); }
  }

  async function toggleOptout() {
    if (!p) return;
    const active = p.contact.status === "active";
    if (active && !(await ask({
      title: "Opt this contact out?", tone: "caution", confirmLabel: "Opt out",
      message: "They stop receiving every broadcast from every number. You can undo this from the Opt-outs tab.",
      facts: [{ label: "Contact", value: p.contact.name || phone }],
    }))) return;
    setBusy(true);
    try {
      await fetch("/api/admin/optouts", {
        method: active ? "POST" : "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(active ? { phone, reason: "added by team" } : { phone }),
      });
      load(); onChanged();
    } finally { setBusy(false); }
  }

  const c = p?.contact;
  const adAttrs = c ? Object.entries(c.attributes).filter(([k]) => k.startsWith("ad_")) : [];
  const leadAttrs = c ? Object.entries(c.attributes).filter(([k]) => !k.startsWith("ad_")) : [];
  const reads = p?.campaigns.filter(x => x.status === "read").length ?? 0;
  const journeyChannels = p?.journey ? new Set(p.journey.map(j => j.platform)).size : 0;
  const lastActive = p?.conversation?.lastInboundAt;
  const sectionTitle = "text-[11px] font-bold text-slate-400 uppercase tracking-[0.06em]";
  const logStatus = (s: string) =>
    s === "read" ? "bg-brand-100 text-brand-700" : s === "delivered" ? "bg-brand-50 text-brand-700"
    : s === "sent" ? "bg-canvas text-ink-600" : s === "failed" ? "bg-red-100 text-red-600" : "bg-amber-100 text-amber-700";

  return (
    <>
      <div className="fixed inset-0 bg-ink-950/20 z-40" onClick={onClose} />
      <aside className="fixed inset-y-0 right-0 w-[460px] max-w-full bg-white border-l border-line shadow-2xl z-50 overflow-y-auto">
        {!c ? (notFound ? (
          <div className="p-8 text-center space-y-3">
            <p className="text-sm text-slate-500">No profile found for this contact yet.</p>
            <button onClick={onClose} className="px-3 py-1.5 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas">Close</button>
          </div>
        ) : <div className="p-8 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-slate-300" /></div>) : (
          <div className="p-5 space-y-5">
            {/* Header */}
            <div className="flex items-start gap-3">
              <div className="w-12 h-12 rounded-full bg-gradient-to-br from-brand-500 to-brand-700 text-white flex items-center justify-center text-lg font-bold shrink-0">
                {(c.name || c.phone).slice(0, 1).toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                {edit ? (
                  <div className="space-y-1.5">
                    <input className={`${inp} w-full`} placeholder="Name" value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} />
                    <input className={`${inp} w-full`} placeholder="email@example.com" value={edit.email} onChange={e => setEdit({ ...edit, email: e.target.value })} />
                    <div className="flex gap-2">
                      <button disabled={busy} onClick={() => { patch({ name: edit.name.trim(), email: edit.email.trim() || null }); setEdit(null); }} className="px-3 py-1 rounded-lg bg-brand-700 text-white text-xs font-bold">Save</button>
                      <button onClick={() => setEdit(null)} className="text-xs text-slate-400 font-bold">cancel</button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p className="text-base font-extrabold text-ink-900 truncate">{c.name || "Unnamed lead"}
                      <button onClick={() => setEdit({ name: c.name, email: c.email ?? "" })} className="ml-2 text-[11px] font-bold text-brand-700 hover:underline">edit</button>
                    </p>
                    <p className="text-xs font-mono text-ink-600">{c.phone}</p>
                    <p className="text-[11px] text-slate-400 truncate">{c.email || "no email"} · {c.source?.toUpperCase() ?? "—"} · lead since {new Date(c.createdAt).toLocaleDateString()}</p>
                  </>
                )}
              </div>
              <button onClick={onClose} className="p-1.5 text-ink-400 hover:text-ink-900 shrink-0"><X className="w-4 h-4" /></button>
            </div>

            {/* Actions */}
            <div className="flex gap-2">
              <button onClick={() => { onClose(); goTo("livechat", { openPhone: phone }); }} className="flex-1 px-3 py-2 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold flex items-center justify-center gap-1.5"><MessageSquare className="w-3.5 h-3.5" /> Open chat</button>
              <button disabled={busy} onClick={toggleOptout} className={`flex-1 px-3 py-2 rounded-control border text-xs font-bold ${c.status === "active" ? "border-red-200 text-red-600 hover:bg-red-50" : "border-brand-200 text-brand-700 hover:bg-brand-50"}`}>
                {c.status === "active" ? "Opt out" : "Re-subscribe"}
              </button>
            </div>

            {/* AI sales brief */}
            <div className="rounded-control border border-brand-100 bg-brand-50/60 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-bold text-brand-700 uppercase tracking-[0.06em] flex items-center gap-1.5"><Sparkles className="w-3.5 h-3.5" /> Sales brief</p>
                <button disabled={briefBusy} onClick={genBrief} className="text-[11px] font-bold text-brand-700 hover:underline flex items-center gap-1 disabled:opacity-50">
                  {briefBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />} {brief ? "Regenerate" : "Generate"}
                </button>
              </div>
              {briefErr && <p className="text-[11px] text-red-600">{briefErr}</p>}
              {!brief && !briefBusy && !briefErr && <p className="text-xs text-slate-500">One tap to summarise this lead for your call — their interest, intent, objections, and the best next step.</p>}
              {briefBusy && !brief && <p className="text-xs text-slate-500 flex items-center gap-1.5"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Reading the conversation…</p>}
              {brief && (
                <div className="space-y-1.5">
                  <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${brief.temperature === "hot" ? "bg-red-100 text-red-700" : brief.temperature === "warm" ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-600"}`}>
                    {brief.temperature === "hot" ? "🔥 HOT" : brief.temperature === "warm" ? "🌤 WARM" : "❄️ COLD"} LEAD
                  </span>
                  <p className="text-xs text-ink-900">{brief.summary}</p>
                  <div className="text-xs text-ink-700 space-y-0.5">
                    <p><span className="font-semibold text-slate-500">Interested in:</span> {brief.interestedIn}</p>
                    <p><span className="font-semibold text-slate-500">Intent:</span> {brief.intent}</p>
                    <p><span className="font-semibold text-slate-500">Objections:</span> {brief.objections}</p>
                    <p><span className="font-semibold text-brand-700">Next step:</span> {brief.nextStep}</p>
                  </div>
                  {brief.talkingPoints.length > 0 && (
                    <ul className="list-disc pl-4 text-xs text-ink-700 space-y-0.5">
                      {brief.talkingPoints.map((t, i) => <li key={i}>{t}</li>)}
                    </ul>
                  )}
                  <p className="text-[10px] text-slate-400 pt-0.5">AI-generated from this lead&apos;s chat — verify before acting.</p>
                </div>
              )}
            </div>

            {/* LeadSquared CRM snapshot */}
            {crm?.lead && (() => {
              const rows: [string, string][] = [
                ...(crm.lead.stage ? [["Stage", crm.lead.stage] as [string, string]] : []),
                ...(crm.lead.owner ? [["Owner", crm.lead.owner] as [string, string]] : []),
                ...(crm.lead.score != null ? [["Score", String(crm.lead.score)] as [string, string]] : []),
                ...(crm.lead.source ? [["Source", crm.lead.source] as [string, string]] : []),
                ...crm.lead.fields.map(f => [f.label, f.value] as [string, string]),
              ];
              return (
                <div className="space-y-2">
                  <p className={`${sectionTitle} flex items-center gap-1.5`}><Database className="w-3.5 h-3.5" /> LeadSquared CRM</p>
                  <div className="border border-line rounded-control divide-y divide-line">
                    {rows.map(([k, v]) => (
                      <div key={k} className="px-3 py-1.5 flex items-start justify-between gap-3">
                        <span className="text-[11px] font-semibold text-slate-400 pt-0.5">{k}</span>
                        <span className="text-xs text-ink-900 text-right flex-1">{v}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}

            {/* Engagement summary */}
            <div className="grid grid-cols-3 gap-2">
              {[
                { label: "Msgs from lead", value: p?.msgCounts.inbound ?? 0 },
                { label: "Replies to lead", value: p?.msgCounts.outbound ?? 0 },
                { label: "Campaigns read", value: `${reads}/${p?.campaigns.length ?? 0}` },
              ].map(s => (
                <div key={s.label} className="bg-canvas rounded-control p-2.5 text-center">
                  <p className="text-base font-extrabold text-ink-900">{s.value}</p>
                  <p className="text-[10px] text-slate-500 font-semibold">{s.label}</p>
                </div>
              ))}
            </div>
            {lastActive && <p className="text-[11px] text-slate-400 -mt-2">Last heard from: {new Date(lastActive).toLocaleString()}</p>}

            {/* User journey — every channel this lead has talked on, oldest first */}
            {(p?.journey?.length ?? 0) > 0 && (
              <div className="space-y-2">
                <p className={sectionTitle}>User journey{journeyChannels > 1 ? ` — ${journeyChannels} channels` : ""}</p>
                <div className="border border-line rounded-control divide-y divide-line">
                  {p?.journey?.map((j, i) => (
                    <div key={i} className="px-3 py-1.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-ink-900">
                          {chanLabel(j.platform)}
                          {i === 0 && <span className="ml-1.5 px-1.5 py-0.5 rounded-full bg-brand-50 text-brand-700 text-[9px] font-bold align-middle">FIRST CONTACT</span>}
                        </p>
                        <p className="text-[10px] text-slate-400">
                          since {new Date(j.startedAt).toLocaleDateString()}
                          {j.lastInboundAt ? ` · last heard ${new Date(j.lastInboundAt).toLocaleDateString()}` : ""}
                        </p>
                      </div>
                      {j.status === "escalated" && <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-600 text-[10px] font-bold shrink-0">ESCALATED</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Ad attribution */}
            {adAttrs.length > 0 && (
              <div className="bg-brand-50 border border-brand-100 rounded-control px-3 py-2.5">
                <p className="text-[11px] font-bold text-brand-700 uppercase mb-1">Came from a Meta ad</p>
                {adAttrs.map(([k, v]) => <p key={k} className="text-xs text-brand-900"><span className="font-mono text-brand-700">{k.replace("ad_", "")}</span>: {v}</p>)}
              </div>
            )}

            {/* Lead details (attributes) */}
            <div className="space-y-2">
              <p className={sectionTitle}>Lead details — collected by AI, flows & forms</p>
              {leadAttrs.length === 0 && <p className="text-xs text-slate-400">Nothing collected yet — details appear here as the AI, chatbot flows, and WhatsApp forms learn about this lead.</p>}
              {leadAttrs.length > 0 && (
                <div className="border border-line rounded-control divide-y divide-line">
                  {leadAttrs.map(([k, v]) => (
                    <div key={k} className="px-3 py-1.5 flex items-start justify-between gap-3">
                      <span className="text-[11px] font-semibold text-slate-400 pt-0.5">{k}</span>
                      <span className="text-xs text-ink-900 text-right flex-1">{v}</span>
                      <button disabled={busy} onClick={() => { const next = { ...c.attributes }; delete next[k]; patch({ attributes: next }); }} className="text-ink-300 hover:text-red-500 text-xs">×</button>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex gap-1.5">
                <input className={`${inp} w-28 !py-1.5 text-xs`} placeholder="field" value={attrKey} onChange={e => setAttrKey(e.target.value)} />
                <input className={`${inp} flex-1 !py-1.5 text-xs`} placeholder="value (e.g. Data Science)" value={attrVal} onChange={e => setAttrVal(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter" && attrKey.trim() && attrVal.trim()) { patch({ attributes: { ...c.attributes, [attrKey.trim()]: attrVal.trim() } }); setAttrKey(""); setAttrVal(""); } }} />
                <button disabled={busy || !attrKey.trim() || !attrVal.trim()} onClick={() => { patch({ attributes: { ...c.attributes, [attrKey.trim()]: attrVal.trim() } }); setAttrKey(""); setAttrVal(""); }} className="px-2.5 rounded-control bg-brand-700 text-white text-xs font-bold disabled:opacity-50">+</button>
              </div>
            </div>

            {/* Tags */}
            <div className="space-y-2">
              <p className={sectionTitle}>Tags</p>
              <div className="flex items-center gap-1.5 flex-wrap">
                {c.tags.map(t => (
                  <span key={t} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-brand-50 text-brand-700 text-[11px] font-bold">
                    {t}<button disabled={busy} onClick={() => patch({ tags: c.tags.filter(x => x !== t) })} className="text-brand-700/50 hover:text-red-500">×</button>
                  </span>
                ))}
                <input className="border border-line rounded-full px-2.5 py-0.5 text-[11px] w-24 focus:outline-none" placeholder="+ tag" value={tagInput} onChange={e => setTagInput(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter" && tagInput.trim()) { patch({ tags: [...c.tags, tagInput.trim()] }); setTagInput(""); } }} />
              </div>
            </div>

            {/* Conversation snapshot */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className={sectionTitle}>Conversation</p>
                {p?.conversation && <button onClick={() => { onClose(); goTo("livechat", { openPhone: phone }); }} className="text-[11px] font-bold text-brand-700 hover:underline">Open in Live Chat →</button>}
              </div>
              {!p?.conversation ? <p className="text-xs text-slate-400">No conversation yet — they haven&apos;t messaged you, or you haven&apos;t broadcast to them.</p> : (
                <>
                  <p className="text-[11px] text-slate-500">
                    {p.conversation.status === "escalated" ? "🔴 Escalated to a human" : p.conversation.botEnabled ? "🤖 AI is replying" : "👤 Human handling (bot off)"}
                    {p.conversation.assignedTo ? ` · assigned to ${p.conversation.assignedTo}` : ""}
                  </p>
                  <div className="border border-line rounded-control divide-y divide-line max-h-44 overflow-y-auto">
                    {p.messages.map((m, i) => (
                      <div key={i} className="px-3 py-1.5">
                        <p className="text-[10px] font-bold text-slate-400">
                          {m.role === "user" ? c.name || "Lead" : m.source === "agent" ? "Team" : "AI"} · {new Date(m.createdAt).toLocaleString()}
                          {journeyChannels > 1 && m.platform ? <span className="ml-1.5 px-1.5 rounded-full bg-canvas text-slate-500 font-semibold">{chanLabel(m.platform)}</span> : null}
                        </p>
                        <p className="text-xs text-ink-900 line-clamp-2">{m.body}</p>
                      </div>
                    ))}
                    {p.messages.length === 0 && <p className="text-xs text-slate-400 px-3 py-2">No messages yet.</p>}
                  </div>
                </>
              )}
            </div>

            {/* Campaign history */}
            <div className="space-y-2">
              <p className={sectionTitle}>Campaigns received</p>
              {(p?.campaigns.length ?? 0) === 0 ? <p className="text-xs text-slate-400">No broadcasts sent to this lead yet.</p> : (
                <div className="border border-line rounded-control divide-y divide-line">
                  {p?.campaigns.map((x, i) => (
                    <div key={i} className="px-3 py-1.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-ink-900 truncate">{x.name}</p>
                        <p className="text-[10px] text-slate-400">{new Date(x.sentAt).toLocaleString()}</p>
                      </div>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${logStatus(x.status)}`}>{x.status.toUpperCase()}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Link clicks */}
            {(p?.clicks.length ?? 0) > 0 && (
              <div className="space-y-2">
                <p className={sectionTitle}>Links they tapped</p>
                <div className="border border-line rounded-control divide-y divide-line">
                  {p?.clicks.map((l, i) => (
                    <div key={i} className="px-3 py-1.5">
                      <p className="text-xs text-brand-700 truncate">{l.url}</p>
                      <p className="text-[10px] text-slate-400">{l.clicks}× {l.at ? `· first on ${new Date(l.at).toLocaleString()}` : ""}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </aside>
    </>
  );
}

function ContactsTab({ goTo }: { goTo: (t: Tab) => void }) {
  const [profilePhone, setProfilePhone] = useState<string | null>(null);
  const [contacts, setContacts] = useState<ContactRow[]>([]);
  // "Via" column: which number/account produced the lead (first touch, 0057).
  const contactChannels = useChannelList();
  const contactChannelName = (cid?: string | null) => contactChannels.find(ch => ch.id === cid)?.name ?? null;
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "optedout">("all");
  // Filter / Batches / Add / Import used to be four independent booleans, so
  // opening a second one stacked its card UNDER the first and pushed the contact
  // table off the screen — the page grew instead of changing. One panel at a
  // time, in one slot under the toolbar, so opening a card always looks the same.
  const [panel, setPanel] = useState<null | "filter" | "batches" | "add" | "import">(null);
  const togglePanel = (p: "filter" | "batches" | "add" | "import") => setPanel(cur => (cur === p ? null : p));
  const showFilter = panel === "filter";
  const showBatches = panel === "batches";
  const showAdd = panel === "add";
  const showImport = panel === "import";
  const [offset, setOffset] = useState(0);
  const [perPage, setPerPage] = useState(25);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [addPhone, setAddPhone] = useState("");
  const [addName, setAddName] = useState("");
  const [addTags, setAddTags] = useState("");
  const [csvPreview, setCsvPreview] = useState<{ fileName: string; cells: string[][]; rows: ImportRow[]; mapping: string[]; skipped: number } | null>(null);
  // Exports usually carry bare national numbers; WhatsApp needs the country
  // code. Editable and visible rather than a silent assumption.
  const [defaultCc, setDefaultCc] = useState("91");
  const [skipBlocked, setSkipBlocked] = useState(true);
  const [adv, setAdv] = useState<AdvFilters>(EMPTY_ADV);          // draft (being edited)
  const [applied, setApplied] = useState<AdvFilters>(EMPTY_ADV);  // active (drives the query)
  const [importing, setImporting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [quota, setQuota] = useState<{ sentToday: number } | null>(null);
  // Batches (named broadcast audiences) + the consent declaration an import
  // carries. Consent is per-FILE, not per-row: one form or event produced the
  // whole list, which is how it is actually obtained.
  const [batches, setBatches] = useState<AudienceBatch[]>([]);
  const [newBatchName, setNewBatchName] = useState("");
  const [newBatchKind, setNewBatchKind] = useState<"static" | "dynamic">("static");
  // Open batch detail: its people, and a search box to add more without going
  // back to the contact table and multi-selecting.
  const [openBatch, setOpenBatch] = useState<BatchDetail | null>(null);
  const [batchOffset, setBatchOffset] = useState(0);
  const [addQuery, setAddQuery] = useState("");
  const [addHits, setAddHits] = useState<ContactRow[]>([]);
  const [consentStats, setConsentStats] = useState<{ granted: number; missing: number; withdrawn: number } | null>(null);
  const [impSource, setImpSource] = useState("");
  const [impMethod, setImpMethod] = useState("");
  const [impEvidence, setImpEvidence] = useState("");
  const [impDate, setImpDate] = useState("");
  const [impBatchId, setImpBatchId] = useState("");

  // Starts from the build-time hint, then syncs to the live Meta-derived cap.
  const [dailyCap, setDailyCap] = useState(parseInt(process.env.NEXT_PUBLIC_WA_DAILY_LIMIT ?? "900", 10));

  // One search per keystroke, answered in whatever order the network feels
  // like. Typing "Alice" then "Bob" could leave Alice's rows on screen under
  // the word Bob — and the next click acts on the wrong person's record.
  //
  // So only the newest request is allowed to write. The abort saves the work;
  // the generation check is what makes it correct, because a response already
  // in flight still arrives after an abort.
  const gen = useRef(newGeneration());
  const load = useCallback(() => {
    const params = new URLSearchParams({ search, offset: String(offset), limit: String(perPage) });
    if (tagFilter.trim()) params.set("tag", tagFilter.trim());
    if (applied.createdFrom) params.set("createdFrom", applied.createdFrom);
    if (applied.createdTo) params.set("createdTo", applied.createdTo);
    if (applied.seenFrom) params.set("seenFrom", applied.seenFrom);
    if (applied.seenTo) params.set("seenTo", applied.seenTo);
    if (applied.source) params.set("source", applied.source);
    const attrs = applied.attrs.filter(a => a.key.trim());
    if (attrs.length) params.set("attrs", JSON.stringify(attrs));
    const mine = gen.current.next();
    getJson<{ contacts?: ContactRow[]; total?: number }>(`/api/admin/contacts?${params}`, { signal: mine.signal })
      .then(d => {
        if (!mine.current()) return;          // a newer search started — this answer is stale
        setContacts(d.contacts ?? []);
        setTotal(d.total ?? 0);
      })
      .catch(() => {});                        // includes our own aborts
  }, [search, tagFilter, offset, perPage, applied]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setOffset(0); setSelected(new Set()); }, [search, tagFilter, perPage, applied]);
  useEffect(() => {
    fetch("/api/admin/analytics").then(r => r.json()).then(d => { if (d?.messaging) setQuota({ sentToday: d.messaging.sentToday ?? 0 }); }).catch(() => {});
    fetch("/api/admin/broadcast/limits").then(r => r.json()).then(d => { if (typeof d?.dailyCap === "number") setDailyCap(d.dailyCap); }).catch(() => {});
  }, []);

  // Re-derive the preview when the country code changes, so what is shown is
  // always what would be stored.
  useEffect(() => {
    setCsvPreview(p => {
      if (!p) return p;
      const { rows, mapping } = mapCsvRows(p.cells, defaultCc);
      return { ...p, rows, mapping };
    });
  }, [defaultCc]);

  const loadBatches = useCallback(() => {
    fetch("/api/admin/batches").then(r => r.json()).then(d => {
      setBatches(d.batches ?? []);
      setConsentStats(d.consent ?? null);
    }).catch(() => {});
  }, []);
  useEffect(() => { loadBatches(); }, [loadBatches]);

  async function createBatchNow() {
    const name = newBatchName.trim();
    if (!name) { setMsg("Give the batch a name."); return; }
    const res = await fetch("/api/admin/batches", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, kind: newBatchKind }),
    });
    const d = await res.json();
    if (!res.ok) { setMsg(d.error || "Could not create the batch"); return; }
    setNewBatchName(""); setMsg(`Batch "${name}" created.`); loadBatches();
  }

  async function addSelectedToBatch(id: string) {
    if (!selected.size) return;
    const res = await fetch(`/api/admin/batches/${id}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "addMembers", contactIds: [...selected] }),
    });
    const d = await res.json();
    // added < requested is normal (already a member) — report both so it never
    // looks like contacts went missing.
    setMsg(res.ok
      ? `Added ${d.added} of ${d.requested} to the batch${d.added < d.requested ? " (the rest were already in it)" : ""}.`
      : (d.error || "Could not add to the batch"));
    if (res.ok) {
      setSelected(new Set());
      loadBatches();
      if (openBatch?.batch.id === id) await openBatchDetail(id, batchOffset);
    }
  }

  const openBatchDetail = useCallback(async (id: string, offset = 0) => {
    const d = await fetch(`/api/admin/batches/${id}?offset=${offset}&limit=50`).then(r => r.json()).catch(() => null);
    if (d?.batch) { setOpenBatch(d); setBatchOffset(offset); }
    else setMsg("Could not load that batch.");
  }, []);

  // Debounced contact lookup for the add box.
  useEffect(() => {
    const q = addQuery.trim();
    if (!openBatch || q.length < 2) { setAddHits([]); return; }
    const t = setTimeout(() => {
      fetch(`/api/admin/contacts?search=${encodeURIComponent(q)}&limit=8`)
        .then(r => r.json()).then(d => setAddHits(d.contacts ?? [])).catch(() => setAddHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [addQuery, openBatch]);

  async function batchAction(id: string, body: Record<string, unknown>) {
    const res = await fetch(`/api/admin/batches/${id}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const d = await res.json();
    if (!res.ok) { setMsg(d.error || "That didn't work."); return null; }
    await openBatchDetail(id, batchOffset);
    loadBatches();
    return d;
  }

  async function archiveBatchNow(id: string, name: string) {
    const res = await fetch(`/api/admin/batches/${id}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "archive" }),
    });
    setMsg(res.ok ? `Archived "${name}".` : "Could not archive that batch");
    if (res.ok) loadBatches();
  }

  const visible = statusFilter === "all" ? contacts : contacts.filter(c => c.status === statusFilter);
  const allChecked = visible.length > 0 && visible.every(c => selected.has(c.id));

  const toggleAll = () => setSelected(s => {
    const next = new Set(s);
    if (allChecked) visible.forEach(c => next.delete(c.id)); else visible.forEach(c => next.add(c.id));
    return next;
  });
  const toggleOne = (id: string) => setSelected(s => { const next = new Set(s); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  function broadcastSelected() {
    const recipients = contacts.filter(c => selected.has(c.id) && c.status === "active").map(c => ({ phone: c.phone, fullName: c.name }));
    if (!recipients.length) { setMsg("Select at least one active contact."); return; }
    sessionStorage.setItem("wa_retarget", JSON.stringify({ note: `Selected contacts (${recipients.length})`, recipients }));
    goTo("broadcast");
  }

  function exportCsv() {
    const rows = selected.size ? contacts.filter(c => selected.has(c.id)) : visible;
    const body = ["phone,name,email,tags,status,source", ...rows.map(c =>
      [c.phone, `"${(c.name || "").replaceAll('"', '""')}"`, c.email ?? "", `"${c.tags.join(";")}"`, c.status, c.source ?? ""].join(","))].join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([body], { type: "text/csv" }));
    a.download = "contacts.csv"; a.click(); URL.revokeObjectURL(a.href);
  }

  // Create the batch if it's new, otherwise find the existing one by name.
  // A 409 means "already exists", which for an import is success, not failure.
  async function ensureBatch(name: string): Promise<string | null> {
    const res = await fetch("/api/admin/batches", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, kind: "static" }),
    });
    if (res.ok) return (await res.json()).batch?.id ?? null;
    const list = await fetch("/api/admin/batches").then(r => r.json()).catch(() => ({ batches: [] }));
    return (list.batches ?? []).find((b: AudienceBatch) => b.name.toLowerCase() === name.toLowerCase())?.id ?? null;
  }

  // A file with a "Batch Name" column can span several batches, so import it in
  // one group per batch rather than forcing one batch on the whole file.
  async function importWithBatches(all: ImportRow[]) {
    const usable = skipBlocked ? all.filter(r => !r.blocked) : all;
    const heldBack = all.length - usable.length;
    if (!usable.length) { setMsg("Every row in this file is marked blocked — nothing to import."); return false; }

    const named = usable.filter(r => r.batchName);
    if (!named.length) {
      const ok = await importRows(usable, true);
      if (ok && heldBack) setMsg(m => `${m ?? ""} ${heldBack} blocked student(s) skipped.`.trim());
      return ok;
    }
    const groups = new Map<string, ImportRow[]>();
    for (const r of usable) {
      const key = r.batchName ?? "";
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    const notes: string[] = [];
    let allOk = true;
    for (const [name, group] of groups) {
      const id = name ? await ensureBatch(name) : null;
      const ok = await importRows(group, true, id ?? undefined);
      allOk = allOk && ok;
      notes.push(`${name || "no batch"}: ${group.length}`);
    }
    setMsg(`Imported ${usable.length} across ${groups.size} batch(es) — ${notes.join(", ")}.`
      + (heldBack ? ` ${heldBack} blocked student(s) skipped.` : ""));
    return allOk;
  }

  async function importRows(rows: ImportRow[], withConsent = false, batchIdOverride?: string) {
    setImporting(true); setMsg(null);
    try {
      const body: Record<string, unknown> = { contacts: rows };
      if (withConsent && impSource.trim() && impMethod.trim()) {
        body.consent = {
          source: impSource.trim(), method: impMethod.trim(),
          evidence: impEvidence.trim() || undefined,
          // Back-date to when consent was actually given, not upload day.
          at: impDate ? new Date(impDate).toISOString() : undefined,
        };
      }
      const batchId = batchIdOverride ?? (withConsent ? impBatchId : "");
      if (batchId) body.batchId = batchId;
      const res = await fetch("/api/admin/contacts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await res.json();
      setMsg(res.ok
        ? [`Imported ${d.inserted}, skipped ${d.skipped} (duplicates/invalid).`,
           d.consented ? `Opt-in recorded for ${d.consented}.` : null,
           d.addedToBatch ? `${d.addedToBatch} added to the batch.` : null,
           d.warning].filter(Boolean).join(" ")
        : (d.error || "Import failed"));
      if (res.ok) {
        setCsvPreview(null); setAddPhone(""); setAddName(""); setAddTags("");
        setImpSource(""); setImpMethod(""); setImpEvidence(""); setImpDate(""); setImpBatchId("");
        load(); loadBatches();
      }
      return res.ok;
    } finally { setImporting(false); }
  }

  async function addContact() {
    if (!addPhone.trim()) { setMsg("Phone is required."); return; }
    const ok = await importRows([{ phone: addPhone.trim(), name: addName.trim(), tags: addTags.split(/[;,]/).map(t => t.trim()).filter(Boolean) }]);
    if (ok) setPanel(null);
  }

  // CSV file picked — parse, auto-map columns, show the preview for confirmation.
  async function onCsvFile(f: File) {
    setMsg(null);
    try {
      const cells = await readTable(f);
      const { rows, mapping } = mapCsvRows(cells, defaultCc);
      const dataCount = Math.max(0, cells.length - (rows.length === cells.length ? 0 : 1));
      if (!rows.length) { setMsg("No rows with a valid phone number found in this file."); setCsvPreview(null); return; }
      setCsvPreview({ fileName: f.name, cells, rows, mapping, skipped: Math.max(0, dataCount - rows.length) });
    } catch (err) {
      // readTable explains .xls and non-zip cases specifically — pass that
      // through rather than replacing it with a generic "not a CSV".
      setMsg(err instanceof Error ? err.message : "Could not read that file.");
      setCsvPreview(null);
    }
  }

  // Quick-range helpers for the filter chips.
  const isoDaysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString();
  const isoStartOf = (unit: "day" | "week" | "month") => {
    const d = new Date(); d.setHours(0, 0, 0, 0);
    if (unit === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    if (unit === "month") d.setDate(1);
    return d.toISOString();
  };
  const setAdvField = (patch: Partial<AdvFilters>) => setAdv(a => ({ ...a, ...patch }));
  const setAttr = (i: number, patch: Partial<AttrFilter>) => setAdv(a => ({ ...a, attrs: a.attrs.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));

  const page = Math.floor(offset / perPage) + 1;
  const lastPage = Math.max(1, Math.ceil(total / perPage));
  // One slot, one panel. Scrolled into view on open because these cards sit
  // below a toolbar that is itself below the fold on a laptop — a panel that
  // opens off-screen reads as a button that did nothing.
  const panelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (panel) panelRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [panel]);
  // Escape closes it, like every other dismissable surface in the app.
  useEffect(() => {
    if (!panel) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPanel(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panel]);
  // Only the two cards that carry no heading of their own get one here —
  // Batches and Import already title themselves, and a second "BATCHES" above
  // the first is noise, not orientation.
  const PANEL_TITLES: Partial<Record<"filter" | "batches" | "add" | "import", string>> =
    { filter: "Filter contacts", add: "Add a contact" };

  const toolbarBtn = "px-3 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-600 hover:bg-slate-50 flex items-center gap-1.5";
  // An open panel's button reads as PRESSED, not merely highlighted. Filter also
  // highlights when a filter is active but closed, and those two states have to
  // be tellable apart or the toolbar stops meaning anything.
  const panelBtnOpen = "bg-ink-950 border-ink-950 text-white hover:bg-ink-800";

  return (
    <div className="max-w-5xl space-y-4">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <h2 className="text-xl font-extrabold text-brand-dark">Contacts <span className="text-sm font-normal text-slate-400">({total.toLocaleString()})</span></h2>
        <div className="flex items-center gap-4 text-xs text-slate-500">
          <span>Daily quota <span className="ml-1 px-2 py-0.5 rounded-full bg-brand-green/15 text-brand-dark font-bold">{dailyCap.toLocaleString()}/24h</span></span>
          {quota && <span>Remaining today <b className="text-brand-dark">{Math.max(0, dailyCap - quota.sentToday).toLocaleString()}</b></span>}
        </div>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <input className={`${inp} w-64`} placeholder="Search name or mobile number" value={search} onChange={e => setSearch(e.target.value)} />
        <button onClick={() => togglePanel("filter")} aria-expanded={showFilter} className={`${toolbarBtn} ${showFilter ? panelBtnOpen : (tagFilter || statusFilter !== "all" || advActive(applied)) ? "border-brand-dark text-brand-dark" : ""}`}>
          <Filter className="w-4 h-4" /> Filter{advActive(applied) ? " ·" : ""}
        </button>
        <div className="flex-1" />
        <button onClick={broadcastSelected} disabled={selected.size === 0}
          className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-40">
          <Send className="w-4 h-4" /> BROADCAST{selected.size > 0 ? ` (${selected.size})` : ""}
        </button>
        <select
          className={`${toolbarBtn} ${selected.size ? "border-brand-dark text-brand-dark" : ""}`}
          disabled={selected.size === 0} value=""
          onChange={e => { if (e.target.value) addSelectedToBatch(e.target.value); }}
          title={selected.size ? "Add the selected contacts to a batch" : "Select contacts first"}>
          <option value="">{selected.size ? `Add ${selected.size} to batch…` : "Add to batch"}</option>
          {batches.filter(b => b.kind === "static").map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <button onClick={() => togglePanel("batches")} aria-expanded={showBatches} className={`${toolbarBtn} ${showBatches ? panelBtnOpen : ""}`}>
          <Users className="w-4 h-4" /> Batches{batches.length ? ` (${batches.length})` : ""}
        </button>
        <button onClick={() => togglePanel("add")} aria-expanded={showAdd} className={`${toolbarBtn} ${showAdd ? panelBtnOpen : ""}`}><Plus className="w-4 h-4" /> Add Contact</button>
        <button onClick={() => togglePanel("import")} aria-expanded={showImport} className={`${toolbarBtn} ${showImport ? panelBtnOpen : ""}`}><UploadCloud className="w-4 h-4" /> Import</button>
        <button onClick={exportCsv} className={toolbarBtn} title="Export selected (or current view) as CSV"><Download className="w-4 h-4" /> Export</button>
      </div>

      {panel && (
        <div ref={panelRef} className="space-y-2">
          <div className="flex items-center justify-between gap-3 px-1">
            <p className="text-[11px] font-bold text-slate-400 uppercase tracking-[0.06em]">{PANEL_TITLES[panel] ?? ""}</p>
            <button onClick={() => setPanel(null)} title="Close (Esc)"
              className="text-[11px] font-bold text-slate-400 hover:text-ink-900 flex items-center gap-1">
              <X className="w-3.5 h-3.5" /> Close
            </button>
          </div>

      {showBatches && (
        <div className="bg-white rounded-card border border-line p-5 space-y-4">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <p className="text-sm font-bold text-brand-dark">Batches</p>
              <p className="text-xs text-slate-500 mt-0.5">
                A named audience you can pick in Broadcast. <b>Static</b> holds the exact people you add —
                so you can always see who a past broadcast went to. <b>Dynamic</b> re-runs a filter at send time.
              </p>
            </div>
            {consentStats && (
              /* The compliance headline. Meta requires opt-in before a marketing
                 template and gives no API to check it, so this is the only view
                 of how much of the base can legally be marketed to. */
              <div className="text-xs text-slate-600 bg-slate-50 border border-line rounded-lg px-3 py-2 space-y-0.5">
                <p><b className="text-brand-dark">{consentStats.granted.toLocaleString()}</b> with opt-in on record</p>
                {consentStats.missing > 0 && <p className="text-amber-700"><b>{consentStats.missing.toLocaleString()}</b> without — skipped on marketing</p>}
                {consentStats.withdrawn > 0 && <p className="text-slate-400">{consentStats.withdrawn.toLocaleString()} withdrawn</p>}
              </div>
            )}
          </div>

          <div className="flex items-end gap-2 flex-wrap">
            <input className={`${inp} w-64`} placeholder="New batch name (e.g. Aug weekend batch)"
              value={newBatchName} onChange={e => setNewBatchName(e.target.value)} />
            <select className={inp} value={newBatchKind} onChange={e => setNewBatchKind(e.target.value as "static" | "dynamic")}>
              <option value="static">Static — the people I add</option>
              <option value="dynamic">Dynamic — a live filter</option>
            </select>
            <button onClick={createBatchNow} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold">Create</button>
          </div>

          {batches.length === 0 ? (
            <p className="text-xs text-slate-400">No batches yet. Create one, then tick contacts in the table and use <b>Add to batch</b>.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500 text-left text-xs">
                  <tr><th className="px-3 py-2">Batch</th><th className="px-3 py-2">Type</th><th className="px-3 py-2">Contacts</th><th className="px-3 py-2"></th></tr>
                </thead>
                <tbody>
                  {batches.map(b => (
                    <tr key={b.id} className="border-t border-line">
                      <td className="px-3 py-2">
                        <button onClick={() => openBatchDetail(b.id)} className="font-semibold text-brand-dark hover:underline text-left">
                          {b.name}
                        </button>
                      </td>
                      <td className="px-3 py-2 text-xs text-slate-500">{b.kind === "dynamic" ? "Live filter" : "Static"}</td>
                      <td className="px-3 py-2">{b.size.toLocaleString()}</td>
                      <td className="px-3 py-2 text-right">
                        <button onClick={() => openBatchDetail(b.id)} className="text-xs font-bold text-brand-700 hover:underline mr-3">View</button>
                        <button onClick={() => { if (openBatch?.batch.id === b.id) setOpenBatch(null); archiveBatchNow(b.id, b.name); }} className="text-xs font-bold text-slate-400 hover:text-red-600">Archive</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {openBatch && (() => {
            const d = openBatch;
            const isStatic = d.batch.kind === "static";
            const from = d.memberTotal === 0 ? 0 : d.offset + 1;
            const to = Math.min(d.offset + d.limit, d.memberTotal);
            return (
              <div className="border-t border-line pt-4 space-y-3">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <p className="text-sm font-bold text-brand-dark">{d.batch.name}</p>
                    <p className="text-[11px] text-slate-500">
                      {isStatic ? "Static" : "Dynamic (live filter)"} · {d.size.toLocaleString()} contact{d.size === 1 ? "" : "s"}
                      {d.noConsent !== null && d.noConsent > 0 && (
                        <> · <span className="text-amber-700">{d.noConsent.toLocaleString()} without opt-in</span></>
                      )}
                      {d.marketingReach !== null && <> · marketing reach <b>{d.marketingReach.toLocaleString()}</b></>}
                    </p>
                  </div>
                  <button onClick={() => { setOpenBatch(null); setAddQuery(""); }} className="text-xs font-bold text-slate-400 hover:text-slate-600">Close</button>
                </div>

                {isStatic ? (
                  <div className="space-y-1.5">
                    <input className={`${inp} w-full`} placeholder="Add someone — search name or number (min 2 characters)"
                      value={addQuery} onChange={e => setAddQuery(e.target.value)} />
                    {addHits.length > 0 && (
                      <div className="border border-line rounded-lg divide-y divide-slate-100 max-h-56 overflow-y-auto">
                        {addHits.map(c => {
                          const already = d.members.some(m => m.id === c.id);
                          return (
                            <div key={c.id} className="flex items-center justify-between gap-3 px-3 py-2">
                              <div className="min-w-0">
                                <p className="text-[13px] font-semibold text-brand-dark truncate">{c.name || "(no name)"}</p>
                                <p className="text-[11px] text-slate-400 font-mono">{c.phone}</p>
                              </div>
                              <button
                                disabled={already}
                                onClick={async () => {
                                  const r = await batchAction(d.batch.id, { action: "addMembers", contactIds: [c.id] });
                                  if (r) { setMsg(r.added ? `Added ${c.name || c.phone}.` : `${c.name || c.phone} was already in this batch.`); setAddQuery(""); }
                                }}
                                className="px-2.5 py-1 rounded-lg bg-brand-700 text-white text-[11px] font-bold disabled:opacity-40 shrink-0">
                                {already ? "In batch" : "Add"}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {addQuery.trim().length >= 2 && addHits.length === 0 && (
                      <p className="text-[11px] text-slate-400">No contact matches that. Import them first, then add.</p>
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500 bg-slate-50 border border-line rounded-lg px-3 py-2">
                    This batch is a live filter, so its people can&apos;t be added or removed one by one — change the filter instead.
                    Everyone matching it at send time receives the broadcast.
                  </p>
                )}

                {d.members.length === 0 ? (
                  <p className="text-xs text-slate-400">
                    No one in this batch yet.{isStatic ? " Search above, or tick contacts in the table and use Add to batch." : ""}
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 text-slate-500 text-left text-xs">
                        <tr>
                          <th className="px-3 py-2">Name</th><th className="px-3 py-2">Number</th>
                          <th className="px-3 py-2">Opt-in</th>{isStatic && <th className="px-3 py-2"></th>}
                        </tr>
                      </thead>
                      <tbody>
                        {d.members.map(m => (
                          <tr key={m.id} className="border-t border-line">
                            <td className="px-3 py-2">{m.name || "(no name)"}</td>
                            <td className="px-3 py-2 font-mono text-xs">{m.phone}</td>
                            <td className="px-3 py-2 text-xs">
                              {m.optinAt
                                ? <span className="text-brand-700">● on record</span>
                                : <span className="text-amber-700">● none — skipped on marketing</span>}
                            </td>
                            {isStatic && (
                              <td className="px-3 py-2 text-right">
                                <button
                                  onClick={async () => {
                                    const r = await batchAction(d.batch.id, { action: "removeMembers", contactIds: [m.id] });
                                    if (r) setMsg(`Removed ${m.name || m.phone} from ${d.batch.name}.`);
                                  }}
                                  className="text-xs font-bold text-slate-400 hover:text-red-600">Remove</button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {d.memberTotal > d.limit && (
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span>{from.toLocaleString()}–{to.toLocaleString()} of {d.memberTotal.toLocaleString()}</span>
                    <span className="flex gap-2">
                      <button disabled={d.offset === 0} onClick={() => openBatchDetail(d.batch.id, Math.max(0, d.offset - d.limit))}
                        className="font-bold text-brand-700 disabled:opacity-30">← Prev</button>
                      <button disabled={to >= d.memberTotal} onClick={() => openBatchDetail(d.batch.id, d.offset + d.limit)}
                        className="font-bold text-brand-700 disabled:opacity-30">Next →</button>
                    </span>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {showFilter && (() => {
        const chip = "px-2.5 py-1.5 rounded-lg border border-line text-xs font-semibold text-slate-500 hover:bg-slate-50";
        const dateVal = (s: string) => (s ? s.slice(0, 10) : "");
        const endOfDay = (d: string) => (d ? `${d}T23:59:59` : "");
        return (
          <div className="bg-white rounded-card border border-line p-5 space-y-4">
            <div>
              <p className="text-xs font-bold text-slate-500 mb-1.5 flex items-center gap-2">
                Last Seen
                {(adv.seenFrom || adv.seenTo) && <button onClick={() => setAdvField({ seenFrom: "", seenTo: "" })} className="text-slate-300 hover:text-red-500"><X className="w-3.5 h-3.5" /></button>}
              </p>
              <div className="flex items-center gap-2 flex-wrap">
                <button className={chip} onClick={() => setAdvField({ seenFrom: isoDaysAgo(1), seenTo: "" })}>In 24hr</button>
                <button className={chip} onClick={() => setAdvField({ seenFrom: isoStartOf("week"), seenTo: "" })}>This Week</button>
                <button className={chip} onClick={() => setAdvField({ seenFrom: isoStartOf("month"), seenTo: "" })}>This Month</button>
                <input type="date" className={inp} value={dateVal(adv.seenFrom)} onChange={e => setAdvField({ seenFrom: e.target.value })} />
                <input type="date" className={inp} value={dateVal(adv.seenTo)} onChange={e => setAdvField({ seenTo: endOfDay(e.target.value) })} />
              </div>
            </div>

            <div>
              <p className="text-xs font-bold text-slate-500 mb-1.5 flex items-center gap-2">
                Lead Source
                {adv.source && <button onClick={() => setAdvField({ source: "" })} className="text-slate-300 hover:text-red-500"><X className="w-3.5 h-3.5" /></button>}
              </p>
              <div className="flex items-center gap-2 flex-wrap">
                {LEAD_SOURCES.map(([v, label]) => (
                  <button key={v} onClick={() => setAdvField({ source: adv.source === v ? "" : v })}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold ${adv.source === v ? "border-brand-dark text-brand-dark bg-brand-50" : "border-line text-slate-500 hover:bg-slate-50"}`}>{label}</button>
                ))}
              </div>
            </div>

            <div>
              <p className="text-xs font-bold text-slate-500 mb-1.5 flex items-center gap-2">
                Created At
                {(adv.createdFrom || adv.createdTo) && <button onClick={() => setAdvField({ createdFrom: "", createdTo: "" })} className="text-slate-300 hover:text-red-500"><X className="w-3.5 h-3.5" /></button>}
              </p>
              <div className="flex items-center gap-2 flex-wrap">
                <button className={chip} onClick={() => setAdvField({ createdFrom: isoStartOf("day"), createdTo: "" })}>Today</button>
                <button className={chip} onClick={() => setAdvField({ createdFrom: isoStartOf("week"), createdTo: "" })}>This Week</button>
                <button className={chip} onClick={() => setAdvField({ createdFrom: isoStartOf("month"), createdTo: "" })}>This Month</button>
                <input type="date" className={inp} value={dateVal(adv.createdFrom)} onChange={e => setAdvField({ createdFrom: e.target.value })} />
                <input type="date" className={inp} value={dateVal(adv.createdTo)} onChange={e => setAdvField({ createdTo: endOfDay(e.target.value) })} />
              </div>
            </div>

            <div>
              <p className="text-xs font-bold text-slate-500 mb-1.5">Attributes</p>
              <div className="space-y-2">
                {adv.attrs.map((a, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <input className={`${inp} w-44`} placeholder="attribute, e.g. course" value={a.key} onChange={e => setAttr(i, { key: e.target.value })} />
                    <select className={`${inp} w-28`} value={a.op} onChange={e => setAttr(i, { op: e.target.value as AttrFilter["op"] })}>
                      <option value="is">is</option>
                      <option value="is_not">is not</option>
                      <option value="contains">contains</option>
                    </select>
                    <input className={`${inp} flex-1 max-w-xs`} placeholder="value, e.g. Data Analytics" value={a.value} onChange={e => setAttr(i, { value: e.target.value })} />
                    {i < adv.attrs.length - 1 && <span className="text-xs text-slate-400 font-semibold">and</span>}
                    <button onClick={() => setAdv(x => ({ ...x, attrs: x.attrs.filter((_, j) => j !== i) }))} className="p-1 text-slate-300 hover:text-red-500"><X className="w-4 h-4" /></button>
                  </div>
                ))}
                <button onClick={() => setAdv(x => ({ ...x, attrs: [...x.attrs, { key: "", op: "is", value: "" }] }))} className="text-xs font-semibold text-brand-dark flex items-center gap-1 hover:underline">
                  <Plus className="w-3.5 h-3.5" /> Add condition
                </button>
              </div>
            </div>

            <div className="flex items-end gap-3 flex-wrap pt-1 border-t border-slate-100">
              <div className="pt-3">
                <p className="text-[11px] font-bold text-slate-400 uppercase mb-1">Tag</p>
                <input className={inp} placeholder="e.g. leads" value={tagFilter} onChange={e => setTagFilter(e.target.value)} />
              </div>
              <div className="pt-3">
                <p className="text-[11px] font-bold text-slate-400 uppercase mb-1">Status</p>
                <select className={inp} value={statusFilter} onChange={e => setStatusFilter(e.target.value as typeof statusFilter)}>
                  <option value="all">All</option>
                  <option value="active">Active</option>
                  <option value="optedout">Opted out</option>
                </select>
              </div>
              <div className="flex-1" />
              <button onClick={() => setApplied(adv)} className="px-5 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold">Apply</button>
              <button onClick={() => { setAdv(EMPTY_ADV); setApplied(EMPTY_ADV); setTagFilter(""); setStatusFilter("all"); }}
                className="px-3 py-2 text-sm font-semibold text-slate-400 hover:text-red-500">Clear All</button>
            </div>
          </div>
        );
      })()}

      {showAdd && (
        <div className="bg-white rounded-card border border-line p-4 flex items-end gap-2 flex-wrap">
          <div><p className="text-[11px] font-bold text-slate-400 uppercase mb-1">Mobile *</p><input className={inp} placeholder="919876543210" value={addPhone} onChange={e => setAddPhone(e.target.value)} /></div>
          <div><p className="text-[11px] font-bold text-slate-400 uppercase mb-1">Name</p><input className={inp} placeholder="Asha Verma" value={addName} onChange={e => setAddName(e.target.value)} /></div>
          <div><p className="text-[11px] font-bold text-slate-400 uppercase mb-1">Tags</p><input className={inp} placeholder="leads; webinar-june" value={addTags} onChange={e => setAddTags(e.target.value)} /></div>
          <button onClick={addContact} disabled={importing} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-60">
            {importing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Save
          </button>
        </div>
      )}

      {showImport && (
        <div className="bg-white rounded-card border border-line p-4 space-y-3">
          <p className="text-[11px] font-bold text-slate-400 uppercase">Bulk import — Excel or CSV, columns are mapped automatically</p>
          {!csvPreview ? (
            <>
              <label className="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-slate-300 rounded-card py-8 cursor-pointer hover:border-brand-dark/50 hover:bg-slate-50"
                onDragOver={e => e.preventDefault()}
                onDrop={e => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) onCsvFile(f); }}>
                <UploadCloud className="w-8 h-8 text-slate-300" />
                <span className="text-sm font-semibold text-slate-500">Drop an Excel or CSV file here, or click to browse</span>
                <span className="text-[11px] text-slate-400">.xlsx, .csv, .tsv — we auto-detect the phone, name, email and batch columns; every other column becomes a contact attribute</span>
                <input type="file" accept=".csv,.tsv,.txt,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) onCsvFile(f); e.target.value = ""; }} />
              </label>
              <p className="text-[11px] text-slate-400">
                Excel (<b>.xlsx</b>), CSV, semicolon-separated, or tab-separated — the separator is detected automatically.
                Duplicates (by phone) are skipped. Tags inside a cell can be separated by <code className="bg-slate-100 px-1 rounded">;</code>
              </p>
            </>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-sm font-bold text-brand-dark">{csvPreview.fileName} — {csvPreview.rows.length.toLocaleString()} contacts ready{csvPreview.skipped > 0 ? `, ${csvPreview.skipped} rows skipped (no valid phone)` : ""}</p>
                {(() => {
                  const batches = [...new Set(csvPreview.rows.map(r => r.batchName).filter(Boolean))] as string[];
                  const blocked = csvPreview.rows.filter(r => r.blocked).length;
                  return (
                    <div className="space-y-1">
                      {batches.length > 0 && (
                        <p className="text-[12px] text-brand-700">
                          Batch column detected — these will be created and filled automatically:{" "}
                          <b>{batches.join(", ")}</b>
                        </p>
                      )}
                      {blocked > 0 && (
                        <label className="flex items-center gap-2 text-[12px] text-amber-700">
                          <input type="checkbox" checked={skipBlocked} onChange={e => setSkipBlocked(e.target.checked)} />
                          Skip the <b>{blocked}</b> student(s) this file marks blocked
                        </label>
                      )}
                      <div className="flex items-center gap-2 text-[12px] text-slate-600">
                        <span>Country code for numbers without one</span>
                        <input value={defaultCc} onChange={e => setDefaultCc(e.target.value.replace(/\D/g, "").slice(0, 4))}
                          className="w-16 px-2 py-1 rounded-lg border border-line text-[12px]" />
                        <span className="text-slate-400">a bare 10-digit number can&apos;t be messaged without it</span>
                      </div>
                    </div>
                  );
                })()}
                <button onClick={() => setCsvPreview(null)} className="p-1.5 text-slate-400 hover:text-red-500"><X className="w-4 h-4" /></button>
              </div>
              <div className="flex gap-1.5 flex-wrap">
                {csvPreview.mapping.map(m => <span key={m} className="px-2 py-0.5 rounded-full bg-brand-green/10 text-brand-dark text-[11px] font-semibold">{m}</span>)}
              </div>
              <div className="border border-slate-100 rounded-lg overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-slate-400 text-left"><tr><th className="px-3 py-1.5">Phone (as stored)</th><th className="px-3 py-1.5">Name</th><th className="px-3 py-1.5">Batch</th><th className="px-3 py-1.5">Attributes</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {csvPreview.rows.slice(0, 4).map((r, i) => (
                      <tr key={i}>
                        <td className="px-3 py-1.5 font-mono">{r.phone}</td>
                        <td className="px-3 py-1.5">{r.name || "—"}</td>
                        <td className="px-3 py-1.5">{r.batchName || r.tags?.join(", ") || "—"}</td>
                        <td className="px-3 py-1.5 text-slate-400">{r.attributes ? Object.entries(r.attributes).map(([k, v]) => `${k}: ${v}`).join(" · ") : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {/* Uploading a file does not create consent, and Meta gives no way
                  to look it up — so record where the opt-in came from here, or
                  these contacts cannot receive a marketing template. */}
              <div className="border border-amber-200 bg-amber-50/60 rounded-card p-4 space-y-2.5">
                <p className="text-xs font-bold text-amber-800 uppercase">Opt-in for this list</p>
                <p className="text-[11px] text-amber-800/90 leading-relaxed">
                  Meta requires opt-in before a marketing template, and expects you to hold the record — there is no API to check it.
                  Fill this in and every contact in the file is recorded as opted in, with the evidence.
                  Leave it blank and the import still works, but these contacts are <b>skipped on marketing broadcasts</b>.
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <select className={inp} value={impSource} onChange={e => setImpSource(e.target.value)}>
                    <option value="">Where did they opt in?</option>
                    <option value="website_form">Website / enquiry form</option>
                    <option value="landing_page">Landing page</option>
                    <option value="offline_signup">Offline — walk-in / event</option>
                    <option value="crm">CRM record</option>
                    <option value="ad_click">Clicked a WhatsApp ad</option>
                    <option value="csv_import">Other (describe below)</option>
                  </select>
                  <input className={inp} type="date" value={impDate} onChange={e => setImpDate(e.target.value)} title="When consent was given (not today, if the list is older)" />
                  <input className={inp} placeholder="How? e.g. ticked 'WhatsApp updates' on the enquiry form" value={impMethod} onChange={e => setImpMethod(e.target.value)} />
                  <input className={inp} placeholder="Proof: form id, page URL, signed-form ref" value={impEvidence} onChange={e => setImpEvidence(e.target.value)} />
                </div>
                <select className={`${inp} w-full`} value={impBatchId} onChange={e => setImpBatchId(e.target.value)}>
                  <option value="">Also add this import to a batch (optional)…</option>
                  {batches.filter(b => b.kind === "static").map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
                {impSource && !impMethod.trim() && (
                  <p className="text-[11px] text-red-600 font-semibold">Describe how consent was given — a source with no method is not a record.</p>
                )}
              </div>
              <button onClick={() => importWithBatches(csvPreview.rows)}
                disabled={importing || (!!impSource && !impMethod.trim())}
                className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-60">
                {importing ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />} Import {csvPreview.rows.length.toLocaleString()} contacts
              </button>
            </div>
          )}
        </div>
      )}
        </div>
      )}

      {msg && <p className="text-xs text-slate-500">{msg}</p>}

      <div className="bg-white rounded-card border border-line overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-500 text-left">
            <tr>
              <th className="pl-4 pr-2 py-2.5 w-8"><input type="checkbox" checked={allChecked} onChange={toggleAll} className="accent-brand-dark" /></th>
              <th className="px-3 py-2.5 font-semibold">Name</th>
              <th className="px-3 py-2.5 font-semibold">Mobile Number</th>
              <th className="px-3 py-2.5 font-semibold">Tags</th>
              <th className="px-3 py-2.5 font-semibold">Source</th>
              <th className="px-3 py-2.5 font-semibold" title="Which number/account this lead first came in on">Via</th>
              <th className="px-3 py-2.5 font-semibold">Status</th>
              <th className="px-3 py-2.5 font-semibold">Added</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visible.map(c => (
              <tr key={c.id} className={`hover:bg-slate-50 ${selected.has(c.id) ? "bg-brand-green/5" : ""}`}>
                <td className="pl-4 pr-2 py-2.5"><input type="checkbox" checked={selected.has(c.id)} onChange={() => toggleOne(c.id)} className="accent-brand-dark" /></td>
                <td className="px-3 py-2.5 font-semibold text-brand-dark cursor-pointer hover:underline" onClick={() => setProfilePhone(c.phone)}>{c.name || "—"}</td>
                <td className="px-3 py-2.5 font-mono text-xs cursor-pointer" onClick={() => setProfilePhone(c.phone)}>{c.phone}</td>
                <td className="px-3 py-2.5">
                  <div className="flex gap-1 flex-wrap">
                    {c.tags.slice(0, 3).map(t => <span key={t} className="px-2 py-0.5 rounded-full bg-brand-100 text-brand-700 text-[11px] font-semibold">{t}</span>)}
                    {c.tags.length > 3 && <span className="text-[11px] text-slate-400">+{c.tags.length - 3}</span>}
                  </div>
                </td>
                <td className="px-3 py-2.5 text-xs text-slate-500 uppercase">{c.source ?? "—"}</td>
                <td className="px-3 py-2.5 text-xs text-slate-500">{contactChannelName(c.channelId) ?? "—"}</td>
                <td className="px-3 py-2.5">
                  <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${c.status === "active" ? "bg-brand-green/15 text-brand-dark" : "bg-red-100 text-red-600"}`}>{c.status === "active" ? "Active" : "Opted out"}</span>
                </td>
                <td className="px-3 py-2.5 text-xs text-slate-400">{new Date(c.createdAt).toLocaleDateString()}</td>
              </tr>
            ))}
            {visible.length === 0 && <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-400 text-sm">{contacts.length === 0 ? "No contacts yet — Add Contact or Import a list." : "Nothing matches this filter."}</td></tr>}
          </tbody>
        </table>
        {profilePhone && <ContactProfile phone={profilePhone} onClose={() => setProfilePhone(null)} onChanged={load} goTo={goTo} />}
        <div className="flex items-center justify-between px-4 py-2.5 border-t border-slate-100 text-xs text-slate-500">
          <span>{total === 0 ? "0" : `${offset + 1}–${Math.min(offset + perPage, total)}`} of {total.toLocaleString()}</span>
          <div className="flex items-center gap-3">
            <select className="border border-slate-300 rounded-lg px-2 py-1 text-xs" value={perPage} onChange={e => setPerPage(Number(e.target.value))}>
              {[25, 50, 100].map(n => <option key={n} value={n}>{n} per page</option>)}
            </select>
            <button onClick={() => setOffset(o => Math.max(0, o - perPage))} disabled={page <= 1} className="p-1.5 rounded-lg hover:bg-slate-100 disabled:opacity-30"><ChevronLeft className="w-4 h-4" /></button>
            <span className="font-semibold">{page}/{lastPage}</span>
            <button onClick={() => setOffset(o => o + perPage)} disabled={page >= lastPage} className="p-1.5 rounded-lg hover:bg-slate-100 disabled:opacity-30"><ChevronRight className="w-4 h-4" /></button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Campaign history + detail dashboard (funnel, clicks, replies) ─────────────
type Funnel = { total: number; sent: number; delivered: number; read: number; failed: number; skipped: number };
type DayPoint = { date: string; sent: number; delivered: number; read: number; clicked: number };
type CampaignStats = {
  funnel: Funnel; clicked: number; replied: number; perDay: DayPoint[];
  failureReasons?: { reason: string; count: number }[];
  info: { name: string; templateName: string; sentOn: string; status: string; totalRecipients: number; ctaUrl: string | null; clickTracking: boolean };
};

// A batch row plus its live delivery rollup (view 0069). The rollup fields are
// optional: pre-migration the API omits them and the row falls back to the
// campaign's own stored counts.
type BatchRow = {
  id: string; templateName: string; status: string; totalRecipients: number;
  sentCount: number; failedCount: number; createdAt: string;
  attempted?: number; accepted?: number; delivered?: number; read?: number; failed?: number; skipped?: number;
};

// Rate helper — always over what we actually ATTEMPTED, never over the audience
// size, so opt-out skips can't quietly depress every number.
const rate = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 100) : 0);

// Colour by how bad a failure rate is. WhatsApp broadcast failures are normally
// low single digits; 10%+ usually means a list-quality or template problem.
function failTone(pct: number): string {
  if (pct >= 10) return "text-red-600 bg-red-50 border-red-200";
  if (pct >= 3) return "text-amber-700 bg-amber-50 border-amber-200";
  return "text-slate-500 bg-slate-50 border-line";
}

function Donut({ pct, label }: { pct: number; label: string }) {
  const r = 42, c = 2 * Math.PI * r;
  return (
    <div className="relative w-32 h-32">
      <svg viewBox="0 0 110 110" className="w-32 h-32 -rotate-90">
        <circle cx="55" cy="55" r={r} fill="none" stroke="#e2e8f0" strokeWidth="14" />
        <circle cx="55" cy="55" r={r} fill="none" stroke="#15803D" strokeWidth="14" strokeLinecap="round"
          strokeDasharray={`${(Math.min(100, Math.max(0, pct)) / 100) * c} ${c}`} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-lg font-extrabold text-brand-dark">{Math.round(pct)}%</span>
        <span className="text-[10px] text-slate-400 font-semibold">{label}</span>
      </div>
    </div>
  );
}

// Per-day area chart (pure SVG — clicked area + read line, AiSensy-style).
function PerDayChart({ days }: { days: DayPoint[] }) {
  if (days.length === 0) return <p className="text-sm text-slate-400 py-10 text-center">No daily activity logged yet.</p>;
  const W = 600, H = 190, PX = 36, PB = 26, PT = 12;
  const maxY = Math.max(1, ...days.map(d => Math.max(d.clicked, d.read, d.delivered)));
  const x = (i: number) => PX + (days.length === 1 ? (W - PX - 8) / 2 : (i * (W - PX - 8)) / (days.length - 1));
  const y = (v: number) => PT + (H - PB - PT) * (1 - v / maxY);
  const path = (key: keyof DayPoint) => days.map((d, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(d[key] as number).toFixed(1)}`).join(" ");
  const area = `${path("clicked")} L${x(days.length - 1).toFixed(1)},${H - PB} L${x(0).toFixed(1)},${H - PB} Z`;
  const gridY = [0.25, 0.5, 0.75, 1];
  const labelEvery = Math.max(1, Math.ceil(days.length / 8));
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full">
        {gridY.map(g => (
          <g key={g}>
            <line x1={PX} x2={W - 8} y1={y(maxY * g)} y2={y(maxY * g)} stroke="#e2e8f0" strokeDasharray="3 3" />
            <text x={PX - 5} y={y(maxY * g) + 3} textAnchor="end" fontSize="9" fill="#94a3b8">{Math.round(maxY * g)}</text>
          </g>
        ))}
        <path d={area} fill="#15803D" opacity="0.25" />
        <path d={path("clicked")} fill="none" stroke="#15803D" strokeWidth="2" />
        <path d={path("read")} fill="none" stroke="#22C55E" strokeWidth="1.5" strokeDasharray="4 3" />
        {days.map((d, i) => i % labelEvery === 0 ? (
          <text key={d.date} x={x(i)} y={H - 8} textAnchor="middle" fontSize="9" fill="#94a3b8">
            {new Date(d.date).toLocaleDateString(undefined, { day: "numeric", month: "short" })}
          </text>
        ) : null)}
      </svg>
      <div className="flex justify-center gap-5 text-[11px] text-slate-500 mt-1">
        <span className="flex items-center gap-1.5"><span className="w-3 h-1.5 rounded-full bg-brand-700 inline-block" /> clicked</span>
        <span className="flex items-center gap-1.5"><span className="w-3 h-1.5 rounded-full bg-brand-500 inline-block" /> read</span>
      </div>
    </div>
  );
}

function CampaignsTab({ goTo }: { goTo: (t: Tab) => void }) {
  const [campaigns, setCampaigns] = useState<BatchRow[]>([]);
  const [hasDeliveryStats, setHasDeliveryStats] = useState(true);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [stats, setStats] = useState<CampaignStats | null>(null);
  const [retargeting, setRetargeting] = useState(false);
  useEffect(() => {
    fetch("/api/admin/campaigns").then(r => r.json())
      .then(d => { setCampaigns(d.campaigns ?? []); setHasDeliveryStats(d.hasDeliveryStats !== false); })
      .catch(() => {});
  }, []);

  const loadStats = useCallback((id: string) => {
    fetch(`/api/admin/campaigns/${id}/funnel`).then(r => r.json()).then(d => { if (d.funnel) setStats(d as CampaignStats); }).catch(() => {});
  }, []);
  // Keep the open campaign's insight live — delivery/read receipts arrive over
  // minutes, so poll while the detail is open instead of a one-shot fetch.
  useEffect(() => {
    if (!detailId) return;
    loadStats(detailId);
    const t = setInterval(() => { if (!document.hidden) loadStats(detailId); }, 8000);
    return () => clearInterval(t);
  }, [detailId, loadStats]);

  function openDetail(id: string) {
    setDetailId(id); setStats(null);
  }

  // Pull the segment's recipients and jump to Broadcast prefilled (AiSensy-style retargeting).
  async function retarget(campaignId: string, segment: string, label: string) {
    setRetargeting(true);
    try {
      const d = await fetch(`/api/admin/campaigns/${campaignId}/funnel?segment=${segment}`).then(r => r.json());
      const recipients: { phone: string; fullName: string }[] = d.recipients ?? [];
      if (!recipients.length) { alert(`No recipients in "${label}".`); return; }
      sessionStorage.setItem("wa_retarget", JSON.stringify({ note: `Retarget: ${label} (${recipients.length} recipients)`, recipients }));
      goTo("broadcast");
    } finally { setRetargeting(false); }
  }

  // ── Detail view ──
  if (detailId) {
    const f = stats?.funnel;
    const total = f?.total ?? 0;
    const cumSent = f ? f.sent + f.delivered + f.read : 0;       // status column is exclusive → cumulative for display
    const cumDelivered = f ? f.delivered + f.read : 0;
    const pct = (n: number) => (total ? Math.round((n / total) * 100) : 0);
    const tiles: { label: string; n: number; pct: number; icon: React.ReactNode; hot?: boolean }[] = f ? [
      { label: "Overview", n: total, pct: 100, icon: <BarChart3 className="w-3.5 h-3.5" /> },
      { label: "Sent", n: cumSent, pct: pct(cumSent), icon: <Check className="w-3.5 h-3.5" /> },
      { label: "Delivered", n: cumDelivered, pct: pct(cumDelivered), icon: <CircleCheck className="w-3.5 h-3.5" /> },
      { label: "Read", n: f.read, pct: pct(f.read), icon: <MessageSquare className="w-3.5 h-3.5" /> },
      { label: "Clicked", n: stats!.clicked, pct: pct(stats!.clicked), icon: <MousePointerClick className="w-3.5 h-3.5" />, hot: true },
      { label: "Replied", n: stats!.replied, pct: pct(stats!.replied), icon: <Reply className="w-3.5 h-3.5" /> },
      { label: "Failed", n: f.failed, pct: pct(f.failed), icon: <AlertTriangle className="w-3.5 h-3.5" /> },
    ] : [];
    const SEGMENTS: { label: string; segment: string; n: number }[] = f ? [
      { label: "Read, not replied", segment: "read", n: f.read },
      { label: "Delivered, not read", segment: "delivered_not_read", n: f.delivered },
      { label: "Sent, no receipt", segment: "sent_not_delivered", n: f.sent },
      { label: "Failed", segment: "failed", n: f.failed },
    ] : [];
    return (
      <div className="max-w-4xl space-y-5">
        <div className="flex items-center gap-3">
          <button onClick={() => setDetailId(null)} className="p-2 rounded-lg hover:bg-slate-100"><ArrowLeft className="w-5 h-5 text-slate-500" /></button>
          <h2 className="text-xl font-extrabold text-brand-dark uppercase tracking-wide">{stats?.info.name ?? "Campaign"}</h2>
        </div>

        {!stats ? <div className="py-16 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-slate-300" /></div> : (
          <>
            <div className="bg-white rounded-card border border-line px-2 py-3 flex flex-wrap">
              {tiles.map(t => (
                <div key={t.label} className={`px-4 py-1.5 text-center border-b-2 ${t.hot ? "border-brand-700 bg-brand-50 rounded-t-lg" : "border-transparent"}`}>
                  <p className="text-sm font-extrabold text-brand-dark">{t.pct}% <span className="font-normal text-slate-400 text-xs">({t.n.toLocaleString()})</span></p>
                  <p className={`text-[11px] font-semibold flex items-center justify-center gap-1 ${t.hot ? "text-brand-700" : "text-slate-400"}`}>{t.icon}{t.label}</p>
                </div>
              ))}
            </div>

            <div className="grid md:grid-cols-[1fr_200px] gap-5">
              <div className="bg-white rounded-card border border-line p-5 grid grid-cols-2 gap-x-6 gap-y-4">
                <div><p className="text-[10px] font-bold text-slate-400 uppercase">Campaign name</p><p className="text-sm font-semibold text-brand-dark font-mono">{stats.info.templateName}</p></div>
                <div><p className="text-[10px] font-bold text-slate-400 uppercase">Sent on</p><p className="text-sm font-semibold text-brand-dark">{new Date(stats.info.sentOn).toLocaleString()}</p></div>
                <div><p className="text-[10px] font-bold text-slate-400 uppercase">CTA (URL)</p><p className="text-sm font-semibold text-brand-dark truncate">{stats.info.ctaUrl ?? "—"}</p></div>
                <div><p className="text-[10px] font-bold text-slate-400 uppercase">Recipients</p><p className="text-sm font-semibold text-brand-dark">{stats.info.totalRecipients.toLocaleString()} · {stats.info.status}</p></div>
                {!stats.info.clickTracking && <p className="col-span-2 text-[11px] text-slate-400">Click data appears for templates submitted with click tracking enabled.</p>}
              </div>
              <div className="bg-white rounded-card border border-line p-4 flex items-center justify-center">
                <Donut pct={total ? (stats.clicked / total) * 100 : 0} label="clicked" />
              </div>
            </div>

            <div className="bg-white rounded-card border border-line p-5">
              <p className="text-sm font-extrabold text-brand-dark mb-3">Audience (per day)</p>
              <PerDayChart days={stats.perDay} />
            </div>

            {/* Why sends failed. A failure count on its own isn't actionable —
                "number not on WhatsApp" is a list problem, a template or
                re-engagement error is a configuration one. */}
            {f && f.failed > 0 && (
              <div className="bg-white rounded-card border border-line p-5 space-y-2">
                <p className="text-sm font-extrabold text-brand-dark flex items-center gap-1.5"><AlertTriangle className="w-4 h-4 text-red-500" /> Why {f.failed.toLocaleString()} failed</p>
                {stats.failureReasons?.length ? (
                  <div className="space-y-1.5 pt-1">
                    {stats.failureReasons.map(r => (
                      <div key={r.reason} className="flex items-start gap-3">
                        <span className="w-12 shrink-0 text-right text-xs font-bold text-red-600">{rate(r.count, f.failed)}%</span>
                        <div className="flex-1 min-w-0">
                          <div className="h-1.5 rounded-full bg-red-100 overflow-hidden"><div className="h-full bg-red-500" style={{ width: `${rate(r.count, f.failed)}%` }} /></div>
                          <p className="text-[11px] text-slate-600 mt-1 break-words">{r.reason} <span className="text-slate-400">· {r.count.toLocaleString()}</span></p>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-400">
                    No reasons recorded for this batch. Reasons are captured going forward — older sends, and any that failed after Meta accepted them, were logged before failure reasons were kept.
                  </p>
                )}
              </div>
            )}

            <div className="bg-white rounded-card border border-line p-5 space-y-2">
              <p className="text-sm font-extrabold text-brand-dark">Smart retargeting</p>
              {SEGMENTS.map(s => (
                <div key={s.segment} className="flex items-center gap-3 text-xs">
                  <span className="w-40 shrink-0 text-slate-500 font-medium">{s.label}</span>
                  <span className="w-12 font-bold text-slate-600">{s.n}</span>
                  {s.n > 0 && (
                    <button disabled={retargeting} onClick={() => retarget(detailId, s.segment, s.label.toLowerCase())}
                      className="px-2 py-0.5 rounded-full border border-brand-dark text-brand-dark font-bold hover:bg-brand-600 hover:text-white">
                      Retarget →
                    </button>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    );
  }

  // ── List view ──
  return (
    <div className="max-w-3xl space-y-4">
      <div>
        <h2 className="text-xl font-extrabold text-brand-dark">Campaign history</h2>
        <p className="text-sm text-slate-500">Every batch with its delivery, read and failure rates. Click one for the full dashboard — funnel, clicks, replies, failure reasons and retargeting.</p>
      </div>

      {!hasDeliveryStats && campaigns.length > 0 && (
        <p className="text-[11px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-control px-3 py-2">
          Showing stored send counts only — apply migration <span className="font-mono">0069_campaign_delivery_views.sql</span> for live delivery / read / failure rates.
        </p>
      )}

      {/* Rates are over ATTEMPTED (audience minus opt-out skips). Delivered and
          read are receipt-based, so they lag a fresh send by minutes. */}
      <div className="bg-white rounded-card border border-line overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-[10px] font-bold text-slate-400 uppercase border-b border-line">
              <th className="px-4 py-2.5">Batch</th>
              <th className="px-3 py-2.5 text-right">Sent</th>
              <th className="px-3 py-2.5 text-right">Delivered</th>
              <th className="px-3 py-2.5 text-right">Read</th>
              <th className="px-3 py-2.5 text-right">Failed</th>
              <th className="px-2 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {campaigns.map(c => {
              const live = c.attempted !== undefined;
              const base = live ? (c.attempted ?? 0) : c.totalRecipients;
              const accepted = live ? (c.accepted ?? 0) : c.sentCount;
              const failed = live ? (c.failed ?? 0) : c.failedCount;
              const failPct = rate(failed, base);
              return (
                <tr key={c.id} onClick={() => openDetail(c.id)} className="border-b border-line last:border-0 hover:bg-canvas cursor-pointer">
                  <td className="px-4 py-3">
                    <p className="font-mono text-[13px] font-semibold text-brand-dark">{c.templateName}</p>
                    <p className="text-[11px] text-slate-400">{new Date(c.createdAt).toLocaleString()} · {c.status} · {base.toLocaleString()} recipients{c.skipped ? ` · ${c.skipped} skipped` : ""}</p>
                  </td>
                  <td className="px-3 py-3 text-right font-semibold text-slate-600">{rate(accepted, base)}%<span className="block text-[10px] font-normal text-slate-400">{accepted.toLocaleString()}</span></td>
                  <td className="px-3 py-3 text-right font-semibold text-slate-600">{live ? <>{rate(c.delivered ?? 0, base)}%<span className="block text-[10px] font-normal text-slate-400">{(c.delivered ?? 0).toLocaleString()}</span></> : <span className="text-slate-300">—</span>}</td>
                  <td className="px-3 py-3 text-right font-semibold text-slate-600">{live ? <>{rate(c.read ?? 0, base)}%<span className="block text-[10px] font-normal text-slate-400">{(c.read ?? 0).toLocaleString()}</span></> : <span className="text-slate-300">—</span>}</td>
                  <td className="px-3 py-3 text-right">
                    <span className={`inline-block px-1.5 py-0.5 rounded border font-bold ${failTone(failPct)}`}>{failPct}%</span>
                    <span className="block text-[10px] text-slate-400 mt-0.5">{failed.toLocaleString()}</span>
                  </td>
                  <td className="px-2 py-3"><ChevronRight className="w-4 h-4 text-slate-300" /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {campaigns.length === 0 && <p className="text-center text-slate-400 text-sm py-8">No campaigns yet.</p>}
      </div>
    </div>
  );
}

// ── Automations ────────────────────────────────────────────────────────────────
// ── API broadcasting: portal-defined rules for externally-fired events ────────
type UiCond = { source: "payload" | "contact_attr" | "contact_tag" | "contact_field"; key: string; op: "equals" | "not_equals" | "contains" | "exists" | "gt" | "lt"; value: string };
type UiRule = {
  id?: string; campaignId?: string | null; name: string; active: boolean; eventKey: string;
  conditions: UiCond[]; templateName: string; languageCode: string; variables: string[];
  headerImageUrl: string | null; delayValue: number; delayUnit: string;
  windowStartHour: number | null; windowEndHour: number | null; frequencyCapHours: number;
  channelId: string | null;
};
const NEW_RULE: UiRule = {
  name: "", active: true, eventKey: "", conditions: [], templateName: "", languageCode: "en_US",
  variables: [], headerImageUrl: null, delayValue: 0, delayUnit: "minutes",
  windowStartHour: null, windowEndHour: null, frequencyCapHours: 0, channelId: null,
};
const COND_SOURCES: { v: UiCond["source"]; label: string }[] = [
  { v: "payload", label: "Event data" },
  { v: "contact_attr", label: "Contact attribute" },
  { v: "contact_tag", label: "Contact tag" },
  { v: "contact_field", label: "Contact field" },
];
const COND_OPS: { v: UiCond["op"]; label: string }[] = [
  { v: "equals", label: "is" }, { v: "not_equals", label: "is not" }, { v: "contains", label: "contains" },
  { v: "exists", label: "exists" }, { v: "gt", label: ">" }, { v: "lt", label: "<" },
];

function ApiBroadcasting() {
  const ask = useConfirm();
  const [rules, setRules] = useState<UiRule[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [templates, setTemplates] = useState<{ name: string; status: string; language: string }[]>([]);
  const [editing, setEditing] = useState<UiRule | null>(null);
  const [varsText, setVarsText] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // Dry-run tester
  const [tEvent, setTEvent] = useState("");
  const [tPhone, setTPhone] = useState("");
  const [tData, setTData] = useState("{\n  \"course\": \"Data Science\"\n}");
  const [tBusy, setTBusy] = useState(false);
  const [tResults, setTResults] = useState<{ rule: string; outcome: string; detail?: string; sendAfter?: string; variables?: string[] }[] | null>(null);
  const [tErr, setTErr] = useState<string | null>(null);

  const origin = typeof window !== "undefined" ? window.location.origin : "";

  const load = useCallback(() => {
    fetch("/api/admin/api-rules").then(r => r.json()).then(d => { setRules(d.rules ?? []); setNotice(d.notice ?? null); }).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { fetch("/api/admin/templates").then(r => r.json()).then(d => setTemplates(d.templates ?? [])).catch(() => {}); }, []);

  function openEdit(r?: UiRule) {
    const rule = r ?? NEW_RULE;
    setEditing({ ...rule, conditions: rule.conditions.map(c => ({ ...c })) });
    setVarsText((r?.variables ?? []).join("\n"));
    setMsg(null);
  }
  const setEd = (patch: Partial<UiRule>) => setEditing(e => (e ? { ...e, ...patch } : e));
  const setCond = (i: number, patch: Partial<UiCond>) => setEditing(e => (e ? { ...e, conditions: e.conditions.map((c, j) => (j === i ? { ...c, ...patch } : c)) } : e));

  async function save() {
    if (!editing) return;
    if (!editing.name.trim() || !editing.eventKey.trim() || !editing.templateName.trim()) { setMsg("Name, event key and template are required."); return; }
    setSaving(true);
    try {
      const res = await fetch("/api/admin/api-rules", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...editing, eventKey: editing.eventKey.trim(), variables: varsText.split(/\r?\n/).map(v => v.trim()).filter(Boolean) }),
      });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || "Save failed");
      else { setEditing(null); load(); }
    } finally { setSaving(false); }
  }
  async function toggleRule(r: UiRule) {
    await fetch("/api/admin/api-rules", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: r.id, active: !r.active }) });
    load();
  }
  async function removeRule(id: string) {
    if (!(await ask({
      title: "Delete this rule?", tone: "danger", confirmLabel: "Delete rule",
      message: "Sends already queued by it are cancelled and will not go out.",
    }))) return;
    await fetch("/api/admin/api-rules", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
    closeIfDeleted(setEditing, id);
    load();
  }

  async function dryRun() {
    setTErr(null); setTResults(null);
    if (!tEvent.trim() || !tPhone.trim()) { setTErr("Event name and phone are required."); return; }
    let data: Record<string, unknown> = {};
    if (tData.trim()) { try { data = JSON.parse(tData); } catch { setTErr("Test data is not valid JSON."); return; } }
    setTBusy(true);
    try {
      const res = await fetch("/api/admin/api-rules/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event: tEvent.trim(), phone: tPhone.trim(), data }) });
      const d = await res.json();
      if (!res.ok) setTErr(d.error || "Test failed"); else setTResults(d.results ?? []);
    } finally { setTBusy(false); }
  }

  const curl = `curl -X POST ${origin}/api/events \\
  -H "Authorization: Bearer $BROADCAST_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"event":"demo_booked","phone":"919876543210","name":"Asha","data":{"course":"Data Science","slot":"7 PM"}}'`;

  const hourOpts = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

  const editorRef = useRevealOnOpen<HTMLElement>(!!editing);
  return (
    <div className="max-w-4xl space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-extrabold text-brand-dark">API broadcasting</h2>
          <p className="text-sm text-slate-500">Your systems fire one event — the rules you define here decide what gets sent, to whom, and when.</p>
        </div>
        <button onClick={() => openEdit()} className="shrink-0 px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold flex items-center gap-2"><Plus className="w-4 h-4" /> New rule</button>
      </div>

      {notice && <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 text-sm text-amber-800">{notice} — apply migration <code className="font-mono">0012_api_rules.sql</code> in Supabase.</div>}

      <section className="bg-slate-900 rounded-card p-5 space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-xs font-bold text-slate-400 uppercase">Endpoint — fire from your backend, CRM, or website</p>
          <button onClick={() => { navigator.clipboard.writeText(curl).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}
            className="px-2.5 py-1 rounded-lg bg-white/10 text-white text-[11px] font-bold flex items-center gap-1.5 hover:bg-white/20">
            {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}{copied ? "Copied" : "Copy cURL"}
          </button>
        </div>
        <pre className="text-[11px] leading-relaxed text-brand-500 font-mono overflow-x-auto whitespace-pre">{curl}</pre>
        <p className="text-[11px] text-slate-400">
          Auth: <code className="text-slate-300">Bearer BROADCAST_API_KEY</code> (env). Everything inside <code className="text-slate-300">data</code> is available to rule conditions and template variables as <code className="text-slate-300">{"{{payload.field}}"}</code>.
        </p>
      </section>

      {editing && (
        <section ref={editorRef} className="bg-white rounded-card border-2 border-brand-dark/30 p-5 space-y-4">
          <p className="text-xs font-bold text-slate-400 uppercase">{editing.id ? "Edit rule" : "New rule"}</p>
          <div className="grid grid-cols-2 gap-2">
            <input className={inp} placeholder="Rule name, e.g. Demo booked → confirmation" value={editing.name} onChange={e => setEd({ name: e.target.value })} />
            <input className={inp} placeholder="event key, e.g. demo_booked" value={editing.eventKey} onChange={e => setEd({ eventKey: e.target.value.toLowerCase().replace(/[^a-z0-9_.-]/g, "_") })} />
          </div>

          <div className="space-y-2">
            <p className="text-[11px] font-bold text-slate-400 uppercase">Conditions <span className="font-normal normal-case">— all must pass (leave empty to always fire)</span></p>
            {editing.conditions.map((c, i) => (
              <div key={i} className="flex items-center gap-2">
                <select className={`${inp} w-40`} value={c.source} onChange={e => setCond(i, { source: e.target.value as UiCond["source"] })}>
                  {COND_SOURCES.map(s => <option key={s.v} value={s.v}>{s.label}</option>)}
                </select>
                <input className={`${inp} w-40`} placeholder={c.source === "payload" ? "field, e.g. course" : c.source === "contact_tag" ? "tag name" : c.source === "contact_field" ? "name | email | source" : "attribute key"} value={c.key} onChange={e => setCond(i, { key: e.target.value })} />
                <select className={`${inp} w-28`} value={c.op} onChange={e => setCond(i, { op: e.target.value as UiCond["op"] })}>
                  {COND_OPS.map(o => <option key={o.v} value={o.v}>{o.label}</option>)}
                </select>
                {c.op !== "exists" && <input className={`${inp} flex-1`} placeholder="value" value={c.value} onChange={e => setCond(i, { value: e.target.value })} />}
                <button onClick={() => setEditing(e => (e ? { ...e, conditions: e.conditions.filter((_, j) => j !== i) } : e))} className="p-1 text-slate-300 hover:text-red-500"><X className="w-4 h-4" /></button>
              </div>
            ))}
            <button onClick={() => setEditing(e => (e ? { ...e, conditions: [...e.conditions, { source: "payload", key: "", op: "equals", value: "" }] } : e))}
              className="text-xs font-semibold text-brand-dark flex items-center gap-1 hover:underline"><Plus className="w-3.5 h-3.5" /> Add condition</button>
          </div>

          <div className="grid grid-cols-[1fr_7rem] gap-2">
            <div>
              <p className="text-[11px] font-bold text-slate-400 uppercase mb-1">Template</p>
              <input className={`${inp} w-full`} list="rule-tpls" placeholder="approved template name" value={editing.templateName} onChange={e => setEd({ templateName: e.target.value })} />
              <datalist id="rule-tpls">{templates.filter(t => t.status === "APPROVED").map(t => <option key={`${t.name}-${t.language}`} value={t.name} />)}</datalist>
            </div>
            <div>
              <p className="text-[11px] font-bold text-slate-400 uppercase mb-1">Language</p>
              <input className={`${inp} w-full`} value={editing.languageCode} onChange={e => setEd({ languageCode: e.target.value })} />
            </div>
          </div>

          <div>
            <p className="text-[11px] font-bold text-slate-400 uppercase mb-1">Template variables <span className="font-normal normal-case">— one per line, in {"{{1}}, {{2}}"} order</span></p>
            <textarea className={`${inp} w-full font-mono`} rows={3} placeholder={"{{contact.name}}\n{{payload.course}}\n{{payload.slot}}"} value={varsText} onChange={e => setVarsText(e.target.value)} />
            <p className="text-[11px] text-slate-400 mt-1">Tokens: <code className="bg-slate-100 px-1 rounded">{"{{payload.x}}"}</code> <code className="bg-slate-100 px-1 rounded">{"{{contact.name}}"}</code> <code className="bg-slate-100 px-1 rounded">{"{{contact.attr.key}}"}</code> — or plain literal text.</p>
          </div>

          <div className="flex items-end gap-4 flex-wrap">
            <div>
              <p className="text-[11px] font-bold text-slate-400 uppercase mb-1">Delay</p>
              <div className="flex gap-1.5">
                <input type="number" min={0} className={`${inp} w-20`} value={editing.delayValue} onChange={e => setEd({ delayValue: parseInt(e.target.value || "0", 10) })} />
                <select className={inp} value={editing.delayUnit} onChange={e => setEd({ delayUnit: e.target.value })}>
                  <option value="minutes">min</option><option value="hours">hours</option><option value="days">days</option>
                </select>
              </div>
            </div>
            <div>
              <p className="text-[11px] font-bold text-slate-400 uppercase mb-1">Send window (IST)</p>
              <div className="flex gap-1.5 items-center">
                <select className={inp} value={editing.windowStartHour ?? ""} onChange={e => setEd({ windowStartHour: e.target.value === "" ? null : parseInt(e.target.value, 10) })}>
                  <option value="">anytime</option>
                  {hourOpts(0, 23).map(h => <option key={h} value={h}>{h}:00</option>)}
                </select>
                <span className="text-xs text-slate-400">to</span>
                <select className={inp} value={editing.windowEndHour ?? ""} onChange={e => setEd({ windowEndHour: e.target.value === "" ? null : parseInt(e.target.value, 10) })}>
                  <option value="">—</option>
                  {hourOpts(1, 24).map(h => <option key={h} value={h}>{h}:00</option>)}
                </select>
              </div>
            </div>
            <div>
              <p className="text-[11px] font-bold text-slate-400 uppercase mb-1">Frequency cap</p>
              <div className="flex gap-1.5 items-center">
                <input type="number" min={0} className={`${inp} w-20`} value={editing.frequencyCapHours} onChange={e => setEd({ frequencyCapHours: parseInt(e.target.value || "0", 10) })} />
                <span className="text-xs text-slate-400">hours (0 = off)</span>
              </div>
            </div>
            <div>
              <p className="text-[11px] font-bold text-slate-400 uppercase mb-1">Send from</p>
              <ChannelSelect value={editing.channelId} onChange={v => setEd({ channelId: v })} allLabel="Default number" />
            </div>
            <div className="flex-1" />
            <div className="flex gap-2">
              <button onClick={save} disabled={saving} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-60">
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Save rule
              </button>
              <button onClick={() => setEditing(null)} className="px-3 py-2 text-sm font-semibold text-slate-400 hover:text-slate-600">Cancel</button>
            </div>
          </div>
          {msg && <p className="text-xs text-red-500">{msg}</p>}
        </section>
      )}

      <div className="space-y-2">
        {rules.map(r => (
          <div key={r.id} className={`bg-white rounded-card border p-4 flex items-center gap-4 ${r.active ? "border-line" : "border-slate-100 opacity-60"}`}>
            <button onClick={() => toggleRule(r)} title={r.active ? "Deactivate" : "Activate"}
              className={`w-9 h-5 rounded-full relative transition-colors shrink-0 ${r.active ? "bg-brand-green" : "bg-slate-200"}`}>
              <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all ${r.active ? "left-4.5 right-0.5" : "left-0.5"}`} style={{ left: r.active ? "1.125rem" : "0.125rem" }} />
            </button>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-brand-dark truncate">{r.name}</p>
              <p className="text-[11px] text-slate-400 truncate">
                <span className="px-1.5 py-0.5 rounded bg-slate-100 font-mono text-slate-500">{r.eventKey}</span>
                {" → "}<span className="font-mono">{r.templateName}</span>
                {r.conditions.length > 0 && ` · ${r.conditions.length} condition${r.conditions.length > 1 ? "s" : ""}`}
                {r.delayValue > 0 && ` · after ${r.delayValue} ${r.delayUnit}`}
                {r.windowStartHour !== null && r.windowEndHour !== null && ` · ${r.windowStartHour}:00–${r.windowEndHour}:00 IST`}
                {r.frequencyCapHours > 0 && ` · max 1/${r.frequencyCapHours}h`}
              </p>
            </div>
            <button onClick={() => openEdit(r)} className="px-3 py-1.5 rounded-lg border border-line text-xs font-bold text-slate-500 hover:bg-slate-50 shrink-0">Edit</button>
            <button onClick={() => removeRule(r.id!)} className="p-1.5 text-slate-300 hover:text-red-600 hover:bg-red-50 rounded-lg shrink-0"><Trash2 className="w-4 h-4" /></button>
          </div>
        ))}
        {rules.length === 0 && !notice && <p className="text-center text-slate-400 text-sm py-6">No rules yet — create one above, then fire the event from your system.</p>}
      </div>

      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <p className="text-xs font-bold text-slate-400 uppercase flex items-center gap-2"><FlaskConical className="w-4 h-4" /> Test an event (dry run — nothing is sent or queued)</p>
        <div className="grid grid-cols-2 gap-2">
          <input className={inp} placeholder="event, e.g. demo_booked" value={tEvent} onChange={e => setTEvent(e.target.value)} />
          <input className={inp} placeholder="phone, e.g. 919876543210" value={tPhone} onChange={e => setTPhone(e.target.value)} />
        </div>
        <textarea className={`${inp} w-full font-mono`} rows={3} placeholder='{"course": "Data Science"}' value={tData} onChange={e => setTData(e.target.value)} />
        <button onClick={dryRun} disabled={tBusy} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-60">
          {tBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <FlaskConical className="w-4 h-4" />} Dry run
        </button>
        {tErr && <p className="text-xs text-red-500">{tErr}</p>}
        {tResults && (
          <div className="space-y-2">
            {tResults.length === 0 && <p className="text-xs text-slate-400">No active rules listen to this event.</p>}
            {tResults.map((r, i) => (
              <div key={i} className={`rounded-lg border px-3 py-2 text-xs ${r.outcome === "dry_run_match" ? "border-brand-100 bg-brand-50" : "border-amber-200 bg-amber-50"}`}>
                <p className="font-bold text-slate-700">{r.rule} — {r.outcome === "dry_run_match" ? "✓ would send" : `skipped (${r.detail})`}</p>
                {r.outcome === "dry_run_match" && (
                  <p className="text-slate-500 mt-0.5">
                    at {r.sendAfter ? new Date(r.sendAfter).toLocaleString() : "now"}
                    {r.variables?.length ? ` · variables: ${r.variables.map(v => `"${v}"`).join(", ")}` : ""}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function AutomationsTab() {
  const [list, setList] = useState<{ id: string; name: string | null; templateName: string; autoSendTrigger: string; triggerKey: string | null; delayValue: number; delayUnit: string }[]>([]);
  const [trigger, setTrigger] = useState("api_event");
  const [triggerKey, setTriggerKey] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [delayValue, setDelayValue] = useState(0);
  const [delayUnit, setDelayUnit] = useState("minutes");
  const [variables, setVariables] = useState("{name}");
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => { fetch("/api/admin/automations").then(r => r.json()).then(d => setList(d.automations ?? [])).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);

  async function add() {
    if (!templateName.trim()) return;
    setSaving(true);
    try {
      await fetch("/api/admin/automations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trigger, triggerKey: triggerKey.trim() || null, templateName: templateName.trim(), variables: variables.split(/\r?\n/).map(v => v.trim()).filter(Boolean), delayValue, delayUnit }) });
      setTemplateName(""); setTriggerKey(""); load();
    } finally { setSaving(false); }
  }
  async function disable(id: string) { await fetch("/api/admin/automations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, enabled: false }) }); load(); }

  return (
    <div className="max-w-2xl space-y-5">
      <div>
        <h2 className="text-xl font-extrabold text-brand-dark">Auto-sends</h2>
        <p className="text-sm text-slate-500">Simple fixed-template triggers (welcome on contact added, legacy named events). For conditional sends with payload variables, windows and caps, use <b>API broadcasting</b>.</p>
      </div>

      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <p className="text-xs font-bold text-slate-400 uppercase">New automation</p>
        <div className="grid grid-cols-2 gap-2">
          <select className={inp} value={trigger} onChange={e => setTrigger(e.target.value)}>
            <option value="contact_added">When a contact is added</option>
            <option value="api_event">On API event (named)</option>
          </select>
          <input className={inp} placeholder="event name (for api_event)" value={triggerKey} onChange={e => setTriggerKey(e.target.value)} disabled={trigger !== "api_event"} />
        </div>
        <input className={`${inp} w-full`} placeholder="approved template name" value={templateName} onChange={e => setTemplateName(e.target.value)} />
        <textarea className={`${inp} w-full font-mono`} rows={2} placeholder="{name}" value={variables} onChange={e => setVariables(e.target.value)} />
        <div className="flex items-center gap-2 text-sm">
          <span className="text-xs font-semibold text-slate-500">Delay</span>
          <input type="number" min={0} className={`${inp} w-20`} value={delayValue} onChange={e => setDelayValue(parseInt(e.target.value || "0", 10))} />
          <select className={inp} value={delayUnit} onChange={e => setDelayUnit(e.target.value)}><option value="minutes">min</option><option value="hours">hours</option><option value="days">days</option></select>
          <button onClick={add} disabled={saving} className="ml-auto px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-60">{saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Save</button>
        </div>
      </section>

      <div className="space-y-2">
        {list.map(a => (
          <div key={a.id} className="bg-white rounded-card border border-line p-4 flex items-center justify-between">
            <div><p className="text-sm font-semibold text-brand-dark">{a.autoSendTrigger}{a.triggerKey ? ` · ${a.triggerKey}` : ""}</p><p className="text-[11px] text-slate-400 font-mono">{a.templateName} · after {a.delayValue} {a.delayUnit}</p></div>
            <button onClick={() => disable(a.id)} className="p-2 text-red-400 hover:text-red-600 hover:bg-red-50 rounded-lg"><Trash2 className="w-4 h-4" /></button>
          </div>
        ))}
        {list.length === 0 && <p className="text-center text-slate-400 text-sm py-6">No automations yet.</p>}
      </div>
    </div>
  );
}

// ── Opt-outs ────────────────────────────────────────────────────────────────────
function OptoutsTab() {
  const ask = useConfirm();
  const [list, setList] = useState<{ phone: string; reason: string | null; createdAt?: string }[]>([]);
  const [phone, setPhone] = useState("");
  const [search, setSearch] = useState("");
  const load = useCallback(() => { fetch("/api/admin/optouts").then(r => r.json()).then(d => setList(d.optouts ?? [])).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);
  async function add() { if (!phone.trim()) return; await fetch("/api/admin/optouts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: phone.trim(), reason: "added by team" }) }); setPhone(""); load(); }
  async function remove(p: string) {
    if (!(await ask({
      title: "Put this person back on broadcasts?", tone: "caution", confirmLabel: "Remove from opt-outs",
      message: "They asked to stop, either by replying STOP or by being opted out here. Only do this if they have since asked to be re-subscribed.",
      facts: [{ label: "Number", value: p }],
    }))) return;
    await fetch("/api/admin/optouts", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: p }) });
    load();
  }
  const visible = list.filter(o => !search.trim() || o.phone.includes(search.replace(/\D/g, "")));
  return (
    <div className="flex gap-6 items-start">
    <div className="flex-1 min-w-0 max-w-xl space-y-4">
      <div>
        <h2 className="text-xl font-extrabold text-brand-dark">Opt-outs</h2>
        <p className="text-sm text-slate-500">Numbers that asked to stop hearing from you. Every broadcast, auto-send, and AI reply skips them automatically.</p>
      </div>
      <div className="flex gap-2">
        <input className={`${inp} flex-1`} placeholder="Number to suppress — e.g. 919876543210" value={phone} onChange={e => setPhone(e.target.value)} onKeyDown={e => { if (e.key === "Enter") add(); }} />
        <button onClick={add} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold">Add</button>
      </div>
      {list.length > 5 && (
        <input className={`${inp} w-full`} placeholder="Search the list…" value={search} onChange={e => setSearch(e.target.value)} />
      )}
      <div className="bg-white rounded-card border border-line divide-y divide-slate-100">
        {visible.map(o => (
          <div key={o.phone} className="flex items-center justify-between gap-3 px-4 py-2.5">
            <div className="min-w-0">
              <p className="text-sm font-mono text-ink-900">{o.phone}</p>
              <p className="text-[11px] text-slate-400">
                {o.reason === "inbound STOP" ? "Replied STOP themselves" : o.reason || "Added manually"}
                {o.createdAt ? ` · ${new Date(o.createdAt).toLocaleDateString()}` : ""}
              </p>
            </div>
            <button onClick={() => remove(o.phone)} className="text-xs text-red-500 hover:underline shrink-0">Remove</button>
          </div>
        ))}
        {visible.length === 0 && <p className="text-center text-slate-400 text-sm py-6">{list.length === 0 ? "No opt-outs — when someone replies STOP they appear here automatically." : "No matches."}</p>}
      </div>
    </div>
    <OptoutsRail list={list} />
    </div>
  );
}

// Opt-outs: split by source + the compliance story in plain language.
function OptoutsRail({ list }: { list: { reason: string | null }[] }) {
  const viaStop = list.filter(o => o.reason === "inbound STOP").length;
  return (
    <aside className="hidden xl:flex flex-col gap-4 w-80 shrink-0">
      <RailCard title="Suppression list">
        <StatRow label="Total opted out" value={list.length} />
        <StatRow label="Replied STOP themselves" value={viaStop} />
        <StatRow label="Added by your team" value={list.length - viaStop} />
      </RailCard>
      <RailCard title="How it works — automatic">
        <ul className="space-y-1.5 text-[11px] text-slate-500 list-disc pl-4">
          <li>A customer replying <b>STOP</b>, <b>UNSUBSCRIBE</b>, <b>CANCEL</b>, or <b>OPT OUT</b> is suppressed instantly and gets a confirmation.</li>
          <li>Every broadcast, auto-send, and AI reply <b>skips this list</b> — nothing for you to remember.</li>
          <li>Replying <b>START</b> opts them back in automatically, with a welcome-back message.</li>
          <li>Skipped sends show up in each campaign&apos;s funnel, so the numbers always add up.</li>
        </ul>
      </RailCard>
      <RailCard title="Why this protects your number">
        <ul className="space-y-1.5 text-[11px] text-slate-500 list-disc pl-4">
          <li>Messaging people who said stop leads to <b>blocks and reports</b> — Meta lowers your number&apos;s quality rating and can shrink your daily sending limit.</li>
          <li>Honouring STOP keeps the <b>green quality rating</b> that unlocks higher messaging tiers.</li>
        </ul>
      </RailCard>
      <RailCard title="Tips">
        <ul className="space-y-1.5 text-[11px] text-slate-500 list-disc pl-4">
          <li>Keep &quot;Reply STOP to opt out&quot; in template footers — it builds trust and avoids spam reports.</li>
          <li>Add a number manually when someone asks to stop via call or email.</li>
          <li>Only remove a number when the person clearly asked to hear from you again.</li>
        </ul>
      </RailCard>
    </aside>
  );
}

// ── Meta Ads: campaigns, insights, and CTWA lead attribution ──────────────────
// ── Your own copy of the ad history ──────────────────────────────────────────
//
// Meta drops ad data three ways, none of them loud: a hard 37-month cliff
// (error #3018, no data at all), auto-archiving that removes a campaign from
// the list Meta still has numbers for, and deletion in Ads Manager. This card
// is the one place that says what the portal has kept, because an archive
// nobody can see the state of is an archive nobody trusts.
function AdsArchiveCard({ isAdmin, stats, onChanged }: {
  isAdmin: boolean;
  stats: { rows: number; campaigns: number; earliestDay: string | null; latestDay: string | null; lastCaptureAt: string | null; lastCaptureStored: number | null } | null;
  onChanged: () => void;
}) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/admin/meta/archive").then(r => r.json()).then(d => setEnabled(d.enabled === true)).catch(() => {});
  }, []);

  async function post(action: string, months?: number) {
    setBusy(action); setMsg(null);
    try {
      const d = await fetch("/api/admin/meta/archive", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...(months ? { months } : {}) }),
      }).then(r => r.json());
      if (d.error) { setMsg(d.error); return; }
      if (typeof d.enabled === "boolean") setEnabled(d.enabled);
      if (d.stored != null) setMsg(`Stored ${d.stored.toLocaleString()} days of data (${d.since} → ${d.until}).${d.errors?.length ? ` Some levels failed: ${d.errors.join("; ")}` : ""}`);
      onChanged();
    } catch { setMsg("Could not reach the server"); }
    finally { setBusy(""); }
  }

  const held = stats?.rows ?? 0;
  const ago = (iso: string | null) => {
    if (!iso) return "never";
    const h = Math.floor((Date.now() - Date.parse(iso)) / 3_600_000);
    return h < 1 ? "just now" : h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
  };

  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-2">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <p className="text-xs font-bold text-slate-400 uppercase">Your own copy of the ad data</p>
          <p className="text-xs text-slate-500 mt-0.5 max-w-2xl leading-relaxed">
            Meta stops serving ad data <b>37 months</b> back, drops long-idle campaigns out of its list, and loses a
            campaign entirely once it&apos;s deleted in Ads Manager. This keeps a day-by-day copy here, so spend and
            results stay in the portal after Meta has let go of them.
          </p>
        </div>
        {isAdmin && (enabled === null
          ? <Loader2 className="w-4 h-4 animate-spin text-slate-300 shrink-0" />
          : <button onClick={() => post(enabled ? "disable" : "enable")} disabled={!!busy}
              className={`px-3 py-1.5 rounded-full text-xs font-bold shrink-0 disabled:opacity-60 ${enabled ? "bg-brand-100 text-brand-700" : "bg-slate-100 text-slate-500"}`}>
              {enabled ? "ON" : "OFF"}
            </button>)}
      </div>

      {held > 0 ? (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 pt-1">
          {[
            ["Days stored", held.toLocaleString()],
            ["Campaign-days", (stats?.campaigns ?? 0).toLocaleString()],
            ["Oldest day", stats?.earliestDay ?? "—"],
            ["Last backup", ago(stats?.lastCaptureAt ?? null)],
          ].map(([l, v]) => (
            <div key={l} className="bg-canvas rounded-control py-1.5 text-center">
              <p className="text-sm font-bold text-ink-900">{v}</p>
              <p className="text-[10px] text-slate-400 font-semibold">{l}</p>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-control px-3 py-2">
          Nothing stored yet. <b>Back up all history</b> captures everything Meta will still hand over — worth doing
          now, because the oldest month falls off Meta&apos;s 37-month limit every month and does not come back.
        </p>
      )}

      {isAdmin && (
        <div className="flex items-center gap-2 flex-wrap pt-1">
          <button onClick={() => post("backfill")} disabled={!!busy}
            className="px-3 py-1.5 rounded-control bg-ink-950 hover:bg-ink-800 text-white text-[11px] font-bold disabled:opacity-60">
            {busy === "backfill" ? "Backing up… (can take a minute)" : "Back up all history"}
          </button>
          <button onClick={() => post("snapshot")} disabled={!!busy}
            className="px-3 py-1.5 rounded-control border border-line text-[11px] font-bold text-ink-600 hover:bg-canvas disabled:opacity-60">
            {busy === "snapshot" ? "Backing up…" : "Back up last 28 days"}
          </button>
          {enabled === false && <span className="text-[11px] text-slate-400">Turn ON to keep backing up every 6 hours.</span>}
        </div>
      )}

      {msg && <p className="text-[11px] text-ink-600 bg-canvas border border-line rounded-control px-3 py-2 leading-relaxed">{msg}</p>}
    </section>
  );
}

type AdsData = {
  connected: boolean;
  accountId: string;
  pageId: string;
  account: { name: string; currency: string; status: number } | null;
  error: string | null;
  campaigns: { id: string; name: string; effectiveStatus: string; delivery?: Delivery; objective: string; dailyBudget: number | null; spend: number; impressions: number; clicks: number; ctr: number; cpc: number; conversations: number; results: number; resultLabel: string; source?: "live" | "stored" }[];
  archive?: { rows: number; campaigns: number; earliestDay: string | null; latestDay: string | null; lastCaptureAt: string | null; lastCaptureStored: number | null } | null;
  attribution: { adId: string; headline: string; contacts: number; leads: number }[];
  portalCampaignIds?: string[];
};
type Delivery = { label: string; phase: "active" | "learning" | "limited" | "off" | "review" | "error" | "other" };
type AdDraftSummary = { id: string; name: string; updatedAt: string };

// Meta's "Delivery" column → pill colours. Learning = amber (still optimising),
// Active = green, Learning limited = orange (stuck), Off = grey, issues = red.
function deliveryPill(d?: Delivery): { cls: string; label: string } {
  const phase = d?.phase ?? "other";
  const cls =
    phase === "active" ? "bg-brand-100 text-brand-700"
    : phase === "learning" ? "bg-amber-100 text-amber-700"
    : phase === "limited" ? "bg-orange-100 text-orange-700"
    : phase === "review" ? "bg-sky-100 text-sky-700"
    : phase === "error" ? "bg-rose-100 text-rose-700"
    : phase === "off" ? "bg-slate-100 text-slate-500"
    : "bg-slate-100 text-slate-500";
  return { cls, label: d?.label ?? "—" };
}

function AdsTab({ goTo }: { goTo: (t: Tab) => void }) {
  const ask = useConfirm();
  const [data, setData] = useState<AdsData | null>(null);
  const [preset, setPreset] = useState<"today" | "last_7d" | "last_30d">("last_7d");
  const [accountInput, setAccountInput] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [budgetEdit, setBudgetEdit] = useState<{ id: string; value: string } | null>(null);
  const [isAdmin, setIsAdmin] = useState(true);
  const [building, setBuilding] = useState(false);
  const [resumeDraft, setResumeDraft] = useState<{ id: string; data: Record<string, unknown> } | null>(null);
  const [drafts, setDrafts] = useState<AdDraftSummary[]>([]);
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "paused">("all");
  const [detail, setDetail] = useState<{ level: "campaign" | "adset" | "ad"; id: string; name: string } | null>(null);
  const [pageInput, setPageInput] = useState("");
  const [blocked, setBlocked] = useState(false);
  useEffect(() => { fetch("/api/admin/me").then(r => r.json()).then(d => setIsAdmin(d.user?.role === "admin")).catch(() => {}); }, []);

  const loadDrafts = useCallback(() => { fetch("/api/admin/meta/drafts").then(r => r.json()).then(d => setDrafts(d.drafts ?? [])).catch(() => {}); }, []);
  useEffect(() => { loadDrafts(); }, [loadDrafts]);

  async function openDraft(id: string) {
    const d = await fetch(`/api/admin/meta/drafts?id=${id}`).then(r => r.json()).catch(() => null);
    if (d?.draft) { setResumeDraft({ id: d.draft.id, data: d.draft.data ?? {} }); setBuilding(true); }
  }
  async function deleteDraft(id: string) {
    await fetch(`/api/admin/meta/drafts?id=${id}`, { method: "DELETE" }).catch(() => {});
    loadDrafts();
  }
  function newAd() { setResumeDraft(null); setBuilding(true); }

  const load = useCallback(() => {
    fetch(`/api/admin/meta?preset=${preset}`).then(r => r.json()).then(d => { setData(d); setBlocked(false); }).catch(() => setBlocked(true));
  }, [preset]);
  useEffect(() => { load(); }, [load]);

  async function connect() {
    if (!accountInput.trim()) return;
    setBusy("connect"); setMsg(null);
    try {
      const d = await fetch("/api/admin/meta", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountId: accountInput.trim() }) }).then(r => r.json());
      if (d.error && !d.success) setMsg(d.error);
      else if (!d.connected) setMsg(`Account saved — but Meta says: "${d.error}". Finish steps 2 and 3 below, then hit Retry.`);
      setAccountInput("");
      load();
    } catch { setBlocked(true); }
    finally { setBusy(""); }
  }

  async function act(campaignId: string, action: "pause" | "resume" | "budget" | "duplicate", dailyBudget?: number) {
    setBusy(campaignId); setMsg(null);
    try {
      const d = await fetch("/api/admin/meta/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ campaignId, action, dailyBudget }) }).then(r => r.json());
      if (d.error) setMsg(d.error); else load();
    } finally { setBusy(""); setBudgetEdit(null); }
  }

  const cur = data?.account?.currency ?? "";
  const money = (n: number) => `${cur === "INR" ? "₹" : cur ? cur + " " : ""}${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  const timeAgo = (iso: string) => {
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
  };
  const totals = (data?.campaigns ?? []).reduce(
    (t, c) => ({ spend: t.spend + c.spend, impressions: t.impressions + c.impressions, clicks: t.clicks + c.clicks, conversations: t.conversations + c.conversations }),
    { spend: 0, impressions: 0, clicks: 0, conversations: 0 },
  );
  const leadsTotal = (data?.attribution ?? []).reduce((n, a) => n + a.leads, 0);
  // Headline "Results" — sum only CONVERSION outcomes (leads/registrations/
  // purchases/chats), never traffic (landing views/clicks), so the number means
  // "outcomes the ads produced" rather than an inflated mixed rollup.
  const CONVERSION_RESULTS = ["Leads", "Registrations", "Purchases", "Chats"];
  const resultsTotal = (data?.campaigns ?? []).reduce((n, c) => n + (CONVERSION_RESULTS.includes(c.resultLabel) ? c.results : 0), 0);

  const campaignCard = (c: AdsData["campaigns"][number]) => (
    <div key={c.id} className="bg-white rounded-card border border-line p-4 space-y-2.5">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-bold text-ink-900 truncate">{c.name}</p>
          <p className="text-[11px] text-slate-400">{c.objective.toLowerCase().replace(/_/g, " ")}</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {/* Recovered from our own copy: Meta no longer returns this campaign,
              so its numbers are real history but nothing here can act on it. */}
          {c.source === "stored" && (
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-600" title="Meta no longer returns this campaign — these numbers come from the portal's own archive.">From archive</span>
          )}
          <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${deliveryPill(c.delivery).cls}`}>{deliveryPill(c.delivery).label}</span>
          {isAdmin && c.source !== "stored" && (c.effectiveStatus === "ACTIVE"
            ? <button disabled={busy === c.id} onClick={() => act(c.id, "pause")} className="px-3 py-1 rounded-lg border border-line text-[11px] font-bold text-ink-600 hover:bg-canvas disabled:opacity-50">Pause</button>
            : c.effectiveStatus === "PAUSED" && <button disabled={busy === c.id} onClick={() => act(c.id, "resume")} className="px-3 py-1 rounded-lg bg-brand-700 text-white text-[11px] font-bold disabled:opacity-50">Resume</button>)}
          {isAdmin && c.source !== "stored" && <button disabled={busy === c.id} title="Duplicate (copy created paused)" onClick={async () => { if (await ask({ title: "Duplicate this campaign?", tone: "neutral", confirmLabel: "Duplicate", message: "The copy is created paused, so nothing sends until you start it.", facts: [{ label: "Campaign", value: c.name }] })) act(c.id, "duplicate"); }} className="px-2 py-1 rounded-lg border border-line text-[11px] font-bold text-ink-600 hover:bg-canvas disabled:opacity-50"><Copy className="w-3 h-3" /></button>}
          <button onClick={() => setDetail({ level: "campaign", id: c.id, name: c.name })} className="px-3 py-1 rounded-lg bg-ink-950 text-white text-[11px] font-bold">Open</button>
        </div>
      </div>
      <button onClick={() => setDetail({ level: "campaign", id: c.id, name: c.name })} className="w-full grid grid-cols-4 gap-2 text-center">
        {[
          ["Spend", money(c.spend)], ["CPC", c.cpc ? money(c.cpc) : "—"],
          ["CTR", c.ctr ? `${Number(c.ctr).toFixed(2)}%` : "—"], [c.resultLabel || "Results", (c.results ?? 0).toLocaleString()],
        ].map(([l, v]) => (
          <div key={l} className="bg-canvas rounded-control py-1.5 hover:bg-brand-50">
            <p className="text-sm font-bold text-ink-900">{v}</p>
            <p className="text-[10px] text-slate-400 font-semibold">{l}</p>
          </div>
        ))}
      </button>
      {isAdmin && c.source !== "stored" && (
        <div className="flex items-center gap-2 text-[11px] text-slate-500">
          Daily budget:
          {budgetEdit?.id === c.id ? (
            <>
              <input className="border border-line rounded-control px-2 py-1 w-24 text-xs" autoFocus value={budgetEdit.value} onChange={e => setBudgetEdit({ id: c.id, value: e.target.value })}
                onKeyDown={e => { if (e.key === "Enter" && Number(budgetEdit.value) > 0) act(c.id, "budget", Number(budgetEdit.value)); if (e.key === "Escape") setBudgetEdit(null); }} />
              <button disabled={busy === c.id || !(Number(budgetEdit.value) > 0)} onClick={() => act(c.id, "budget", Number(budgetEdit.value))} className="font-bold text-brand-700 disabled:opacity-50">Save</button>
              <button onClick={() => setBudgetEdit(null)} className="text-slate-400 font-bold">cancel</button>
            </>
          ) : (
            <>
              <b className="text-ink-900">{c.dailyBudget != null ? `${money(c.dailyBudget)}/day` : "set at ad-set level"}</b>
              {c.dailyBudget != null && <button onClick={() => setBudgetEdit({ id: c.id, value: String(c.dailyBudget) })} className="font-bold text-brand-700 hover:underline">change</button>}
            </>
          )}
        </div>
      )}
    </div>
  );

  // ── Request blocked client-side (almost always an ad blocker) ──
  if (blocked) {
    return (
      <div className="max-w-2xl space-y-4">
        <h2 className="text-xl font-extrabold text-brand-dark flex items-center gap-2"><Megaphone className="w-5 h-5" /> Meta Ads</h2>
        <div className="bg-amber-50 border border-amber-200 rounded-card px-5 py-4 text-sm text-amber-900 space-y-2">
          <p className="font-bold">An ad blocker is blocking this page.</p>
          <p>Your browser extension (uBlock Origin, AdBlock, Brave Shields, Privacy Badger, etc.) is blocking the request because the address contains advertising-related words. This is a browser issue, not a problem with the platform — every other tab works.</p>
          <p className="font-semibold">To fix it, do one of these:</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>Click your ad-blocker icon → <b>pause / disable on waba.analytixlabs.co.in</b>, then reload.</li>
            <li>Or open this page in an <b>Incognito window</b> with extensions off.</li>
          </ul>
          <button onClick={() => { setBlocked(false); load(); }} className="mt-1 px-4 py-2 rounded-control bg-amber-600 text-white text-xs font-bold">I&apos;ve disabled it — retry</button>
        </div>
      </div>
    );
  }

  // ── Not connected: friendly 3-step wizard ──
  if (data && (!data.accountId || !data.connected)) {
    return (
      <div className="max-w-2xl space-y-5">
        <div>
          <h2 className="text-xl font-extrabold text-brand-dark flex items-center gap-2"><Megaphone className="w-5 h-5" /> Meta Ads</h2>
          <p className="text-sm text-slate-500">Run and monitor your Facebook &amp; Instagram ads right here — and see exactly which ad brings WhatsApp leads, not just clicks.</p>
        </div>

        {data.accountId && !data.connected && (
          <div className="bg-amber-50 border border-amber-200 rounded-card px-4 py-3 text-sm text-amber-800">
            Account <b>act_{data.accountId}</b> is saved, but Meta replied: <i>{data.error ?? "unknown error"}</i>.
            {" "}Usually this means step 2 or 3 below isn&apos;t done yet — or Meta is having an outage.
            <button onClick={load} className="ml-2 font-bold underline">Retry</button>
          </div>
        )}
        {msg && <div className="bg-amber-50 border border-amber-200 rounded-card px-4 py-3 text-sm text-amber-800">{msg}</div>}

        <section className="bg-white rounded-card border border-line p-5 space-y-4">
          <p className="text-xs font-bold text-slate-400 uppercase">Connect your ad account — 3 steps, one time</p>
          <div className="flex gap-3">
            <div className="w-7 h-7 rounded-full bg-brand-700 text-white text-xs font-bold flex items-center justify-center shrink-0">1</div>
            <div className="flex-1 space-y-2">
              <p className="text-sm font-semibold text-ink-900">Paste your ad account ID</p>
              <p className="text-xs text-slate-500">Open <b>adsmanager.facebook.com</b> — the ID is the number after <code className="bg-canvas px-1 rounded">act=</code> in the address bar.</p>
              <div className="flex gap-2">
                <input className={`${inp} flex-1`} placeholder="e.g. 1234567890" value={accountInput} onChange={e => setAccountInput(e.target.value)} onKeyDown={e => { if (e.key === "Enter") connect(); }} />
                <button onClick={connect} disabled={busy === "connect" || !accountInput.trim()} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold disabled:opacity-50">
                  {busy === "connect" ? <Loader2 className="w-4 h-4 animate-spin" /> : "Connect"}
                </button>
              </div>
            </div>
          </div>
          <div className="flex gap-3">
            <div className="w-7 h-7 rounded-full bg-canvas text-ink-600 text-xs font-bold flex items-center justify-center shrink-0">2</div>
            <div className="flex-1">
              <p className="text-sm font-semibold text-ink-900">Give the system user access to the ad account</p>
              <p className="text-xs text-slate-500">Business settings → Users → System users → <b>whatsapp-api</b> → Assign assets → <b>Ad accounts</b> → pick your account → Full control.</p>
            </div>
          </div>
          <div className="flex gap-3">
            <div className="w-7 h-7 rounded-full bg-canvas text-ink-600 text-xs font-bold flex items-center justify-center shrink-0">3</div>
            <div className="flex-1">
              <p className="text-sm font-semibold text-ink-900">Add ads permissions to the token</p>
              <p className="text-xs text-slate-500">Generate a new token for <b>whatsapp-api</b> with <code className="bg-canvas px-1 rounded">ads_read</code> + <code className="bg-canvas px-1 rounded">ads_management</code> added to the existing WhatsApp scopes, then update <code className="bg-canvas px-1 rounded">META_WA_ACCESS_TOKEN</code> in Vercel and redeploy.</p>
            </div>
          </div>
        </section>

        <p className="text-xs text-slate-400">Reading insights can&apos;t break anything — your WhatsApp setup keeps working exactly as is. Campaign controls (pause/budget) are admin-only.</p>
      </div>
    );
  }

  // ── Full-page ad builder (replaces the dashboard while creating) ──
  if (building) {
    return <CreateAdBuilder currency={cur} hasPage={!!data?.pageId} campaigns={(data?.campaigns ?? []).map(c => ({ id: c.id, name: c.name, objective: c.objective, dailyBudget: c.dailyBudget }))}
      draftId={resumeDraft?.id ?? null} draftData={resumeDraft?.data ?? null}
      onClose={() => { setBuilding(false); loadDrafts(); }}
      onCreated={() => { setBuilding(false); setData(null); load(); loadDrafts(); }} />;
  }

  // ── Connected dashboard ──
  return (
    <div className="flex gap-6 items-start">
    <div className="flex-1 min-w-0 max-w-3xl space-y-5">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-xl font-extrabold text-brand-dark flex items-center gap-2"><Megaphone className="w-5 h-5" /> Meta Ads</h2>
          {data?.account && <p className="text-sm text-slate-500">{data.account.name} · {data.account.currency} · {data.account.status === 1 ? <span className="text-brand-700 font-semibold">● active</span> : <span className="text-amber-600 font-semibold">status {data.account.status}</span>}</p>}
        </div>
        <div className="flex gap-2 items-center">
          {([["today", "Today"], ["last_7d", "7 days"], ["last_30d", "30 days"]] as ["today" | "last_7d" | "last_30d", string][]).map(([k, label]) => (
            <button key={k} onClick={() => { setPreset(k); setData(null); }} className={`px-3 py-1.5 rounded-full text-xs font-bold ${preset === k ? "bg-ink-950 text-white" : "bg-white border border-line text-slate-500 hover:bg-slate-50"}`}>{label}</button>
          ))}
          <button onClick={() => { setData(null); load(); }} className="p-2 rounded-control border border-line text-ink-600 hover:bg-canvas"><RefreshCw className="w-3.5 h-3.5" /></button>
          {isAdmin && <button onClick={newAd} className={btnPrimary}><Plus className="w-4 h-4" /> Create ad</button>}
        </div>
      </div>

      {msg && <div className="bg-red-50 border border-red-200 rounded-card px-4 py-3 text-sm text-red-700">{msg}</div>}
      {data && !data.pageId && isAdmin && (
        <div className="bg-amber-50 border border-amber-200 rounded-card px-4 py-3 text-sm text-amber-800 flex items-center gap-2 flex-wrap">
          <span>To <b>create ads from here</b>, save the Facebook Page your WhatsApp number is connected to:</span>
          <input className="border border-amber-300 rounded-control px-2 py-1 text-xs w-40 bg-white" placeholder="Page ID (numeric)" value={pageInput} onChange={e => setPageInput(e.target.value)} />
          <button onClick={async () => { const d = await fetch("/api/admin/meta", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pageId: pageInput.trim() }) }).then(r => r.json()); if (d.error) setMsg(d.error); else { setPageInput(""); load(); } }} className="px-3 py-1 rounded-control bg-amber-600 text-white text-xs font-bold">Save</button>
        </div>
      )}
      {data?.error && <div className="bg-amber-50 border border-amber-200 rounded-card px-4 py-3 text-sm text-amber-800">Meta error while loading campaigns: {data.error}</div>}

      {detail ? (
        <AdNodeDetail node={detail} preset={preset} currency={cur} isAdmin={isAdmin}
          onBack={() => setDetail(null)}
          onOpen={(level, id, name) => setDetail({ level, id, name })} />
      ) : !data ? <Loader2 className="w-5 h-5 animate-spin text-slate-300" /> : <>
      <div className="grid grid-cols-4 gap-3">
        {[
          { label: "Spend", value: money(totals.spend) },
          { label: "Impressions", value: totals.impressions.toLocaleString() },
          { label: "Clicks", value: totals.clicks.toLocaleString() },
          { label: "Results (leads/regs/chats)", value: resultsTotal.toLocaleString() },
        ].map(c => (
          <div key={c.label} className="bg-white border border-line rounded-card p-4">
            <p className="text-xl font-extrabold text-ink-900 truncate">{c.value}</p>
            <p className="text-[11px] text-slate-500 font-medium">{c.label}</p>
          </div>
        ))}
      </div>

      {/* Drafts — auto-saved, never live until you launch them */}
      {drafts.length > 0 && (
        <section className="space-y-2">
          <p className="text-xs font-bold text-slate-400 uppercase">Drafts — saved, not running</p>
          <div className="bg-white rounded-card border border-line divide-y divide-line">
            {drafts.map(dr => (
              <div key={dr.id} className="flex items-center gap-3 px-4 py-2.5">
                <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-ink-900 truncate">{dr.name}</p>
                  <p className="text-[11px] text-slate-400">Last edited {timeAgo(dr.updatedAt)}</p>
                </div>
                <button onClick={() => openDraft(dr.id)} className="px-3 py-1 rounded-lg bg-brand-700 text-white text-[11px] font-bold">Continue</button>
                <button onClick={async () => { if (await ask({ title: "Delete this draft?", tone: "danger", confirmLabel: "Delete draft", facts: [{ label: "Draft", value: dr.name }] })) deleteDraft(dr.id); }} className="px-2 py-1 rounded-lg border border-line text-[11px] font-bold text-slate-500 hover:text-red-600 hover:border-red-200"><Trash2 className="w-3 h-3" /></button>
              </div>
            ))}
          </div>
        </section>
      )}

      <AdsArchiveCard isAdmin={isAdmin} stats={data.archive ?? null} onChanged={load} />

      {(() => {
        const portalIds = new Set(data.portalCampaignIds ?? []);
        const byStatus = (c: AdsData["campaigns"][number]) =>
          statusFilter === "all" ? true : statusFilter === "active" ? c.effectiveStatus === "ACTIVE" : c.effectiveStatus !== "ACTIVE";
        const visible = data.campaigns.filter(byStatus);
        const portalCamps = visible.filter(c => portalIds.has(c.id));
        const metaCamps = visible.filter(c => !portalIds.has(c.id));
        const activeCount = data.campaigns.filter(c => c.effectiveStatus === "ACTIVE").length;
        const pausedCount = data.campaigns.length - activeCount;
        return (
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-xs font-bold text-slate-400 uppercase">Campaigns — click any card for full analytics</p>
              <div className="flex gap-1">
                {([["all", `All ${data.campaigns.length}`], ["active", `Active ${activeCount}`], ["paused", `Paused ${pausedCount}`]] as const).map(([k, label]) => (
                  <button key={k} onClick={() => setStatusFilter(k)} className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${statusFilter === k ? "bg-ink-950 text-white" : "bg-white border border-line text-slate-500 hover:bg-slate-50"}`}>{label}</button>
                ))}
              </div>
            </div>

            {data.campaigns.length === 0 ? (
              <p className="text-center text-slate-400 text-sm py-8 bg-white rounded-card border border-line">No campaigns yet — hit <b>Create ad</b> to build one here, or create one in Ads Manager and it appears with live numbers.</p>
            ) : visible.length === 0 ? (
              <p className="text-center text-slate-400 text-sm py-6 bg-white rounded-card border border-line">No {statusFilter} campaigns.</p>
            ) : (
              <div className="space-y-4">
                {portalCamps.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-[11px] font-bold text-brand-700 flex items-center gap-1.5"><Megaphone className="w-3.5 h-3.5" /> Created in this portal · {portalCamps.length}</p>
                    {portalCamps.map(campaignCard)}
                  </div>
                )}
                {metaCamps.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-[11px] font-bold text-slate-500 flex items-center gap-1.5"><Globe className="w-3.5 h-3.5" /> From Meta Ads Manager · {metaCamps.length}</p>
                    {metaCamps.map(campaignCard)}
                  </div>
                )}
              </div>
            )}
          </section>
        );
      })()}

      <section className="bg-white rounded-card border border-line p-5 space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-xs font-bold text-slate-400 uppercase">Leads from your ads — our data, not Meta&apos;s</p>
          {leadsTotal > 0 && <button onClick={() => goTo("contacts")} className="text-[11px] font-bold text-brand-700 hover:underline">View in Contacts →</button>}
        </div>
        {data.attribution.length === 0 ? (
          <p className="text-xs text-slate-400 py-3">
            When someone taps a <b>Click-to-WhatsApp ad</b> and messages you, they&apos;re automatically stamped with the ad they came from — and show up here with how many became real leads. Nothing to configure.
          </p>
        ) : (
          <div className="divide-y divide-line">
            <div className="grid grid-cols-[1fr_5rem_5rem_5rem] gap-2 py-1.5 text-[10px] font-bold text-slate-400 uppercase"><span>Ad</span><span className="text-right">Chats</span><span className="text-right">Leads</span><span className="text-right">Lead rate</span></div>
            {data.attribution.map(a => (
              <div key={a.adId} className="grid grid-cols-[1fr_5rem_5rem_5rem] gap-2 py-2 text-sm items-center">
                <span className="font-semibold text-ink-900 truncate">{a.headline}</span>
                <span className="text-right">{a.contacts}</span>
                <span className="text-right font-bold text-brand-700">{a.leads}</span>
                <span className="text-right text-slate-500">{a.contacts ? Math.round((a.leads / a.contacts) * 100) : 0}%</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <AdRulesPanel campaigns={data.campaigns.map(x => ({ id: x.id, name: x.name }))} isAdmin={isAdmin} currency={cur} />
      </>}

    </div>
    <AdsRail leads={leadsTotal} chats={totals.conversations} spend={totals.spend ? money(totals.spend) : null} />
    </div>
  );
}

// Meta Ads rail: cost-per-lead headline + how attribution works + tips.
function AdsRail({ leads, chats, spend }: { leads: number; chats: number; spend: string | null }) {
  return (
    <aside className="hidden xl:flex flex-col gap-4 w-80 shrink-0">
      <RailCard title="The number that matters">
        <StatRow label="WhatsApp chats from ads" value={chats} />
        <StatRow label="Became real leads" value={leads} />
        {spend && <StatRow label="Spend this period" value={spend} />}
        <p className="text-[11px] text-slate-400 pt-1">Meta tells you what an ad <b>costs</b> — your portal tells you what it <b>produces</b>. Judge ads by leads, not clicks.</p>
      </RailCard>
      <RailCard title="How attribution works">
        <ol className="space-y-1.5 text-[11px] text-slate-500 list-decimal pl-4">
          <li>Someone taps your <b>Click-to-WhatsApp ad</b> and lands in your chat.</li>
          <li>Meta tags that first message with the ad it came from.</li>
          <li>We stamp the contact (<b>ad_id</b>, headline) — visible in Live Chat &amp; Contacts.</li>
          <li>When the AI or a form captures their details, they count as a <b>lead</b> for that ad.</li>
        </ol>
      </RailCard>
      <RailCard title="Tips">
        <ul className="space-y-1.5 text-[11px] text-slate-500 list-disc pl-4">
          <li>Pause an ad when its <b>lead rate</b> stays well below your other ads — clicks without leads burn budget.</li>
          <li>Filter Contacts by <b>ad_id</b> to broadcast follow-ups to one ad&apos;s audience.</li>
          <li>Budget changes apply within minutes; Meta may take a few hours to re-learn after big jumps.</li>
        </ul>
      </RailCard>
    </aside>
  );
}

// Search-as-you-type picker for geo / interest targeting (create-ad wizard).
type TargetItem = { key: string; name: string; type?: string; audience?: number; radius?: number; context?: string };

const GEO_TYPE_LABELS: Record<string, string> = {
  country: "Country", region: "State / region", city: "City", subcity: "District", neighborhood: "Local area", metro_area: "Metro area", geo_market: "Market", zip: "PIN / ZIP",
};
const geoTypeLabel = (t?: string) => (t && GEO_TYPE_LABELS[t]) || t || "";
function TargetPicker({ kind, picked, onPick, onRemove, placeholder }: { kind: "geo" | "interest" | "locale"; picked: TargetItem[]; onPick: (x: TargetItem) => void; onRemove: (key: string) => void; placeholder: string }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<TargetItem[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) { setResults([]); return; }
    const t = setTimeout(() => {
      fetch(`/api/admin/meta/search?kind=${kind}&q=${encodeURIComponent(q.trim())}`).then(r => r.json()).then(d => setResults(d.results ?? [])).catch(() => {});
    }, 350);
    return () => clearTimeout(t);
  }, [q, kind]);
  return (
    <div className="space-y-1.5">
      {picked.length > 0 && (
        <div className="flex gap-1.5 flex-wrap">
          {picked.map(p => (
            <span key={p.key} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-brand-50 text-brand-700 text-[11px] font-bold" title={p.context}>
              {p.name}{p.type && p.type !== kind ? <span className="font-normal text-brand-700/60">· {kind === "geo" ? geoTypeLabel(p.type) : p.type}</span> : null}{p.context ? <span className="font-normal text-brand-700/50">· {p.context}</span> : null}
              <button onClick={() => onRemove(p.key)} className="text-brand-700/50 hover:text-red-500">×</button>
            </span>
          ))}
        </div>
      )}
      <input className={`${inp} w-full`} placeholder={placeholder} value={q} onChange={e => setQ(e.target.value)} />
      {results.length > 0 && (
        <div className="border border-line rounded-control divide-y divide-line max-h-44 overflow-y-auto bg-white">
          {results.map(r => (
            <button key={r.key} onClick={() => { onPick(r); setQ(""); setResults([]); }} className="w-full text-left px-3 py-1.5 hover:bg-canvas">
              <div className="flex items-baseline gap-1.5">
                <span className="text-xs font-semibold text-ink-900">{r.name}</span>
                <span className="text-[10px] text-slate-400">{kind === "geo" ? geoTypeLabel(r.type) : r.type}{r.audience ? ` · ~${r.audience >= 1e6 ? (r.audience / 1e6).toFixed(1) + "M" : Math.round(r.audience / 1e3) + "K"} people` : ""}</span>
              </div>
              {r.context && <p className="text-[10px] text-slate-400 leading-tight">{r.context}</p>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ── One unified location model ────────────────────────────────────────────────
// A location is either a whole country (no radius) or a radius around a point
// (any place — city, local area, metro, mall, college). Radius locations target
// Meta custom_locations (lat/lng + km); the map shows exactly what's covered.
type GeoResult = { name: string; context: string; lat: number; lng: number; type: string; countryCode?: string };
type LocationItem = { id: string; kind: "country" | "radius"; name: string; context?: string; countryCode?: string; lat?: number; lng?: number; radius?: number };
const DEFAULT_LOCATION: LocationItem = { id: "country:IN", kind: "country", name: "India", countryCode: "IN" };

// Client-only Leaflet map (needs `window`) — clean labelled tiles, all radius
// areas on ONE map (colour-coded) so overlaps are visible.
const RadiusLeafletMap = dynamic(() => import("./RadiusLeafletMap"), {
  ssr: false,
  loading: () => <div className="w-full h-full flex items-center justify-center bg-canvas"><Loader2 className="w-4 h-4 animate-spin text-slate-300" /></div>,
});
// Distinct colours per area — matched by a dot on each area's row below the map.
const RADIUS_COLORS = ["#059669", "#2563eb", "#db2777", "#d97706", "#7c3aed", "#0891b2", "#ca8a04", "#dc2626"];
function RadiusMap({ points }: { points: { lat: number; lng: number; radius: number; name: string; color?: string }[] }) {
  return (
    <div className="w-full h-72 rounded-control overflow-hidden border border-line">
      <RadiusLeafletMap points={points} />
    </div>
  );
}

// One search bar for everything: countries, cities, local areas, PINs, and any
// landmark (metro, college, mall). Countries become a plain target; everything
// else becomes a radius location with a slider + map.
function LocationPicker({ locations, setLocations }: { locations: LocationItem[]; setLocations: Dispatch<SetStateAction<LocationItem[]>> }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<GeoResult[]>([]);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    if (q.trim().length < 3) { setResults([]); return; }
    const t = setTimeout(() => {
      setSearching(true);
      fetch(`/api/admin/meta/search?kind=place&q=${encodeURIComponent(q.trim())}`).then(r => r.json()).then(d => setResults(d.results ?? [])).catch(() => {}).finally(() => setSearching(false));
    }, 450);
    return () => clearTimeout(t);
  }, [q]);

  const pick = (r: GeoResult) => {
    const isCountry = r.type === "country";
    const item: LocationItem = isCountry
      ? { id: `country:${r.countryCode ?? r.name}`, kind: "country", name: r.name, countryCode: r.countryCode }
      : { id: `radius:${r.lat.toFixed(4)},${r.lng.toFixed(4)}`, kind: "radius", name: r.name, context: r.context, lat: r.lat, lng: r.lng, radius: 10 };
    setLocations(ls => {
      if (ls.some(l => l.id === item.id)) return ls;
      // Adding a specific radius area? Drop the default whole-country target so
      // you don't accidentally end up targeting the entire country + the area.
      const base = (item.kind === "radius" && ls.length === 1 && ls[0].id === DEFAULT_LOCATION.id) ? [] : ls;
      return [...base, item];
    });
    setQ(""); setResults([]);
  };
  const remove = (id: string) => setLocations(ls => ls.filter(l => l.id !== id));
  const setRadius = (id: string, radius: number) => setLocations(ls => ls.map(l => l.id === id ? { ...l, radius } : l));

  const radiusItems = locations.filter(l => l.kind === "radius");
  const countryItems = locations.filter(l => l.kind === "country");

  return (
    <div className="space-y-2">
      {/* chips */}
      {locations.length > 0 && (
        <div className="flex gap-1.5 flex-wrap">
          {countryItems.map(l => (
            <span key={l.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-brand-50 text-brand-700 text-[11px] font-bold">
              {l.name}<span className="font-normal text-brand-700/60">· Country</span>
              <button onClick={() => remove(l.id)} className="text-brand-700/50 hover:text-red-500">×</button>
            </span>
          ))}
        </div>
      )}
      {/* single search */}
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
        <input className={`${inp} w-full pl-8`} placeholder="Search a country, city, local area, PIN, or any place (e.g. Saket, IIT Delhi, Phoenix Mall)…" value={q} onChange={e => setQ(e.target.value)} />
        {searching && <Loader2 className="w-3.5 h-3.5 text-slate-400 animate-spin absolute right-2.5 top-1/2 -translate-y-1/2" />}
      </div>
      {results.length > 0 && (
        <div className="border border-line rounded-control divide-y divide-line max-h-52 overflow-y-auto bg-white">
          {results.map((r, i) => (
            <button key={i} onClick={() => pick(r)} className="w-full text-left px-3 py-1.5 hover:bg-canvas flex items-center gap-2">
              {r.type === "country" ? <Globe className="w-3.5 h-3.5 text-slate-400 shrink-0" /> : <MapPin className="w-3.5 h-3.5 text-brand-600 shrink-0" />}
              <div className="min-w-0">
                <p className="text-xs font-semibold text-ink-900 truncate">{r.name} <span className="font-normal text-[10px] text-slate-400">{r.type === "country" ? "Country" : "+ radius"}</span></p>
                {r.context && <p className="text-[10px] text-slate-400 leading-tight truncate">{r.context}</p>}
              </div>
            </button>
          ))}
        </div>
      )}

      {/* radius areas — ONE map with every circle (overlaps visible), then a
          compact row per area (colour-matched to the map) with its own slider */}
      {radiusItems.length > 0 && (
        <RadiusMap points={radiusItems.map((l, i) => ({ lat: l.lat!, lng: l.lng!, radius: l.radius ?? 10, name: l.name, color: RADIUS_COLORS[i % RADIUS_COLORS.length] }))} />
      )}
      {radiusItems.map((l, i) => (
        <div key={l.id} className="rounded-control border border-line p-2.5 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-bold text-ink-900 flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: RADIUS_COLORS[i % RADIUS_COLORS.length] }} /> {l.name}</p>
              {l.context && <p className="text-[10px] text-slate-400 truncate pl-4">{l.context}</p>}
            </div>
            <button onClick={() => remove(l.id)} className="text-[11px] font-bold text-red-500 hover:text-red-600 shrink-0">Remove</button>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-ink-700 font-semibold whitespace-nowrap">Radius</span>
            <input type="range" min={1} max={80} value={l.radius ?? 10} onChange={e => setRadius(l.id, Number(e.target.value))} className="flex-1 accent-brand-700" />
            <span className="text-brand-700 font-bold w-12 text-right">{l.radius ?? 10} km</span>
          </div>
        </div>
      ))}

      {countryItems.length > 0 && radiusItems.length > 0 && (
        <p className="text-[11px] text-amber-600">You have a whole country and specific areas selected — Meta will target <b>both</b>. Remove the country to target only the pinned areas.</p>
      )}
      {locations.length === 0 && <p className="text-[11px] text-slate-400">Add at least one location.</p>}
    </div>
  );
}

// Guided 4-step Click-to-WhatsApp campaign builder. Everything is created
// PAUSED by default — nothing spends until explicitly launched live.
const OBJECTIVES: { key: "OUTCOME_ENGAGEMENT" | "OUTCOME_SALES" | "OUTCOME_LEADS" | "OUTCOME_TRAFFIC" | "OUTCOME_AWARENESS"; label: string; hint: string }[] = [
  { key: "OUTCOME_ENGAGEMENT", label: "Engagement", hint: "Most WhatsApp chats — best for lead gen (recommended)" },
  { key: "OUTCOME_LEADS", label: "Leads", hint: "Optimise for people likely to become leads" },
  { key: "OUTCOME_SALES", label: "Sales", hint: "Optimise for people likely to convert / buy" },
  { key: "OUTCOME_TRAFFIC", label: "Traffic", hint: "Cheapest clicks into WhatsApp — high volume, lower intent" },
  { key: "OUTCOME_AWARENESS", label: "Awareness", hint: "Maximum reach — brand visibility, not chats" },
];
const BID_STRATEGIES: { key: "LOWEST_COST_WITHOUT_CAP" | "COST_CAP" | "LOWEST_COST_WITH_BID_CAP"; label: string; hint: string; needsAmount: boolean }[] = [
  { key: "LOWEST_COST_WITHOUT_CAP", label: "Highest volume", hint: "Get the most results for your budget (recommended)", needsAmount: false },
  { key: "COST_CAP", label: "Cost per result goal", hint: "Meta keeps your average cost per result around a target", needsAmount: true },
  { key: "LOWEST_COST_WITH_BID_CAP", label: "Bid cap", hint: "Hard limit on what you bid in each auction (advanced)", needsAmount: true },
];
const SPECIAL_CATS: [string, string][] = [
  ["CREDIT", "Credit"], ["EMPLOYMENT", "Employment"], ["HOUSING", "Housing"],
  ["FINANCIAL_PRODUCTS_SERVICES", "Financial products & services"], ["ISSUES_ELECTIONS_POLITICS", "Social issues, elections or politics"],
];
const AD_PLATFORMS: [string, string][] = [["facebook", "Facebook"], ["instagram", "Instagram"], ["messenger", "Messenger"], ["audience_network", "Audience Network"]];
// Placement positions per platform (Meta facebook_positions / instagram_positions / …).
const PLATFORM_POSITIONS: Record<string, [string, string][]> = {
  facebook: [["feed", "Feed"], ["facebook_reels", "Reels"], ["story", "Stories"], ["video_feeds", "Video feeds"], ["marketplace", "Marketplace"], ["instream_video", "In-stream video"], ["right_hand_column", "Right column"], ["search", "Search"]],
  instagram: [["stream", "Feed"], ["story", "Stories"], ["reels", "Reels"], ["explore", "Explore"], ["profile_feed", "Profile feed"]],
  messenger: [["messenger_home", "Inbox"], ["story", "Stories"]],
  audience_network: [["classic", "Native & banner"], ["rewarded_video", "Rewarded video"]],
};
const allPositions = (platform: string) => (PLATFORM_POSITIONS[platform] ?? []).map(([v]) => v);
const CONVERSION_LOCATIONS: { key: "WHATSAPP" | "MESSENGER" | "WEBSITE" | "INSTANT_FORM"; label: string; hint: string }[] = [
  { key: "WHATSAPP", label: "WhatsApp", hint: "Chat opens with your number" },
  { key: "WEBSITE", label: "Website", hint: "Send people to your site / landing page" },
  { key: "INSTANT_FORM", label: "Instant form", hint: "Collect leads in a native Meta form" },
  { key: "MESSENGER", label: "Messenger", hint: "Chat opens in Messenger" },
];
const WEB_CTAS: [string, string][] = [["LEARN_MORE", "Learn more"], ["SIGN_UP", "Sign up"], ["APPLY_NOW", "Apply now"], ["GET_OFFER", "Get offer"], ["BOOK_TRAVEL", "Book now"], ["DOWNLOAD", "Download"], ["SHOP_NOW", "Shop now"], ["CONTACT_US", "Contact us"], ["SUBSCRIBE", "Subscribe"]];
const PIXEL_EVENTS: [string, string][] = [["LEAD", "Lead"], ["COMPLETE_REGISTRATION", "Complete registration"], ["PURCHASE", "Purchase"], ["ADD_TO_CART", "Add to cart"], ["INITIATED_CHECKOUT", "Initiated checkout"], ["CONTACT", "Contact"], ["SUBMIT_APPLICATION", "Submit application"], ["SCHEDULE", "Schedule"], ["VIEW_CONTENT", "View content"]];
// Performance goals (optimization_goal) Meta allows per conversion location.
// First entry is the recommended default.
const PERF_GOALS = (destination: string, hasPixel: boolean): [string, string][] => {
  if (destination === "WHATSAPP" || destination === "MESSENGER")
    return [["CONVERSATIONS", "Maximise conversations"], ["LINK_CLICKS", "Maximise link clicks"], ["REACH", "Maximise reach"], ["IMPRESSIONS", "Maximise impressions"]];
  if (destination === "INSTANT_FORM")
    return [["LEAD_GENERATION", "Maximise leads"]];
  const base: [string, string][] = [["LANDING_PAGE_VIEWS", "Maximise landing-page views"], ["LINK_CLICKS", "Maximise link clicks"], ["REACH", "Maximise reach"], ["IMPRESSIONS", "Maximise impressions"]];
  return hasPixel ? [["OFFSITE_CONVERSIONS", "Maximise conversions"], ...base] : base;
};

// Downscale large images in the browser before upload. Serverless functions cap
// the request body (~4.5MB) — a big PNG would fail there — and Meta recommends
// 1080px anyway. Small images pass through untouched; non-images (video) too.
async function prepImage(f: File): Promise<File> {
  if (!f.type.startsWith("image/") || f.size <= 1_200_000) return f;
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = URL.createObjectURL(f);
    });
    const scale = Math.min(1, 1080 / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement("canvas"); canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d"); if (!ctx) return f;
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h);   // flatten transparency for JPEG
    ctx.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob | null>(res => canvas.toBlob(res, "image/jpeg", 0.9));
    return blob && blob.size < f.size ? new File([blob], f.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" }) : f;
  } catch { return f; }
}

function CreateAdBuilder({ currency, hasPage, campaigns = [], onClose, onCreated, draftId: initialDraftId, draftData }: { currency: string; hasPage: boolean; campaigns?: { id: string; name: string; objective: string; dailyBudget: number | null }[]; onClose: () => void; onCreated: () => void; draftId?: string | null; draftData?: Record<string, unknown> | null }) {
  const TOTAL = 5;
  const [step, setStep] = useState(1);
  // "existing" → add an ad set to an already-created campaign (multiple ad sets per
  // campaign). The campaign's objective is inherited; its budget mode (CBO/ABO) too.
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [intoCampaignId, setIntoCampaignId] = useState("");
  const [name, setName] = useState("");
  const [objective, setObjective] = useState<typeof OBJECTIVES[number]["key"]>("OUTCOME_ENGAGEMENT");
  const [optGoal, setOptGoal] = useState("");
  const [destination, setDestination] = useState<"WHATSAPP" | "MESSENGER" | "WEBSITE" | "INSTANT_FORM">("WHATSAPP");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [pixelId, setPixelId] = useState("");
  const [conversionEvent, setConversionEvent] = useState("LEAD");
  const [leadFormId, setLeadFormId] = useState("");
  const [ctaType, setCtaType] = useState("LEARN_MORE");
  const [pixels, setPixels] = useState<{ id: string; name: string }[]>([]);
  const [leadForms, setLeadForms] = useState<{ id: string; name: string; status: string }[]>([]);
  // In-app Instant Form builder (create a lead form without leaving the portal).
  const [showFormBuilder, setShowFormBuilder] = useState(false);
  const [formName, setFormName] = useState("");
  const [formPrivacyUrl, setFormPrivacyUrl] = useState("");
  const [formFields, setFormFields] = useState<string[]>(["FULL_NAME", "EMAIL", "PHONE"]);
  const [creatingForm, setCreatingForm] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [specialCats, setSpecialCats] = useState<string[]>([]);
  const [budgetLevel, setBudgetLevel] = useState<"adset" | "campaign">("adset");
  const [budgetType, setBudgetType] = useState<"daily" | "lifetime">("daily");
  const [budget, setBudget] = useState("500");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [bidStrategy, setBidStrategy] = useState<typeof BID_STRATEGIES[number]["key"]>("LOWEST_COST_WITHOUT_CAP");
  const [bidAmount, setBidAmount] = useState("");
  const [locations, setLocations] = useState<LocationItem[]>([DEFAULT_LOCATION]);
  const [flows, setFlows] = useState<{ id: string; name: string; active: boolean }[]>([]);
  const [flowId, setFlowId] = useState("");
  const [flowScope, setFlowScope] = useState<"campaign" | "ad">("campaign");
  const [interests, setInterests] = useState<TargetItem[]>([]);
  const [languages, setLanguages] = useState<TargetItem[]>([]);
  const [ageMin, setAgeMin] = useState(18);
  const [ageMax, setAgeMax] = useState(55);
  const [gender, setGender] = useState<"all" | "men" | "women">("all");
  const [advantage, setAdvantage] = useState(true);
  const [placements, setPlacements] = useState<"advantage" | "manual">("advantage");
  const [platforms, setPlatforms] = useState<string[]>(["facebook", "instagram"]);
  const [positions, setPositions] = useState<Record<string, string[]>>({ facebook: allPositions("facebook"), instagram: allPositions("instagram") });
  const togglePlatform = (k: string) => setPlatforms(p => {
    if (p.includes(k)) { setPositions(pos => { const n = { ...pos }; delete n[k]; return n; }); return p.filter(x => x !== k); }
    setPositions(pos => ({ ...pos, [k]: allPositions(k) }));      // enable → all positions on by default
    return [...p, k];
  });
  const togglePosition = (platform: string, value: string) => setPositions(pos => {
    const cur = pos[platform] ?? allPositions(platform);
    const next = cur.includes(value) ? cur.filter(v => v !== value) : [...cur, value];
    return { ...pos, [platform]: next.length ? next : cur };   // keep at least one
  });
  const [customAudiences, setCustomAudiences] = useState<{ id: string; name: string; count: number | null }[]>([]);
  const [includeAuds, setIncludeAuds] = useState<string[]>([]);
  const [excludeAuds, setExcludeAuds] = useState<string[]>([]);
  const [primaryText, setPrimaryText] = useState("");
  const [headline, setHeadline] = useState("");
  const [description, setDescription] = useState("");
  const [urlTags, setUrlTags] = useState("");
  const [creativeFormat, setCreativeFormat] = useState<"single" | "video" | "carousel">("single");
  const [imageHash, setImageHash] = useState<string | null>(null);
  const [imageName, setImageName] = useState("");
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [videoId, setVideoId] = useState<string | null>(null);
  const [videoName, setVideoName] = useState("");
  const [videoPreview, setVideoPreview] = useState<string | null>(null);
  const [cards, setCards] = useState<{ imageHash: string | null; imageName: string; imagePreview: string | null; headline: string; description: string }[]>([
    { imageHash: null, imageName: "", imagePreview: null, headline: "", description: "" },
    { imageHash: null, imageName: "", imagePreview: null, headline: "", description: "" },
  ]);
  const [cardUploading, setCardUploading] = useState<number | null>(null);
  // Extra creatives — each launches as its own ad in the SAME ad set (a creative
  // test). Creative 1 above is the primary (full-featured, live-previewed); these
  // support the same formats: single image, video, or carousel.
  const [extraCreatives, setExtraCreatives] = useState<{ format: "single" | "video" | "carousel"; imageHash: string | null; imageName: string; imagePreview: string | null; videoId: string | null; videoName: string; videoPreview: string | null; cards: { imageHash: string | null; imageName: string; imagePreview: string | null; headline: string; description: string }[]; cardUploading: number | null; primaryText: string; headline: string; description: string; uploading: boolean }[]>([]);
  const setExtra = (i: number, patch: Partial<typeof extraCreatives[number]>) => setExtraCreatives(cs => cs.map((c, x) => x === i ? { ...c, ...patch } : c));
  const blankCard = () => ({ imageHash: null, imageName: "", imagePreview: null, headline: "", description: "" });
  const newExtraCreative = () => ({ format: "single" as const, imageHash: null, imageName: "", imagePreview: null, videoId: null, videoName: "", videoPreview: null, cards: [blankCard(), blankCard()], cardUploading: null, primaryText: "", headline: "", description: "", uploading: false });
  const [placement, setPlacement] = useState<string>("fb_feed");
  const [previewIdx, setPreviewIdx] = useState(0);   // which creative the preview pane shows (0 = primary)
  const [realPreviews, setRealPreviews] = useState<{ key: string; label: string; html: string }[] | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  const [estimate, setEstimate] = useState<{ lower?: number; upper?: number } | null>(null);
  const [estimateLoading, setEstimateLoading] = useState(false);
  const [estimateErr, setEstimateErr] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [activate, setActivate] = useState(false);
  const [advantageCreative, setAdvantageCreative] = useState(true);   // Advantage+ creative — Meta auto-enhances per placement
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Campaigns created in THIS session — so a just-made campaign is instantly
  // selectable for another ad set without waiting for Meta's list to refresh.
  const [localCampaigns, setLocalCampaigns] = useState<{ id: string; name: string; objective: string; dailyBudget: number | null }[]>([]);
  // Success screen after a create — offers "add another ad set to this campaign".
  const [done, setDone] = useState<{ campaignId: string; campaignName: string; cbo: boolean; wasNew: boolean } | null>(null);
  const sym = currency === "INR" ? "₹" : currency ? currency + " " : "";
  const bidNeedsAmount = BID_STRATEGIES.find(b => b.key === bidStrategy)?.needsAmount ?? false;
  useEffect(() => { fetch("/api/admin/meta/audiences").then(r => r.json()).then(d => { setCustomAudiences(d.audiences ?? []); setPixels(d.pixels ?? []); setLeadForms(d.leadForms ?? []); }).catch(() => {}); }, []);
  useEffect(() => { fetch("/api/admin/flows").then(r => r.json()).then(d => setFlows((d.flows ?? []).filter((f: { active: boolean }) => f.active))).catch(() => {}); }, []);
  const toIso = (d: string, end = false) => d ? new Date(`${d}T${end ? "23:59" : "00:00"}:00`).toISOString() : null;

  // ── Draft auto-save ── snapshot the whole form so a refresh never loses work
  // (and never launches the ad — drafts only become live when you hit Create).
  const [draftId, setDraftId] = useState<string | null>(initialDraftId ?? null);
  const restoredRef = useRef(false);
  // Restore a resumed draft once on mount.
  useEffect(() => {
    if (restoredRef.current || !draftData) return;
    restoredRef.current = true;
    const d = draftData as Record<string, unknown>;
    const S = <T,>(v: unknown, set: (x: T) => void) => { if (v !== undefined && v !== null) set(v as T); };
    S(d.step, setStep);
    S(d.name, setName); S(d.objective, setObjective); S(d.optGoal, setOptGoal); S(d.destination, setDestination); S(d.websiteUrl, setWebsiteUrl);
    S(d.pixelId, setPixelId); S(d.conversionEvent, setConversionEvent); S(d.leadFormId, setLeadFormId); S(d.ctaType, setCtaType);
    S(d.specialCats, setSpecialCats); S(d.budgetLevel, setBudgetLevel); S(d.budgetType, setBudgetType); S(d.budget, setBudget);
    S(d.startDate, setStartDate); S(d.endDate, setEndDate); S(d.bidStrategy, setBidStrategy); S(d.bidAmount, setBidAmount);
    S(d.locations, setLocations); S(d.interests, setInterests); S(d.languages, setLanguages); S(d.ageMin, setAgeMin); S(d.ageMax, setAgeMax);
    S(d.gender, setGender); S(d.advantage, setAdvantage); S(d.placements, setPlacements); S(d.platforms, setPlatforms); S(d.positions, setPositions);
    S(d.includeAuds, setIncludeAuds); S(d.excludeAuds, setExcludeAuds); S(d.primaryText, setPrimaryText); S(d.headline, setHeadline);
    S(d.description, setDescription); S(d.urlTags, setUrlTags); S(d.creativeFormat, setCreativeFormat); S(d.imageHash, setImageHash);
    S(d.imageName, setImageName); S(d.videoId, setVideoId); S(d.videoName, setVideoName); S(d.flowId, setFlowId); S(d.flowScope, setFlowScope);
    S(d.advantageCreative, setAdvantageCreative);
    const draftCards = Array.isArray(d.cards) ? d.cards as { imageHash: string | null; imageName: string; headline: string; description: string }[] : [];
    if (draftCards.length) setCards(draftCards.map(c => ({ ...c, imagePreview: null })));
    type DraftExtra = { format: "single" | "video" | "carousel"; imageHash: string | null; imageName: string; videoId: string | null; videoName: string; cards?: { imageHash: string | null; imageName: string; headline: string; description: string }[]; primaryText: string; headline: string; description: string };
    const draftExtra = Array.isArray(d.extraCreatives) ? d.extraCreatives as DraftExtra[] : [];
    if (draftExtra.length) setExtraCreatives(draftExtra.map(ec => ({ ...ec, imagePreview: null, videoPreview: null, uploading: false, cardUploading: null, cards: (ec.cards ?? [blankCard(), blankCard()]).map(c => ({ ...c, imagePreview: null })) })));
    // The upload preview blob is gone on reopen — re-fetch Meta-hosted URLs from
    // the saved hashes so the restored image(s) show again.
    void (async () => {
      const hashes = [d.imageHash as string | undefined, ...draftCards.map(c => c.imageHash ?? undefined), ...draftExtra.map(ec => ec.imageHash ?? undefined), ...draftExtra.flatMap(ec => (ec.cards ?? []).map(c => c.imageHash ?? undefined))].filter(Boolean) as string[];
      if (hashes.length) {
        const res = await fetch(`/api/admin/meta/media?hashes=${hashes.join(",")}`).then(r => r.json()).catch(() => null);
        const urls: Record<string, string> = res?.urls ?? {};
        if (d.imageHash && urls[d.imageHash as string]) setImagePreview(urls[d.imageHash as string]);
        if (draftCards.length) setCards(cs => cs.map((c, i) => { const h = draftCards[i]?.imageHash; return h && urls[h] ? { ...c, imagePreview: urls[h] } : c; }));
        if (draftExtra.length) setExtraCreatives(cs => cs.map((c, i) => ({
          ...c,
          imagePreview: (draftExtra[i]?.imageHash && urls[draftExtra[i]!.imageHash!]) ? urls[draftExtra[i]!.imageHash!] : c.imagePreview,
          cards: c.cards.map((cc, y) => { const h = draftExtra[i]?.cards?.[y]?.imageHash; return h && urls[h] ? { ...cc, imagePreview: urls[h] } : cc; }),
        })));
      }
      if (d.videoId) {
        const res = await fetch(`/api/admin/meta/media?videoId=${d.videoId}`).then(r => r.json()).catch(() => null);
        if (res?.thumb) setVideoPreview(res.thumb as string);
      }
    })();
  }, []);

  const serialize = (): Record<string, unknown> => ({
    step,
    name, objective, optGoal, destination, websiteUrl, pixelId, conversionEvent, leadFormId, ctaType, specialCats,
    budgetLevel, budgetType, budget, startDate, endDate, bidStrategy, bidAmount,
    locations, interests, languages, ageMin, ageMax, gender, advantage, placements, platforms, positions, includeAuds, excludeAuds,
    primaryText, headline, description, urlTags, creativeFormat, imageHash, imageName, videoId, videoName,
    cards: cards.map(c => ({ imageHash: c.imageHash, imageName: c.imageName, headline: c.headline, description: c.description })),
    extraCreatives: extraCreatives.map(ec => ({ format: ec.format, imageHash: ec.imageHash, imageName: ec.imageName, videoId: ec.videoId, videoName: ec.videoName, cards: ec.cards.map(c => ({ imageHash: c.imageHash, imageName: c.imageName, headline: c.headline, description: c.description })), primaryText: ec.primaryText, headline: ec.headline, description: ec.description })),
    advantageCreative,
    flowId, flowScope,
  });

  // Debounced auto-save once there's something worth keeping.
  useEffect(() => {
    if (creating) return;
    const hasContent = name.trim() || headline.trim() || primaryText.trim() || imageHash || videoId;
    if (!hasContent) return;
    const t = setTimeout(async () => {
      const d = await fetch("/api/admin/meta/drafts", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: draftId, name: name.trim() || "Untitled ad", data: serialize() }),
      }).then(r => r.json()).catch(() => null);
      if (d?.id && !draftId) setDraftId(d.id);
    }, 1500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, name, objective, optGoal, destination, websiteUrl, pixelId, conversionEvent, leadFormId, ctaType, specialCats, budgetLevel, budgetType, budget, startDate, endDate, bidStrategy, bidAmount, locations, interests, languages, ageMin, ageMax, gender, advantage, placements, platforms, positions, includeAuds, excludeAuds, primaryText, headline, description, urlTags, creativeFormat, imageHash, imageName, videoId, videoName, cards, extraCreatives, advantageCreative, flowId, flowScope]);

  // Every upload sets an optimistic preview first. If the request fails (no hash
  // back, or a network / non-JSON error), we REVERT that preview and surface the
  // error — so a visible thumbnail always means the hash actually saved.
  async function uploadImage(f: File) {
    setUploading(true); setErr(null);
    setImagePreview(URL.createObjectURL(f));          // instant local preview
    try {
      const fd = new FormData(); fd.append("file", await prepImage(f));
      const d = await fetch("/api/admin/meta/media", { method: "POST", body: fd }).then(r => r.json());
      if (d.imageHash) { setImageHash(d.imageHash); setImageName(f.name); }
      else { setErr(d.error || "Image upload failed — please try again."); setImagePreview(null); }
    } catch { setErr("Image upload failed — please try again."); setImagePreview(null); }
    finally { setUploading(false); }
  }

  async function uploadVideo(f: File) {
    setUploading(true); setErr(null);
    setVideoPreview(URL.createObjectURL(f));          // instant local preview
    try {
      const fd = new FormData(); fd.append("file", await prepImage(f));
      const d = await fetch("/api/admin/meta/media", { method: "POST", body: fd }).then(r => r.json());
      if (d.videoId) { setVideoId(d.videoId); setVideoName(f.name); }
      else { setErr(d.error || "Video upload failed — please try again."); setVideoPreview(null); }
    } catch { setErr("Video upload failed — please try again."); setVideoPreview(null); }
    finally { setUploading(false); }
  }

  async function uploadCardImage(i: number, f: File) {
    setCardUploading(i); setErr(null);
    setCards(cs => cs.map((c, x) => x === i ? { ...c, imagePreview: URL.createObjectURL(f) } : c));
    try {
      const fd = new FormData(); fd.append("file", await prepImage(f));
      const d = await fetch("/api/admin/meta/media", { method: "POST", body: fd }).then(r => r.json());
      if (d.imageHash) setCards(cs => cs.map((c, x) => x === i ? { ...c, imageHash: d.imageHash, imageName: f.name } : c));
      else { setErr(d.error || "Card image upload failed — please try again."); setCards(cs => cs.map((c, x) => x === i ? { ...c, imagePreview: null } : c)); }
    } catch { setErr("Card image upload failed — please try again."); setCards(cs => cs.map((c, x) => x === i ? { ...c, imagePreview: null } : c)); }
    finally { setCardUploading(null); }
  }

  // Upload media for an extra creative (image or video), by index.
  async function uploadExtraMedia(i: number, f: File, kind: "image" | "video") {
    setExtra(i, { uploading: true, ...(kind === "image" ? { imagePreview: URL.createObjectURL(f) } : { videoPreview: URL.createObjectURL(f) }) });
    setErr(null);
    try {
      const fd = new FormData(); fd.append("file", await prepImage(f));
      const d = await fetch("/api/admin/meta/media", { method: "POST", body: fd }).then(r => r.json());
      if (kind === "image" && d.imageHash) setExtra(i, { imageHash: d.imageHash, imageName: f.name });
      else if (kind === "video" && d.videoId) setExtra(i, { videoId: d.videoId, videoName: f.name });
      else { setErr(d.error || "Upload failed — please try again."); setExtra(i, kind === "image" ? { imagePreview: null } : { videoPreview: null }); }
    } catch { setErr("Upload failed — please try again."); setExtra(i, kind === "image" ? { imagePreview: null } : { videoPreview: null }); }
    finally { setExtra(i, { uploading: false }); }
  }

  // Upload a carousel-card image for an extra creative (creative index + card index).
  async function uploadExtraCardImage(ci: number, cardIdx: number, f: File) {
    setExtraCreatives(cs => cs.map((c, x) => x === ci ? { ...c, cardUploading: cardIdx, cards: c.cards.map((cc, y) => y === cardIdx ? { ...cc, imagePreview: URL.createObjectURL(f) } : cc) } : c));
    setErr(null);
    const clearPreview = () => setExtraCreatives(cs => cs.map((c, x) => x === ci ? { ...c, cards: c.cards.map((cc, y) => y === cardIdx ? { ...cc, imagePreview: null } : cc) } : c));
    try {
      const fd = new FormData(); fd.append("file", await prepImage(f));
      const d = await fetch("/api/admin/meta/media", { method: "POST", body: fd }).then(r => r.json());
      if (d.imageHash) setExtraCreatives(cs => cs.map((c, x) => x === ci ? { ...c, cards: c.cards.map((cc, y) => y === cardIdx ? { ...cc, imageHash: d.imageHash, imageName: f.name } : cc) } : c));
      else { setErr(d.error || "Card image upload failed — please try again."); clearPreview(); }
    } catch { setErr("Card image upload failed — please try again."); clearPreview(); }
    finally { setExtraCreatives(cs => cs.map((c, x) => x === ci ? { ...c, cardUploading: null } : c)); }
  }

  async function create() {
    setCreating(true); setErr(null);
    try {
      const d = await fetch("/api/admin/meta/create", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          campaignId: intoCampaignId || undefined,
          name: name.trim(), objective, conversionLocation: destination, specialAdCategories: specialCats,
          websiteUrl: websiteUrl.trim() || null, pixelId: pixelId || null, conversionEvent: conversionEvent || null,
          leadFormId: leadFormId || null, ctaType,
          budgetLevel, budgetType, budget: Number(budget),
          startTime: toIso(startDate), endTime: toIso(endDate, true),
          bidStrategy, bidAmount: bidNeedsAmount ? Number(bidAmount) : null,
          optimizationGoal: effectiveGoal,
          placements, publisherPlatforms: platforms, activate,
          positions: placements === "manual" ? Object.fromEntries(platforms.map(p => [p, positions[p]?.length ? positions[p] : allPositions(p)])) : {},
          targeting: {
            countries: locations.filter(l => l.kind === "country").map(l => l.countryCode!).filter(Boolean),
            customLocations: locations.filter(l => l.kind === "radius").map(l => ({ lat: l.lat!, lng: l.lng!, radius: l.radius ?? 10, name: l.name })),
            ageMin, ageMax,
            genders: gender === "men" ? [1] : gender === "women" ? [2] : [],
            interests: interests.map(i => ({ id: i.key, name: i.name })),
            locales: languages.map(l => Number(l.key)).filter(Boolean),
            customAudiences: includeAuds.map(id => ({ id })),
            excludedCustomAudiences: excludeAuds.map(id => ({ id })),
            advantageAudience: advantage,
          },
          // Primary creative first, then any extra variants — each becomes its own
          // ad in the one ad set (a creative test).
          creatives: [
            {
              format: creativeFormat,
              imageHash, videoId,
              cards: creativeFormat === "carousel" ? cards.map(c => ({ imageHash: c.imageHash, headline: c.headline.trim(), description: c.description.trim() })) : undefined,
              primaryText: primaryText.trim(), headline: headline.trim(), description: description.trim(), urlTags: urlTags.trim(),
            },
            ...extraCreatives.map(ec => ({
              format: ec.format,
              imageHash: ec.format === "single" ? ec.imageHash : null,
              videoId: ec.format === "video" ? ec.videoId : null,
              cards: ec.format === "carousel" ? ec.cards.map(c => ({ imageHash: c.imageHash, headline: c.headline.trim(), description: c.description.trim() })) : undefined,
              primaryText: ec.primaryText.trim(), headline: ec.headline.trim(), description: ec.description.trim(), urlTags: urlTags.trim(),
            })),
          ],
          advantageCreative,
          flowId: destination === "WHATSAPP" && flowId ? flowId : null, flowScope,
        }),
      }).then(r => r.json());
      if (d.success) {
        if (draftId) { await fetch(`/api/admin/meta/drafts?id=${draftId}`, { method: "DELETE" }).catch(() => {}); setDraftId(null); }
        if (d.campaignId) {
          // What campaign did this ad set land in, and is it CBO (shared budget)?
          const cbo = addingToExisting ? existingCbo : budgetLevel === "campaign";
          const cName = addingToExisting ? intoCampaign!.name : name.trim();
          const cBudget = addingToExisting ? intoCampaign!.dailyBudget : (budgetLevel === "campaign" ? Number(budget) : null);
          setLocalCampaigns(prev => prev.some(c => c.id === d.campaignId)
            ? prev
            : [{ id: d.campaignId as string, name: cName, objective, dailyBudget: cBudget }, ...prev]);
          setDone({ campaignId: d.campaignId as string, campaignName: cName, cbo, wasNew: !addingToExisting });
        } else onCreated();
      } else setErr(d.error || "Creation failed");
    } finally { setCreating(false); }
  }

  // After a create, build another ad set under the SAME campaign — inherit its
  // goal + budget mode, clear the ad-set-specific fields, jump back to step 1.
  function addAnotherAdSet(campaignId: string) {
    const c = allCampaigns.find(x => x.id === campaignId);
    setMode("existing"); setIntoCampaignId(campaignId);
    if (c) { setObjective(c.objective as typeof OBJECTIVES[number]["key"]); setBudgetLevel(c.dailyBudget != null ? "campaign" : "adset"); }
    setName("");
    setPrimaryText(""); setHeadline(""); setDescription(""); setUrlTags("");
    setCreativeFormat("single");
    setImageHash(null); setImageName(""); setImagePreview(null);
    setVideoId(null); setVideoName(""); setVideoPreview(null);
    setCards([{ imageHash: null, imageName: "", imagePreview: null, headline: "", description: "" }, { imageHash: null, imageName: "", imagePreview: null, headline: "", description: "" }]);
    setExtraCreatives([]);
    setInterests([]); setLanguages([]); setLocations([DEFAULT_LOCATION]);
    setIncludeAuds([]); setExcludeAuds([]);
    setRealPreviews(null); setEstimate(null); setEstimateErr(null);
    setActivate(false); setErr(null); setDone(null); setStep(1);
  }

  // Enough uploaded for Meta to render a real preview?
  const mediaReady = creativeFormat === "single" ? !!imageHash : creativeFormat === "video" ? !!videoId : cards.filter(c => c.imageHash).length >= 2;
  // Debounced live preview straight from Meta — the exact render each placement shows.
  useEffect(() => {
    if (step !== 4 || !mediaReady || !headline.trim() || !primaryText.trim()) { setRealPreviews(null); return; }
    const handle = setTimeout(async () => {
      setPreviewLoading(true); setPreviewErr(null);
      try {
        const d = await fetch("/api/admin/meta/preview", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            objective, conversionLocation: destination,
            websiteUrl: websiteUrl.trim() || null, pixelId: pixelId || null, conversionEvent: conversionEvent || null, leadFormId: leadFormId || null, ctaType,
            creative: {
              format: creativeFormat, imageHash, videoId,
              cards: creativeFormat === "carousel" ? cards.map(c => ({ imageHash: c.imageHash, headline: c.headline.trim(), description: c.description.trim() })) : undefined,
              primaryText: primaryText.trim(), headline: headline.trim(), description: description.trim(), urlTags: urlTags.trim(),
            },
          }),
        }).then(r => r.json());
        if (d.previews?.length) {
          setRealPreviews(d.previews);
          setPlacement(p => d.previews.some((x: { key: string }) => x.key === p) ? p : d.previews[0].key);
        } else { setRealPreviews(null); setPreviewErr(d.error || "Preview unavailable"); }
      } catch { setPreviewErr("Preview unavailable"); } finally { setPreviewLoading(false); }
    }, 900);
    return () => clearTimeout(handle);
     
  }, [step, mediaReady, creativeFormat, imageHash, videoId, cards, primaryText, headline, description, urlTags, destination, objective, websiteUrl, ctaType, pixelId, conversionEvent, leadFormId]);

  // Debounced audience-size estimate from Meta — shown on the audience step.
  useEffect(() => {
    if (step !== 3 || locations.length === 0) { return; }
    const handle = setTimeout(async () => {
      setEstimateLoading(true); setEstimateErr(null);
      try {
        const d = await fetch("/api/admin/meta/estimate", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            objective, conversionLocation: destination,
            websiteUrl: websiteUrl.trim() || null, pixelId: pixelId || null, conversionEvent: conversionEvent || null, leadFormId: leadFormId || null, ctaType,
            optimizationGoal: effectiveGoal,
            placements, publisherPlatforms: platforms,
            positions: placements === "manual" ? Object.fromEntries(platforms.map(p => [p, positions[p]?.length ? positions[p] : allPositions(p)])) : {},
            targeting: {
              countries: locations.filter(l => l.kind === "country").map(l => l.countryCode!).filter(Boolean),
              customLocations: locations.filter(l => l.kind === "radius").map(l => ({ lat: l.lat!, lng: l.lng!, radius: l.radius ?? 10, name: l.name })),
              ageMin, ageMax,
              genders: gender === "men" ? [1] : gender === "women" ? [2] : [],
              interests: interests.map(i => ({ id: i.key, name: i.name })),
              locales: languages.map(l => Number(l.key)).filter(Boolean),
              customAudiences: includeAuds.map(id => ({ id })),
              excludedCustomAudiences: excludeAuds.map(id => ({ id })),
              advantageAudience: advantage,
            },
          }),
        }).then(r => r.json());
        if (d.lower != null || d.upper != null) { setEstimate({ lower: d.lower, upper: d.upper }); }
        else { setEstimate(null); setEstimateErr(d.error || "Estimate unavailable"); }
      } catch { setEstimateErr("Estimate unavailable"); } finally { setEstimateLoading(false); }
    }, 700);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, locations, interests, languages, ageMin, ageMax, gender, advantage, includeAuds, excludeAuds, placements, platforms, positions, objective, optGoal, pixelId, destination]);

  // Meta's campaigns plus any created this session (so a just-made one is pickable).
  const allCampaigns = localCampaigns.length
    ? [...localCampaigns.filter(lc => !campaigns.some(c => c.id === lc.id)), ...campaigns]
    : campaigns;
  // Adding an ad set to an existing campaign: inherit its objective + budget mode.
  const intoCampaign = mode === "existing" ? (allCampaigns.find(c => c.id === intoCampaignId) ?? null) : null;
  const addingToExisting = !!intoCampaign;
  const existingCbo = !!intoCampaign && intoCampaign.dailyBudget != null;   // campaign-level budget → CBO
  // What (if anything) is stopping this creative from being launch-ready. A
  // carousel's headline lives per-card, so no ad-level headline is required there.
  const creativeIssue = (label: string, c: { format: "single" | "video" | "carousel"; primaryText: string; headline: string; videoId: string | null; cards: { imageHash: string | null; imagePreview: string | null; headline: string }[] }): string | null => {
    if (!c.primaryText.trim()) return `${label}: add the primary text`;
    if (c.format !== "carousel" && !c.headline.trim()) return `${label}: add a headline`;
    if (c.format === "video" && !c.videoId) return `${label}: upload a video`;
    if (c.format === "carousel") {
      if (c.cards.length < 2) return `${label}: add at least 2 cards`;
      for (let k = 0; k < c.cards.length; k++) {
        const cc = c.cards[k];
        const needs: string[] = [];
        // A preview blob without a saved hash = the upload didn't finish/save.
        if (!cc.imageHash) needs.push(cc.imagePreview ? "its image re-uploaded (it didn't finish saving)" : "an image");
        if (!cc.headline.trim()) needs.push("a headline");
        if (needs.length) return `${label}: Card ${k + 1} needs ${needs.join(" and ")}`;
      }
    }
    return null;
  };
  const step4Issue: string | null =
    creativeIssue("Creative 1", { format: creativeFormat, primaryText, headline, videoId, cards })
    ?? extraCreatives.reduce<string | null>((acc, ec, i) => acc ?? creativeIssue(`Creative ${i + 2}`, { format: ec.format, primaryText: ec.primaryText, headline: ec.headline, videoId: ec.videoId, cards: ec.cards }), null);
  const canNext =
    step === 1 ? name.trim().length > 0 && (mode === "new" || !!intoCampaignId)
    : step === 2 ? (existingCbo || Number(budget) > 0) && (budgetType !== "lifetime" || !!endDate) && (!bidNeedsAmount || Number(bidAmount) > 0) && (destination !== "WEBSITE" || websiteUrl.trim().length > 0) && (destination !== "INSTANT_FORM" || !!leadFormId)
    : step === 3 ? locations.length > 0
    : step === 4 ? step4Issue === null
    : true;
  const stepTitle = ["", "Campaign name", "Goal & budget", "Audience", "Ad creative", "Review & launch"][step];
  const field = "space-y-1";
  const lbl = "text-[11px] font-bold text-ink-700";

  // Create a Meta Instant Form in-app, then select it — no trip to Ads Manager.
  async function createForm() {
    if (!formName.trim()) { setFormErr("Give the form a name"); return; }
    if (!/^https?:\/\/\S+/i.test(formPrivacyUrl.trim())) { setFormErr("Add a valid privacy policy URL (https://…)"); return; }
    if (!formFields.length) { setFormErr("Pick at least one field to collect"); return; }
    setCreatingForm(true); setFormErr(null);
    try {
      const d = await fetch("/api/admin/meta/leadforms", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: formName.trim(), fields: formFields, privacyUrl: formPrivacyUrl.trim() }),
      }).then(r => r.json());
      if (d.success && d.id) {
        setLeadForms(fs => [{ id: d.id as string, name: formName.trim(), status: "ACTIVE" }, ...fs]);
        setLeadFormId(d.id as string);
        setShowFormBuilder(false); setFormName(""); setFormPrivacyUrl("");
      } else setFormErr(d.error || "Couldn't create the form — try again.");
    } catch { setFormErr("Couldn't create the form — try again."); }
    finally { setCreatingForm(false); }
  }

  // Performance goal — selectable; valid options depend on the conversion location.
  const goalOpts = PERF_GOALS(destination, !!pixelId);
  const effectiveGoal = optGoal && goalOpts.some(o => o[0] === optGoal) ? optGoal : goalOpts[0][0];
  const perfGoal = (() => {
    const base = goalOpts.find(o => o[0] === effectiveGoal)?.[1] ?? goalOpts[0][1];
    return effectiveGoal === "OFFSITE_CONVERSIONS" ? `${base} · ${PIXEL_EVENTS.find(e => e[0] === conversionEvent)?.[1]}` : base;
  })();
  const ctaLabel =
    destination === "WHATSAPP" ? "Send WhatsApp message"
    : destination === "MESSENGER" ? "Send message"
    : destination === "INSTANT_FORM" ? "Sign up"
    : WEB_CTAS.find(c => c[0] === ctaType)?.[1] ?? "Learn more";

  // Every creative in this ad set, for the preview switcher. #1 is the primary
  // (gets Meta's live render); extras show the built-in mock.
  const previews = [
    { format: creativeFormat, imageUrl: imagePreview, videoUrl: videoPreview, cards: cards.map(c => ({ imageUrl: c.imagePreview, headline: c.headline, description: c.description })), primaryText, headline, description, real: realPreviews, mediaReady },
    ...extraCreatives.map(ec => ({ format: ec.format, imageUrl: ec.imagePreview, videoUrl: ec.videoPreview, cards: ec.format === "carousel" ? ec.cards.map(c => ({ imageUrl: c.imagePreview, headline: c.headline, description: c.description })) : [] as { imageUrl: string | null; headline: string; description: string }[], primaryText: ec.primaryText, headline: ec.headline, description: ec.description, real: null, mediaReady: ec.format === "video" ? !!ec.videoId : ec.format === "carousel" ? ec.cards.filter(c => c.imageHash).length >= 2 : !!ec.imageHash })),
  ];
  const pIdx = Math.min(previewIdx, previews.length - 1);   // clamp if a creative was removed
  const pv = previews[pIdx];

  return (
    <div className="flex gap-6 items-start">
    <div className="flex-1 min-w-0 max-w-2xl space-y-3">
      <button onClick={onClose} className="text-xs font-bold text-brand-700 flex items-center gap-1 hover:gap-1.5 transition-all"><ArrowLeft className="w-3.5 h-3.5" /> Back to campaigns</button>
      {done ? (
        <div className="rounded-card border border-brand-200 bg-brand-50 p-5 space-y-4 max-w-lg">
          <div className="flex items-center gap-2.5">
            <CircleCheck className="w-6 h-6 text-brand-700 shrink-0" />
            <div>
              <h2 className="text-lg font-extrabold text-brand-dark">{done.wasNew ? "Campaign created" : "Ad set added"}</h2>
              <p className="text-xs text-slate-500">{activate ? "It's live now." : "Created paused — preview it, then Resume from the campaign list."}</p>
            </div>
          </div>
          <div className="bg-white rounded-control border border-line px-3 py-2 text-xs">
            <p className="font-bold text-ink-900">{done.campaignName}</p>
            <p className="text-slate-500">{done.cbo ? "Shared campaign budget (CBO) — new ad sets share it." : "Per-ad-set budget (ABO) — each ad set sets its own."}</p>
          </div>
          <p className="text-xs text-slate-600">Want to reach more audiences under this campaign? Add another ad set — it lands in <b>{done.campaignName}</b> and inherits its goal{done.cbo ? " and shared budget" : ""}.</p>
          <div className="flex flex-wrap gap-2">
            <button onClick={() => addAnotherAdSet(done.campaignId)} className="px-4 py-2 rounded-control bg-brand-700 text-white text-xs font-bold flex items-center gap-1.5"><Plus className="w-4 h-4" /> Add another ad set</button>
            <button onClick={onCreated} className="px-4 py-2 rounded-control border border-line bg-white text-xs font-bold text-ink-700 hover:bg-canvas">Done — back to campaigns</button>
          </div>
        </div>
      ) : (<>
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-extrabold text-brand-dark flex items-center gap-2"><Megaphone className="w-5 h-5" /> {addingToExisting ? "New ad set" : "New ad"}</h2>
          <p className="text-[11px] text-slate-400">Step {step} of {TOTAL} — {stepTitle}{addingToExisting ? ` · in ${intoCampaign!.name}` : ""}</p>
        </div>
      </div>
      <div className="flex gap-1">{Array.from({ length: TOTAL }, (_, i) => i + 1).map(s => <div key={s} className={`h-1 flex-1 rounded-full ${s <= step ? "bg-brand-700" : "bg-line"}`} />)}</div>

        {!hasPage && <div className="bg-amber-50 border border-amber-200 rounded-control px-3 py-2 text-xs text-amber-800">Save your Facebook Page ID first (banner on the Ads page) — Click-to-WhatsApp ads run from a Page with your WhatsApp number connected.</div>}

        {step === 1 && (
          <div className="space-y-3">
            {allCampaigns.length > 0 && (
              <div className={field}>
                <p className={lbl}>What are you creating?</p>
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => { setMode("new"); setIntoCampaignId(""); }} className={`text-left rounded-control border p-2.5 transition-colors ${mode === "new" ? "border-brand-500 bg-brand-50" : "border-line hover:border-slate-300"}`}>
                    <p className="text-xs font-bold text-ink-900">New campaign</p>
                    <p className="text-[11px] text-slate-500">Fresh campaign with its first ad set.</p>
                  </button>
                  <button onClick={() => setMode("existing")} className={`text-left rounded-control border p-2.5 transition-colors ${mode === "existing" ? "border-brand-500 bg-brand-50" : "border-line hover:border-slate-300"}`}>
                    <p className="text-xs font-bold text-ink-900">Add ad set to a campaign</p>
                    <p className="text-[11px] text-slate-500">A new audience under an existing campaign.</p>
                  </button>
                </div>
              </div>
            )}
            {mode === "existing" && (
              <div className={field}>
                <p className={lbl}>Campaign to add the ad set to</p>
                <select className={`${inp} w-full`} value={intoCampaignId} onChange={e => {
                  const id = e.target.value; setIntoCampaignId(id);
                  const c = allCampaigns.find(x => x.id === id);
                  if (c) { setObjective(c.objective as typeof OBJECTIVES[number]["key"]); setBudgetLevel(c.dailyBudget != null ? "campaign" : "adset"); }
                }}>
                  <option value="">Choose a campaign…</option>
                  {allCampaigns.map(c => <option key={c.id} value={c.id}>{c.name}{c.dailyBudget != null ? " · CBO" : " · ABO"}</option>)}
                </select>
                <p className="text-[11px] text-slate-400">The ad set inherits this campaign&apos;s goal{existingCbo ? " and shared budget (CBO)" : " (you set this ad set's own budget next)"}.</p>
              </div>
            )}
            <div className={field}>
              <p className={lbl}>{addingToExisting ? "Ad set name" : "Campaign name"} <span className="font-normal text-slate-400">(internal — customers never see it)</span></p>
              <input className={`${inp} w-full`} placeholder={addingToExisting ? "e.g. Retargeting — website visitors" : "e.g. Data Science — June intake"} value={name} onChange={e => setName(e.target.value)} autoFocus />
              <p className="text-[11px] text-slate-400">Name it so you&apos;ll recognise it later in reports — audience + offer is a good pattern.</p>
            </div>
          </div>
        )}

        {step === 2 && <>
          <div className={field}>
            <p className={lbl}>Campaign goal</p>
            {addingToExisting ? (
              <div className="bg-canvas rounded-control px-3 py-2 text-xs text-ink-900"><b>{OBJECTIVES.find(o => o.key === objective)?.label ?? objective}</b> <span className="text-slate-400 font-normal">· inherited from {intoCampaign!.name}</span></div>
            ) : (
              <div className="grid grid-cols-1 gap-1.5">
                {OBJECTIVES.map(o => (
                  <button key={o.key} onClick={() => setObjective(o.key)} className={`text-left rounded-control border p-2.5 transition-colors ${objective === o.key ? "border-brand-500 bg-brand-50" : "border-line hover:border-slate-300"}`}>
                    <p className="text-xs font-bold text-ink-900">{o.label}</p>
                    <p className="text-[11px] text-slate-500">{o.hint}</p>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className={field}>
            <p className={lbl}>Conversion location — where people go after they click</p>
            <div className="grid grid-cols-2 gap-2">
              {CONVERSION_LOCATIONS.map(c => (
                <button key={c.key} onClick={() => setDestination(c.key)} className={`text-left rounded-control border p-2.5 ${destination === c.key ? "border-brand-500 bg-brand-50" : "border-line hover:border-slate-300"}`}>
                  <p className="text-xs font-bold text-ink-900">{c.label}</p>
                  <p className="text-[10px] text-slate-500">{c.hint}</p>
                </button>
              ))}
            </div>
          </div>
          {destination === "WEBSITE" && (
            <div className="rounded-control border border-line p-3 space-y-2">
              <div className={field}>
                <p className={lbl}>Website URL</p>
                <input className={`${inp} w-full`} placeholder="https://yoursite.com/landing" value={websiteUrl} onChange={e => setWebsiteUrl(e.target.value)} />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className={field}>
                  <p className={lbl}>Button</p>
                  <select className={`${inp} w-full`} value={ctaType} onChange={e => setCtaType(e.target.value)}>{WEB_CTAS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                </div>
                <div className={field}>
                  <p className={lbl}>Optimise for (pixel)</p>
                  <select className={`${inp} w-full`} value={pixelId} onChange={e => setPixelId(e.target.value)}>
                    <option value="">Traffic — just clicks/visits</option>
                    {pixels.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </div>
              </div>
              {pixelId && (
                <div className={field}>
                  <p className={lbl}>Conversion event</p>
                  <select className={`${inp} w-full`} value={conversionEvent} onChange={e => setConversionEvent(e.target.value)}>{PIXEL_EVENTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                </div>
              )}
              {pixels.length === 0 && <p className="text-[11px] text-amber-600">No pixels found on this account — the ad will optimise for visits. Install a pixel in Events Manager to optimise for conversions.</p>}
            </div>
          )}
          {destination === "INSTANT_FORM" && (
            <div className="rounded-control border border-line p-3 space-y-2">
              <div className="flex items-center justify-between">
                <p className={lbl}>Lead form</p>
                <button type="button" onClick={() => { setShowFormBuilder(v => !v); setFormErr(null); }} className="text-[11px] font-semibold text-brand-700 hover:underline">
                  {showFormBuilder ? "Cancel" : "＋ Create a new form"}
                </button>
              </div>
              {!showFormBuilder && (leadForms.length === 0
                ? <p className="text-[11px] text-amber-600">No lead forms on your Page yet — tap <b>Create a new form</b> above (or build one in Ads Manager) and it&apos;ll appear here.</p>
                : <select className={`${inp} w-full`} value={leadFormId} onChange={e => setLeadFormId(e.target.value)}>
                    <option value="">Choose a form…</option>
                    {leadForms.map(f => <option key={f.id} value={f.id}>{f.name}{f.status && f.status !== "ACTIVE" ? ` (${f.status})` : ""}</option>)}
                  </select>)}
              {showFormBuilder && (
                <div className="space-y-2 border-t border-line pt-2">
                  <input className={`${inp} w-full`} placeholder="Form name (e.g. Data Science — Enquiry)" value={formName} onChange={e => setFormName(e.target.value)} />
                  <div>
                    <p className="text-[11px] text-ink-500 mb-1">Fields to collect</p>
                    <div className="flex flex-wrap gap-1.5">
                      {([["FULL_NAME", "Name"], ["EMAIL", "Email"], ["PHONE", "Phone"], ["CITY", "City"]] as const).map(([k, l]) => {
                        const on = formFields.includes(k);
                        return <button key={k} type="button" onClick={() => setFormFields(fs => on ? fs.filter(x => x !== k) : [...fs, k])}
                          className={`text-[11px] px-2.5 py-1 rounded-full border transition-colors ${on ? "bg-brand-600 text-white border-brand-600" : "border-line text-ink-600 hover:bg-canvas"}`}>{l}</button>;
                      })}
                    </div>
                  </div>
                  <input className={`${inp} w-full`} placeholder="Privacy policy URL (https://…)" value={formPrivacyUrl} onChange={e => setFormPrivacyUrl(e.target.value)} />
                  {formErr && <p className="text-[11px] text-red-600">{formErr}</p>}
                  <button type="button" disabled={creatingForm} onClick={createForm} className={btnPrimary}>
                    {creatingForm ? "Creating…" : "Create form"}
                  </button>
                  <p className="text-[10px] text-ink-400">Leads submitted here flow into Contacts + your CRM automatically.</p>
                </div>
              )}
            </div>
          )}
          <div className={field}>
            <p className={lbl}>Performance goal <span className="font-normal text-slate-400">(what Meta optimises delivery for)</span></p>
            {goalOpts.length > 1 ? (
              <select className={`${inp} w-full`} value={effectiveGoal} onChange={e => setOptGoal(e.target.value)}>
                {goalOpts.map(([v, l], i) => <option key={v} value={v}>{l}{i === 0 ? " — recommended" : ""}</option>)}
              </select>
            ) : (
              <div className="bg-canvas rounded-control px-3 py-2 text-xs font-bold text-ink-900">{perfGoal}</div>
            )}
          </div>
          {existingCbo ? (
            <div className="bg-canvas rounded-control px-3 py-2 text-[11px] text-slate-500">This campaign uses a shared <b>Advantage campaign budget (CBO)</b> — Meta splits it across ad sets automatically, so this ad set doesn&apos;t take its own budget.</div>
          ) : <>
            <div className="grid grid-cols-2 gap-2">
              <div className={field}>
                <p className={lbl}>Budget control</p>
                {addingToExisting ? (
                  <div className="bg-canvas rounded-control px-3 py-2 text-xs font-bold text-ink-900">Ad-set budget (ABO)</div>
                ) : (
                  <select className={`${inp} w-full`} value={budgetLevel} onChange={e => setBudgetLevel(e.target.value as "adset" | "campaign")}>
                    <option value="adset">Ad-set budget (ABO)</option>
                    <option value="campaign">Campaign budget — Advantage (CBO)</option>
                  </select>
                )}
              </div>
              <div className={field}>
                <p className={lbl}>Budget type</p>
                <select className={`${inp} w-full`} value={budgetType} onChange={e => setBudgetType(e.target.value as "daily" | "lifetime")}>
                  <option value="daily">Daily</option>
                  <option value="lifetime">Lifetime</option>
                </select>
              </div>
            </div>
            {!addingToExisting && <p className="text-[11px] text-slate-400 -mt-1">{budgetLevel === "campaign" ? "CBO: Meta splits one budget across ad sets automatically — best when you add multiple audiences." : "ABO: this ad set gets its own fixed budget — best for tight control."}</p>}
            <div className="grid grid-cols-2 gap-2">
              <div className={field}>
                <p className={lbl}>{budgetType === "lifetime" ? "Total budget" : "Daily budget"} ({currency || "acct currency"})</p>
                <input className={`${inp} w-full`} type="number" min="1" value={budget} onChange={e => setBudget(e.target.value)} />
              </div>
              {budgetType === "lifetime" && (
                <div className={field}>
                  <p className={lbl}>Run until</p>
                  <input className={`${inp} w-full`} type="date" value={endDate} onChange={e => setEndDate(e.target.value)} />
                </div>
              )}
            </div>
          </>}
          <div className={field}>
            <p className={lbl}>Bidding</p>
            <select className={`${inp} w-full`} value={bidStrategy} onChange={e => setBidStrategy(e.target.value as typeof bidStrategy)}>
              {BID_STRATEGIES.map(b => <option key={b.key} value={b.key}>{b.label}</option>)}
            </select>
            <p className="text-[11px] text-slate-400">{BID_STRATEGIES.find(b => b.key === bidStrategy)?.hint}</p>
            {bidNeedsAmount && (
              <input className={`${inp} w-40 mt-1`} type="number" min="1" placeholder={`${sym}target per result`} value={bidAmount} onChange={e => setBidAmount(e.target.value)} />
            )}
          </div>
          <details className="rounded-control border border-line px-3 py-2">
            <summary className="text-xs font-bold text-slate-500 cursor-pointer select-none">Advanced — schedule &amp; special ad categories</summary>
            <div className="pt-2 space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <div className={field}><p className={lbl}>Start date <span className="font-normal text-slate-400">(optional)</span></p><input className={`${inp} w-full`} type="date" value={startDate} onChange={e => setStartDate(e.target.value)} /></div>
                {budgetType !== "lifetime" && <div className={field}><p className={lbl}>End date <span className="font-normal text-slate-400">(optional)</span></p><input className={`${inp} w-full`} type="date" value={endDate} onChange={e => setEndDate(e.target.value)} /></div>}
              </div>
              <div className={field}>
                <p className={lbl}>Special ad categories <span className="font-normal text-slate-400">(declare if applicable — avoids rejection)</span></p>
                <div className="flex flex-wrap gap-1.5">
                  {SPECIAL_CATS.map(([k, l]) => (
                    <button key={k} onClick={() => setSpecialCats(c => c.includes(k) ? c.filter(x => x !== k) : [...c, k])} className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${specialCats.includes(k) ? "border-brand-500 bg-brand-50 text-brand-700" : "border-line text-slate-500"}`}>{l}</button>
                  ))}
                </div>
              </div>
            </div>
          </details>
        </>}

        {step === 3 && <>
          <div className={field}>
            <p className={lbl}>Locations <span className="font-normal text-slate-400">(search a place — pick a country, or any area to target a radius around it)</span></p>
            <LocationPicker locations={locations} setLocations={setLocations} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className={field}>
              <p className={lbl}>Age range</p>
              <div className="flex items-center gap-2 text-sm">
                <input className={`${inp} w-16`} type="number" min={18} max={65} value={ageMin} onChange={e => setAgeMin(Number(e.target.value))} />
                <span className="text-slate-400">to</span>
                <input className={`${inp} w-16`} type="number" min={18} max={65} value={ageMax} onChange={e => setAgeMax(Number(e.target.value))} />
              </div>
            </div>
            <div className={field}>
              <p className={lbl}>Gender</p>
              <select className={`${inp} w-full`} value={gender} onChange={e => setGender(e.target.value as "all" | "men" | "women")}>
                <option value="all">All</option>
                <option value="men">Men</option>
                <option value="women">Women</option>
              </select>
            </div>
          </div>
          <div className={field}>
            <p className={lbl}>Interests <span className="font-normal text-slate-400">(optional)</span></p>
            <TargetPicker kind="interest" picked={interests} onPick={x => setInterests(g => g.some(y => y.key === x.key) ? g : [...g, x])} onRemove={k => setInterests(g => g.filter(x => x.key !== k))} placeholder="Search interests — e.g. data science, MBA…" />
          </div>
          <label className="flex items-start gap-2 text-[11px] text-ink-700 cursor-pointer bg-canvas rounded-control p-2.5">
            <input type="checkbox" className="accent-brand-700 mt-0.5" checked={advantage} onChange={e => setAdvantage(e.target.checked)} />
            <span><b>Advantage+ audience</b> — let Meta find more people beyond your selections when it improves results. Recommended; your locations/age act as a guide. (Off automatically if you include a custom audience below.)</span>
          </label>

          <div className={field}>
            <p className={lbl}>Placements <span className="font-normal text-slate-400">(where your ad shows)</span></p>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => setPlacements("advantage")} className={`text-left rounded-control border p-2.5 ${placements === "advantage" ? "border-brand-500 bg-brand-50" : "border-line"}`}><p className="text-xs font-bold text-ink-900">Advantage+ (auto)</p><p className="text-[10px] text-slate-500">Meta picks best spots (recommended)</p></button>
              <button onClick={() => setPlacements("manual")} className={`text-left rounded-control border p-2.5 ${placements === "manual" ? "border-brand-500 bg-brand-50" : "border-line"}`}><p className="text-xs font-bold text-ink-900">Manual</p><p className="text-[10px] text-slate-500">Pick platforms &amp; positions yourself</p></button>
            </div>
            {placements === "manual" && (
              <div className="mt-1.5 space-y-2.5">
                <div>
                  <p className="text-[10px] font-bold text-slate-400 uppercase mb-1">Platforms</p>
                  <div className="flex flex-wrap gap-1.5">
                    {AD_PLATFORMS.map(([k, l]) => (
                      <button key={k} onClick={() => togglePlatform(k)} className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${platforms.includes(k) ? "border-brand-500 bg-brand-50 text-brand-700" : "border-line text-slate-500"}`}>{l}</button>
                    ))}
                  </div>
                </div>
                {/* Per-platform positions — Feed / Stories / Reels / … */}
                {AD_PLATFORMS.filter(([k]) => platforms.includes(k)).map(([k, l]) => (
                  <div key={k} className="rounded-control border border-line p-2">
                    <p className="text-[10px] font-bold text-ink-700 mb-1">{l} placements</p>
                    <div className="flex flex-wrap gap-1.5">
                      {PLATFORM_POSITIONS[k].map(([val, label]) => {
                        const on = (positions[k] ?? allPositions(k)).includes(val);
                        return <button key={val} onClick={() => togglePosition(k, val)} className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${on ? "border-brand-500 bg-brand-50 text-brand-700" : "border-line text-slate-400"}`}>{label}</button>;
                      })}
                    </div>
                  </div>
                ))}
                {platforms.length === 0 && <p className="text-[11px] text-amber-600">Pick at least one platform.</p>}
              </div>
            )}
          </div>

          <details className="rounded-control border border-line px-3 py-2">
            <summary className="text-xs font-bold text-slate-500 cursor-pointer select-none">Advanced — custom audiences &amp; languages</summary>
            <div className="pt-2 space-y-3">
              {customAudiences.length > 0 && <>
                <div className={field}>
                  <p className={lbl}>Retarget — include people in</p>
                  <div className="flex flex-wrap gap-1.5">
                    {customAudiences.map(a => (
                      <button key={a.id} onClick={() => { setIncludeAuds(s => s.includes(a.id) ? s.filter(x => x !== a.id) : [...s, a.id]); setExcludeAuds(s => s.filter(x => x !== a.id)); }} className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${includeAuds.includes(a.id) ? "border-brand-500 bg-brand-50 text-brand-700" : "border-line text-slate-500"}`}>{a.name}</button>
                    ))}
                  </div>
                </div>
                <div className={field}>
                  <p className={lbl}>Suppress — exclude people in</p>
                  <div className="flex flex-wrap gap-1.5">
                    {customAudiences.map(a => (
                      <button key={a.id} onClick={() => { setExcludeAuds(s => s.includes(a.id) ? s.filter(x => x !== a.id) : [...s, a.id]); setIncludeAuds(s => s.filter(x => x !== a.id)); }} className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${excludeAuds.includes(a.id) ? "border-red-300 bg-red-50 text-red-600" : "border-line text-slate-500"}`}>{a.name}</button>
                    ))}
                  </div>
                </div>
              </>}
              <div className={field}>
                <p className={lbl}>Languages <span className="font-normal text-slate-400">(optional — empty = all)</span></p>
                <TargetPicker kind="locale" picked={languages} onPick={x => setLanguages(g => g.some(y => y.key === x.key) ? g : [...g, x])} onRemove={k => setLanguages(g => g.filter(x => x.key !== k))} placeholder="Search languages — e.g. English, Hindi…" />
              </div>
            </div>
          </details>
        </>}

        {step === 4 && <>
          <div className={field}>
            <p className={lbl}>Format</p>
            <div className="grid grid-cols-3 gap-2">
              {([["single", "Single image", ImageIcon], ["video", "Video", Video], ["carousel", "Carousel", GalleryHorizontalEnd]] as const).map(([k, l, Ic]) => (
                <button key={k} onClick={() => setCreativeFormat(k)} className={`flex flex-col items-center gap-1 px-2 py-2.5 rounded-control border text-[11px] font-bold ${creativeFormat === k ? "border-brand-500 bg-brand-50 text-brand-700" : "border-line text-slate-500 hover:border-slate-300"}`}>
                  <Ic className="w-4 h-4" /> {l}
                </button>
              ))}
            </div>
          </div>

          {creativeFormat === "single" && (
            <div className={field}>
              <p className={lbl}>Image <span className="font-normal text-slate-400">(recommended — 1080×1080)</span></p>
              <label className={`flex items-center gap-2 px-3 py-2.5 rounded-control border border-dashed border-slate-300 text-sm cursor-pointer hover:border-brand-500 ${uploading ? "opacity-60" : ""}`}>
                {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />}
                {imageHash ? `✓ ${imageName} — click to replace` : "Upload ad image"}
                <input type="file" accept="image/*" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) uploadImage(f); e.currentTarget.value = ""; }} />
              </label>
            </div>
          )}

          {creativeFormat === "video" && (
            <div className={field}>
              <p className={lbl}>Video <span className="font-normal text-slate-400">(MP4/MOV · square or vertical works best)</span></p>
              <label className={`flex items-center gap-2 px-3 py-2.5 rounded-control border border-dashed border-slate-300 text-sm cursor-pointer hover:border-brand-500 ${uploading ? "opacity-60" : ""}`}>
                {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />}
                {videoId ? `✓ ${videoName} — click to replace` : "Upload video"}
                <input type="file" accept="video/*" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) uploadVideo(f); e.currentTarget.value = ""; }} />
              </label>
              <p className="text-[11px] text-slate-400">Meta processes the video after upload — it may take a minute before it can go live. A thumbnail is auto-generated.</p>
            </div>
          )}

          {creativeFormat === "carousel" && (
            <div className={field}>
              <p className={lbl}>Cards <span className="font-normal text-slate-400">(2–10 · each a swipeable image + headline)</span></p>
              <div className="space-y-2">
                {cards.map((c, i) => (
                  <div key={i} className="rounded-control border border-line p-2.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-slate-500">Card {i + 1}</span>
                      {cards.length > 2 && <button onClick={() => setCards(cs => cs.filter((_, x) => x !== i))} className="text-[11px] font-bold text-red-500 hover:text-red-600">Remove</button>}
                    </div>
                    <div className="flex gap-2">
                      <label className={`shrink-0 w-16 h-16 rounded-control border border-dashed border-slate-300 flex items-center justify-center cursor-pointer hover:border-brand-500 overflow-hidden ${cardUploading === i ? "opacity-60" : ""}`}>
                        {cardUploading === i ? <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
                          // eslint-disable-next-line @next/next/no-img-element
                          : c.imagePreview ? <img src={c.imagePreview} alt="" className="w-full h-full object-cover" />
                          : c.imageHash ? <CircleCheck className="w-4 h-4 text-brand-600" /* saved — preview not loaded */ />
                          : <UploadCloud className="w-4 h-4 text-slate-400" />}
                        <input type="file" accept="image/*" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) uploadCardImage(i, f); e.currentTarget.value = ""; }} />
                      </label>
                      <div className="flex-1 min-w-0 space-y-1.5">
                        <input className={`${inp} w-full`} placeholder={`Card ${i + 1} headline`} value={c.headline} onChange={e => setCards(cs => cs.map((x, y) => y === i ? { ...x, headline: e.target.value } : x))} />
                        <input className={`${inp} w-full`} placeholder="Description (optional)" value={c.description} onChange={e => setCards(cs => cs.map((x, y) => y === i ? { ...x, description: e.target.value } : x))} />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              {cards.length < 10 && (
                <button onClick={() => setCards(cs => [...cs, { imageHash: null, imageName: "", imagePreview: null, headline: "", description: "" }])} className="text-[11px] font-bold text-brand-700 flex items-center gap-1"><Plus className="w-3.5 h-3.5" /> Add card</button>
              )}
            </div>
          )}
          <div className={field}>
            <p className={lbl}>Primary text — the message above the image</p>
            <textarea className={`${inp} w-full resize-none`} rows={3} placeholder={"e.g. Confused which Data Science course fits your career? Chat with our counsellor on WhatsApp — free guidance, instant replies."} value={primaryText} onChange={e => setPrimaryText(e.target.value)} />
          </div>
          <div className={field}>
            <p className={lbl}>Headline — bold line next to the button</p>
            <input className={`${inp} w-full`} placeholder="e.g. Talk to a course counsellor" value={headline} onChange={e => setHeadline(e.target.value)} />
          </div>
          <p className="text-[11px] text-slate-400">
            {destination === "WHATSAPP" ? <>Button is <b>“Send WhatsApp message”</b> → opens a chat with your number; the lead lands in Live Chat stamped with this ad.</>
            : destination === "MESSENGER" ? <>Button is <b>“Send message”</b> → opens a Messenger chat.</>
            : destination === "INSTANT_FORM" ? <>Button is <b>“Sign up”</b> → opens your lead form inside the ad.</>
            : <>Button is <b>“{WEB_CTAS.find(c => c[0] === ctaType)?.[1]}”</b> → sends people to your website.</>}
          </p>
          <details className="rounded-control border border-line px-3 py-2">
            <summary className="text-xs font-bold text-slate-500 cursor-pointer select-none">Advanced — description &amp; tracking</summary>
            <div className="pt-2 space-y-2">
              <div className={field}>
                <p className={lbl}>Description <span className="font-normal text-slate-400">(small text under the headline)</span></p>
                <input className={`${inp} w-full`} placeholder="e.g. Free 90-min session · limited seats" value={description} onChange={e => setDescription(e.target.value)} />
              </div>
              <div className={field}>
                <p className={lbl}>URL tracking parameters <span className="font-normal text-slate-400">(UTM — for your analytics)</span></p>
                <input className={`${inp} w-full font-mono text-xs`} placeholder="utm_source=meta&utm_medium=paid&utm_campaign=ds_june" value={urlTags} onChange={e => setUrlTags(e.target.value)} />
              </div>
            </div>
          </details>

          {/* ── More creatives — each becomes its own ad in this ONE ad set ── */}
          <div className="rounded-control border border-line p-3 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className={lbl}>More creatives <span className="font-normal text-slate-400">(optional — creative test)</span></p>
                <p className="text-[11px] text-slate-400">Each extra creative launches as its own ad in this ad set. Meta rotates them and shifts spend to the best performer.</p>
              </div>
              <span className="shrink-0 text-[11px] font-bold text-brand-700 bg-brand-50 rounded-full px-2 py-0.5">{extraCreatives.length + 1} ad{extraCreatives.length ? "s" : ""}</span>
            </div>
            {extraCreatives.map((ec, i) => (
              <div key={i} className="rounded-control border border-line bg-canvas p-2.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-slate-500">Creative {i + 2}</span>
                  <button onClick={() => setExtraCreatives(cs => cs.filter((_, x) => x !== i))} className="text-[11px] font-bold text-red-500 hover:text-red-600">Remove</button>
                </div>
                <div className="flex gap-2">
                  {([["single", "Image", ImageIcon], ["video", "Video", Video], ["carousel", "Carousel", GalleryHorizontalEnd]] as const).map(([k, l, Ic]) => (
                    <button key={k} onClick={() => setExtra(i, { format: k })} className={`flex items-center gap-1 px-2.5 py-1.5 rounded-control border text-[11px] font-bold ${ec.format === k ? "border-brand-500 bg-brand-50 text-brand-700" : "border-line text-slate-500 hover:border-slate-300"}`}><Ic className="w-3.5 h-3.5" /> {l}</button>
                  ))}
                </div>
                {ec.format === "carousel" ? (
                  <div className="space-y-2">
                    {ec.cards.map((c, ci) => (
                      <div key={ci} className="rounded-control border border-line bg-white p-2 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-bold text-slate-400">Card {ci + 1}</span>
                          {ec.cards.length > 2 && <button onClick={() => setExtra(i, { cards: ec.cards.filter((_, y) => y !== ci) })} className="text-[10px] font-bold text-red-500 hover:text-red-600">Remove</button>}
                        </div>
                        <div className="flex gap-2">
                          <label className={`shrink-0 w-14 h-14 rounded-control border border-dashed border-slate-300 flex items-center justify-center cursor-pointer hover:border-brand-500 overflow-hidden ${ec.cardUploading === ci ? "opacity-60" : ""}`}>
                            {ec.cardUploading === ci ? <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />
                              // eslint-disable-next-line @next/next/no-img-element
                              : c.imagePreview ? <img src={c.imagePreview} alt="" className="w-full h-full object-cover" />
                              : c.imageHash ? <CircleCheck className="w-3.5 h-3.5 text-brand-600" /* saved — preview not loaded */ />
                              : <UploadCloud className="w-3.5 h-3.5 text-slate-400" />}
                            <input type="file" accept="image/*" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) uploadExtraCardImage(i, ci, f); e.currentTarget.value = ""; }} />
                          </label>
                          <div className="flex-1 min-w-0 space-y-1">
                            <input className={`${inp} w-full`} placeholder={`Card ${ci + 1} headline`} value={c.headline} onChange={e => setExtra(i, { cards: ec.cards.map((x, y) => y === ci ? { ...x, headline: e.target.value } : x) })} />
                            <input className={`${inp} w-full`} placeholder="Description (optional)" value={c.description} onChange={e => setExtra(i, { cards: ec.cards.map((x, y) => y === ci ? { ...x, description: e.target.value } : x) })} />
                          </div>
                        </div>
                      </div>
                    ))}
                    {ec.cards.length < 10 && <button onClick={() => setExtra(i, { cards: [...ec.cards, blankCard()] })} className="text-[11px] font-bold text-brand-700 flex items-center gap-1"><Plus className="w-3 h-3" /> Add card</button>}
                  </div>
                ) : (
                  <label className={`flex items-center gap-2 px-3 py-2 rounded-control border border-dashed border-slate-300 text-xs cursor-pointer hover:border-brand-500 ${ec.uploading ? "opacity-60" : ""}`}>
                    {ec.uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UploadCloud className="w-3.5 h-3.5" />}
                    {ec.format === "single" ? (ec.imageHash ? `✓ ${ec.imageName} — click to replace` : "Upload image") : (ec.videoId ? `✓ ${ec.videoName} — click to replace` : "Upload video")}
                    <input type="file" accept={ec.format === "single" ? "image/*" : "video/*"} className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) uploadExtraMedia(i, f, ec.format === "single" ? "image" : "video"); e.currentTarget.value = ""; }} />
                  </label>
                )}
                <textarea className={`${inp} w-full resize-none`} rows={2} placeholder="Primary text — the message above the media" value={ec.primaryText} onChange={e => setExtra(i, { primaryText: e.target.value })} />
                <input className={`${inp} w-full`} placeholder="Headline — bold line next to the button" value={ec.headline} onChange={e => setExtra(i, { headline: e.target.value })} />
                <input className={`${inp} w-full`} placeholder="Description (optional — small text under the headline)" value={ec.description} onChange={e => setExtra(i, { description: e.target.value })} />
              </div>
            ))}
            <button onClick={() => setExtraCreatives(cs => [...cs, newExtraCreative()])} className="text-[11px] font-bold text-brand-700 flex items-center gap-1"><Plus className="w-3.5 h-3.5" /> Add another creative</button>
          </div>

          {/* ── Advantage+ creative — Meta auto-adapts + AI-enhances per placement ── */}
          <label className="flex items-start gap-2.5 rounded-control border border-line p-3 cursor-pointer">
            <input type="checkbox" className="accent-brand-700 mt-0.5" checked={advantageCreative} onChange={e => setAdvantageCreative(e.target.checked)} />
            <div>
              <p className={lbl}>✨ Advantage+ creative <span className="font-normal text-slate-400">(recommended)</span></p>
              <p className="text-[11px] text-slate-400">Let Meta auto-fit your creative to every placement &amp; format (Feed, Story, Reels…) and apply AI enhancements — brightness/contrast, text variations, image templates, music. You keep your originals; Meta shows whichever performs best per person.</p>
            </div>
          </label>
        </>}

        {step === 5 && <>
          <div className="bg-canvas rounded-control p-3 space-y-1 text-xs">
            <p><b className="text-ink-900">{name}</b> · {CONVERSION_LOCATIONS.find(c => c.key === destination)?.label}{destination === "WEBSITE" && pixelId ? ` (${PIXEL_EVENTS.find(e => e[0] === conversionEvent)?.[1]})` : ""}{specialCats.length ? ` · ${specialCats.length} special category` : ""}</p>
            <p className="text-slate-500">🎯 {OBJECTIVES.find(o => o.key === objective)?.label} · {budgetLevel === "campaign" ? "CBO" : "ABO"} · {sym}{budget} {budgetType === "lifetime" ? `total until ${endDate || "—"}` : "/day"} · {BID_STRATEGIES.find(b => b.key === bidStrategy)?.label}</p>
            <p className="text-slate-500">📍 {locations.map(l => l.kind === "radius" ? `${l.name} (${l.radius ?? 10}km)` : l.name).join(", ") || "—"} · age {ageMin}–{ageMax} · {gender}{interests.length ? ` · ${interests.map(i => i.name).join(", ")}` : ""}{languages.length ? ` · ${languages.map(l => l.name).join(", ")}` : ""}{includeAuds.length ? ` · +${includeAuds.length} audience` : ""}{excludeAuds.length ? ` · −${excludeAuds.length} excluded` : ""}{advantage && !includeAuds.length ? " · Advantage+" : ""} · {placements === "manual" ? platforms.join(", ") : "auto placements"}</p>
            <p className="text-slate-500">🖼 {creativeFormat === "video" ? (videoId ? `Video · ${videoName}` : "no video") : creativeFormat === "carousel" ? `Carousel · ${cards.filter(c => c.imageHash).length}/${cards.length} cards ready` : (imageHash ? imageName : "no image")} · “{headline}”{description ? ` · ${description}` : ""}</p>
            {extraCreatives.length > 0 && <p className="text-slate-500">🧪 {extraCreatives.length + 1} creatives → {extraCreatives.length + 1} ads in one ad set (Meta rotates + optimises)</p>}
            {advantageCreative && <p className="text-slate-500">✨ Advantage+ creative on — Meta auto-fits &amp; enhances per placement</p>}
            <p className="text-slate-500 line-clamp-2">{primaryText}</p>
          </div>

          {destination === "WHATSAPP" && (
            <div className="rounded-control border border-line p-3 space-y-2">
              <p className={lbl}>🤖 Auto-start a chatbot flow <span className="font-normal text-slate-400">(optional)</span></p>
              <p className="text-[11px] text-slate-500">When a lead messages from this ad, run a flow automatically — no keyword needed. Off-script replies still fall through to the AI.</p>
              <select className={`${inp} w-full`} value={flowId} onChange={e => setFlowId(e.target.value)}>
                <option value="">No flow — AI / keyword handles it</option>
                {flows.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
              {flows.length === 0 && <p className="text-[11px] text-slate-400">No active flows yet — build one in Chatbot Flows, then come back.</p>}
              {flowId && (
                <div className="flex gap-2">
                  {([["campaign", "Whole campaign"], ["ad", "Just this ad"]] as const).map(([k, l]) => (
                    <button key={k} type="button" onClick={() => setFlowScope(k)} className={`flex-1 px-2.5 py-1.5 rounded-control border text-[11px] font-bold ${flowScope === k ? "border-brand-500 bg-brand-50 text-brand-700" : "border-line text-slate-500"}`}>{l}</button>
                  ))}
                </div>
              )}
            </div>
          )}

          <label className="flex items-start gap-2 text-xs text-ink-700 cursor-pointer">
            <input type="checkbox" className="accent-brand-700 mt-0.5" checked={activate} onChange={e => setActivate(e.target.checked)} />
            <span><b>Launch live immediately.</b> Unchecked (recommended): created <b>PAUSED</b> so you can preview first, then Resume.</span>
          </label>
        </>}

        {err && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-control px-3 py-2">{err}</p>}
        {step === 4 && step4Issue && <p className="text-[11px] text-amber-600 text-right">{step4Issue} to continue.</p>}

        <div className="flex items-center justify-between pt-1">
          <button onClick={() => step > 1 ? setStep(step - 1) : onClose()} className="px-3 py-2 text-xs font-bold text-ink-600 hover:text-ink-900">{step > 1 ? "← Back" : "Cancel"}</button>
          {step < TOTAL
            ? <button disabled={!canNext} onClick={() => setStep(step + 1)} className="px-4 py-2 rounded-control bg-brand-700 text-white text-xs font-bold disabled:opacity-50">Continue →</button>
            : <button disabled={creating || !hasPage} onClick={create} className="px-4 py-2 rounded-control bg-brand-700 text-white text-xs font-bold disabled:opacity-50 flex items-center gap-1.5">
                {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Megaphone className="w-4 h-4" />} {activate ? "Create & go live" : "Create (paused)"}
              </button>}
        </div>
      </>)}
    </div>

    {/* ── Live preview pane ── */}
    {!done && <aside className="hidden lg:block w-[380px] shrink-0 sticky top-2 space-y-3">
      {step === 3
        ? <AudienceDefinition estimate={estimate} loading={estimateLoading} err={estimateErr}
            locations={locations} ageMin={ageMin} ageMax={ageMax} gender={gender} interests={interests} languages={languages}
            includeAuds={includeAuds} excludeAuds={excludeAuds} advantage={advantage} />
        : <>
            {previews.length > 1 && (
              <div className="flex gap-1 flex-wrap">
                {previews.map((_, i) => (
                  <button key={i} onClick={() => setPreviewIdx(i)} className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${pIdx === i ? "bg-ink-950 text-white" : "bg-canvas text-slate-500 hover:text-ink-700"}`}>Creative {i + 1}</button>
                ))}
              </div>
            )}
            <AdMockPreview placement={placement} setPlacement={setPlacement}
              format={pv.format} imageUrl={pv.imageUrl} videoUrl={pv.videoUrl}
              cards={pv.cards}
              primaryText={pv.primaryText} headline={pv.headline} description={pv.description} ctaLabel={ctaLabel}
              realPreviews={pv.real} previewLoading={pIdx === 0 && previewLoading} previewErr={pIdx === 0 ? previewErr : null} mediaReady={pv.mediaReady} />
          </>}
      <div className="bg-white rounded-card border border-line p-4 space-y-1.5">
        <p className="text-[11px] font-bold text-slate-400 uppercase">What Meta will do</p>
        <p className="text-xs text-ink-700"><b>Goal:</b> {perfGoal}</p>
        <p className="text-xs text-ink-700"><b>Sends to:</b> {CONVERSION_LOCATIONS.find(c => c.key === destination)?.label}{destination === "WEBSITE" && websiteUrl ? ` · ${websiteUrl}` : ""}</p>
        <p className="text-xs text-ink-700"><b>Budget:</b> {sym}{budget || "0"} {budgetType === "lifetime" ? "total" : "/day"} · {budgetLevel === "campaign" ? "CBO" : "ABO"}</p>
        <p className="text-xs text-ink-700"><b>Audience:</b> {locations.map(l => l.name).join(", ") || "—"} · {ageMin}–{ageMax} · {gender}{advantage && !includeAuds.length ? " · Advantage+" : ""}</p>
        <p className="text-[11px] text-slate-400 pt-1">Preview is an approximation — real rendering varies slightly by placement and device.</p>
      </div>
    </aside>}
    </div>
  );
}

// ── Audience definition — Meta's narrow↔broad gauge + live size estimate ──────
function AudienceDefinition({ estimate, loading, err, locations, ageMin, ageMax, gender, interests, languages, includeAuds, excludeAuds, advantage }: {
  estimate: { lower?: number; upper?: number } | null; loading?: boolean; err?: string | null;
  locations: LocationItem[]; ageMin: number; ageMax: number; gender: string; interests: TargetItem[]; languages: TargetItem[];
  includeAuds: string[]; excludeAuds: string[]; advantage: boolean;
}) {
  const fmt = (n?: number) => n == null ? "—" : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(0)}K` : String(n);
  // Broadness drives the gauge. Prefer the real estimate (audience size on a log
  // scale: ~30k → narrow, ~30M → broad); fall back to a constraint heuristic.
  const mid = estimate && (estimate.lower != null || estimate.upper != null)
    ? ((estimate.lower ?? estimate.upper ?? 0) + (estimate.upper ?? estimate.lower ?? 0)) / 2
    : null;
  const heuristicNarrow = Math.min(1, (interests.length ? 0.3 : 0) + (gender !== "all" ? 0.15 : 0) + (locations.some(l => l.kind === "radius") ? 0.25 : 0) + (ageMax - ageMin < 20 ? 0.15 : 0) + (includeAuds.length ? 0.3 : 0) + (languages.length ? 0.1 : 0));
  const broadness = mid && mid > 0
    ? Math.min(1, Math.max(0, (Math.log10(mid) - 4.3) / 3.2))   // 10^4.3≈20k narrow … 10^7.5≈32M broad
    : 1 - heuristicNarrow;
  const tier = broadness > 0.62 ? "broad" : broadness < 0.3 ? "specific" : "defined";
  const pos = `${Math.round(broadness * 100)}%`;
  return (
    <div className="bg-white rounded-card border border-line p-4 space-y-3">
      <p className="text-sm font-bold text-ink-900 flex items-center gap-1.5">Audience definition {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />}</p>
      <p className="text-xs text-ink-700">Your audience is <b>{tier}</b>.</p>
      <p className="text-[11px] text-slate-500 leading-relaxed">
        {tier === "broad" ? "Broad audiences let Meta find the people most likely to respond — usually a lower cost per result for cold prospecting."
          : tier === "specific" ? "A tight audience can raise cost per result and slow learning. Widen the radius / age, or remove some filters if delivery stalls."
          : "A balanced audience — enough signal for Meta to optimise without over-restricting reach."}
      </p>
      {/* gauge */}
      <div className="relative h-1.5 rounded-full bg-gradient-to-r from-rose-200 via-amber-200 to-emerald-500">
        <div className="absolute -top-1 w-3.5 h-3.5 rounded-full bg-white border-2 border-ink-900 -translate-x-1/2" style={{ left: pos }} />
      </div>
      <div className="flex justify-between text-[10px] font-semibold text-slate-400"><span>Narrow</span><span>Broad</span></div>

      <div className="border-t border-line pt-2.5">
        {err
          ? <p className="text-[11px] text-amber-600">{err}</p>
          : <p className="text-xs text-ink-800"><b>Estimated audience size:</b> {loading && !estimate ? "calculating…" : estimate ? `${fmt(estimate.lower)} – ${fmt(estimate.upper)}` : "—"}</p>}
        <p className="text-[10px] text-slate-400 pt-1">Estimates don&apos;t include Advantage+ expansion{advantage ? " (on)" : ""} and vary over time.</p>
      </div>

      <div className="border-t border-line pt-2.5 space-y-0.5 text-[11px] text-slate-500">
        <p>📍 {locations.filter(l => l.kind === "country").map(l => l.name).join(", ") || "—"}</p>
        {locations.some(l => l.kind === "radius") && <p>🧭 {locations.filter(l => l.kind === "radius").map(l => `${l.name} (${l.radius ?? 10}km)`).join(", ")}</p>}
        <p>👤 Age {ageMin}–{ageMax} · {gender}{languages.length ? ` · ${languages.map(l => l.name).join(", ")}` : ""}</p>
        {interests.length > 0 && <p>🎯 {interests.map(i => i.name).join(", ")}</p>}
        {includeAuds.length > 0 && <p>➕ {includeAuds.length} custom audience{includeAuds.length > 1 ? "s" : ""}</p>}
        {excludeAuds.length > 0 && <p>➖ {excludeAuds.length} excluded</p>}
      </div>
    </div>
  );
}

// Live ad mock — renders the creative as it appears in Facebook/Instagram feed
// and Instagram story, from the wizard inputs (no API round-trip).
function AdMockPreview({ placement, setPlacement, format = "single", imageUrl, videoUrl, cards = [], primaryText, headline, description, ctaLabel, realPreviews, previewLoading, previewErr, mediaReady }: {
  placement: string; setPlacement: (p: string) => void;
  format?: "single" | "video" | "carousel"; imageUrl: string | null; videoUrl?: string | null;
  cards?: { imageUrl: string | null; headline: string; description: string }[];
  primaryText: string; headline: string; description: string; ctaLabel: string;
  realPreviews?: { key: string; label: string; html: string }[] | null; previewLoading?: boolean; previewErr?: string | null; mediaReady?: boolean;
}) {
  // ── Real Meta render: when generatepreviews returned iframes, show the exact
  // placement render Facebook/Instagram use, scaled to fit the pane. ──────────
  if (realPreviews?.length) {
    const active = realPreviews.find(p => p.key === placement) ?? realPreviews[0];
    const m = active.html.match(/width=["']?(\d+)["']?[\s\S]*?height=["']?(\d+)["']?/i);
    const w = m ? Number(m[1]) : 360;
    const h = m ? Number(m[2]) : 620;
    // Fit within the pane both ways so tall (Reels/Story) renders aren't clipped.
    const scale = Math.min(1, 348 / w, 600 / h);
    return (
      <div className="bg-white rounded-card border border-line p-3 space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-[11px] font-bold text-brand-700 uppercase flex items-center gap-1">{previewLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <CircleCheck className="w-3 h-3" />} Live from Meta</p>
        </div>
        <div className="flex gap-1 flex-wrap">
          {realPreviews.map(p => <button key={p.key} onClick={() => setPlacement(p.key)} className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${placement === p.key ? "bg-ink-950 text-white" : "bg-canvas text-slate-500"}`}>{p.label}</button>)}
        </div>
        <div className="overflow-hidden rounded-lg border border-line bg-canvas mx-auto" style={{ width: Math.ceil(w * scale), height: Math.ceil(h * scale) }}>
          <div style={{ width: w, height: h, transform: `scale(${scale})`, transformOrigin: "top left" }} dangerouslySetInnerHTML={{ __html: active.html }} />
        </div>
        <p className="text-[11px] text-slate-400">Rendered by Meta — exactly how it appears in {active.label}.</p>
      </div>
    );
  }
  // Otherwise: instant hand-drawn mock (renders live as you type, before media uploads).
  // A freshly-uploaded video is a blob: URL (playable); a reopened draft only has
  // Meta's thumbnail (an http image), so render that as an image instead.
  const videoIsBlob = !!videoUrl && videoUrl.startsWith("blob:");
  // The media block shown inside feed previews — image, video, or carousel strip.
  const media = format === "video"
    ? (videoUrl
        ? (videoIsBlob
            ? <video src={videoUrl} className="w-full aspect-square object-cover bg-black" autoPlay muted loop playsInline />
            // eslint-disable-next-line @next/next/no-img-element
            : <img src={videoUrl} alt="" className="w-full aspect-square object-cover bg-black" />)
        : <div className="w-full aspect-square bg-gradient-to-br from-slate-100 to-slate-200 flex items-center justify-center text-slate-400 text-xs">Your video appears here</div>)
    : format === "carousel"
    // Real Meta carousel: one big card fills most of the width with the next
    // peeking; each card carries its OWN image + headline + description + button.
    ? <div className="flex gap-2 overflow-x-auto px-2.5 pb-1 snap-x snap-mandatory">
        {(cards.length ? cards : [{ imageUrl: null, headline: "", description: "" }, { imageUrl: null, headline: "", description: "" }]).map((c, i) => (
          <div key={i} className={`shrink-0 ${cards.length > 1 ? "w-[80%]" : "w-full"} snap-start rounded-lg border border-line overflow-hidden bg-white`}>
            {c.imageUrl
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={c.imageUrl} alt="" className="w-full aspect-square object-cover" />
              : <div className="w-full aspect-square bg-gradient-to-br from-slate-100 to-slate-200 flex items-center justify-center text-slate-400 text-[10px]">Card {i + 1}</div>}
            <div className="flex items-center justify-between gap-2 bg-canvas px-2 py-1.5">
              <div className="min-w-0"><p className="text-[11px] font-bold text-ink-900 truncate leading-tight">{c.headline || `Card ${i + 1}`}</p>{c.description && <p className="text-[9px] text-slate-400 truncate">{c.description}</p>}</div>
              <button className="shrink-0 text-[10px] font-bold bg-slate-200 text-ink-900 rounded-md px-2 py-1">{ctaLabel}</button>
            </div>
          </div>
        ))}
      </div>
    : (imageUrl
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={imageUrl} alt="" className="w-full object-cover" />
        : <div className="w-full aspect-square bg-gradient-to-br from-slate-100 to-slate-200 flex items-center justify-center text-slate-400 text-xs">Your image appears here</div>);
  const img = media;
  const storyMedia = format === "video" && videoUrl;
  const tabs: [typeof placement, string][] = [["fb_feed", "Facebook"], ["ig_feed", "Instagram"], ["ig_story", "Story"], ["ig_reels", "Reels"]];
  const vBg = format === "carousel" ? cards[0]?.imageUrl : imageUrl;
  return (
    <div className="bg-white rounded-card border border-line p-3 space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-bold text-slate-400 uppercase flex items-center gap-1">{previewLoading && <Loader2 className="w-3 h-3 animate-spin" />} Preview</p>
        <div className="flex gap-1">
          {tabs.map(([k, l]) => <button key={k} onClick={() => setPlacement(k)} className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${placement === k ? "bg-ink-950 text-white" : "bg-canvas text-slate-500"}`}>{l}</button>)}
        </div>
      </div>
      {!mediaReady
        ? <p className="text-[11px] text-slate-400">{format === "video" ? "Upload a video" : format === "carousel" ? "Add 2+ card images" : "Upload an image"} to see the exact Meta render. Showing a quick mock for now.</p>
        : previewErr
        ? <p className="text-[11px] text-amber-600">Meta render unavailable ({previewErr}). Showing a quick mock.</p>
        : previewLoading
        ? <p className="text-[11px] text-slate-400">Rendering the real Meta preview…</p>
        : null}

      {placement === "ig_reels" ? (
        /* ── Instagram Reels ── */
        <div className="relative mx-auto w-[210px] h-[373px] rounded-xl overflow-hidden bg-ink-950">
          {storyMedia
            ? (videoIsBlob
              ? <video src={videoUrl!} className="absolute inset-0 w-full h-full object-cover" autoPlay muted loop playsInline />
              // eslint-disable-next-line @next/next/no-img-element
              : <img src={videoUrl!} alt="" className="absolute inset-0 w-full h-full object-cover" />)
            : vBg
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={vBg as string} alt="" className="absolute inset-0 w-full h-full object-cover" />
            : <div className="absolute inset-0 bg-gradient-to-br from-brand-500 to-brand-900 flex items-center justify-center"><span className="text-[10px] text-white/60">Your reel appears here</span></div>}
          {/* top label */}
          <div className="absolute top-2 left-2.5 text-[11px] font-bold text-white drop-shadow">Reels</div>
          {/* right action rail */}
          <div className="absolute right-2 bottom-20 flex flex-col items-center gap-3.5 text-white">
            <Heart className="w-5 h-5 drop-shadow" /><MessageCircle className="w-5 h-5 drop-shadow" /><Send className="w-5 h-5 drop-shadow" /><MoreHorizontal className="w-5 h-5 drop-shadow" />
          </div>
          {/* bottom info + CTA */}
          <div className="absolute inset-x-0 bottom-0 pt-10 pb-2.5 px-2.5 pr-10 bg-gradient-to-t from-black/75 via-black/30 to-transparent space-y-1.5">
            <div className="flex items-center gap-1.5">
              <div className="w-5 h-5 rounded-full bg-gradient-to-tr from-amber-400 via-pink-500 to-purple-600 p-[1.5px]"><div className="w-full h-full rounded-full bg-gradient-to-br from-brand-500 to-brand-700" /></div>
              <span className="text-[10px] font-bold text-white drop-shadow truncate">yourpage</span><span className="text-[9px] text-white/70 shrink-0">· Sponsored</span>
            </div>
            {primaryText && <p className="text-[10px] text-white/90 drop-shadow line-clamp-2">{primaryText}</p>}
            <div className="bg-white rounded-md flex items-center justify-between gap-1 text-[11px] font-bold text-ink-900 px-2.5 py-1.5"><span className="truncate">{ctaLabel}</span><ChevronRight className="w-3.5 h-3.5 shrink-0 text-ink-500" /></div>
          </div>
        </div>
      ) : placement === "ig_story" ? (
        /* ── Instagram Story ── */
        <div className="relative mx-auto w-[210px] h-[373px] rounded-xl overflow-hidden bg-ink-950">
          {storyMedia
            ? (videoIsBlob
              ? <video src={videoUrl!} className="absolute inset-0 w-full h-full object-cover" autoPlay muted loop playsInline />
              // eslint-disable-next-line @next/next/no-img-element
              : <img src={videoUrl!} alt="" className="absolute inset-0 w-full h-full object-cover" />)
            : (format === "carousel" ? cards[0]?.imageUrl : imageUrl)
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={(format === "carousel" ? cards[0]?.imageUrl : imageUrl) as string} alt="" className="absolute inset-0 w-full h-full object-cover" />
            : <div className="absolute inset-0 bg-gradient-to-br from-brand-500 to-brand-900" />}
          <div className="absolute top-1.5 left-2 right-2 h-0.5 rounded-full bg-white/40"><div className="h-full w-1/3 rounded-full bg-white" /></div>
          <div className="absolute top-3.5 left-2 right-2 flex items-center gap-1.5">
            <div className="w-6 h-6 rounded-full bg-gradient-to-tr from-amber-400 via-pink-500 to-purple-600 p-[1.5px]"><div className="w-full h-full rounded-full bg-gradient-to-br from-brand-500 to-brand-700" /></div>
            <span className="text-[10px] font-bold text-white drop-shadow">yourpage</span><span className="text-[9px] text-white/70">Sponsored</span>
          </div>
          <div className="absolute inset-x-0 bottom-0 pt-10 pb-3 px-2.5 bg-gradient-to-t from-black/70 via-black/30 to-transparent space-y-2">
            {primaryText && <p className="text-[10px] text-white/90 drop-shadow line-clamp-2 text-center">{primaryText}</p>}
            <div className="bg-white rounded-full flex items-center justify-center gap-1 text-[11px] font-bold text-ink-900 py-2 px-3"><ChevronRight className="w-3 h-3 -rotate-90 shrink-0" /> <span className="truncate">{ctaLabel}</span></div>
          </div>
        </div>
      ) : placement === "ig_feed" ? (
        /* ── Instagram Feed ── */
        <div className="rounded-lg border border-line overflow-hidden bg-white">
          <div className="flex items-center gap-2 px-2.5 py-2">
            <div className="w-7 h-7 rounded-full bg-gradient-to-tr from-amber-400 via-pink-500 to-purple-600 p-[1.5px]"><div className="w-full h-full rounded-full bg-white p-[1.5px]"><div className="w-full h-full rounded-full bg-gradient-to-br from-brand-500 to-brand-700" /></div></div>
            <div className="min-w-0 flex-1"><p className="text-xs font-bold text-ink-900 leading-tight">yourpage</p><p className="text-[9px] text-slate-400">Sponsored</p></div>
            <MoreHorizontal className="w-4 h-4 text-ink-700" />
          </div>
          {img}
          {format !== "carousel" && <button className="w-full flex items-center justify-between bg-canvas px-2.5 py-2 border-y border-line"><span className="text-[11px] font-bold text-ink-900">{ctaLabel}</span><ChevronRight className="w-3.5 h-3.5 text-ink-500" /></button>}
          <div className="flex items-center gap-3 px-2.5 pt-2">
            <Heart className="w-4 h-4 text-ink-800" /><MessageCircle className="w-4 h-4 text-ink-800" /><Send className="w-4 h-4 text-ink-800" /><Bookmark className="w-4 h-4 text-ink-800 ml-auto" />
          </div>
          <div className="px-2.5 py-1.5">
            <p className="text-[11px] text-ink-800 line-clamp-3"><b>yourpage</b> {primaryText || "Your caption appears here — the hook that makes people stop scrolling."}</p>
          </div>
        </div>
      ) : (
        /* ── Facebook Feed ── */
        <div className="rounded-lg border border-line overflow-hidden bg-white">
          <div className="flex items-center gap-2 px-2.5 pt-2.5 pb-1.5">
            <div className="w-8 h-8 rounded-full bg-gradient-to-br from-brand-500 to-brand-700" />
            <div className="min-w-0 flex-1"><p className="text-xs font-bold text-ink-900 leading-tight">Your Page</p><p className="text-[9px] text-slate-400">Sponsored · 🌐</p></div>
            <MoreHorizontal className="w-4 h-4 text-ink-500" />
          </div>
          <p className="text-[11px] text-ink-800 px-2.5 pb-2 whitespace-pre-wrap line-clamp-4">{primaryText || "Your primary text appears here — the hook that makes people stop scrolling."}</p>
          {img}
          {format !== "carousel" && (
          <div className="flex items-center justify-between gap-2 bg-canvas px-2.5 py-2">
            <div className="min-w-0"><p className="text-[9px] text-slate-400 uppercase truncate">{description || "your site"}</p><p className="text-xs font-bold text-ink-900 truncate">{headline || "Your headline"}</p></div>
            <button className="shrink-0 text-[11px] font-bold bg-slate-200 text-ink-900 rounded-md px-2.5 py-1.5">{ctaLabel}</button>
          </div>
          )}
          <div className="flex items-center justify-around px-2.5 py-1.5 border-t border-line text-slate-500">
            <span className="flex items-center gap-1 text-[10px] font-semibold"><ThumbsUp className="w-3.5 h-3.5" /> Like</span>
            <span className="flex items-center gap-1 text-[10px] font-semibold"><MessageCircle className="w-3.5 h-3.5" /> Comment</span>
            <span className="flex items-center gap-1 text-[10px] font-semibold"><Reply className="w-3.5 h-3.5 -scale-x-100" /> Share</span>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Dedicated ad detail view — full Meta analytics for one node + child cards ──
type NodeFull = {
  id: string; name: string; effectiveStatus: string; delivery?: Delivery; level: "campaign" | "adset" | "ad";
  objective: string | null; dailyBudget: number | null; thumbnailUrl: string | null;
  dateStart: string | null; dateStop: string | null;
  spend: number; impressions: number; reach: number; frequency: number;
  clicks: number; uniqueClicks: number; linkClicks: number; ctr: number; cpc: number; cpm: number; cpp: number;
  conversations: number; costPerConversation: number | null;
  results: number; resultLabel: string;
  actions: { type: string; value: number }[]; costPerAction: { type: string; value: number }[];
};
type ChildRow = { id: string; name: string; effectiveStatus: string; delivery?: Delivery; thumbnailUrl?: string | null; dailyBudget?: number | null; optimizationGoal?: string; spend: number; clicks: number; ctr: number; conversations: number; results: number; resultLabel: string };

const ACTION_LABELS_META: Record<string, string> = {
  link_click: "Link clicks", landing_page_view: "Landing page views", post_engagement: "Post engagement",
  page_engagement: "Page engagement", post_reaction: "Reactions", comment: "Comments", onsite_conversion_post_save: "Saves",
  video_view: "Video views", lead: "Leads", purchase: "Purchases", "onsite_conversion.messaging_conversation_started_7d": "WhatsApp conversations",
  messaging_conversation_started_7d: "WhatsApp conversations", "onsite_conversion.messaging_first_reply": "WhatsApp first replies",
};
function humanizeAction(t: string): string {
  return ACTION_LABELS_META[t] ?? t.replace(/^onsite_conversion\./, "").replace(/_/g, " ").replace(/\b\w/g, m => m.toUpperCase());
}

function AdNodeDetail({ node, preset, currency, isAdmin, onBack, onOpen }: {
  node: { level: "campaign" | "adset" | "ad"; id: string; name: string };
  preset: "today" | "last_7d" | "last_30d"; currency: string; isAdmin: boolean;
  onBack: () => void; onOpen: (level: "campaign" | "adset" | "ad", id: string, name: string) => void;
}) {
  const ask = useConfirm();
  const [full, setFull] = useState<NodeFull | null>(null);
  const [adsets, setAdsets] = useState<ChildRow[]>([]);
  const [ads, setAds] = useState<ChildRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [budgetEdit, setBudgetEdit] = useState<{ id: string; value: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const money = (n: number) => `${currency === "INR" ? "₹" : currency ? currency + " " : ""}${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

  const load = useCallback(() => {
    setLoading(true);
    fetch(`/api/admin/meta/node?id=${node.id}&level=${node.level}&preset=${preset}`).then(r => r.json())
      .then(d => { if (d.error) setErr(d.error); else { setFull(d.node); setAdsets(d.adsets ?? []); setAds(d.ads ?? []); } })
      .catch(() => setErr("Could not load — an ad blocker may be active."))
      .finally(() => setLoading(false));
  }, [node.id, node.level, preset]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (node.level === "ad") fetch(`/api/admin/meta/preview?adId=${node.id}`).then(r => r.json()).then(d => setPreview(d.html ?? null)).catch(() => {}); }, [node.id, node.level]);

  async function act(id: string, action: "pause" | "resume" | "budget" | "duplicate", dailyBudget?: number) {
    setBusy(id);
    try {
      const d = await fetch("/api/admin/meta/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ campaignId: id, action, dailyBudget }) }).then(r => r.json());
      if (d.error) setErr(d.error); else load();
    } finally { setBusy(""); setBudgetEdit(null); }
  }

  const levelLabel = node.level === "campaign" ? "Campaign" : node.level === "adset" ? "Ad set" : "Ad";

  // The metric tiles — everything Meta reports, grouped reach → clicks → cost.
  const tiles: { label: string; value: string; hint?: string }[] = full ? [
    { label: "Amount spent", value: money(full.spend) },
    { label: "Impressions", value: full.impressions.toLocaleString() },
    { label: "Reach", value: full.reach.toLocaleString(), hint: "unique people" },
    { label: "Frequency", value: full.frequency ? full.frequency.toFixed(2) : "—", hint: "times each saw it" },
    { label: "Clicks (all)", value: full.clicks.toLocaleString() },
    { label: "Link clicks", value: full.linkClicks.toLocaleString() },
    { label: "Unique clicks", value: full.uniqueClicks.toLocaleString() },
    { label: "CTR", value: full.ctr ? `${full.ctr.toFixed(2)}%` : "—", hint: "click-through rate" },
    { label: "CPC", value: full.cpc ? money(full.cpc) : "—", hint: "per click" },
    { label: "CPM", value: full.cpm ? money(full.cpm) : "—", hint: "per 1,000 impressions" },
    { label: full.resultLabel || "Results", value: full.results.toLocaleString(), hint: "the campaign's optimized result" },
    { label: `Cost / ${(full.resultLabel || "result").replace(/s$/i, "").toLowerCase()}`, value: full.results ? money(full.spend / full.results) : "—" },
    { label: "WhatsApp chats", value: full.conversations.toLocaleString() },
  ] : [];

  const childCard = (c: ChildRow, kind: "adset" | "ad") => {
    const cpr = c.results > 0 ? { l: `per ${(c.resultLabel || "result").replace(/s$/i, "").toLowerCase()}`, v: money(c.spend / c.results) } : c.clicks > 0 ? { l: "per click", v: money(c.spend / c.clicks) } : { l: "results", v: "—" };
    const wasteful = c.effectiveStatus === "ACTIVE" && c.spend > 100 && c.results === 0 && c.clicks === 0;
    return (
      <div key={c.id} className={`rounded-card border p-3 text-left transition-colors ${wasteful ? "border-amber-200 bg-amber-50/40" : "border-line bg-white hover:border-brand-400"}`}>
        <button onClick={() => onOpen(kind, c.id, c.name)} className="w-full text-left">
          <div className="flex items-center gap-2 mb-2">
            {kind === "ad" && (c.thumbnailUrl
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={c.thumbnailUrl} alt="" className="w-7 h-7 rounded object-cover shrink-0" />
              : <div className="w-7 h-7 rounded bg-canvas shrink-0" />)}
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold text-ink-900 truncate">{c.name}</p>
              {kind === "adset" && <p className="text-[10px] text-slate-400 truncate">{c.optimizationGoal}{c.dailyBudget != null ? ` · ${money(c.dailyBudget)}/day` : ""}</p>}
            </div>
            {wasteful && <span className="text-[9px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded-full shrink-0">REVIEW</span>}
            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${deliveryPill(c.delivery).cls}`}>{deliveryPill(c.delivery).label}</span>
          </div>
          <div className="grid grid-cols-4 gap-1 text-center">
            {[["spend", money(c.spend)], ["clicks", c.clicks.toLocaleString()], [(c.resultLabel || "results").toLowerCase(), (c.results ?? 0).toLocaleString()], [cpr.l, cpr.v]].map(([l, v]) => (
              <div key={l} className="bg-canvas rounded-control py-1">
                <p className="text-xs font-bold text-ink-900">{v}</p>
                <p className="text-[9px] text-slate-400 font-semibold uppercase">{l}</p>
              </div>
            ))}
          </div>
        </button>
        {isAdmin && (
          <div className="flex items-center gap-3 mt-2 pt-2 border-t border-line text-[11px]">
            <button disabled={busy === c.id} onClick={() => act(c.id, c.effectiveStatus === "ACTIVE" ? "pause" : "resume")} className="font-bold text-ink-600 hover:text-brand-700">{c.effectiveStatus === "ACTIVE" ? "Pause" : "Resume"}</button>
            {kind === "adset" && c.dailyBudget != null && (budgetEdit?.id === c.id
              ? <span className="flex items-center gap-1"><input className="border border-line rounded-control px-1.5 py-0.5 w-16 bg-white" autoFocus value={budgetEdit.value} onChange={e => setBudgetEdit({ id: c.id, value: e.target.value })} onKeyDown={e => { if (e.key === "Enter" && Number(budgetEdit.value) > 0) act(c.id, "budget", Number(budgetEdit.value)); if (e.key === "Escape") setBudgetEdit(null); }} /><button onClick={() => Number(budgetEdit.value) > 0 && act(c.id, "budget", Number(budgetEdit.value))} className="font-bold text-brand-700">Save</button></span>
              : <button onClick={() => setBudgetEdit({ id: c.id, value: String(c.dailyBudget) })} className="font-bold text-brand-700 hover:underline">budget</button>)}
            <span className="text-slate-300">·</span>
            <button onClick={() => onOpen(kind, c.id, c.name)} className="font-bold text-brand-700 hover:underline">Open →</button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="text-xs font-bold text-brand-700 flex items-center gap-1 hover:gap-1.5 transition-all"><ArrowLeft className="w-3.5 h-3.5" /> Back to campaigns</button>

      {err && <div className="bg-amber-50 border border-amber-200 rounded-card px-4 py-3 text-sm text-amber-800">{err}</div>}

      {loading && !full ? <Loader2 className="w-5 h-5 animate-spin text-slate-300" /> : full && (
        <>
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="min-w-0">
              <p className="text-[11px] font-bold text-slate-400 uppercase">{levelLabel}{full.objective ? ` · ${full.objective.toLowerCase().replace(/_/g, " ")}` : ""}</p>
              <h3 className="text-lg font-extrabold text-ink-900">{full.name}</h3>
              <p className="text-[11px] text-slate-400">{full.dateStart && full.dateStop ? `${full.dateStart} → ${full.dateStop}` : ""}{full.dailyBudget != null ? ` · ${money(full.dailyBudget)}/day` : ""}</p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${deliveryPill(full.delivery).cls}`}>{deliveryPill(full.delivery).label}</span>
              {isAdmin && <button disabled={busy === full.id} onClick={() => act(full.id, full.effectiveStatus === "ACTIVE" ? "pause" : "resume")} className="px-3 py-1 rounded-lg border border-line text-[11px] font-bold text-ink-600 hover:bg-canvas">{full.effectiveStatus === "ACTIVE" ? "Pause" : "Resume"}</button>}
              {isAdmin && node.level === "campaign" && <button disabled={busy === full.id} onClick={async () => { if (await ask({ title: "Duplicate this campaign?", tone: "neutral", confirmLabel: "Duplicate", message: "The copy is created paused, so nothing sends until you start it.", facts: [{ label: "Campaign", value: full.name }] })) act(full.id, "duplicate"); }} className="px-2 py-1 rounded-lg border border-line text-[11px] font-bold text-ink-600 hover:bg-canvas"><Copy className="w-3 h-3" /></button>}
            </div>
          </div>

          {/* Full metric grid */}
          <div className="grid grid-cols-4 gap-2">
            {tiles.map(t => (
              <div key={t.label} className="bg-white border border-line rounded-card p-3">
                <p className="text-base font-extrabold text-ink-900 truncate">{t.value}</p>
                <p className="text-[10px] text-slate-500 font-semibold">{t.label}</p>
                {t.hint && <p className="text-[9px] text-slate-400">{t.hint}</p>}
              </div>
            ))}
          </div>

          {/* All actions Meta tracked */}
          {full.actions.length > 0 && (
            <section className="bg-white rounded-card border border-line p-4">
              <p className="text-[11px] font-bold text-slate-400 uppercase mb-2">All results Meta tracked</p>
              <div className="divide-y divide-line">
                <div className="grid grid-cols-[1fr_5rem_6rem] gap-2 py-1 text-[10px] font-bold text-slate-400 uppercase"><span>Action</span><span className="text-right">Count</span><span className="text-right">Cost each</span></div>
                {full.actions.map(a => {
                  const cost = full.costPerAction.find(c => c.type === a.type)?.value;
                  return (
                    <div key={a.type} className="grid grid-cols-[1fr_5rem_6rem] gap-2 py-1.5 text-sm">
                      <span className="text-ink-900 truncate">{humanizeAction(a.type)}</span>
                      <span className="text-right font-semibold">{a.value.toLocaleString()}</span>
                      <span className="text-right text-slate-500">{cost != null ? money(cost) : "—"}</span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Ad preview (ad level) */}
          {node.level === "ad" && (
            <section className="bg-white rounded-card border border-line p-4">
              <p className="text-[11px] font-bold text-slate-400 uppercase mb-2">Ad preview</p>
              {preview ? <div className="overflow-auto" dangerouslySetInnerHTML={{ __html: preview }} /> : <Loader2 className="w-4 h-4 animate-spin text-slate-300" />}
            </section>
          )}

          {/* Child cards */}
          {node.level !== "ad" && (
            <>
              {node.level === "campaign" && (
                <section className="space-y-2">
                  <p className="text-[11px] font-bold text-slate-400 uppercase">Ad sets ({adsets.length}) — click to drill in</p>
                  <div className="grid grid-cols-2 gap-2">{[...adsets].sort((a, b) => b.spend - a.spend).map(s => childCard(s, "adset"))}</div>
                  {adsets.length === 0 && <p className="text-[11px] text-slate-400">No ad sets.</p>}
                </section>
              )}
              <section className="space-y-2">
                <p className="text-[11px] font-bold text-slate-400 uppercase">Ads ({ads.length}) — click to drill in</p>
                <div className="grid grid-cols-2 gap-2">{[...ads].sort((a, b) => b.spend - a.spend).map(a => childCard(a, "ad"))}</div>
                {ads.length === 0 && <p className="text-[11px] text-slate-400">No ads.</p>}
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}

// Automated rules — the budget guardian, checked by the cron every ~5 minutes.
type AdRuleRow = { id: string; name: string; active: boolean; scopeCampaignId: string | null; metric: string; op: string; threshold: number; windowPreset: string; action: string; lastTriggeredAt: string | null; lastResult: string | null };

const RULE_METRICS: [string, string][] = [
  ["spend", "Spend"], ["cpc", "Cost per click"], ["ctr", "CTR %"], ["clicks", "Clicks"],
  ["conversations", "WhatsApp chats started"], ["leads", "Leads (our data)"], ["cost_per_lead", "Cost per lead (our data)"],
];
const RULE_WINDOWS: [string, string][] = [["today", "today"], ["last_7d", "last 7 days"], ["last_30d", "last 30 days"]];

function AdRulesPanel({ campaigns, isAdmin, currency }: { campaigns: { id: string; name: string }[]; isAdmin: boolean; currency: string }) {
  const ask = useConfirm();
  const [rules, setRules] = useState<AdRuleRow[] | null>(null);
  const [form, setForm] = useState<{ name: string; scopeCampaignId: string; metric: string; op: string; threshold: string; windowPreset: string; action: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(() => { fetch("/api/admin/meta/rules").then(r => r.json()).then(d => setRules(d.rules ?? [])).catch(() => setRules([])); }, []);
  useEffect(() => { load(); }, [load]);

  async function save() {
    if (!form || !form.name.trim() || !form.threshold.trim()) return;
    setBusy(true); setMsg(null);
    try {
      const d = await fetch("/api/admin/meta/rules", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: form.name, scopeCampaignId: form.scopeCampaignId || null, metric: form.metric, op: form.op, threshold: Number(form.threshold), windowPreset: form.windowPreset, action: form.action }),
      }).then(r => r.json());
      if (d.error) setMsg(d.error); else { setForm(null); load(); }
    } finally { setBusy(false); }
  }

  async function toggle(r: AdRuleRow) {
    await fetch("/api/admin/meta/rules", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...r, active: !r.active }) });
    load();
  }

  const metricLabel = (m: string) => RULE_METRICS.find(x => x[0] === m)?.[1] ?? m;
  const sentence = (r: AdRuleRow) =>
    `${r.action === "pause" ? "Pause" : "Alert"} ${r.scopeCampaignId ? (campaigns.find(c => c.id === r.scopeCampaignId)?.name ?? "one campaign") : "any campaign"} when ${metricLabel(r.metric).toLowerCase()} ${RULE_WINDOWS.find(w => w[0] === r.windowPreset)?.[1]} ${r.op === "gt" ? ">" : "<"} ${r.threshold}`;

  const editorRef = useRevealOnOpen(!!form);
  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-bold text-slate-400 uppercase">Automated rules — your budget guardian</p>
          <p className="text-[11px] text-slate-400 mt-0.5">Checked every few minutes. Unlike Meta&apos;s rules, these can watch <b>your real leads</b> — e.g. pause anything that spends {currency === "INR" ? "₹" : ""}1,000 with zero leads.</p>
        </div>
        {isAdmin && <button onClick={() => { setForm({ name: "", scopeCampaignId: "", metric: "cost_per_lead", op: "gt", threshold: "", windowPreset: "today", action: "pause" }); setMsg(null); }} className="px-3 py-1.5 rounded-lg bg-brand-700 text-white text-xs font-bold shrink-0"><Plus className="w-3.5 h-3.5 inline" /> Rule</button>}
      </div>

      {rules === null ? railLoading : rules.map(r => (
        <div key={r.id} className="flex items-center gap-2 border border-slate-100 rounded-control px-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-ink-900">{r.name}</p>
            <p className="text-[11px] text-slate-500">{sentence(r)}</p>
            {r.lastResult && <p className="text-[10px] text-amber-700 truncate">Last: {r.lastResult}{r.lastTriggeredAt ? ` (${new Date(r.lastTriggeredAt).toLocaleString()})` : ""}</p>}
          </div>
          {isAdmin && <>
            <button onClick={() => toggle(r)} className={`px-2.5 py-1 rounded-full text-[10px] font-bold shrink-0 ${r.active ? "bg-brand-100 text-brand-700" : "bg-slate-100 text-slate-500"}`}>{r.active ? "● ON" : "○ OFF"}</button>
            <button onClick={async () => { if (await ask({ title: "Delete this ad rule?", tone: "danger", confirmLabel: "Delete rule", facts: [{ label: "Rule", value: r.name }] })) { await fetch("/api/admin/meta/rules", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: r.id }) }); load(); } }} className="p-1 text-red-400 hover:text-red-600 shrink-0"><Trash2 className="w-3.5 h-3.5" /></button>
          </>}
        </div>
      ))}
      {rules !== null && rules.length === 0 && !form && <p className="text-xs text-slate-400">No rules yet — try: <i>pause any campaign when cost per lead today &gt; 500</i>.</p>}

      {form && (
        <div ref={editorRef} className="border-t border-slate-100 pt-3 space-y-2">
          <input className={`${inp} w-full`} placeholder="Rule name — e.g. CPL guard" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
          <div className="grid grid-cols-2 gap-2">
            <select className={inp} value={form.action} onChange={e => setForm({ ...form, action: e.target.value })}>
              <option value="pause">Pause the campaign</option>
              <option value="notify">Alert only (activity log)</option>
            </select>
            <select className={inp} value={form.scopeCampaignId} onChange={e => setForm({ ...form, scopeCampaignId: e.target.value })}>
              <option value="">…for any campaign</option>
              {campaigns.map(c => <option key={c.id} value={c.id}>only: {c.name}</option>)}
            </select>
            <select className={inp} value={form.metric} onChange={e => setForm({ ...form, metric: e.target.value })}>
              {RULE_METRICS.map(([k, l]) => <option key={k} value={k}>when {l}</option>)}
            </select>
            <select className={inp} value={form.windowPreset} onChange={e => setForm({ ...form, windowPreset: e.target.value })}>
              {RULE_WINDOWS.map(([k, l]) => <option key={k} value={k}>window: {l}</option>)}
            </select>
            <select className={inp} value={form.op} onChange={e => setForm({ ...form, op: e.target.value })}>
              <option value="gt">is greater than</option>
              <option value="lt">is less than</option>
            </select>
            <input className={inp} type="number" placeholder="threshold (e.g. 500)" value={form.threshold} onChange={e => setForm({ ...form, threshold: e.target.value })} />
          </div>
          <div className="flex items-center gap-3">
            <button onClick={save} disabled={busy || !form.name.trim() || !form.threshold.trim()} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-xs font-bold disabled:opacity-50">{busy ? "Saving…" : "Save rule"}</button>
            <button onClick={() => setForm(null)} className="text-xs text-slate-400 font-bold">cancel</button>
          </div>
          {msg && <p className="text-xs text-red-500">{msg}</p>}
        </div>
      )}
    </section>
  );
}

// ── Settings: automatic escalation clean-up ───────────────────────────────────
// Escalated chats pile up because nobody sets the status back once a handoff is
// dealt with, so the Escalated filter stops meaning "needs a human". This sweep
// resets long-abandoned ones. OFF by default and previewable, because it changes
// conversation status in bulk.
type SweepStatus = {
  enabled: boolean; staleAfterDays: number; everyDays: number;
  lastRunAt: string | null; lastResetCount: number | null; dueNow: number; nextRunAt: string | null;
};

function EscalationSweepCard({ isAdmin }: { isAdmin: boolean }) {
  const ask = useConfirm();
  const [s, setS] = useState<SweepStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch("/api/admin/escalation-sweep").then(r => r.json()).then(d => { if (!d.error) setS(d); }).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  async function save(patch: Partial<SweepStatus>) {
    if (!s) return;
    setBusy(true); setMsg(null);
    try {
      const d = await fetch("/api/admin/escalation-sweep", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: s.enabled, staleAfterDays: s.staleAfterDays, everyDays: s.everyDays, ...patch }),
      }).then(r => r.json());
      if (d.error) setMsg(d.error); else setS(d);
    } finally { setBusy(false); }
  }

  async function runNow() {
    if (!s) return;
    if (!(await ask({
      title: "Hand these chats back to the bot?", tone: "caution", confirmLabel: "Reset chats", typeToConfirm: "RESET",
      message: "Each one goes back to Active with its bot switched on, so the assistant may reply to any of them. This cannot be undone in bulk.",
      facts: [
        { label: "Chats", value: `${s.dueNow} escalated ${s.staleAfterDays}+ days ago` },
      ],
    }))) return;
    setBusy(true); setMsg(null);
    try {
      const d = await fetch("/api/admin/escalation-sweep", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runNow: true }),
      }).then(r => r.json());
      if (d.error) setMsg(d.error);
      else { setS(d.status); setMsg(`Reset ${d.reset} chat(s).`); }
    } finally { setBusy(false); }
  }

  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-bold text-slate-400 uppercase">Escalation clean-up</p>
          <p className="text-xs text-slate-500 mt-0.5">
            Chats left Escalated for a long time go back to Active and their bot is turned back on, so the Escalated list
            only shows what really needs a person. Turning the bot back on is the point — a chat a human replied to has the
            bot off, so resetting the status alone would leave it silent with nobody watching.
          </p>
        </div>
        {s === null ? <Loader2 className="w-4 h-4 animate-spin text-slate-300 shrink-0" /> : isAdmin && (
          <button onClick={() => save({ enabled: !s.enabled })} disabled={busy}
            className={`px-3 py-1.5 rounded-full text-xs font-bold shrink-0 disabled:opacity-60 ${s.enabled ? "bg-brand-100 text-brand-700" : "bg-slate-100 text-slate-500"}`}>
            {s.enabled ? "ON" : "OFF"}
          </button>
        )}
      </div>

      {s && (
        <>
          <div className="flex flex-wrap items-end gap-4 pt-1">
            <label className="text-[11px]">
              <span className="block font-bold text-slate-400 uppercase mb-1">Reset after</span>
              <span className="flex items-center gap-1.5">
                <input type="number" min={1} max={365} disabled={!isAdmin || busy} value={s.staleAfterDays}
                  onChange={e => setS({ ...s, staleAfterDays: Number(e.target.value) })}
                  onBlur={e => save({ staleAfterDays: Number(e.target.value) })}
                  className="w-16 border border-line rounded-control px-2 py-1 text-xs" />
                <span className="text-slate-500">days escalated</span>
              </span>
            </label>
            <label className="text-[11px]">
              <span className="block font-bold text-slate-400 uppercase mb-1">Runs every</span>
              <span className="flex items-center gap-1.5">
                <input type="number" min={1} max={365} disabled={!isAdmin || busy} value={s.everyDays}
                  onChange={e => setS({ ...s, everyDays: Number(e.target.value) })}
                  onBlur={e => save({ everyDays: Number(e.target.value) })}
                  className="w-16 border border-line rounded-control px-2 py-1 text-xs" />
                <span className="text-slate-500">days</span>
              </span>
            </label>
            {isAdmin && (
              <button onClick={runNow} disabled={busy || s.dueNow === 0}
                className="px-3 py-1.5 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas disabled:opacity-40">
                Run now
              </button>
            )}
          </div>

          {/* Blast radius before anything happens. */}
          <div className="text-[11px] text-slate-500 border-t border-line pt-2 space-y-0.5">
            <p>
              <b className={s.dueNow > 0 ? "text-amber-700" : "text-slate-600"}>{s.dueNow.toLocaleString()} chat(s)</b> would be reset right now
              {s.dueNow > 500 && <span className="text-amber-700"> — capped at 500 per run, so the rest follow on later runs</span>}.
            </p>
            <p>
              {s.lastRunAt
                ? <>Last run {new Date(s.lastRunAt).toLocaleString()}{s.lastResetCount != null ? ` · reset ${s.lastResetCount}` : ""}{s.enabled && s.nextRunAt ? ` · next ${new Date(s.nextRunAt).toLocaleDateString()}` : ""}</>
                : "Never run."}
            </p>
            {s.dueNow === 0 && <p className="text-slate-400">Nothing is old enough yet. If you just applied migration 0068, existing chats are dated from the customer&apos;s last message.</p>}
          </div>
          {msg && <p className="text-[11px] font-semibold text-brand-700">{msg}</p>}
        </>
      )}
    </section>
  );
}

// ── Settings: welcome + away messages, quick replies ──────────────────────────
type WelcomeS = { enabled: boolean; text: string };
type AwayS = { enabled: boolean; text: string; startHour: number; endHour: number; tzOffsetMinutes: number };

// ── Sign-in security: passkeys, and who is actually covered by 2FA ──
//
// Passkeys are per-person (everyone manages their own); the coverage list is
// the admin answer to "is the whole team on a second factor yet?", which is the
// only way that question has a truthful answer — 0079 not being applied makes
// 2FA a silent no-op, so `available` is shown rather than assumed.
type PasskeyRow = { id: string; deviceName: string; backedUp: boolean; createdAt: string; lastUsedAt: string | null };
type TwoFaRow = { email: string; name: string; role: Role; enrolled: boolean; recovery: { phone: string; verified: boolean; usable: boolean } | null; passkeys: number };

function deviceLabel(): string {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android phone";
  if (/Mac OS X/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows PC";
  return "This device";
}

// Everyone's own account screen. Deliberately its own tab rather than a section
// of Settings: Settings is admin-only, so while this lived there a member could
// never add the recovery number their password reset depends on.
function SecurityTab() {
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => { fetch("/api/admin/me").then(r => r.json()).then(d => setIsAdmin(d.user?.role === "admin")).catch(() => {}); }, []);
  return <SignInSecurity isAdmin={isAdmin} />;
}

function SignInSecurity({ isAdmin }: { isAdmin: boolean }) {
  const ask = useConfirm();
  const [passkeys, setPasskeys] = useState<PasskeyRow[]>([]);
  const [pkAvailable, setPkAvailable] = useState(true);
  const [coverage, setCoverage] = useState<{ available: boolean; covered: number; total: number; users: TwoFaRow[] } | null>(null);
  const [canPasskey, setCanPasskey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<{ available: boolean; phone: string | null; verified: boolean } | null>(null);
  const [phoneInput, setPhoneInput] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [awaitingCode, setAwaitingCode] = useState(false);

  useEffect(() => { setCanPasskey(browserSupportsWebAuthn()); }, []);

  const load = useCallback(() => {
    fetch("/api/admin/passkeys").then(r => r.json()).then(d => { setPasskeys(d.passkeys ?? []); setPkAvailable(d.available !== false); }).catch(() => {});
    fetch("/api/admin/recovery").then(r => r.json()).then(d => { if (!d.error) setRecovery(d); }).catch(() => {});
    if (isAdmin) fetch("/api/admin/2fa").then(r => r.json()).then(d => { if (!d.error) setCoverage(d); }).catch(() => {});
  }, [isAdmin]);
  useEffect(() => { load(); }, [load]);

  async function addPasskey() {
    setBusy(true); setMsg(null);
    try {
      const optionsJSON = await fetch("/api/admin/passkeys/options", { method: "POST" }).then(r => r.json());
      if (optionsJSON.error) { setMsg(optionsJSON.error); return; }
      const response = await startRegistration({ optionsJSON });
      const res = await fetch("/api/admin/passkeys/verify", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ response, label: deviceLabel() }),
      });
      const d = await res.json();
      if (!res.ok) { setMsg(d.error || "Could not add that passkey"); return; }
      // A device-bound passkey disappears with the device, and this is the only
      // moment anyone is thinking about it.
      if (!d.backedUp) setMsg("Added — but this one lives only on this device. If you lose it you will need a backup code.");
      load();
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name !== "NotAllowedError" && name !== "AbortError") setMsg(err instanceof Error ? err.message : "Could not add that passkey");
    } finally { setBusy(false); }
  }

  async function removePasskey(p: PasskeyRow) {
    if (!(await ask({
      title: "Remove this passkey?", tone: "danger", confirmLabel: "Remove passkey",
      message: passkeys.length === 1
        ? "This is your only passkey — you will be back to password and a 6-digit code."
        : "You can still sign in with your other passkeys, or with your password and a code.",
      facts: [{ label: "Passkey", value: p.deviceName }],
    }))) return;
    await fetch("/api/admin/passkeys", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: p.id }) });
    load();
  }

  async function sendRecoveryCode() {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/recovery", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: phoneInput }) });
      const d = await res.json();
      if (!res.ok) { setMsg(d.error || "Could not send the code"); return; }
      setAwaitingCode(true); setMsg("Code sent on WhatsApp. It expires shortly.");
    } finally { setBusy(false); }
  }

  async function confirmRecovery() {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/recovery/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: recoveryCode }) });
      const d = await res.json();
      if (!res.ok) { setMsg(d.error || "That code is not right"); return; }
      setAwaitingCode(false); setRecoveryCode(""); setPhoneInput(""); setMsg("Recovery number verified.");
      load();
    } finally { setBusy(false); }
  }

  async function removeRecovery() {
    if (!(await ask({
      title: "Remove your recovery number?", tone: "danger", confirmLabel: "Remove number",
      message: "You will not be able to reset your own password by WhatsApp. An admin would have to set a new one for you.",
    }))) return;
    await fetch("/api/admin/recovery", { method: "DELETE" });
    setAwaitingCode(false);
    load();
  }

  async function reset2fa(u: TwoFaRow) {
    if (!(await ask({
      title: "Reset two-factor for this person?", tone: "danger", confirmLabel: "Reset 2FA",
      message: "They set it up again at their next sign-in. Until they do, their account is back to a password alone — so only do this when they have actually lost their phone.",
      facts: [{ label: "Account", value: u.email }],
    }))) return;
    await fetch("/api/admin/2fa", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: u.email }) });
    load();
  }

  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-4">
      <div>
        <p className="text-xs font-bold text-slate-400 uppercase">Sign-in security</p>
        <p className="text-xs text-slate-500 mt-0.5">A passkey signs you in with your fingerprint, face or device PIN — nothing to type and nothing a fake login page can capture, because your browser will only offer it to this exact domain.</p>
      </div>

      {!pkAvailable && <p className="text-xs text-amber-700 bg-amber-50 rounded-control px-3 py-2">Passkeys are not set up on this deployment — apply migration <code className="font-mono">0080_passkeys.sql</code>.</p>}

      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold text-ink-900">Your passkeys</p>
        {canPasskey && pkAvailable && (
          <button onClick={addPasskey} disabled={busy}
            className="shrink-0 px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-60">
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />} Add a passkey
          </button>
        )}
      </div>

      {!canPasskey && <p className="text-xs text-ink-400">This browser does not support passkeys.</p>}
      {canPasskey && pkAvailable && passkeys.length === 0 && (
        <p className="text-xs text-ink-400">No passkeys yet. Add one and you will not need your password or a code on this device again.</p>
      )}

      {passkeys.map(p => (
        <div key={p.id} className="flex items-center gap-3 border border-line rounded-control px-3 py-2.5">
          <div className="w-8 h-8 rounded-full bg-ink-950 text-white flex items-center justify-center shrink-0"><KeyRound className="w-4 h-4" /></div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink-900 truncate">
              {p.deviceName}
              <span className="ml-2 text-[10px] font-bold text-ink-400">{p.backedUp ? "· SYNCED" : "· THIS DEVICE ONLY"}</span>
            </p>
            <p className="text-[11px] text-ink-400">
              Added {new Date(p.createdAt).toLocaleDateString()}
              {p.lastUsedAt ? ` · last used ${new Date(p.lastUsedAt).toLocaleDateString()}` : " · not used yet"}
            </p>
          </div>
          <button onClick={() => removePasskey(p)} className="shrink-0 p-1.5 rounded-control text-ink-400 hover:text-red-600 hover:bg-red-50"><Trash2 className="w-4 h-4" /></button>
        </div>
      ))}

      <div className="pt-2 border-t border-line space-y-2">
        <p className="text-xs font-semibold text-ink-900">Recovery number</p>
        {recovery && !recovery.available && (
          <p className="text-xs text-amber-700 bg-amber-50 rounded-control px-3 py-2">Not set up on this deployment — apply migration <code className="font-mono">0081_recovery_phone.sql</code>.</p>
        )}

        {/* The nudge. Without a verified number, a forgotten password is an
            admin ticket — and with 2FA now required, that happens more. */}
        {recovery?.available && !recovery.verified && (
          <p className="text-xs text-amber-700 bg-amber-50 rounded-control px-3 py-2">
            You have no recovery number yet. Without one you cannot reset your own password — an admin has to do it for you.
          </p>
        )}

        {recovery?.available && recovery.verified && (
          <div className="flex items-center gap-3 border border-line rounded-control px-3 py-2.5">
            <div className="w-8 h-8 rounded-full bg-brand-50 text-brand-700 flex items-center justify-center shrink-0"><Smartphone className="w-4 h-4" /></div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-ink-900">{recovery.phone} <span className="ml-1 text-[10px] font-bold text-brand-700">· VERIFIED</span></p>
              <p className="text-[11px] text-ink-400">
                Forgotten passwords are reset with a code sent here on WhatsApp.
                {!isAdmin && " Set once — ask an admin if it needs to change."}
              </p>
            </div>
            {isAdmin && <button onClick={removeRecovery} className="shrink-0 p-1.5 rounded-control text-ink-400 hover:text-red-600 hover:bg-red-50"><Trash2 className="w-4 h-4" /></button>}
          </div>
        )}

        {/* An admin entered this when the account was made: it can be confirmed,
            not swapped, so nobody can quietly point recovery at another phone. */}
        {recovery?.available && !recovery.verified && recovery.phone && !awaitingCode && (
          <div className="flex items-center gap-2">
            <p className="flex-1 text-sm text-ink-900">{recovery.phone}</p>
            <button onClick={sendRecoveryCode} disabled={busy}
              className="shrink-0 px-3 py-2 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">Send code</button>
          </div>
        )}

        {recovery?.available && !recovery.verified && !recovery.phone && !awaitingCode && (
          <div className="flex gap-2">
            <input value={phoneInput} onChange={e => setPhoneInput(e.target.value)} placeholder="919876543210"
              className="flex-1 border border-line rounded-control px-3 py-2 text-sm bg-white text-ink-900 placeholder:text-ink-400" />
            <button onClick={sendRecoveryCode} disabled={busy || !phoneInput.trim()}
              className="shrink-0 px-3 py-2 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">Send code</button>
          </div>
        )}

        {recovery?.available && awaitingCode && (
          <div className="flex gap-2">
            <input value={recoveryCode} onChange={e => setRecoveryCode(e.target.value)} placeholder="Code from WhatsApp" inputMode="numeric"
              className="flex-1 border border-line rounded-control px-3 py-2 text-sm bg-white text-ink-900 placeholder:text-ink-400" />
            <button onClick={confirmRecovery} disabled={busy || !recoveryCode.trim()}
              className="shrink-0 px-3 py-2 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">Verify</button>
          </div>
        )}

        {recovery?.available && !recovery.verified && (
          <p className="text-[11px] text-ink-400">Include the country code. Once verified it is fixed — only an admin can change it.</p>
        )}
      </div>

      {isAdmin && coverage && (
        <div className="pt-2 border-t border-line space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-ink-900">Two-factor across the team</p>
            <p className={`text-xs font-bold ${coverage.covered === coverage.total ? "text-brand-700" : "text-amber-700"}`}>{coverage.covered} of {coverage.total}</p>
          </div>
          {!coverage.available && <p className="text-xs text-amber-700 bg-amber-50 rounded-control px-3 py-2">Two-factor is not enforced — apply migration <code className="font-mono">0079_two_factor.sql</code>. Everyone is on a password alone until then.</p>}
          {coverage.users.map(u => (
            <div key={u.email} className="flex items-center gap-3 text-xs">
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${u.enrolled ? "bg-brand-600" : "bg-amber-500"}`} />
              <span className="min-w-0 flex-1 truncate text-ink-900">{u.name || u.email}</span>
              {/* Which number resets THIS account — the answer to "is that
                  number right, and whose is it?" without exposing it publicly. */}
              <span className={`tabular-nums shrink-0 ${u.recovery?.usable ? "text-ink-400" : "text-amber-700"}`}
                title={u.recovery ? (u.recovery.verified ? "Verified — they proved this handset" : u.recovery.usable ? "You entered this, so a reset code can go to it now. It verifies itself the first time it is used." : "They entered this themselves and never confirmed it — it cannot reset anything") : "No recovery number — this person cannot reset their own password"}>
                {u.recovery ? `${u.recovery.phone}${u.recovery.verified ? "" : u.recovery.usable ? " (set by you)" : " (unconfirmed)"}` : "no number"}
              </span>
              <span className={u.passkeys > 0 ? "text-ink-400" : "text-ink-300"} title={u.passkeys > 0 ? `${u.passkeys} passkey${u.passkeys === 1 ? "" : "s"} on this account` : "No passkey — signs in with password and a code"}>
                {u.passkeys > 0 ? `${u.passkeys} passkey${u.passkeys === 1 ? "" : "s"}` : "no passkey"}
              </span>
              <span className={u.enrolled ? "text-ink-400" : "text-amber-700 font-semibold"}>{u.enrolled ? "2FA on" : "2FA off"}</span>
              {u.enrolled && <button onClick={() => reset2fa(u)} className="text-ink-400 hover:text-red-600 font-semibold">reset</button>}
            </div>
          ))}
        </div>
      )}

      {msg && <p className="text-xs text-ink-900 bg-canvas rounded-control px-3 py-2">{msg}</p>}
    </section>
  );
}

// ── Team members + activity log ──
type TeamUserRow = { id: string; email: string; name: string; title: string; role: Role; active: boolean; lastLoginAt: string | null; team?: Team | null; channelId?: string | null };

function TeamManager() {
  const ask = useConfirm();
  const channels = useChannelList();
  const [users, setUsers] = useState<TeamUserRow[]>([]);
  const [owner, setOwner] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<{ id?: string; email: string; name: string; title: string; role: Role; password: string; active: boolean; team: "" | Team; channelId: string; phone: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch("/api/admin/team").then(r => r.json()).then(d => { setUsers(d.users ?? []); setOwner(d.owner ?? null); setNotice(d.notice ?? null); }).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  async function save() {
    if (!form) return;
    if (!form.email.trim()) { setMsg("Email is required."); return; }
    if (!form.id && !form.password.trim()) { setMsg("Password is required for a new member."); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/team", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...form, channelId: form.channelId || null }) });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || "Save failed");
      // The member saved even if their recovery number did not — say so rather
      // than closing the form on a half-done save.
      else if (d.notice) { setMsg(d.notice); load(); }
      else { setForm(null); load(); }
    } finally { setBusy(false); }
  }

  async function remove(u: TeamUserRow) {
    if (!(await ask({
      title: "Remove this person's access?", tone: "danger", confirmLabel: "Remove access",
      message: "They are signed out immediately and cannot log in again until you re-invite them.",
      facts: [{ label: "Account", value: u.email }],
    }))) return;
    await fetch("/api/admin/team", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: u.id, email: u.email }) });
    closeIfDeleted(setForm, u.id);
    load();
  }

  const editorRef = useRevealOnOpen(!!form);
  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-bold text-slate-400 uppercase">Team members</p>
          <p className="text-xs text-slate-500 mt-0.5">Everyone gets their own login. Admins can manage numbers, team, and settings; members get everything else (inbox, broadcasts, flows…). All actions are recorded in the activity log.</p>
        </div>
        <button onClick={() => { setForm({ email: "", name: "", title: "", role: "member", password: "", active: true, team: "", channelId: "", phone: "" }); setMsg(null); }}
          className="shrink-0 px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold flex items-center gap-1.5"><Plus className="w-3.5 h-3.5" /> Add member</button>
      </div>

      {notice && <p className="text-xs text-amber-700 bg-amber-50 rounded-control px-3 py-2">{notice} — apply migration <code className="font-mono">0014_team.sql</code>.</p>}

      {owner && (
        <div className="flex items-center gap-3 border border-line rounded-control px-3 py-2.5 bg-canvas/50">
          <div className="w-8 h-8 rounded-full bg-ink-950 text-white flex items-center justify-center text-xs font-bold shrink-0">★</div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink-900 truncate">{owner} <span className="text-[10px] font-bold text-brand-700">· OWNER</span></p>
            <p className="text-[11px] text-ink-400">The env account — always admin, managed via ADMIN_USER/ADMIN_PASSWORD</p>
          </div>
        </div>
      )}

      {users.map(u => (
        <div key={u.id} className="flex items-center gap-3 border border-line rounded-control px-3 py-2.5">
          <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${u.active ? "bg-brand-50 text-brand-700" : "bg-canvas text-ink-400"}`}>
            {(u.name || u.email).slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink-900 truncate">
              {u.name || u.email} <span className={`text-[10px] font-bold ${u.role === "admin" ? "text-brand-700" : u.role === "lead" ? "text-blue-600" : "text-ink-400"}`}>· {ROLE_SHORT[u.role]?.toUpperCase() ?? "MEMBER"}</span>
              {!u.active && <span className="text-[10px] font-bold text-red-500"> · DISABLED</span>}
              {u.team && <span className="text-[10px] font-bold text-blue-600"> · {TEAM_SHORT[u.team].toUpperCase()}</span>}
              {/* An unassigned MEMBER sees every number. Admins see everything by
                  design, so only flag the case that is probably an oversight. */}
              {!u.team && u.role !== "admin" && <span className="text-[10px] font-bold text-amber-600" title="No team, so they see every number's chats. Assign a team to scope their inbox."> · ALL NUMBERS</span>}
            </p>
            <p className="text-[11px] text-ink-400 truncate">{u.title ? `${u.title} · ` : ""}{u.email}{u.channelId ? ` · works ${channels.find(c => c.id === u.channelId)?.name ?? "a number"}` : ""}{u.lastLoginAt ? ` · last login ${new Date(u.lastLoginAt).toLocaleString()}` : " · never logged in"}</p>
          </div>
          <button onClick={() => { setForm({ id: u.id, email: u.email, name: u.name, title: u.title ?? "", role: u.role, password: "", active: u.active, team: u.team ?? "", channelId: u.channelId ?? "", phone: "" }); setMsg(null); }}
            className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0">Edit</button>
          <button onClick={() => remove(u)} className="p-1.5 text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-lg shrink-0"><Trash2 className="w-4 h-4" /></button>
        </div>
      ))}

      {form && (
        <div ref={editorRef} className="border-2 border-brand-700/30 rounded-control p-3 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <input className={inp} placeholder="email@company.com" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} disabled={!!form.id} />
            <input className={inp} placeholder="Full name" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
            <input className={inp} placeholder="Role / persona — e.g. Sales Counsellor, Support Lead" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} />
            <select className={inp} value={form.role} onChange={e => setForm({ ...form, role: e.target.value as Role })}>
              {ROLES.map(r => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
            </select>
            <input className={inp} type="password" placeholder={form.id ? "New password (blank = keep current)" : "Password"} value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} />
            <input className={inp} placeholder="WhatsApp number — 919876543210" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })}
              title="Used only to send them a password-reset code. They confirm it themselves the first time they sign in, and after that only an admin can change it." />
            <select className={inp} value={form.team} onChange={e => setForm({ ...form, team: e.target.value as "" | Team })} title="Pin this person to one team. Their Live Chat then shows only the numbers assigned to that team.">
              <option value="">Team: all numbers (no restriction)</option>
              {TEAMS.map(t => <option key={t} value={t}>Team: {TEAM_LABELS[t]}</option>)}
            </select>
          </div>
          <div>
            <select className={`${inp} w-full`} value={form.channelId} onChange={e => setForm({ ...form, channelId: e.target.value })}
              title="The number this person personally works — their own coexistence line. Shared numbers stay unassigned.">
              <option value="">No number of their own</option>
              {(() => {
                // Grouped by team so a mismatch is visible while choosing, and
                // an already-taken number says so rather than silently
                // double-booking. Not blocked: a real handover period wants both
                // people on the line for a while.
                const order: (Team | null)[] = [...TEAMS, null];
                return order
                  .map(t => [t, channels.filter(c => (c.kind ?? "whatsapp") === "whatsapp" && (c.team ?? null) === t)] as const)
                  .filter(([, cs]) => cs.length > 0)
                  .map(([t, cs]) => (
                    <optgroup key={t ?? "none"} label={t ? TEAM_LABELS[t] : "No team assigned"}>
                      {cs.map(c => {
                        const taken = users.find(u => u.channelId === c.id && u.id !== form.id);
                        return <option key={c.id} value={c.id}>{c.name}{taken ? ` — currently ${taken.name || taken.email}` : ""}</option>;
                      })}
                    </optgroup>
                  ));
              })()}
            </select>
            <p className="text-[11px] text-ink-400 mt-1">Their own line — the coexistence number they answer from their phone. Numbers are added unassigned; attach one here. Shared lines like Organic or PPC SM stay with no owner.</p>
          </div>
          {/* A number from another team is allowed but almost never intended. */}
          {form.channelId && form.team && channels.find(c => c.id === form.channelId)?.team && channels.find(c => c.id === form.channelId)?.team !== form.team && (
            <p className="text-[11px] text-amber-700 bg-amber-50 rounded-control px-3 py-2">That number belongs to <b>{TEAM_SHORT[channels.find(c => c.id === form.channelId)!.team!]}</b> but this person is on <b>{TEAM_SHORT[form.team]}</b>. They won&apos;t see its chats in Live Chat — team scoping decides that, not this field.</p>
          )}
          {form.role === "admin" && form.team && (
            <p className="text-[11px] text-amber-700 bg-amber-50 rounded-control px-3 py-2">Super admins always see every number — the team above will be saved but won&apos;t restrict this person. Use <b>Team lead</b> for someone who runs one team.</p>
          )}
          {/* A lead is scoped THROUGH their team, so a lead with no team comes
              back unrestricted. Refused by the API and by 0076 as well; said
              here so it is caught before the save. */}
          {form.role === "lead" && !form.team && (
            <p className="text-[11px] text-red-600 bg-red-50 rounded-control px-3 py-2">A team lead must be pinned to a team — pick one above, or their portal would show every number.</p>
          )}
          {form.role === "lead" && form.team && (
            <p className="text-[11px] text-ink-400">Sees <b>{TEAM_SHORT[form.team]}</b>&apos;s numbers and everyone&apos;s chats on them, plus <b>Team Progress</b> for that team. Not settings, numbers or team management — those stay with a super admin.</p>
          )}
          {form.role === "member" && !form.team && (
            <p className="text-[11px] text-ink-400">No team means this member sees <b>every</b> number&apos;s chats. Pick a team to give them their own inbox.</p>
          )}
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-ink-600 cursor-pointer"><input type="checkbox" className="accent-brand-700" checked={form.active} onChange={e => setForm({ ...form, active: e.target.checked })} /> active</label>
            <div className="flex-1" />
            <button onClick={save} disabled={busy} className="px-4 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">{busy ? "Saving…" : "Save member"}</button>
            <button onClick={() => setForm(null)} className="px-2 py-1.5 text-xs font-semibold text-ink-400 hover:text-ink-900">Cancel</button>
          </div>
          {msg && <p className="text-xs text-red-500">{msg}</p>}
        </div>
      )}
      {!users.length && !form && !notice && <p className="text-xs text-ink-400">No members yet — only the owner account can log in.</p>}
    </section>
  );
}

const ACTION_LABELS: Record<string, string> = {
  "auth.login": "Signed in", "broadcast.send": "Sent broadcast", "broadcast.test": "Sent test message", "template.create": "Created template",
  "template.delete": "Deleted template", "form.create": "Created form", "form.publish": "Published form",
  "form.delete": "Deleted form", "form.deprecate": "Deprecated form", "flow.save": "Saved flow",
  "flow.delete": "Deleted flow", "inbox.reply": "Replied in inbox", "contacts.import": "Imported contacts",
  "channel.save": "Saved WhatsApp number", "channel.delete": "Removed WhatsApp number",
  "rule.save": "Saved API rule", "rule.toggle": "Toggled API rule", "rule.delete": "Deleted API rule",
  "settings.save": "Changed settings", "optout.add": "Added opt-out", "optout.remove": "Removed opt-out",
  "team.add": "Added team member", "team.update": "Updated team member", "team.remove": "Removed team member",
  "ads.connect": "Connected ad account", "ads.pause": "Paused ad campaign", "ads.resume": "Resumed ad campaign", "ads.budget": "Changed ad budget",
  "contact.update": "Updated contact",
};

function ActivityLog() {
  const [entries, setEntries] = useState<{ id: string; userEmail: string; userName: string; action: string; detail: string; at: string }[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const d = await fetch("/api/admin/activity?limit=200").then(r => r.json());
      setEntries(d.activity ?? []);
    } catch { /* keep last */ }
    setRefreshing(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-bold text-slate-400 uppercase">Activity log</p>
          <p className="text-xs text-slate-500 mt-0.5">Who did what, newest first — logins, broadcasts, template/flow/form changes, inbox replies, settings.</p>
        </div>
        <button onClick={load} disabled={refreshing} className="shrink-0 px-3 py-1.5 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas flex items-center gap-1.5 disabled:opacity-60">
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} /> Refresh
        </button>
      </div>
      <div className="max-h-96 overflow-y-auto divide-y divide-line -mx-5 px-5">
        {entries.map(e => (
          <div key={e.id} className="py-2 flex items-start gap-3">
            <div className="w-7 h-7 rounded-full bg-brand-50 text-brand-700 flex items-center justify-center text-[10px] font-bold shrink-0 mt-0.5">
              {(e.userName || e.userEmail).slice(0, 1).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] text-ink-900">
                <span className="font-semibold">{e.userName || e.userEmail}</span>{" "}
                <span className="text-ink-600">{ACTION_LABELS[e.action] ?? e.action}</span>
                {e.detail && <span className="text-ink-400"> — {e.detail}</span>}
              </p>
              <p className="text-[11px] text-ink-400">{new Date(e.at).toLocaleString()}</p>
            </div>
          </div>
        ))}
        {entries.length === 0 && <p className="py-6 text-center text-xs text-ink-400">No activity recorded yet (needs migration 0014_team.sql).</p>}
      </div>
    </section>
  );
}

// ── WhatsApp numbers (multi-WABA channels) ──
const EMPTY_CHANNEL = { id: undefined as string | undefined, name: "", phoneId: "", wabaId: "", token: "", appId: "", agentId: "", kbTag: "", crmSource: "", team: "" as "" | Team, mode: "full" as "full" | "manual", active: true, isDefault: false };

// Distinct KB topic tags for the per-channel knowledge picker — same client-side
// derivation the flow editor uses (tags live on kb_documents, no dedicated API).
async function fetchKbTags(): Promise<string[]> {
  try {
    const d = await fetch("/api/admin/kb").then(r => r.json());
    return [...new Set(((d.documents ?? []) as { tag?: string | null }[]).map(x => x.tag).filter((t): t is string => !!t))].sort();
  } catch { return []; }
}

function ChannelsManager() {
  const ask = useConfirm();
  const [channels, setChannels] = useState<ChannelRow[]>([]);
  // Who personally works each number (0075), so a line shows its counsellor
  // rather than only its team.
  const [owners, setOwners] = useState<{ name: string; email: string; channelId?: string | null }[]>([]);
  useEffect(() => { fetch("/api/admin/team/members").then(r => r.json()).then(d => setOwners(d.members ?? [])).catch(() => {}); }, []);
  const ownerOf = (channelId: string) => owners.find(o => o.channelId === channelId);

  // WhatsApp numbers grouped by team, teams in funnel order and unassigned
  // last. Empty sections are dropped so a workspace that never uses `api`
  // doesn't carry a permanently empty heading.
  const waGroups = (() => {
    const wa = channels.filter(c => (c.kind ?? "whatsapp") === "whatsapp");
    const order: (Team | null)[] = [...TEAMS, null];
    return order
      .map(t => [t, wa.filter(c => (c.team ?? null) === t)] as const)
      .filter(([, chans]) => chans.length > 0);
  })();
  const [envMode, setEnvMode] = useState(false);
  const [agents, setAgents] = useState<{ id: string; name: string }[]>([]);
  const [kbTags, setKbTags] = useState<string[]>([]);
  const [form, setForm] = useState<typeof EMPTY_CHANNEL | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [profileFor, setProfileFor] = useState<{ id: string; name: string } | null>(null);
  const [envPrimary, setEnvPrimary] = useState<{ phoneId: string; wabaId: string; appId: string; hasToken: boolean } | null>(null);
  const [envManaged, setEnvManaged] = useState(false);
  const [primaryPhone, setPrimaryPhone] = useState<string | null>(null);   // live dialable number of the effective default

  const load = useCallback(async () => {
    const d = await fetch("/api/admin/channels").then(r => r.json()).catch(() => ({ channels: [] }));
    setChannels(d.channels ?? []); setEnvMode(d.envMode ?? false);
    setEnvPrimary(d.envPrimary ?? null); setEnvManaged(!!d.envManaged);
    CHANNELS_CACHE = d.channels ?? [];     // keep the shared pickers in sync
  }, []);
  useEffect(() => { load(); }, [load]);
  // The effective default number's real phone number: the explicit default
  // channel if one is set, else the env number (no channelId). Best-effort.
  useEffect(() => {
    const def = channels.find(c => (c.kind ?? "whatsapp") === "whatsapp" && c.isDefault && c.active);
    const qs = def ? `?channelId=${encodeURIComponent(def.id)}` : "";
    fetch(`/api/admin/broadcast/limits${qs}`).then(r => r.json()).then(d => setPrimaryPhone(d.displayPhone ?? null)).catch(() => {});
  }, [channels]);

  // Bring the env primary number under portal management: prefill the form with
  // its non-secret ids (from env) and mark it default; the admin pastes the token.
  function managePrimary() {
    if (!envPrimary) return;
    setForm({ ...EMPTY_CHANNEL, name: "Primary number", phoneId: envPrimary.phoneId, wabaId: envPrimary.wabaId, appId: envPrimary.appId, isDefault: true });
    setProfileFor(null);
    setMsg("Paste this number's access token, then Save — it becomes your editable default number for sends.");
  }
  useEffect(() => { fetch("/api/admin/ai/agents").then(r => r.json()).then(d => setAgents((d.agents ?? []).map((a: { id: string; name: string }) => ({ id: a.id, name: a.name })))).catch(() => {}); }, []);
  useEffect(() => { fetchKbTags().then(setKbTags); }, []);

  async function save() {
    if (!form) return;
    if (!form.name.trim() || !form.phoneId.trim() || !form.wabaId.trim()) { setMsg("Name, Phone Number ID and WABA ID are required."); return; }
    if (!form.id && !form.token.trim()) { setMsg("Access token is required for a new number."); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/channels", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, agentId: form.agentId || null, kbTag: form.kbTag || null, crmSource: form.crmSource?.trim() || null, team: form.team || null, appId: form.appId || null }),
      });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || "Save failed");
      else { setForm(null); load(); }
    } finally { setBusy(false); }
  }

  // variant "new" = fresh number; "coex" = a counselor's number that stays on
  // the WhatsApp Business phone app (QR-scan) and ADDS the portal on top.
  async function connectWithMeta(variant: "new" | "coex" = "new") {
    if (!whatsappSignupReady()) { setMsg(`Not enabled yet — this deployment is missing ${whatsappSignupMissing().join(" + ")} (an EMPTY value counts as missing; NEXT_PUBLIC_* vars are baked in at build time, so redeploy after setting them). Setup steps: docs/coexistence.md. For now, use "Add number".`); return; }
    setBusy(true); setMsg(null);
    try {
      const { code, wabaId, phoneNumberId } = await launchWhatsAppSignup(variant);
      const res = await fetch("/api/admin/onboarding/whatsapp", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, wabaId, phoneNumberId, coex: variant === "coex" }),
      });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || "Connection failed");
      else { setForm(null); if (d.notice) setMsg(d.notice); load(); }
    } catch (e) { setMsg(e instanceof Error ? e.message : "Connection cancelled"); }
    finally { setBusy(false); }
  }

  async function remove(id: string) {
    if (!(await ask({
      title: "Remove this number?", tone: "danger", confirmLabel: "Remove number",
      message: "Its conversations stay, but replies will go out through the default credentials instead — which may be a different WhatsApp Business Account, where this number's templates do not exist.",
    }))) return;
    await fetch("/api/admin/channels", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
    closeIfDeleted(setForm, id);
    load();
  }

  const editorRef = useRevealOnOpen(!!form);
  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-[240px] flex-1">
          <p className="text-xs font-bold text-slate-400 uppercase">WhatsApp numbers</p>
          <p className="text-xs text-slate-500 mt-0.5">Connect multiple numbers/WABAs — each gets its own AI persona, flows, templates, and broadcasts. Inbound routes automatically; replies always leave from the same number.</p>
        </div>
        <div className="flex items-center flex-wrap gap-2 shrink-0">
          {(whatsappSignupReady() || metaPreview()) && (
            <>
              <button onClick={() => connectWithMeta("new")} disabled={busy} className="px-3 py-1.5 rounded-control bg-[#0783fd] hover:bg-[#0668d6] text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-60">
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Phone className="w-3.5 h-3.5" />} Connect with Facebook
              </button>
              <button onClick={() => connectWithMeta("coex")} disabled={busy}
                title="Coexistence: bring a counselor's number that's on the WhatsApp Business phone app. They scan a QR code from the app; the app and its chats keep working, and the number ALSO shows up here (Live Chat, CRM logging). Connects in manual mode — no bot on the line."
                className="px-3 py-1.5 rounded-control border border-[#0783fd] text-[#0783fd] hover:bg-sky-50 text-xs font-bold flex items-center gap-1.5 disabled:opacity-60">
                <Smartphone className="w-3.5 h-3.5" /> Connect existing app number
              </button>
              {!whatsappSignupReady() && <span className="text-[10px] font-bold text-amber-600 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5">Preview</span>}
            </>
          )}
          <button onClick={() => { setForm({ ...EMPTY_CHANNEL }); setMsg(null); }} className="px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold flex items-center gap-1.5"><Plus className="w-3.5 h-3.5" /> Add number</button>
        </div>
      </div>

      {msg && !form && <p className="text-xs text-red-500">{msg}</p>}

      {/* Primary number — the one unpinned sends/broadcasts leave from. */}
      {(() => {
        const waChannels = channels.filter(c => (c.kind ?? "whatsapp") === "whatsapp");
        const def = waChannels.find(c => c.isDefault && c.active);
        return (
          <div className="rounded-control border border-line bg-canvas/60 px-3 py-2.5 flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-brand-100 text-brand-700 flex items-center justify-center shrink-0"><Star className="w-4 h-4" /></div>
            <div className="min-w-0 flex-1">
              <p className="text-[10px] font-bold text-ink-400 uppercase tracking-wide">Primary number · default for broadcasts when no number is picked</p>
              {def
                ? <p className="text-sm font-semibold text-ink-900 truncate">{def.name}{primaryPhone && <span className="font-mono text-[11px] text-ink-400"> · {primaryPhone}</span>} <span className="text-[10px] font-bold text-brand-700">· portal-managed</span></p>
                : envPrimary?.phoneId
                  ? <p className="text-sm font-semibold text-ink-900 truncate">{primaryPhone ?? "Connected number"} <span className="font-mono text-[11px] text-ink-400">· phone {envPrimary.phoneId}</span> <span className="text-[10px] font-bold text-ink-400">· env-managed</span></p>
                  : <p className="text-sm text-ink-400">Not configured — add a number below or set your env credentials.</p>}
            </div>
            {!def && envPrimary?.phoneId && !envManaged && (
              <button onClick={managePrimary} title="Add your primary number here (prefilled from env) so you can edit it — token, WABA, AI persona — without touching env vars"
                className="shrink-0 px-3 py-1.5 rounded-control border border-brand-700 text-brand-700 text-xs font-bold hover:bg-brand-50">Manage in portal</button>
            )}
          </div>
        );
      })()}

      {envMode && <p className="text-[11px] text-ink-400 bg-canvas rounded-control px-3 py-2">Currently running on the <code className="font-mono">META_WA_*</code> env credentials. Use <b>Manage in portal</b> above to edit your primary number here (token, WABA, AI persona) without redeploying. Adding numbers switches inbound routing to per-number.</p>}

      {/* Grouped by team, not one flat list. Marketing, sales and ops each own
          different numbers, and the point of the split is being able to SEE
          which is which without opening six edit forms. Unassigned numbers get
          their own section at the bottom so the remaining work is obvious. */}
      {waGroups.map(([team, chans]) => (
        <div key={team ?? "unassigned"} className="space-y-2">
          <div className="flex items-center gap-2 pt-1">
            <p className={`text-[11px] font-bold uppercase tracking-wide ${team ? "text-ink-600" : "text-amber-700"}`}>
              {team ? TEAM_LABELS[team] : "Not assigned to a team"}
            </p>
            <span className="text-[10px] font-bold text-ink-400 bg-canvas rounded-full px-1.5 py-0.5">{chans.length}</span>
            <div className="flex-1 h-px bg-line" />
          </div>
          {!team && (
            <p className="text-[11px] text-ink-400">Every member can see these numbers&apos; chats. Open <b>Edit</b> on a number and set its <b>Team</b> to move it into a section above.</p>
          )}
          {chans.map(c => (
            <div key={c.id} className="flex items-center gap-3 border border-line rounded-control px-3 py-2.5">
              <div className="w-8 h-8 rounded-lg bg-brand-50 text-brand-700 flex items-center justify-center shrink-0"><Phone className="w-4 h-4" /></div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-ink-900 truncate">{c.name} {c.isDefault && <span className="text-[10px] font-bold text-brand-700">· DEFAULT</span>}{c.mode === "manual" && <span className="text-[10px] font-bold text-amber-600"> · MANUAL</span>}{c.coex && <span className="text-[10px] font-bold text-sky-600" title="Coexistence — this number is also active on the WhatsApp Business phone app; replies sent from the app show up here and pause the bot"> · APP+API</span>}{!c.active && <span className="text-[10px] font-bold text-red-500"> · OFF</span>}</p>
                <p className="text-[11px] text-ink-400 font-mono truncate">phone {c.phoneId} · waba {c.wabaId} · {c.agentId ? `AI: ${agents.find(a => a.id === c.agentId)?.name ?? "custom"}` : "AI: global default"}{c.crmSource ? ` · CRM: ${c.crmSource}` : ""}{ownerOf(c.id) ? ` · ${ownerOf(c.id)!.name}` : ""}</p>
              </div>
              <button onClick={() => { setProfileFor(profileFor?.id === c.id ? null : { id: c.id, name: c.name }); setForm(null); }}
                className={`px-2.5 py-1 rounded-control border text-xs font-bold shrink-0 ${profileFor?.id === c.id ? "border-brand-700 text-brand-700 bg-brand-50" : "border-line text-ink-600 hover:bg-canvas"}`}>Profile</button>
              <button onClick={() => { setForm({ id: c.id, name: c.name, phoneId: c.phoneId, wabaId: c.wabaId, token: "", appId: c.appId ?? "", agentId: c.agentId ?? "", kbTag: c.kbTag ?? "", crmSource: c.crmSource ?? "", team: c.team ?? "", mode: c.mode ?? "full", active: c.active, isDefault: c.isDefault }); setMsg(null); setProfileFor(null); }}
                className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0">Edit</button>
              <button onClick={() => remove(c.id)} className="p-1.5 text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-lg shrink-0"><Trash2 className="w-4 h-4" /></button>
            </div>
          ))}
        </div>
      ))}

      {channels.filter(c => (c.kind ?? "whatsapp") === "whatsapp").length === 0 && (
        <p className="text-[11px] text-ink-400 border border-dashed border-line rounded-control px-3 py-3">
          Your primary WhatsApp number currently runs on the <code className="font-mono">META_WA_*</code> env credentials. Use <b>Manage in portal</b> above to bring it under management here (edit its token, WABA, and AI persona without redeploying), or <b>Add number</b> to route an extra WABA. Instagram, Web Chat and Facebook are separate channels and live in their own tabs.
        </p>
      )}

      {profileFor && <BusinessProfileEditor key={profileFor.id} channelId={profileFor.id} name={profileFor.name} onClose={() => setProfileFor(null)} />}

      {form && (
        <div ref={editorRef} className="border-2 border-brand-700/30 rounded-control p-3 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <input className={inp} placeholder="Label, e.g. Sales India" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
            <input className={inp} placeholder="Phone Number ID (Meta → API Setup)" value={form.phoneId} onChange={e => setForm({ ...form, phoneId: e.target.value.trim() })} />
            <input className={inp} placeholder="WABA ID" value={form.wabaId} onChange={e => setForm({ ...form, wabaId: e.target.value.trim() })} />
            <input className={inp} placeholder="Meta App ID (for template media)" value={form.appId} onChange={e => setForm({ ...form, appId: e.target.value.trim() })} />
          </div>
          <input className={`${inp} w-full font-mono`} placeholder={form.id ? "Access token — leave blank to keep the current one" : "System-user access token"} value={form.token} onChange={e => setForm({ ...form, token: e.target.value.trim() })} />
          <div>
            <input className={`${inp} w-full`} placeholder="CRM lead source for this number (e.g. ppc-whatsapp) — optional" value={form.crmSource} onChange={e => setForm({ ...form, crmSource: e.target.value })} title="New CRM leads that first message THIS number are created with this Source, so you can tell which number/campaign a lead came from. Leave blank for the generic 'WhatsApp'. A tracked-link [ref:] source, if present, takes precedence." />
            <p className="text-[11px] text-ink-400 mt-1">New leads that arrive on this number land in LeadSquared under this <b>Source</b> — so a lead from your PPC number vs another is instantly distinguishable. Blank = <span className="font-mono">WhatsApp</span>.</p>
          </div>
          <div>
            <select className={`${inp} w-full`} value={form.team} onChange={e => setForm({ ...form, team: e.target.value as "" | Team })} title="Which team works this number. A member pinned to a team sees only their own numbers in Live Chat.">
              <option value="">Team: unassigned — visible to everyone</option>
              {TEAMS.map(t => <option key={t} value={t}>Team: {TEAM_LABELS[t]}</option>)}
            </select>
            <p className="text-[11px] text-ink-400 mt-1">Which phase of the funnel this number serves. Members pinned to a team see <b>only</b> their team&apos;s numbers in Live Chat, so marketing, sales and ops stop sharing one inbox. Leave unassigned and everyone sees it.</p>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <select className={inp} value={form.agentId} onChange={e => setForm({ ...form, agentId: e.target.value })} title="Default AI persona for this number">
              <option value="">AI persona: global default</option>
              {agents.map(a => <option key={a.id} value={a.id}>AI persona: {a.name}</option>)}
            </select>
            <select className={inp} value={form.kbTag} onChange={e => setForm({ ...form, kbTag: e.target.value })} title="AI on this number answers from KB docs with this tag first, falling back to the full knowledge base. Tag docs in the AI Knowledge Base tab.">
              <option value="">Knowledge: global (all docs)</option>
              {kbTags.map(t => <option key={t} value={t}>Knowledge: {t}</option>)}
              {form.kbTag && !kbTags.includes(form.kbTag) && <option value={form.kbTag}>Knowledge: {form.kbTag}</option>}
            </select>
            <label className="flex items-center gap-1.5 text-xs text-ink-600 cursor-pointer"><input type="checkbox" className="accent-brand-700" checked={form.isDefault} onChange={e => setForm({ ...form, isDefault: e.target.checked })} /> default for sends</label>
            <label className="flex items-center gap-1.5 text-xs text-ink-600 cursor-pointer"><input type="checkbox" className="accent-brand-700" checked={form.active} onChange={e => setForm({ ...form, active: e.target.checked })} /> active</label>
            <label className="flex items-center gap-1.5 text-xs text-ink-600 cursor-pointer" title="Counselor 1:1 line — no AI, chatbot flow, welcome/away, sequence, or follow-up ever runs on this number. Only manual and template sends go out; the inbound is still logged to Live Chat and the CRM."><input type="checkbox" className="accent-brand-700" checked={form.mode === "manual"} onChange={e => setForm({ ...form, mode: e.target.checked ? "manual" : "full" })} /> manual (counselor line)</label>
            <div className="flex-1" />
            <button onClick={save} disabled={busy} className="px-4 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">{busy ? "Saving…" : "Save number"}</button>
            <button onClick={() => setForm(null)} className="px-2 py-1.5 text-xs font-semibold text-ink-400 hover:text-ink-900">Cancel</button>
          </div>
          {msg && <p className="text-xs text-red-500">{msg}</p>}
        </div>
      )}
      {!channels.length && !form && !envMode && <p className="text-xs text-ink-400">No numbers connected yet.</p>}
    </section>
  );
}

// ── System health — liveness checks + WhatsApp alerting ──────────────────────
type HealthCheckRow = { key: string; label: string; ok: boolean; warn?: boolean; detail: string };

function SystemHealthCard() {
  const [checks, setChecks] = useState<HealthCheckRow[] | null>(null);
  const [alertPhone, setAlertPhone] = useState("");
  // Apps you have acknowledged as yours on a WABA. The "UNRECOGNISED APP" check
  // has always told people to edit this and there was no screen for it.
  const [allowedApps, setAllowedApps] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  // `force` is the button, not the mount. Opening the page serves whatever
  // was checked in the last ten minutes; asking again pays for a fresh
  // sweep, and even that is floored — see healthcache.ts.
  const load = useCallback(async (force = false) => {
    setBusy(true); setMsg(null);
    try {
      const d = await fetch(`/api/admin/health${force ? "?force=1" : ""}`).then(r => r.json()).catch(() => null);
      if (d?.checks) { setChecks(d.checks); setAlertPhone(d.alertPhone ?? ""); setAllowedApps((d.allowedAppIds ?? []).join(", ")); }
      else { setChecks(cs => cs ?? []); setMsg(d?.error ?? "Could not run the checks — try again (Meta may be slow)."); }
    } finally { setBusy(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  // Release every held CRM conversation for immediate retry.
  //
  // A permanent LeadSquared rejection parks held rows 24 hours out, which is
  // right while the CRM is still broken and wrong the moment it is fixed. The
  // action already existed but only on the Live Chat status bar — so the panel
  // that REPORTS the failure offered no way to clear it, and the backlog sat
  // there until someone happened to find the button somewhere else.
  async function retryCrm() {
    setBusy(true); setMsg(null);
    try {
      const d = await fetch("/api/admin/crm/health", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "retry" }),
      }).then(r => r.json());
      if (d.error) setMsg(d.error);
      else setMsg(`${d.released} conversation(s) queued for immediate retry — the next cron tick (within a minute) pushes them.`);
    } catch { setMsg("Connection error"); }
    finally { setBusy(false); await load(); }
  }

  async function saveAlertPhone() {
    setBusy(true); setMsg(null);
    try {
      const d = await fetch("/api/admin/health", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ alertPhone }) }).then(r => r.json());
      if (d.error) setMsg(d.error);
      else { setAlertPhone(d.alertPhone ?? ""); setMsg(d.alertPhone ? "Saved ✓ — alerts go to this number (message the primary number once from it so alerts can deliver)." : "Alerts disabled."); }
    } finally { setBusy(false); }
  }

  async function saveAllowedApps() {
    setBusy(true); setMsg(null);
    try {
      const d = await fetch("/api/admin/health", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ allowedAppIds: allowedApps }),
      }).then(r => r.json());
      if (d.error) { setMsg(d.error); return; }
      setAllowedApps((d.allowedAppIds ?? []).join(", "));
      setMsg((d.allowedAppIds ?? []).length ? "Saved ✓ — re-check to clear the warning." : "Cleared — every app but this portal's will be reported.");
      load();   // the check re-runs against the new list
    } finally { setBusy(false); }
  }

  const pill = (c: HealthCheckRow) => {
    const tone = !c.ok ? "bg-red-100 text-red-600" : c.warn ? "bg-amber-100 text-amber-700" : "bg-brand-100 text-brand-700";
    return <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${tone}`}>{!c.ok ? "FAILING" : c.warn ? "WATCH" : "OK"}</span>;
  };

  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-bold text-slate-400 uppercase">System health</p>
          <p className="text-xs text-slate-500 mt-0.5">Live checks on the plumbing that breaks silently: Meta tokens, webhook subscriptions, the cron, and CRM sync. The cron re-checks hourly and WhatsApps NEW failures to the alert number.</p>
        </div>
        <button onClick={() => void load(true)} disabled={busy} className="px-3 py-1.5 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0 disabled:opacity-60">{busy ? "…" : "Re-check"}</button>
      </div>

      {checks === null && <Loader2 className="w-4 h-4 animate-spin text-slate-300" />}
      {checks?.map(c => (
        <div key={c.key} className="flex items-start gap-3 border border-line rounded-control px-3 py-2">
          <div className="pt-0.5">{pill(c)}</div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink-900 truncate">{c.label}</p>
            {/* A FAILING detail wraps. It used to be truncated like every other
                row, so the one message worth reading — the reason — was clipped
                to a hover tooltip. Healthy rows stay on one line. */}
            <p className={`text-[11px] ${!c.ok ? "text-red-600" : "text-ink-400 truncate"}`} title={c.detail}>{c.detail}</p>
          </div>
          {/* The recovery step, on the row that reports the problem. */}
          {c.key === "lsq" && !c.ok && (
            <button onClick={retryCrm} disabled={busy}
              title="Pull every held conversation back to due-now so the next cron tick retries the whole backlog instead of trickling it over 24 hours"
              className="shrink-0 px-2.5 py-1 rounded-control border border-red-300 text-red-700 text-xs font-bold hover:bg-red-50 disabled:opacity-60">
              {busy ? "…" : "Retry now"}
            </button>
          )}
        </div>
      ))}

      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[10px] font-bold text-ink-400 uppercase tracking-wide shrink-0">Allowed app ids</span>
        <input className={`${inp} !py-1.5 text-xs w-72 font-mono`} placeholder="481783677132218, … (empty = only ours)"
          value={allowedApps} onChange={e => setAllowedApps(e.target.value)} />
        <button onClick={saveAllowedApps} disabled={busy} className="px-3 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas disabled:opacity-60">Save</button>
      </div>
      <p className="text-[11px] text-ink-400">
        Other Meta apps subscribed to your WABAs. Any app listed here can SEND as your numbers, so only add ids you
        recognise — the point of the check is that an app you did not put there is how a number gets hijacked. Leaving
        it empty means every app except this portal&apos;s own is reported.
      </p>

      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[10px] font-bold text-ink-400 uppercase tracking-wide shrink-0">Alert WhatsApp</span>
        <input className={`${inp} !py-1.5 text-xs w-48 font-mono`} placeholder="91XXXXXXXXXX (empty = off)" value={alertPhone} onChange={e => setAlertPhone(e.target.value)} />
        <button onClick={saveAlertPhone} disabled={busy} className="px-3 py-1 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">Save</button>
        {msg && <span className="text-[11px] text-ink-500">{msg}</span>}
      </div>
      <p className="text-[11px] text-ink-400">Alerts are free-form WhatsApp texts from the primary number — they deliver only inside Meta&apos;s 24h window, so send any message from the alert phone to the primary number now and then to keep that channel open. Failures always show here and in the logs regardless.</p>
    </section>
  );
}

// ── Canned templates — one-click counselor sends from Live Chat (RNR, post-call
// follow-up…). Each maps an approved template + body-param presets + an optional
// LeadSquared stage change. Config: /api/admin/canned (wa_settings). ──────────
type CannedRow = { id: string; label: string; templateName: string; language: string; params: string[]; headerImageUrl?: string; stage?: string };
type CannedTpl = { name: string; status: string; language: string; components: { type: string; format?: string; text?: string }[] };

function CannedTemplatesCard() {
  const ask = useConfirm();
  const [list, setList] = useState<CannedRow[] | null>(null);
  const [tpls, setTpls] = useState<CannedTpl[]>([]);
  const [browse, setBrowse] = useState("");     // which number's WABA the picker lists
  const [form, setForm] = useState<CannedRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const channels = useChannelList().filter(c => (c.kind ?? "whatsapp") === "whatsapp");

  useEffect(() => {
    fetch("/api/admin/canned").then(r => r.json()).then(d => setList(d.canned ?? [])).catch(() => setList([]));
  }, []);
  // Templates are WABA-scoped — list the picked number's WABA, not always the
  // primary's, so multi-WABA setups configure against the right template list.
  useEffect(() => {
    fetch(`/api/admin/templates${browse ? `?channelId=${browse}` : ""}`).then(r => r.json())
      .then(d => setTpls(((d.templates ?? []) as CannedTpl[]).filter(t => t.status === "APPROVED")))
      .catch(() => setTpls([]));
  }, [browse]);

  const tpl = (name: string) => tpls.find(t => t.name === name);
  const bodyOf = (name: string) => tpl(name)?.components?.find(c => c.type === "BODY")?.text ?? "";
  // Highest {{n}} in the body = number of params the send must carry.
  const varCount = (name: string) => (bodyOf(name).match(/\{\{(\d+)\}\}/g) ?? []).reduce((n, x) => Math.max(n, parseInt(x.replace(/\D/g, ""), 10) || 0), 0);
  const hasImageHeader = (name: string) => tpl(name)?.components?.some(c => c.type === "HEADER" && c.format === "IMAGE") ?? false;
  // Sends only carry body {{n}} params (+ optional image header) — templates
  // with named {{vars}} or variables in a text header / buttons can't be canned.
  const unsupported = (name: string): string | null => {
    if (!name || !tpl(name)) return null;
    if (/\{\{\s*[A-Za-z_]/.test(bodyOf(name))) return "This template uses named {{variables}} — only numbered {{1}}, {{2}}… are supported.";
    const hv = tpl(name)?.components?.some(c => (c.type === "HEADER" && c.format === "TEXT" && /\{\{/.test(c.text ?? "")) || (c.type === "BUTTONS" && /\{\{/.test(JSON.stringify(c))));
    return hv ? "This template has a variable in its header or buttons — canned sends can't fill those." : null;
  };
  const slug = (s: string) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

  async function save(next: CannedRow[]) {
    setBusy(true); setMsg(null);
    try {
      const d = await fetch("/api/admin/canned", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ canned: next }) }).then(r => r.json()).catch(() => null);
      if (!d || d.error) setMsg(d?.error ?? "Save failed");
      else { setList(d.canned ?? next); setForm(null); }
    } finally { setBusy(false); }
  }

  function submitForm() {
    if (!form || !list) return;
    const id = form.id || slug(form.label) || slug(form.templateName);
    if (!id || !form.templateName) { setMsg("Pick a template and give the button a label."); return; }
    const bad = unsupported(form.templateName);
    if (bad) { setMsg(bad); return; }
    if (!form.id && list.some(c => c.id === id)) { setMsg(`"${id}" already exists — use a different label.`); return; }
    const row: CannedRow = { ...form, id, label: form.label.trim() || form.templateName, stage: form.stage?.trim() || undefined, headerImageUrl: form.headerImageUrl?.trim() || undefined };
    save(form.id ? list.map(c => (c.id === form.id ? row : c)) : [...list, row]);
  }

  function pickTemplate(name: string) {
    if (!form) return;
    const n = varCount(name);
    setForm({ ...form, templateName: name, language: tpl(name)?.language ?? "en_US", params: Array.from({ length: n }, (_, i) => form.params[i] ?? ""), headerImageUrl: hasImageHeader(name) ? form.headerImageUrl : undefined });
  }

  // Above the early return: a hook that only runs once the list has loaded is
  // called in a different order on the first render than on the second, which
  // is the one thing React's hook model cannot tolerate.
  const editorRef = useRevealOnOpen(!!form);
  if (list === null) return null;
  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-bold text-slate-400 uppercase">Canned templates (one-click sends)</p>
          <p className="text-xs text-slate-500 mt-0.5">Buttons above the Live Chat composer — one tap sends an approved template (works outside the 24h window) and can move the lead&apos;s LeadSquared stage. E.g. RNR, post-call follow-up.</p>
        </div>
        <button onClick={() => { setForm({ id: "", label: "", templateName: "", language: "en_US", params: [], stage: "" }); setMsg(null); }}
          className="px-3 py-1.5 rounded-control bg-white border border-line hover:bg-canvas text-ink-700 text-xs font-bold flex items-center gap-1.5 shrink-0"><Plus className="w-3.5 h-3.5" /> Add</button>
      </div>

      {list.map(c => (
        <div key={c.id} className="flex items-center gap-3 border border-line rounded-control px-3 py-2">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink-900 truncate">{c.label}{c.stage && <span className="ml-2 px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 text-[10px] font-bold align-middle">→ {c.stage}</span>}</p>
            <p className="text-[11px] text-ink-400 font-mono truncate">{c.templateName} · {c.language}{c.params.length ? ` · ${c.params.join(" · ")}` : ""}</p>
          </div>
          <button onClick={() => { setForm({ ...c, params: [...c.params] }); setMsg(null); }} className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0">Edit</button>
          <button onClick={async () => { if (await ask({ title: "Delete this canned reply?", tone: "danger", confirmLabel: "Delete reply", message: "The button disappears from Live Chat for every counselor straight away.", facts: [{ label: "Reply", value: c.label }] })) save(list.filter(x => x.id !== c.id)); }} disabled={busy} className="p-1 text-ink-400 hover:text-red-500 shrink-0"><X className="w-4 h-4" /></button>
        </div>
      ))}
      {!list.length && !form && <p className="text-xs text-ink-400">None yet — add “RNR” and “Post-call follow-up” to give counselors one-click sends.</p>}

      {form && (
        <div ref={editorRef} className="border-2 border-brand-700/30 rounded-control p-3 space-y-2">
          {channels.length > 0 && (
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-bold text-ink-400 uppercase tracking-wide shrink-0">Browse templates on</span>
              <select className={`${inp} !py-1.5 text-xs`} value={browse} onChange={e => setBrowse(e.target.value)} title="Templates are WABA-scoped — pick the number whose WABA to list. The send always uses the conversation's own number.">
                <option value="">Primary number</option>
                {channels.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <input className={inp} placeholder="Button label, e.g. RNR" value={form.label} onChange={e => setForm({ ...form, label: e.target.value })} />
            <select className={inp} value={form.templateName} onChange={e => pickTemplate(e.target.value)}>
              <option value="">Pick an approved template…</option>
              {!tpls.some(t => t.name === form.templateName) && form.templateName && <option value={form.templateName}>{form.templateName} (not on this WABA)</option>}
              {tpls.map(t => <option key={t.name} value={t.name}>{t.name} ({t.language})</option>)}
            </select>
          </div>
          {form.templateName && unsupported(form.templateName) && (
            <p className="text-[11px] text-red-600 bg-red-50 rounded-control px-2.5 py-1.5">{unsupported(form.templateName)}</p>
          )}
          {form.templateName && bodyOf(form.templateName) && (
            <p className="text-[11px] text-ink-400 bg-canvas rounded-control px-2.5 py-1.5 whitespace-pre-wrap">{bodyOf(form.templateName)}</p>
          )}
          {form.params.map((p, i) => (
            <input key={i} className={`${inp} w-full font-mono`} placeholder={`{{${i + 1}}} — literal text or {counselor} / {name} / {course}…`} value={p}
              onChange={e => setForm({ ...form, params: form.params.map((x, j) => (j === i ? e.target.value : x)) })} />
          ))}
          {form.templateName && hasImageHeader(form.templateName) && (
            <input className={`${inp} w-full`} placeholder="Header image URL (https://…)" value={form.headerImageUrl ?? ""} onChange={e => setForm({ ...form, headerImageUrl: e.target.value })} />
          )}
          <input className={`${inp} w-full`} placeholder="LeadSquared stage to set on send (optional, e.g. RNR)" value={form.stage ?? ""} onChange={e => setForm({ ...form, stage: e.target.value })} />
          <p className="text-[10px] text-ink-400">Tokens fill per send: <code className="font-mono">{"{counselor}"}</code> = logged-in agent, <code className="font-mono">{"{name}"}</code> = contact name, <code className="font-mono">{"{<attribute>}"}</code> = contact attribute. A send with an empty value is blocked with a clear error. The send always leaves from the conversation&apos;s own number — the template must be approved on that number&apos;s WABA (use &quot;Publish to all numbers&quot; in Templates).</p>
          <div className="flex gap-2">
            <button onClick={submitForm} disabled={busy || !form.templateName} className="px-4 py-2 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">{busy ? "…" : form.id ? "Save changes" : "Add canned template"}</button>
            <button onClick={() => { setForm(null); setMsg(null); }} className="px-3 py-2 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas">Cancel</button>
          </div>
        </div>
      )}
      {msg && <p className="text-xs text-red-500">{msg}</p>}
    </section>
  );
}

// ── OTP service — login codes over WhatsApp (replaces the old BSP's OTP API) ──
type OtpRouteRow = { area: string; channelId: string };
type OtpState = {
  secretSet: boolean; tableReady: boolean; defaultChannelId: string; template: string; sendsToday: number;
  routes: OtpRouteRow[]; templateStatus: Record<string, string | null>; templateErrors: Record<string, string>; createError?: string;
};

// Ready-to-paste website integration for the portal OTP API. The shared secret
// is always read from the site's own env (never emitted here); the portal URL is
// baked in and a configured area is used as the example.
function buildOtpSnippet(kind: "nextjs" | "node" | "curl", origin: string, areas: string[]): string {
  const sampleArea = areas[0] ?? "";
  const areaLine = areas.length
    ? `// Areas configured: ${areas.join(", ")}. Omit "area" for the default number.`
    : `// No areas configured — omit "area" to use the default number.`;
  if (kind === "curl") {
    return [
      `# Server-side only. Put the shared secret in $OTP_API_SECRET.`,
      areaLine,
      `curl -sS -X POST "${origin}/api/otp/send" \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -H "x-otp-secret: $OTP_API_SECRET" \\`,
      `  -d '{"phone":"91XXXXXXXXXX"${sampleArea ? `,"area":"${sampleArea}"` : ""}}'`,
      ``,
      `curl -sS -X POST "${origin}/api/otp/verify" \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -H "x-otp-secret: $OTP_API_SECRET" \\`,
      `  -d '{"phone":"91XXXXXXXXXX","code":"1234"}'`,
    ].join("\n");
  }
  if (kind === "node") {
    return [
      `// Server-side helpers. Requires env OTP_API_SECRET (same value as the portal).`,
      areaLine,
      `const OTP = "${origin}";`,
      `const H = { "Content-Type": "application/json", "x-otp-secret": process.env.OTP_API_SECRET };`,
      ``,
      `export async function sendOtp(phone, area) {`,
      `  const r = await fetch(OTP + "/api/otp/send", { method: "POST", headers: H,`,
      `    body: JSON.stringify(area ? { phone, area } : { phone }) });`,
      `  const d = await r.json();`,
      `  if (!r.ok) throw new Error(d.error || ("send failed " + r.status));`,
      `  return d; // { success: true, expiresInMinutes: 10 }`,
      `}`,
      ``,
      `export async function verifyOtp(phone, code) {`,
      `  const r = await fetch(OTP + "/api/otp/verify", { method: "POST", headers: H,`,
      `    body: JSON.stringify({ phone, code }) });`,
      `  return (await r.json()).valid === true;`,
      `}`,
    ].join("\n");
  }
  // nextjs (default)
  return buildNextjsSnippet(origin, areaLine, sampleArea);
}

// The exact send call for ONE number, in the chosen stack. `area` "" = default
// number (call omits area); a set area routes to that area's number.
function buildNumberCall(kind: "nextjs" | "node" | "curl", origin: string, area: string): string {
  if (kind === "curl") {
    return `curl -sS -X POST "${origin}/api/otp/send" -H "Content-Type: application/json" -H "x-otp-secret: $OTP_API_SECRET" -d '{"phone":"91XXXXXXXXXX"${area ? `,"area":"${area}"` : ""}}'`;
  }
  if (kind === "node") {
    return `await sendOtp(phone${area ? `, "${area}"` : ""});`;
  }
  return `await fetch("/api/otp/send", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone${area ? `, area: "${area}"` : ""} }) });`;
}

function buildNextjsSnippet(origin: string, areaLine: string, sampleArea: string): string {
  return [
    `// 1) On your website, set env:  OTP_API_SECRET=<same value as the portal>`,
    `// 2) Add these two server routes (the secret stays server-side).`,
    areaLine,
    ``,
    `// ── app/api/otp/send/route.ts ──`,
    `import { NextResponse } from "next/server";`,
    `export async function POST(req: Request) {`,
    `  const { phone, area } = await req.json();`,
    `  const r = await fetch("${origin}/api/otp/send", {`,
    `    method: "POST",`,
    `    headers: { "Content-Type": "application/json", "x-otp-secret": process.env.OTP_API_SECRET as string },`,
    `    body: JSON.stringify(area ? { phone, area } : { phone }),`,
    `  });`,
    `  return NextResponse.json(await r.json(), { status: r.status });`,
    `}`,
    ``,
    `// ── app/api/otp/verify/route.ts ──`,
    `import { NextResponse } from "next/server";`,
    `export async function POST(req: Request) {`,
    `  const { phone, code } = await req.json();`,
    `  const r = await fetch("${origin}/api/otp/verify", {`,
    `    method: "POST",`,
    `    headers: { "Content-Type": "application/json", "x-otp-secret": process.env.OTP_API_SECRET as string },`,
    `    body: JSON.stringify({ phone, code }),`,
    `  });`,
    `  return NextResponse.json(await r.json(), { status: r.status });`,
    `}`,
    ``,
    `// ── in your form (browser) — calls YOUR routes, never the secret ──`,
    `// await fetch("/api/otp/send",   { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ phone${sampleArea ? `, area: "${sampleArea}"` : ""} }) });`,
    `// const { valid } = await (await fetch("/api/otp/verify", { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ phone, code }) })).json();`,
  ].join("\n");
}

function OtpServiceCard() {
  const [st, setSt] = useState<OtpState | null>(null);
  const [routes, setRoutes] = useState<OtpRouteRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [snippetKind, setSnippetKind] = useState<"nextjs" | "node" | "curl">("nextjs");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const channels = useChannelList().filter(c => (c.kind ?? "whatsapp") === "whatsapp");

  const apply = (d: OtpState | null) => { if (d) { setSt(d); setRoutes(d.routes ?? []); } };
  const load = useCallback(async () => {
    const d = await fetch("/api/admin/otp").then(r => r.json()).catch(() => null);
    if (d && !d.error) apply(d);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function post(patch: Record<string, unknown>, key: string) {
    setBusy(key);
    try {
      const d = await fetch("/api/admin/otp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) }).then(r => r.json()).catch(() => null);
      if (d && !d.error) apply(d);
    } finally { setBusy(null); }
  }

  if (!st) return null;
  const origin = typeof window !== "undefined" ? window.location.origin : "https://<your-portal>";
  const chanName = (cid: string) => cid ? (channels.find(c => c.id === cid)?.name ?? "number") : "Primary number";
  const routesDirty = JSON.stringify(routes) !== JSON.stringify(st.routes);
  const areaClash = routes.some((r, i) => r.area.trim() && routes.findIndex(x => x.area.trim().toLowerCase() === r.area.trim().toLowerCase()) !== i);

  // One status pill per number in use (default + each area's number).
  const tstat = (cid: string) => {
    const s = st.templateStatus?.[cid] ?? null;
    const tone = s === "APPROVED" ? "bg-brand-100 text-brand-700" : s ? "bg-amber-100 text-amber-700" : "bg-canvas text-ink-400";
    return <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${tone}`}>template: {s ?? "not created"}</span>;
  };
  const templateBtn = (cid: string) => st.templateStatus?.[cid] === "APPROVED" ? null : (
    <button onClick={() => post({ createTemplate: true, channelId: cid || "" }, "tpl:" + cid)} disabled={!!busy || !st.secretSet}
      title={`Creates the "${st.template}" authentication template on ${chanName(cid)}'s WABA`}
      className="px-2.5 py-1 rounded-control border border-brand-700 text-brand-700 text-xs font-bold hover:bg-brand-50 shrink-0 disabled:opacity-60">
      {busy === "tpl:" + cid ? "…" : st.templateStatus?.[cid] ? "Re-check" : "Create template"}
    </button>
  );

  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-bold text-slate-400 uppercase">OTP service</p>
          <p className="text-xs text-slate-500 mt-0.5">Your website calls this portal to send login codes on WhatsApp and verify them. Route different areas to different numbers. Codes are stored only as hashes.</p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${st.secretSet ? "bg-brand-100 text-brand-700" : "bg-amber-100 text-amber-700"}`}>{st.secretSet ? "secret set" : "OTP_API_SECRET missing"}</span>
          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${st.tableReady ? "bg-brand-100 text-brand-700" : "bg-amber-100 text-amber-700"}`}>{st.tableReady ? "store ready" : "apply migration 0059"}</span>
          <span className="text-[11px] text-ink-400 self-center">{st.sendsToday} sent today</span>
        </div>
      </div>

      {/* Default number — used when a send has no area. */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[10px] font-bold text-ink-400 uppercase tracking-wide w-14 shrink-0">Default</span>
        <ChannelSelect value={st.defaultChannelId || null} onChange={v => post({ defaultChannelId: v }, "default")} allLabel="Primary number" className={`${inp} !py-1.5 text-xs`} />
        {tstat(st.defaultChannelId)}
        {templateBtn(st.defaultChannelId)}
      </div>

      {/* Area → number routes. */}
      <div className="space-y-2">
        <p className="text-[10px] font-bold text-ink-400 uppercase tracking-wide">Areas — route by <code className="font-mono">area</code> in the send call</p>
        {routes.map((r, i) => (
          <div key={i} className="flex items-center gap-2 flex-wrap">
            <input className={`${inp} !py-1.5 text-xs w-40`} placeholder="area key, e.g. delhi" value={r.area}
              onChange={e => setRoutes(rs => rs.map((x, j) => j === i ? { ...x, area: e.target.value } : x))} />
            <select className={`${inp} !py-1.5 text-xs`} value={r.channelId}
              onChange={e => setRoutes(rs => rs.map((x, j) => j === i ? { ...x, channelId: e.target.value } : x))}>
              <option value="">Pick a number…</option>
              {channels.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            {r.channelId && !routesDirty && tstat(r.channelId)}
            {r.channelId && !routesDirty && templateBtn(r.channelId)}
            <button onClick={() => setRoutes(rs => rs.filter((_, j) => j !== i))} className="p-1 text-ink-400 hover:text-red-500 shrink-0"><X className="w-4 h-4" /></button>
          </div>
        ))}
        <div className="flex items-center gap-2">
          <button onClick={() => setRoutes(rs => [...rs, { area: "", channelId: "" }])} className="text-xs font-semibold text-brand-700 flex items-center gap-1 hover:underline"><Plus className="w-3.5 h-3.5" /> Add area</button>
          {routesDirty && (
            <button onClick={() => post({ routes: routes.filter(r => r.area.trim() && r.channelId) }, "routes")} disabled={!!busy || areaClash}
              className="px-3 py-1 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">
              {busy === "routes" ? "…" : "Save areas"}
            </button>
          )}
          {areaClash && <span className="text-[11px] text-red-500">Duplicate area key.</span>}
        </div>
      </div>

      {st.createError && <p className="text-xs text-red-500">{st.createError}</p>}

      {/* Website snippet — set OTP_API_SECRET on the site, then copy this in. */}
      {(() => {
        const areas = (st.routes ?? []).map(r => r.area);
        const snippet = buildOtpSnippet(snippetKind, origin, areas);
        const copy = async (text: string, key: string) => { try { await navigator.clipboard.writeText(text); setCopiedKey(key); setTimeout(() => setCopiedKey(k => (k === key ? null : k)), 1500); } catch { /* clipboard blocked */ } };
        // One send call per number: the default (no area) + each configured area.
        const numberRows = [
          { key: "default", label: `${chanName(st.defaultChannelId)} · default`, area: "" },
          ...st.routes.map(r => ({ key: r.area, label: `${r.area} → ${chanName(r.channelId)}`, area: r.area })),
        ];
        return (
          <div className="bg-canvas rounded-control px-3 py-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-[10px] font-bold text-ink-400 uppercase">Website snippet — set <code className="font-mono">OTP_API_SECRET</code> on the site (same value as here), then paste this</p>
              <div className="flex items-center gap-1 shrink-0">
                {(["nextjs", "node", "curl"] as const).map(k => (
                  <button key={k} onClick={() => setSnippetKind(k)}
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${snippetKind === k ? "bg-brand-700 text-white" : "bg-white border border-line text-ink-500 hover:bg-canvas"}`}>
                    {k === "nextjs" ? "Next.js" : k === "node" ? "Node" : "cURL"}
                  </button>
                ))}
                <button onClick={() => copy(snippet, "main")} className="px-2.5 py-0.5 rounded text-[10px] font-bold bg-white border border-brand-700 text-brand-700 hover:bg-brand-50">{copiedKey === "main" ? "Copied ✓" : "Copy"}</button>
              </div>
            </div>
            <pre className="text-[11px] font-mono text-ink-700 bg-white border border-line rounded p-2.5 overflow-auto whitespace-pre leading-relaxed max-h-80">{snippet}</pre>

            {/* Send call per number — which call hits which number. */}
            <p className="text-[10px] font-bold text-ink-400 uppercase pt-1">Send call per number</p>
            {numberRows.map(row => {
              const call = buildNumberCall(snippetKind, origin, row.area);
              return (
                <div key={row.key} className="flex items-center gap-2">
                  <span className="text-[11px] font-semibold text-ink-700 w-44 shrink-0 truncate" title={row.label}>{row.label}</span>
                  <code className="text-[11px] font-mono text-ink-600 bg-white border border-line rounded px-2 py-1 flex-1 min-w-0 truncate" title={call}>{call}</code>
                  <button onClick={() => copy(call, "num:" + row.key)} className="px-2 py-1 rounded text-[10px] font-bold bg-white border border-line text-ink-600 hover:bg-canvas shrink-0">{copiedKey === "num:" + row.key ? "✓" : "Copy"}</button>
                </div>
              );
            })}

            <p className="text-[11px] text-ink-400">Server-side only — never put the secret in browser code. Limits: 45s cooldown · 10/phone/day · 5 guesses · 10-min expiry (per phone, across all numbers).</p>
          </div>
        );
      })()}
    </section>
  );
}

// ── WhatsApp business profile editor (the connected number's own profile) ──────
const WA_VERTICAL_OPTS: { v: string; label: string }[] = [
  { v: "", label: "Industry: not set" },
  { v: "PROF_SERVICES", label: "Professional Services" }, { v: "EDU", label: "Education" },
  { v: "FINANCE", label: "Finance" }, { v: "HEALTH", label: "Health" }, { v: "RETAIL", label: "Retail" },
  { v: "APPAREL", label: "Apparel" }, { v: "BEAUTY", label: "Beauty" }, { v: "AUTO", label: "Automotive" },
  { v: "TRAVEL", label: "Travel" }, { v: "HOTEL", label: "Hotel" }, { v: "RESTAURANT", label: "Restaurant" },
  { v: "GROCERY", label: "Grocery" }, { v: "ENTERTAIN", label: "Entertainment" }, { v: "EVENT_PLAN", label: "Event Planning" },
  { v: "GOVT", label: "Government" }, { v: "NONPROFIT", label: "Non-profit" }, { v: "OTHER", label: "Other" },
];

function BusinessProfileEditor({ channelId, name, onClose }: { channelId: string; name: string; onClose: () => void }) {
  const [p, setP] = useState({ about: "", description: "", email: "", address: "", vertical: "", website: "" });
  const [photoUrl, setPhotoUrl] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch(`/api/admin/channels/profile?channelId=${encodeURIComponent(channelId)}`)
      .then(r => r.json()).then(d => {
        if (d.profile) {
          setP({ about: d.profile.about ?? "", description: d.profile.description ?? "", email: d.profile.email ?? "", address: d.profile.address ?? "", vertical: d.profile.vertical ?? "", website: (d.profile.websites ?? [])[0] ?? "" });
          setPhotoUrl(d.profile.profilePictureUrl ?? "");
        } else if (d.notice) setMsg(d.notice);
      }).catch(() => setMsg("Could not load profile")).finally(() => setLoading(false));
  }, [channelId]);

  async function saveFields() {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/channels/profile", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId, about: p.about, description: p.description, email: p.email, address: p.address, vertical: p.vertical, websites: p.website ? [p.website] : [] }),
      });
      const d = await res.json();
      setMsg(res.ok ? "Saved ✓" : (d.error || "Save failed"));
    } finally { setBusy(false); }
  }

  async function uploadPhoto(file: File) {
    setBusy(true); setMsg(null);
    try {
      const fd = new FormData();
      fd.append("channelId", channelId);
      fd.append("file", file);
      const res = await fetch("/api/admin/channels/profile", { method: "POST", body: fd });
      const d = await res.json();
      if (!res.ok) { setMsg(d.error || "Photo upload failed"); return; }
      setMsg("Photo updated ✓ — refreshing…");
      // Re-fetch to show the new picture URL.
      const r = await fetch(`/api/admin/channels/profile?channelId=${encodeURIComponent(channelId)}`).then(x => x.json()).catch(() => null);
      if (r?.profile?.profilePictureUrl) setPhotoUrl(r.profile.profilePictureUrl);
    } finally { setBusy(false); }
  }

  return (
    <div className="border-2 border-brand-700/30 rounded-control p-4 space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs font-bold text-ink-900">Business profile — <span className="text-brand-700">{name}</span></p>
        <button onClick={onClose} className="text-xs font-semibold text-ink-400 hover:text-ink-900">Close</button>
      </div>
      {loading ? <p className="text-xs text-ink-400">Loading…</p> : (
        <>
          <div className="flex items-center gap-3">
            <ConvAvatar url={photoUrl} label={name} size={56} />
            <div>
              <input ref={fileRef} type="file" accept="image/jpeg,image/png" hidden onChange={e => { const f = e.target.files?.[0]; if (f) uploadPhoto(f); }} />
              <button onClick={() => fileRef.current?.click()} disabled={busy} className="px-3 py-1.5 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas disabled:opacity-60">Change photo</button>
              <p className="text-[10px] text-ink-400 mt-1">Square JPEG/PNG, ≥192px.</p>
            </div>
          </div>
          <input className={`${inp} w-full`} placeholder="About (status, ≤139 chars)" maxLength={139} value={p.about} onChange={e => setP({ ...p, about: e.target.value })} />
          <textarea className={`${inp} w-full`} rows={2} placeholder="Description (≤512 chars)" maxLength={512} value={p.description} onChange={e => setP({ ...p, description: e.target.value })} />
          <div className="grid grid-cols-2 gap-2">
            <input className={inp} placeholder="Email" value={p.email} onChange={e => setP({ ...p, email: e.target.value })} />
            <input className={inp} placeholder="Website (https://…)" value={p.website} onChange={e => setP({ ...p, website: e.target.value })} />
            <input className={inp} placeholder="Address" value={p.address} onChange={e => setP({ ...p, address: e.target.value })} />
            <select className={inp} value={p.vertical} onChange={e => setP({ ...p, vertical: e.target.value })}>
              {WA_VERTICAL_OPTS.map(o => <option key={o.v} value={o.v}>{o.label}</option>)}
            </select>
          </div>
          <div className="flex items-center gap-3">
            <button onClick={saveFields} disabled={busy} className="px-4 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">{busy ? "Saving…" : "Save profile"}</button>
            {msg && <p className={`text-xs ${msg.includes("✓") ? "text-emerald-600" : "text-red-500"}`}>{msg}</p>}
          </div>
        </>
      )}
    </div>
  );
}

// ── Sequences (drip) ──────────────────────────────────────────────────────────
type SeqAudience = { attrIn?: Record<string, string[]>; attrNotIn?: Record<string, string[]>; hasTag?: string[]; lacksTag?: string[] } | null;
// `audience` is carried through the editor untouched. It is set by the RNR
// seeder, there is no editor for it yet, and a save that dropped it would
// widen a restricted step to the whole enrolment without saying so.
type StepDraft = { delayMinutes: number; audience?: SeqAudience; action: { type: "text" | "template" | "media"; text?: string; templateName?: string; languageCode?: string; params?: string[]; mediaKind?: "image" | "video" | "document" | "audio"; url?: string; caption?: string } };
type SeqRow = { id: string; name: string; platform: "whatsapp" | "instagram"; triggerKind: string; triggerValue: string | null; channelId: string | null; active: boolean; team: Lane | null; aidaStage: AidaStage | null; steps: { delayMinutes: number; audience?: SeqAudience; action: StepDraft["action"] }[] };
type SeqDraft = { id?: string; name: string; platform: "whatsapp" | "instagram"; triggerKind: string; triggerValue: string; channelId: string | null; active: boolean; team: Lane | null; aidaStage: AidaStage | null; steps: StepDraft[] };
const EMPTY_SEQ: SeqDraft = { name: "", platform: "whatsapp", triggerKind: "manual", triggerValue: "", channelId: null, active: true, team: null, aidaStage: null, steps: [{ delayMinutes: 0, action: { type: "text", text: "" } }] };

// describeAudience now lives in seqaudience.ts, imported above: the page had
// a near-identical copy whose comment said it "mirrors" the lib one, which is
// a promise no compiler keeps. Only the lib version learned to summarise a
// forty-value list, so for a while the two said different things about the
// same rule on the same screen.
// Attaching the media a sequence step sends.
//
// This was a bare "Media URL" box. WhatsApp fetches media by URL, so a URL
// is genuinely what the step needs — but nobody has one to hand, and the
// portal already has a public bucket and an upload route that every other
// media field uses. Asking for a URL here meant uploading the file
// somewhere else first, or pasting a link to a Drive page that Meta cannot
// fetch and that fails as an opaque send error.
//
// The URL box stays, because a hosted asset is a real answer. The upload is
// the path for everybody else.
//
// `accept` is narrowed to what uploadguard.ts will actually store for the
// chosen kind. A refusal after the file has uploaded is a worse experience
// than a file picker that never offered it — and the refusal text that does
// get through is written for the person, so it is shown verbatim.
const MEDIA_ACCEPT: Record<string, string> = {
  image: "image/jpeg,image/png,image/webp,image/gif",
  video: "video/mp4,video/3gpp,video/quicktime",
  document: "application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/plain,text/csv",
};

function SeqMediaPicker({ action, onChange }: {
  action: StepDraft["action"];
  onChange: (patch: Partial<StepDraft["action"]>) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const kind = action.mediaKind ?? "image";
  const url = action.url ?? "";

  async function upload(file: File) {
    setBusy(true); setErr(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch("/api/upload", { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      // The refusal messages are prose written for whoever is standing here
      // ("SVG images can carry scripts — export it as a PNG"). Swallowing
      // them, as the older upload buttons do, leaves the field empty with no
      // reason given and the person re-picking the same file.
      if (!r.ok || !d.url) setErr(d.error || "Upload failed. Try again.");
      else onChange({ url: d.url });
    } catch {
      setErr("Upload failed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 flex-wrap">
        <select
          className={`${inp} !py-1.5`} aria-label="Media type" value={kind}
          onChange={e => onChange({ mediaKind: e.target.value as NonNullable<StepDraft["action"]["mediaKind"]> })}
        >
          <option value="image">Image</option>
          <option value="video">Video</option>
          <option value="document">Document</option>
        </select>

        <label className={`flex items-center gap-1.5 px-3 py-1.5 rounded-control border border-dashed border-line text-xs font-bold cursor-pointer hover:border-brand-500 ${busy ? "opacity-60 pointer-events-none" : ""}`}>
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UploadCloud className="w-3.5 h-3.5" />}
          {busy ? "Uploading…" : "Upload"}
          <input
            type="file" className="hidden" accept={MEDIA_ACCEPT[kind] ?? ""}
            onChange={e => {
              const f = e.target.files?.[0];
              // Cleared before the await: the input is reused, and leaving
              // the old value means re-picking the SAME file fires nothing.
              e.currentTarget.value = "";
              if (f) void upload(f);
            }}
          />
        </label>

        {url && !busy && (
          <button type="button" onClick={() => { onChange({ url: "" }); setErr(null); }}
            className="text-[11px] font-bold text-ink-400 hover:text-red-600">Remove</button>
        )}
      </div>

      <input
        className={`${inp} w-full`} placeholder="Media URL — or upload a file above"
        aria-label="Media URL" value={url} onChange={e => { onChange({ url: e.target.value }); setErr(null); }}
      />
      <input
        className={`${inp} w-full`} placeholder="Caption (optional)"
        aria-label="Caption" value={action.caption ?? ""} onChange={e => onChange({ caption: e.target.value })}
      />

      {err && (
        <p className="text-[11px] text-red-800 bg-red-50 border border-red-200 rounded-control px-2.5 py-1.5">{err}</p>
      )}

      {url && !err && (
        <div className="flex items-center gap-2">
          {kind === "image"
            /* eslint-disable-next-line @next/next/no-img-element */
            ? <img src={url} alt="" className="w-12 h-12 rounded-control object-cover border border-line" />
            : <Paperclip className="w-4 h-4 text-ink-400" />}
          <a href={url} target="_blank" rel="noreferrer" className="text-[11px] text-brand-700 hover:underline truncate max-w-[22rem]">{url}</a>
        </div>
      )}

      <p className="text-[11px] text-ink-400">
        WhatsApp fetches this by URL, so it has to be publicly reachable — a Drive or Dropbox share page is not.
        Uploading puts it in this workspace&apos;s own public bucket.
      </p>
    </div>
  );
}

// Picking the template a sequence step sends.
//
// This was two free-text boxes. A template name is not something anybody
// remembers correctly — it is lowercase, underscored, and has to match a
// name on Meta exactly — and a typo fails at SEND time, four weeks into a
// campaign, as one line in last_error that nobody is watching.
//
// Scoped to the number the sequence sends from, because templates are
// WABA-scoped: the same name approved on a different account does not exist
// here. Picking one fills the language too, so the two can never disagree.
//
// Free text is still reachable. A template approved minutes ago may not be
// in Meta's list yet, and an editor that cannot express a real name is
// worse than one that lets you get it wrong.
type SeqTpl = { name: string; status: string; language: string; components?: TemplateComponent[] };
const tplKey = (n: string, l: string) => `${n}\u0000${l}`;
/** Highest {{n}} in the body — how many params the step must supply. */
function tplVarCount(t: SeqTpl): number {
  const body = t.components?.find(c => c.type === "BODY")?.text ?? "";
  return Math.max(0, ...(body.match(/\{\{(\d+)\}\}/g) ?? []).map(m => parseInt(m.replace(/\D/g, ""), 10)));
}

function SeqTemplatePicker({ channelId, action, onChange }: {
  channelId: string | null;
  action: StepDraft["action"];
  onChange: (patch: Partial<StepDraft["action"]>) => void;
}) {
  const [tpls, setTpls] = useState<SeqTpl[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [manual, setManual] = useState(false);

  useEffect(() => {
    // Reset first: while the new number's list is in flight the OLD list is
    // still in state, so a name from the previous account would look valid
    // for a moment — exactly when the warning matters most.
    setLoaded(false);
    fetch(`/api/admin/templates${channelId ? `?channelId=${encodeURIComponent(channelId)}` : ""}`)
      .then(r => r.json()).then(d => { setTpls(d.templates ?? []); setLoaded(true); })
      .catch(() => { setTpls([]); setLoaded(true); });
  }, [channelId]);

  const name = action.templateName ?? "";
  const lang = action.languageCode ?? "";
  const approved = tpls.filter(t => t.status === "APPROVED");
  const chosen = approved.find(t => tplKey(t.name, t.language) === tplKey(name, lang));
  const unknown = !!name && loaded && !chosen;
  const varCount = chosen ? tplVarCount(chosen) : 0;
  const params = action.params ?? [];

  if (manual) {
    return (
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <input className={inp} placeholder="Template name" value={name} onChange={e => onChange({ templateName: e.target.value })} />
          <input className={inp} placeholder="Language (e.g. en_US)" value={lang} onChange={e => onChange({ languageCode: e.target.value })} />
        </div>
        <button type="button" onClick={() => setManual(false)} className="text-[11px] font-bold text-brand-700 hover:text-brand-600">Choose from the approved list instead</button>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <select
        className={`${inp} w-full`} aria-label="Template"
        value={chosen ? tplKey(chosen.name, chosen.language) : ""}
        onChange={e => {
          const t = approved.find(x => tplKey(x.name, x.language) === e.target.value);
          // Changing template throws the old params away — they belonged to
          // a different body and would be filled into the wrong {{n}}.
          onChange({ templateName: t?.name ?? "", languageCode: t?.language ?? "", params: [] });
        }}
      >
        <option value="">{loaded ? "Choose a template…" : "Loading templates…"}</option>
        {approved.map(t => (
          <option key={tplKey(t.name, t.language)} value={tplKey(t.name, t.language)}>
            {t.name} · {t.language}{tplVarCount(t) ? ` · ${tplVarCount(t)} variable${tplVarCount(t) === 1 ? "" : "s"}` : ""}
          </option>
        ))}
      </select>

      {!channelId && (
        <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-control px-2.5 py-1.5">
          Pick the number this sends from first — templates only exist on the account they were approved for.
        </p>
      )}
      {channelId && loaded && !approved.length && (
        <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-control px-2.5 py-1.5">
          No approved templates on this number yet{tpls.length ? ` (${tpls.length} still pending or rejected)` : ""}.
        </p>
      )}
      {unknown && (
        <p className="text-[11px] text-red-800 bg-red-50 border border-red-200 rounded-control px-2.5 py-1.5">
          <b>“{name}” is not approved on this number.</b> This step will fail at send time. Templates are tied to the account they were approved on.
        </p>
      )}

      {/* Variables. A template with {{1}} sent without a param is rejected by
          Meta with #132000 — and nothing in this editor used to ask for them. */}
      {varCount > 0 && (
        <div className="space-y-1.5">
          <p className="text-[11px] font-bold text-ink-500">What fills each blank</p>
          {Array.from({ length: varCount }, (_, v) => (
            <input
              key={v} className={`${inp} w-full !py-1`} placeholder={`{{${v + 1}}}`}
              aria-label={`Value for variable ${v + 1}`}
              value={params[v] ?? ""}
              onChange={e => {
                const next = Array.from({ length: varCount }, (_, k) => params[k] ?? "");
                next[v] = e.target.value;
                onChange({ params: next });
              }}
            />
          ))}
        </div>
      )}

      <button type="button" onClick={() => setManual(true)} className="text-[11px] font-bold text-brand-700 hover:text-brand-600">
        Type a name instead
      </button>
    </div>
  );
}

// Format a step delay (minutes) as a human label for the preview timeline.
function fmtDelay(min: number): string {
  if (!min || min <= 0) return "immediately";
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  return "after " + [d && `${d}d`, h && `${h}h`, m && `${m}m`].filter(Boolean).join(" ");
}

// A labelled field. The sequence editor had none: four controls sat in a grid
// with placeholder text on the two inputs and nothing at all on the two
// selects, so the trigger dropdown simply read "Manual / API" with no
// indication that it was the trigger. A select cannot carry a placeholder, so
// the label is the only thing that can say what it is.
function SeqField({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[10px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-1.5">{label}</p>
      {children}
      {hint && <p className="text-[11px] text-ink-400 mt-1 leading-snug">{hint}</p>}
    </div>
  );
}

// A wait, in whatever unit the person is thinking in.
//
// This was a box of raw minutes, which asks somebody planning a three-day
// follow-up to type 4320. The stored value is still minutes; only the typing
// changes. The unit is held in state rather than re-derived on every render, so
// typing 24 while in hours does not rewrite itself as "1 day" mid-keystroke.
const DELAY_UNITS: [string, number][] = [["minutes", 1], ["hours", 60], ["days", 1440]];
function DelayPicker({ minutes, onChange }: { minutes: number; onChange: (m: number) => void }) {
  const [unit, setUnit] = useState(() =>
    minutes && minutes % 1440 === 0 ? 1440 : minutes && minutes % 60 === 0 ? 60 : 1);
  const shown = unit === 1 ? minutes : Math.round((minutes / unit) * 100) / 100;
  return (
    <span className="inline-flex items-center gap-1.5">
      <input type="number" min={0} className={`${inp} !py-1 w-16`} value={shown}
        onChange={e => onChange(Math.max(0, Math.round((Number(e.target.value) || 0) * unit)))} />
      <select className={`${inp} !py-1`} value={unit}
        onChange={e => {
          // Keep the real wait unchanged when the unit changes — this is a
          // change of how it reads, not of what it does.
          setUnit(Number(e.target.value));
        }}>
        {DELAY_UNITS.map(([l, v]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </span>
  );
}

// Chat-style preview of a sequence — each step shown as the message the contact
// receives, in WhatsApp or Instagram styling, with the wait before each step.
function SequencePreview({ platform, steps, channelId }: { platform: "whatsapp" | "instagram"; steps: StepDraft[]; channelId: string | null }) {
  const ig = platform === "instagram";
  // One fetch for the whole panel. A template step shows the approved body
  // and buttons rather than a filename — what the operator is checking is
  // the message, and the filename is the one part the lead never sees.
  const [tpls, setTpls] = useState<SeqTpl[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    setLoaded(false);
    fetch(`/api/admin/templates${channelId ? `?channelId=${encodeURIComponent(channelId)}` : ""}`)
      .then(r => r.json()).then(d => { setTpls(d.templates ?? []); setLoaded(true); })
      .catch(() => { setTpls([]); setLoaded(true); });
  }, [channelId]);
  const find = (name?: string, lang?: string) =>
    tpls.find(t => tplKey(t.name, t.language) === tplKey(name ?? "", lang ?? ""));
  const bubble = ig ? "bg-slate-100 text-slate-800 rounded-2xl rounded-bl-md" : "bg-white text-slate-800 rounded-lg rounded-tl-sm";
  return (
    <div className="xl:w-72 shrink-0">
      <p className="text-[10px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-1.5">Preview · {ig ? "Instagram" : "WhatsApp"}</p>
      <div className={`rounded-control p-3 space-y-3 ${ig ? "bg-white border border-line" : "bg-[#e5ddd5]"}`}>
        {steps.map((st, i) => {
          const a = st.action;
          // Hoisted so the timestamp can sit ABOVE the button strip, which is
          // where WhatsApp puts it — buttons are a footer attached to the
          // bubble, not part of the message.
          const tpl = a.type === "template" ? find(a.templateName, a.languageCode) : undefined;
          const parts = tpl ? previewParts(tpl, a.params ?? []) : null;
          return (
            <div key={i} className="space-y-1.5">
              <p className="text-center"><span className="text-[10px] text-slate-500 bg-black/[0.06] rounded-full px-2 py-0.5">⏱ {fmtDelay(st.delayMinutes)}</span></p>
              <div className="flex">
                <div className={`max-w-[85%] px-3 py-2 text-[13px] shadow-sm ${bubble}`}>
                  {a.type === "text" && <p className="whitespace-pre-wrap break-words">{a.text?.trim() || "Empty message…"}</p>}
                  {a.type === "template" && !parts && <>
                    <p className="font-semibold break-words">📄 {a.templateName?.trim() || "template"}</p>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      {!a.templateName?.trim() ? "no template chosen yet"
                        : !loaded ? "loading the approved copy…"
                        : "not approved on this number — nothing to preview"}
                    </p>
                  </>}
                  {a.type === "template" && parts && <>
                    {parts.headerMedia && (
                      <div className="w-full h-20 bg-slate-200 rounded-md flex items-center justify-center text-slate-400 mb-1">
                        {parts.headerMedia === "VIDEO" ? <Video className="w-5 h-5" /> : parts.headerMedia === "DOCUMENT" ? <FileText className="w-5 h-5" /> : <ImageIcon className="w-5 h-5" />}
                      </div>
                    )}
                    {parts.headerText && <p className="font-bold break-words mb-1">{parts.headerText}</p>}
                    <p className="whitespace-pre-wrap break-words">{parts.body}</p>
                    {parts.footer && <p className="text-[11px] text-slate-400 mt-1 break-words">{parts.footer}</p>}
                    {parts.buttons.length > 0 && <>
                      <p className="text-[9px] text-slate-400 text-right mt-0.5">10:30</p>
                      <div className="-mx-3 -mb-2 border-t border-slate-200 divide-y divide-slate-200">
                        {parts.buttons.map((b, bi) => (
                          <p key={bi} className="text-center text-[12px] font-medium text-[#00a5f4] py-1.5 px-2 break-words">{b}</p>
                        ))}
                      </div>
                    </>}
                  </>}
                  {a.type === "media" && <>
                    {a.mediaKind === "image" && a.url
                      ? <ImgFallback url={a.url} imgClass="w-40 h-24 object-cover rounded-md" boxClass="w-40 h-24 bg-slate-200 rounded-md flex items-center justify-center text-slate-400" icon={<ImageIcon className="w-6 h-6" />} />
                      : <div className="w-40 h-24 bg-slate-200 rounded-md flex items-center justify-center text-slate-400">{a.mediaKind === "video" ? <Video className="w-6 h-6" /> : a.mediaKind === "document" ? <FileText className="w-6 h-6" /> : <ImageIcon className="w-6 h-6" />}</div>}
                    {a.caption?.trim() && <p className="break-words mt-1">{a.caption}</p>}
                  </>}
                  {!parts?.buttons.length && <p className="text-[9px] text-slate-400 text-right mt-0.5">10:30</p>}
                </div>
              </div>
            </div>
          );
        })}
        {!steps.length && <p className="text-xs text-ink-400 text-center py-4">Add steps to preview the conversation.</p>}
      </div>
    </div>
  );
}

// Auto-drip by LeadSquared stage (Phase 6): when a lead's LSQ stage changes
// (delivered by the LSQ→portal webhook), the mapped sequence starts and other
// stage-managed sequences stop. Config in wa_settings via /api/admin/stage-drips.
// Landing-page form → WhatsApp flow. A cold web-form lead can't be sent free-form
// messages, so this sends an approved TEMPLATE on the LeadSquared event and ARMS
// the question flow for the reply. Config in wa_settings via /api/admin/lead-welcome.
type LeadWelcomeCfg = { enabled: boolean; templateName: string; languageCode: string; nameParam: boolean; flowId: string; trigger: string; sourceContains: string };
function LeadWelcomePanel() {
  const [cfg, setCfg] = useState<LeadWelcomeCfg | null>(null);
  const [flows, setFlows] = useState<{ id: string; name: string; active: boolean }[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { fetch("/api/admin/lead-welcome").then(r => r.json()).then(d => setCfg(d.config ?? null)).catch(() => setCfg(null)); }, []);
  useEffect(() => { fetch("/api/admin/flows").then(r => r.json()).then(d => setFlows((d.flows ?? []).filter((f: { platform?: string }) => !f.platform || f.platform === "whatsapp" || f.platform === "all"))).catch(() => {}); }, []);

  async function save() {
    if (!cfg) return;
    setBusy(true); setMsg(null);
    try {
      const d = await fetch("/api/admin/lead-welcome", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cfg) }).then(r => r.json());
      if (d.error) setMsg(d.error); else { setCfg(d.config); setMsg("Saved ✓"); }
    } finally { setBusy(false); }
  }
  if (!cfg) return null;
  const set = (p: Partial<LeadWelcomeCfg>) => setCfg(c => c ? { ...c, ...p } : c);
  return (
    <div className="bg-white rounded-card border border-line p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-bold text-ink-900 flex items-center gap-1.5"><Zap className="w-4 h-4 text-brand-700" /> Landing-page form → WhatsApp flow</p>
          <p className="text-[11px] text-ink-400">When a form lead arrives from LeadSquared, send an approved <b>template</b> and start your <b>question flow</b> the moment they reply. Cold web leads can&apos;t be messaged free-form — the template opens the 24h window, then the flow runs.</p>
        </div>
        <label className="flex items-center gap-1.5 text-xs font-semibold text-ink-700 cursor-pointer shrink-0"><input type="checkbox" className="accent-brand-700" checked={cfg.enabled} onChange={e => set({ enabled: e.target.checked })} /> On</label>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <input className={`${inp} !py-1.5 text-xs`} placeholder="Approved template name" value={cfg.templateName} onChange={e => set({ templateName: e.target.value })} />
        <input className={`${inp} !py-1.5 text-xs`} placeholder="Template language (e.g. en / en_US)" value={cfg.languageCode} onChange={e => set({ languageCode: e.target.value })} />
        <select className={`${inp} !py-1.5 text-xs`} value={cfg.flowId} onChange={e => set({ flowId: e.target.value })}>
          <option value="">Pick the question flow…</option>
          {flows.map(f => <option key={f.id} value={f.id}>{f.name}{f.active ? "" : " (inactive)"}</option>)}
        </select>
        <select className={`${inp} !py-1.5 text-xs`} value={cfg.trigger === "created" ? "created" : "stage"} onChange={e => set({ trigger: e.target.value === "created" ? "created" : "" })}>
          <option value="created">Fire on: new lead created</option>
          <option value="stage">Fire on: lead enters a stage</option>
        </select>
        {cfg.trigger !== "created" && <input className={`${inp} !py-1.5 text-xs`} placeholder="LSQ stage name (exact)" value={cfg.trigger} onChange={e => set({ trigger: e.target.value })} />}
        <input className={`${inp} !py-1.5 text-xs`} placeholder="Only if Source contains… (optional)" value={cfg.sourceContains} onChange={e => set({ sourceContains: e.target.value })} />
      </div>
      <div className="flex items-center gap-3 flex-wrap">
        <label className="flex items-center gap-1.5 text-[11px] text-ink-600 cursor-pointer"><input type="checkbox" className="accent-brand-700" checked={cfg.nameParam} onChange={e => set({ nameParam: e.target.checked })} /> template uses {"{{1}}"} = lead&apos;s first name</label>
        <div className="flex-1" />
        <button onClick={save} disabled={busy} className="px-3 py-1 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">{busy ? "…" : "Save"}</button>
        {msg && <span className="text-[11px] text-ink-500">{msg}</span>}
      </div>
      <p className="text-[11px] text-ink-400">Set the LeadSquared automation for your signup form to POST to the LSQ→portal webhook (see docs/lsq-webhooks.md). Each lead is welcomed once per 30 days; opted-out numbers are skipped.</p>
    </div>
  );
}

// The switch that starts the stage drip, and the dry run it is read from.
//
// ── Why this screen exists ─────────────────────────────────────────────────
//
// The poll asks LeadSquared which leads reached the hand-off stage, because
// LeadSquared has no API for creating the Automation that would otherwise
// tell us. It had an API route and no UI at all, which meant the one control
// that starts sending marketing templates to thousands of real people could
// only be operated by somebody with database access.
//
// Worse, observe mode wrote its findings to wa_settings and nothing read them
// back. A dry run nobody can see is not a dry run — it is a delay.
//
// So the panel's real job is the bottom half: showing WHAT THE LAST PASS SAW,
// so the decision to go live is made against evidence rather than a promise.
type PollCfg = {
  enabled: boolean; mode: "observe" | "apply"; stage: string;
  watermark: string | null; maxPerRun: number; burstAlarm: number;
  lastRunAt?: string; lastApplied?: number; lastError?: string;
  lastCandidates?: number;
  lastObserved?: { phone: string; stage: string | null; knownStage: string | null; wouldEnroll: string | null; note: string }[];
};

// Build (or rebuild) the RNR drip from the message library.
//
// ── Why this needs a screen at all ────────────────────────────────────────
//
// The journey is five steps, three audience rules, a send window, a daily
// cap and an enrolment guard. Exactly one of those — the steps — can be set
// from the sequence editor, so hand-building it produces a DIFFERENT journey
// that looks right: every step to everybody, at any hour, as often as the
// delays allow. The seeder has existed since the drip was designed and could
// only be reached by posting to an API, which meant in practice it was run
// once and then nobody could re-run it.
//
// ── Why rebuilding matters more than building ─────────────────────────────
//
// The course lists inside the saved steps are a FROZEN COPY of the programme
// table, taken at seed time. Teaching that table a new course changes the
// code, the tests and nothing else: the live drip goes on reaching exactly
// who it reached before. That had already happened twice — Tanvi's answers
// sat unapplied for a day, and the 17 names LeadSquared actually uses were
// mapped and still reached nobody until a rebuild.
//
// So this screen leads with the diff, not the build button. It compares what
// the library would produce now against what is saved, and says which steps
// are stale. A rebuild that changes nothing should look like one.
type SeedStep = { id: string; day: number; template: string; params: string[]; audience: SeqAudience; note: string | null };
type SeedPreview = {
  exists: boolean; sequenceId: string | null;
  steps: SeedStep[];
  held: { id: string; template: string; reason: string }[];
  problems: string[];
  todo: string[];
  matchingOn?: { course: string; city: string };
};

function SeedRnrPanel({ seqs, onBuilt }: { seqs: SeqRow[]; onBuilt: () => void }) {
  const ask = useConfirm();
  const channels = useChannelList();
  const live = seqs.find(s => s.name === "RNR follow-up") ?? null;
  const [channelId, setChannelId] = useState("");
  const [preview, setPreview] = useState<SeedPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Default to the number the journey already goes out from, so a rebuild
  // cannot silently move it to a different WABA — where the templates are
  // not approved and every step would fail at send time.
  useEffect(() => {
    if (channelId) return;
    const wa = channels.filter(c => (c.kind ?? "whatsapp") === "whatsapp" && c.active);
    setChannelId(live?.channelId ?? wa.find(c => c.isDefault)?.id ?? wa[0]?.id ?? "");
  }, [channels, live, channelId]);

  useEffect(() => {
    if (!channelId) return;
    fetch(`/api/admin/sequences/seed-rnr?channelId=${encodeURIComponent(channelId)}`)
      .then(r => r.json()).then(d => setPreview(d.error ? null : d)).catch(() => setPreview(null));
  }, [channelId]);

  // What is saved versus what the library would build now.
  const diff = (() => {
    if (!preview || !live) return null;
    const saved = live.steps ?? [];
    const order = (xs: { template: string; delay: number }[]) => JSON.stringify(xs);
    const savedOrder = order(saved.map(x => ({ template: x.action?.templateName ?? "", delay: x.delayMinutes })));
    const nextOrder = order(preview.steps.map((x, i) => ({
      template: x.template,
      delay: Math.max(0, x.day - (preview.steps[i - 1]?.day ?? 0)) * 1440,
    })));
    const stale = preview.steps.filter((x, i) => {
      const got = saved[i];
      return got?.action?.templateName === x.template
        && audienceFingerprint(got.audience ?? null) !== audienceFingerprint(x.audience);
    }).map(x => x.template);
    return { reorders: savedOrder !== nextOrder, stale };
  })();

  async function build(force: boolean) {
    setBusy(true); setMsg(null);
    try {
      const d = await fetch("/api/admin/sequences/seed-rnr", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId, ...(force ? { force: true } : {}) }),
      }).then(async r => ({ status: r.status, body: await r.json() }));

      // The guard refuses only when the RUNNING ORDER changes, which would
      // move a lead part-way through onto a different message. Offering
      // force here rather than hiding it keeps that decision where the facts
      // are, but it is never the default.
      if (d.status === 409) {
        const ok = await ask({
          title: "This rebuild would move leads already in the journey",
          tone: "danger", confirmLabel: "Rebuild anyway", typeToConfirm: "REBUILD",
          message: "Leads track their place by step number. This rebuild changes the running order, so anyone part-way through will jump to whichever message now sits at their position — possibly one they have already had, or one meant for weeks later.",
          facts: [{ label: "Safer", value: "Stop the enrolments first, then rebuild" }],
        });
        if (ok) return void (await build(true));
        setMsg({ ok: false, text: "Not rebuilt." });
        return;
      }
      if (d.body.error) { setMsg({ ok: false, text: d.body.error }); return; }
      setMsg({ ok: true, text: d.body.warning ?? `${d.body.created ? "Built" : "Rebuilt"} — ${d.body.steps} steps, ${d.body.audienceRules} audience rule(s).` });
      onBuilt();
    } catch { setMsg({ ok: false, text: "Connection error." }); }
    finally { setBusy(false); }
  }

  const waChannels = channels.filter(c => (c.kind ?? "whatsapp") === "whatsapp" && c.active);
  const stale = diff?.stale ?? [];

  return (
    <div className="bg-white rounded-card border border-line p-4 space-y-3">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <p className="text-sm font-bold text-ink-900 flex items-center gap-1.5">
            <Workflow className="w-4 h-4 text-brand-700" /> Build the RNR drip
          </p>
          <p className="text-[11px] text-ink-400">
            Builds the five-step follow-up from the message library — steps, audience rules, 10 AM–8 PM window, one message a day, stop on reply. Most of that cannot be set in the sequence editor, so building it by hand produces a different journey.
          </p>
        </div>
        <span className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold ${stale.length ? "bg-amber-100 text-amber-900" : live ? "bg-brand-700 text-white" : "bg-canvas text-ink-400 border border-line"}`}>
          {stale.length ? "NEEDS REBUILD" : live ? "UP TO DATE" : "NOT BUILT"}
        </span>
      </div>

      {/* The reason somebody opens this panel. */}
      {stale.length > 0 && (
        <div className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-control px-3 py-2 leading-snug space-y-1">
          <p>
            <b>{stale.length} step{stale.length === 1 ? " is" : "s are"} running an older course list.</b>{" "}
            The programme table has changed since this journey was built, and saved steps keep their own copy — so those steps are still reaching whoever they reached before.
          </p>
          <p className="text-amber-800">{stale.join(", ")}</p>
          <p>Rebuilding applies the current list. Nothing else about the journey changes.</p>
        </div>
      )}

      <div className="flex items-center gap-2 flex-wrap">
        <label className="text-[11px] text-ink-400">Send from</label>
        <select className={`${inp} !py-1.5 text-xs`} value={channelId} onChange={e => setChannelId(e.target.value)}>
          <option value="">Pick a number…</option>
          {waChannels.map(c => <option key={c.id} value={c.id}>{c.name}{c.id === live?.channelId ? " (current)" : ""}</option>)}
        </select>
        <button
          onClick={() => void build(false)}
          disabled={busy || !channelId || !preview}
          className={`px-3 py-1 rounded-control text-xs font-bold disabled:opacity-60 ${stale.length ? "bg-brand-700 hover:bg-brand-600 text-white" : "border border-line text-ink-900 hover:bg-canvas"}`}
        >
          {busy ? "…" : live ? "Rebuild" : "Build the drip"}
        </button>
        {msg && <span className={`text-[11px] ${msg.ok ? "text-ink-500" : "text-red-600"}`}>{msg.text}</span>}
      </div>

      {live && channelId && channelId !== live.channelId && (
        <p className="text-[11px] text-red-700 bg-red-50 border border-red-200 rounded-control px-3 py-1.5 leading-snug">
          <b>This would move the journey to a different number.</b> Templates are approved per WhatsApp business account, so every step would fail at send time unless they are approved there too.
        </p>
      )}

      {preview && (
        <div className="border border-line rounded-control divide-y divide-line">
          {preview.steps.map((st, i) => {
            const isStale = stale.includes(st.template);
            return (
              <div key={st.id} className="px-3 py-1.5 flex items-start justify-between gap-3">
                <span className="text-[12px] text-ink-900 shrink-0">
                  <b>Day {st.day}</b> <span className="text-ink-400">· {st.template}</span>
                </span>
                <span className="text-[11px] text-right min-w-0 break-words">
                  {st.audience
                    ? <span className="text-ink-400" title={describeSeqAudience(st.audience, true)}>{describeSeqAudience(st.audience)}</span>
                    : <span className="text-ink-400">everyone enrolled</span>}
                  {isStale && <b className="text-amber-800"> · stale</b>}
                  {i === 0 && !preview.exists && <b className="text-brand-700"> · first message</b>}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Held steps are not a failure — they are steps whose data source does
          not exist yet, and saying so stops somebody hunting for them. */}
      {preview?.held?.length ? (
        <div className="text-[11px] text-ink-400 space-y-0.5">
          <p className="font-medium text-ink-600">Not included:</p>
          {preview.held.map(h => <p key={h.id}>· <b className="text-ink-900">{h.template}</b> — {h.reason}</p>)}
        </div>
      ) : null}

      {preview?.matchingOn && (
        <p className="text-[11px] text-ink-400">
          Matching on the CRM fields <b className="text-ink-900">{preview.matchingOn.course}</b> and{" "}
          <b className="text-ink-900">{preview.matchingOn.city}</b> — the names LeadSquared uses on this account.
        </p>
      )}

      {preview?.todo?.length ? (
        <div className="text-[11px] text-amber-800 space-y-0.5">
          <p className="font-medium">Still outstanding:</p>
          {preview.todo.map((t, i) => <p key={i}>· {t}</p>)}
        </div>
      ) : null}

      {preview?.problems?.length ? (
        <p className="text-[11px] text-red-600 bg-red-50 border border-red-200 rounded-control px-3 py-1.5">{preview.problems.join(" · ")}</p>
      ) : null}
    </div>
  );
}

function StagePollPanel({ seqs }: { seqs: SeqRow[] }) {
  const ask = useConfirm();
  const [cfg, setCfg] = useState<PollCfg | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch("/api/admin/stage-poll").then(r => r.json()).then(d => setCfg(d.poll ?? null)).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  async function save(patch: Record<string, unknown>, note?: string) {
    setBusy(true); setMsg(null);
    try {
      const d = await fetch("/api/admin/stage-poll", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
      }).then(r => r.json());
      if (d.error) setMsg(d.error);
      else { setCfg(d.poll ?? null); setMsg(note ?? "Saved ✓"); }
    } catch { setMsg("Connection error."); }
    finally { setBusy(false); }
  }

  if (!cfg) return null;
  const live = cfg.enabled && cfg.mode === "apply";
  const seqName = (id: string | null) => seqs.find(s => s.id === id)?.name ?? id ?? "—";
  const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString() : "never");

  // Going live is the one action here that reaches customers. It is gated on
  // the same facts a person would want to check first — which stage, which
  // sequence, and how many leads one pass can touch.
  async function goLive() {
    const ok = await ask({
      title: "Start enrolling leads for real?",
      message: "Leads reaching this stage will be enrolled into the sequence and will start receiving WhatsApp messages. This also turns on owner sync, which moves live conversations onto the owning counsellor's number — visible to your team.",
      facts: [
        { label: "Stage watched", value: cfg!.stage || "(none set)" },
        { label: "Per pass, at most", value: String(cfg!.maxPerRun) },
        { label: "Last pass saw", value: `${cfg!.lastCandidates ?? 0} candidate(s)` },
      ],
      confirmLabel: "Go live",
      tone: "caution",
    });
    if (ok) await save({ mode: "apply", enabled: true }, "Live — enrolling for real.");
  }

  return (
    <div className="bg-white rounded-card border border-line p-4 space-y-3">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <p className="text-sm font-bold text-ink-900 flex items-center gap-1.5">
            <RefreshCw className="w-4 h-4 text-brand-700" /> Stage poll
          </p>
          <p className="text-[11px] text-ink-400">
            Asks LeadSquared every minute which leads reached the hand-off stage, because LeadSquared has no API for creating an Automation. Runs the same decisions as the webhook, so both together are harmless.
          </p>
        </div>
        <span className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold ${live ? "bg-brand-700 text-white" : cfg.enabled ? "bg-amber-100 text-amber-900" : "bg-canvas text-ink-400 border border-line"}`}>
          {live ? "LIVE" : cfg.enabled ? "WATCHING ONLY" : "OFF"}
        </span>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <label className="text-[11px] text-ink-400">Stage</label>
        <input
          className={`${inp} !py-1.5 text-xs w-44`} placeholder="e.g. Not Reachable"
          defaultValue={cfg.stage}
          onBlur={e => { if (e.target.value.trim() !== cfg.stage) void save({ stage: e.target.value.trim() }, "Stage changed — the next pass re-seeds and enrols nobody."); }}
        />
        <label className="text-[11px] text-ink-400 ml-2">Max per pass</label>
        <input
          type="number" min={1} max={500} className={`${inp} !py-1.5 text-xs w-20`} defaultValue={cfg.maxPerRun}
          onBlur={e => { const n = Number(e.target.value); if (n > 0 && n !== cfg.maxPerRun) void save({ maxPerRun: n }); }}
        />
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <button
          onClick={() => void save({ enabled: !cfg.enabled })}
          disabled={busy}
          className="px-3 py-1 rounded-control border border-line text-xs font-bold text-ink-900 hover:bg-canvas disabled:opacity-60"
        >
          {cfg.enabled ? "Turn off" : "Turn on"}
        </button>
        {cfg.mode === "apply" ? (
          <button
            onClick={() => void save({ mode: "observe" }, "Back to watching only — nothing will enrol.")}
            disabled={busy}
            className="px-3 py-1 rounded-control border border-amber-300 bg-amber-50 text-xs font-bold text-amber-900 hover:bg-amber-100 disabled:opacity-60"
          >
            Stop enrolling
          </button>
        ) : (
          <button
            onClick={() => void goLive()}
            disabled={busy || !cfg.stage.trim()}
            className="px-3 py-1 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60"
            title={cfg.stage.trim() ? undefined : "Set the stage first"}
          >
            Go live
          </button>
        )}
        <button
          onClick={() => void save({ runNow: true }, "Ran one pass.")}
          disabled={busy || !cfg.enabled}
          className="px-3 py-1 rounded-control border border-line text-xs font-semibold text-ink-900 hover:bg-canvas disabled:opacity-60"
        >
          Run a pass now
        </button>
        {msg && <span className="text-[11px] text-ink-500">{msg}</span>}
      </div>

      <div className="text-[11px] text-ink-400 flex flex-wrap gap-x-4 gap-y-0.5">
        <span>Last run: <b className="text-ink-900">{when(cfg.lastRunAt)}</b></span>
        <span>Candidates: <b className="text-ink-900">{cfg.lastCandidates ?? 0}</b></span>
        <span>Enrolled last pass: <b className="text-ink-900">{cfg.lastApplied ?? 0}</b></span>
        {cfg.watermark && <span>Caught up to: <b className="text-ink-900">{when(cfg.watermark)}</b></span>}
      </div>
      {cfg.lastError && (
        <p className="text-[11px] text-red-600 bg-red-50 border border-red-200 rounded-control px-3 py-1.5">{cfg.lastError}</p>
      )}

      {/* The point of the whole screen: what the dry run actually saw. */}
      <div>
        <p className="text-[11px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-1.5">
          What the last pass saw {cfg.mode !== "apply" && <span className="normal-case tracking-normal">(nothing was sent)</span>}
        </p>
        {!cfg.lastObserved?.length ? (
          <p className="text-[11px] text-ink-400">
            Nothing yet. A lead has to MOVE onto the stage while the poll is on — leads already sitting there are treated as seen, so switching on never messages the backlog.
          </p>
        ) : (
          <div className="border border-line rounded-control divide-y divide-line">
            {cfg.lastObserved.map((o, i) => (
              <div key={i} className="px-3 py-1.5 flex items-start justify-between gap-3">
                <span className="text-[12px] text-ink-900 font-medium shrink-0">{o.phone}</span>
                <span className="text-[11px] text-ink-400 text-right min-w-0 break-words">
                  {o.knownStage ?? "new"} → {o.stage} · {o.wouldEnroll ? <b className="text-brand-700">{seqName(o.wouldEnroll)}</b> : o.note}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <p className="text-[11px] text-ink-400">
        Switching the stage re-seeds: the leads already on it are treated as already seen, so the backlog is never messaged. Only leads who move onto it afterwards are enrolled.
      </p>
    </div>
  );
}

function StageDripsPanel({ seqs }: { seqs: SeqRow[] }) {
  const [drips, setDrips] = useState<{ stage: string; sequenceId: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => { fetch("/api/admin/stage-drips").then(r => r.json()).then(d => setDrips(d.drips ?? [])).catch(() => setDrips([])); }, []);

  async function save() {
    if (!drips) return;
    setBusy(true); setMsg(null);
    try {
      const d = await fetch("/api/admin/stage-drips", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ drips: drips.filter(x => x.stage.trim() && x.sequenceId) }) }).then(r => r.json());
      if (d.error) setMsg(d.error);
      else { setDrips(d.drips ?? []); setMsg("Saved ✓"); }
    } finally { setBusy(false); }
  }

  if (drips === null) return null;
  const clash = drips.some((d, i) => d.stage.trim() && drips.findIndex(x => x.stage.trim().toLowerCase() === d.stage.trim().toLowerCase()) !== i);
  const waSeqs = seqs.filter(s => s.platform === "whatsapp");
  return (
    <div className="bg-white rounded-card border border-line p-4 space-y-3">
      <div>
        <p className="text-sm font-bold text-ink-900 flex items-center gap-1.5"><Database className="w-4 h-4 text-brand-700" /> Auto-drip by LeadSquared stage</p>
        <p className="text-[11px] text-ink-400">When a lead&apos;s LSQ stage changes (via the LSQ→portal webhook), start that stage&apos;s sequence — and stop the other stage-managed ones (the lead moved on). Stage names must match LSQ&apos;s ProspectStage exactly (case-insensitive). Opted-out leads are never enrolled.</p>
      </div>
      {drips.map((d, i) => (
        <div key={i} className="flex items-center gap-2 flex-wrap">
          <input className={`${inp} !py-1.5 text-xs w-44`} placeholder="LSQ stage, e.g. RNR" value={d.stage}
            onChange={e => setDrips(a => (a ?? []).map((x, j) => (j === i ? { ...x, stage: e.target.value } : x)))} />
          <span className="text-[11px] text-ink-400">→</span>
          <select className={`${inp} !py-1.5 text-xs`} value={d.sequenceId}
            onChange={e => setDrips(a => (a ?? []).map((x, j) => (j === i ? { ...x, sequenceId: e.target.value } : x)))}>
            <option value="">Pick a sequence…</option>
            {waSeqs.map(s => <option key={s.id} value={s.id}>{s.name}{s.active ? "" : " (inactive)"}</option>)}
          </select>
          <button onClick={() => setDrips(a => (a ?? []).filter((_, j) => j !== i))} className="p-1 text-ink-400 hover:text-red-500 shrink-0"><X className="w-4 h-4" /></button>
        </div>
      ))}
      <div className="flex items-center gap-2 flex-wrap">
        <button onClick={() => setDrips(a => [...(a ?? []), { stage: "", sequenceId: "" }])} className="text-xs font-semibold text-brand-700 flex items-center gap-1 hover:underline"><Plus className="w-3.5 h-3.5" /> Add stage rule</button>
        <button onClick={save} disabled={busy || clash} className="px-3 py-1 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">{busy ? "…" : "Save rules"}</button>
        {clash && <span className="text-[11px] text-red-500">Duplicate stage.</span>}
        {msg && <span className="text-[11px] text-ink-500">{msg}</span>}
      </div>
      <p className="text-[11px] text-ink-400">Cold leads are usually outside Meta&apos;s 24h window — make each mapped sequence&apos;s <b>step 1 an approved template</b> or it will be skipped.</p>
    </div>
  );
}

// Which rungs of the funnel actually have a journey.
//
// This is the whole audit finding, made permanent. Both teams are supposed to
// run a full Attention → Interest → Desire → Action, and the gap nobody could
// see was that Desire — the proof, the outcomes, the alumni, the scarcity —
// had no journey in either lane. A list of sequences cannot show an absence;
// a grid can.
function FunnelCoverage({ seqs }: { seqs: SeqRow[] }) {
  const live = seqs.filter(s => s.active);
  return (
    <div className="bg-white rounded-card border border-line p-4 space-y-2.5">
      <div>
        <p className="text-sm font-bold text-ink-900">Funnel coverage</p>
        <p className="text-[11px] text-ink-400">Each team runs its own full funnel. An empty cell is a stage with nothing sending.</p>
      </div>
      <div className="overflow-x-auto">
        <table className="text-[11px] w-full min-w-[520px]">
          <thead>
            <tr className="text-ink-400">
              <th className="text-left font-medium py-1 pr-3 w-24"></th>
              {AIDA_STAGES.map(st => <th key={st} className="text-left font-medium py-1 px-1.5" title={AIDA_LABELS[st].job}>{AIDA_LABELS[st].label}</th>)}
            </tr>
          </thead>
          <tbody>
            {LANES.map(lane => (
              <tr key={lane} className="border-t border-line">
                <td className="py-1.5 pr-3 font-semibold text-ink-700 capitalize">{lane}</td>
                {AIDA_STAGES.map(st => {
                  const hits = live.filter(x => x.team === lane && x.aidaStage === st);
                  return (
                    <td key={st} className="py-1.5 px-1.5">
                      {hits.length
                        ? <span className="inline-block rounded-full bg-brand-50 text-brand-700 font-semibold px-2 py-0.5" title={hits.map(h => h.name).join(", ")}>{hits.length}</span>
                        : <span className="inline-block rounded-full bg-canvas text-ink-400 px-2 py-0.5">—</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {seqs.some(s => !s.team) && (
        <p className="text-[11px] text-amber-700">
          {seqs.filter(s => !s.team).length} journey(s) are not filed under a team, so they do not appear above and will reach leads in either lane.
        </p>
      )}
    </div>
  );
}

// Auto-drip by the grade a counsellor gives a lead. Same shape as the stage
// panel above, on the other axis LeadSquared grades on — kept separate because
// a lead moves on one without moving on the other, so one combined screen
// would force a choice the CRM does not.
function ScoreDripsPanel({ seqs }: { seqs: SeqRow[] }) {
  const [drips, setDrips] = useState<{ score: string; sequenceId: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => { fetch("/api/admin/lead-score-drips").then(r => r.json()).then(d => setDrips(d.drips ?? [])).catch(() => setDrips([])); }, []);

  async function save() {
    if (!drips) return;
    setBusy(true); setMsg(null);
    try {
      const d = await fetch("/api/admin/lead-score-drips", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ drips: drips.filter(x => x.score.trim() && x.sequenceId) }) }).then(r => r.json());
      if (d.error) setMsg(d.error);
      else { setDrips(d.drips ?? []); setMsg("Saved ✓"); }
    } finally { setBusy(false); }
  }

  if (drips === null) return null;
  const clash = drips.some((d, i) => d.score.trim() && drips.findIndex(x => x.score.trim().toLowerCase() === d.score.trim().toLowerCase()) !== i);
  const waSeqs = seqs.filter(s => s.platform === "whatsapp");
  return (
    <div className="bg-white rounded-card border border-line p-4 space-y-3">
      <div>
        <p className="text-sm font-bold text-ink-900 flex items-center gap-1.5"><Database className="w-4 h-4 text-brand-700" /> Auto-drip by lead score</p>
        <p className="text-[11px] text-ink-400">When a counsellor grades a lead in LeadSquared (the <b>Lead Score</b> field), start that grade&apos;s sequence — and stop the other score-managed ones. Needs a LeadSquared automation posting to the portal webhook on a Lead Score change. Opted-out leads are never enrolled.</p>
      </div>
      <datalist id="lsq-scores">{KNOWN_SCORES.map(v => <option key={v} value={v} />)}</datalist>
      {drips.map((d, i) => (
        <div key={i} className="flex items-center gap-2 flex-wrap">
          <input list="lsq-scores" className={`${inp} !py-1.5 text-xs w-44`} placeholder="Lead Score, e.g. Hot" value={d.score}
            onChange={e => setDrips(a => (a ?? []).map((x, j) => (j === i ? { ...x, score: e.target.value } : x)))} />
          <span className="text-[11px] text-ink-400">→</span>
          <select className={`${inp} !py-1.5 text-xs`} value={d.sequenceId}
            onChange={e => setDrips(a => (a ?? []).map((x, j) => (j === i ? { ...x, sequenceId: e.target.value } : x)))}>
            <option value="">Pick a sequence…</option>
            {waSeqs.map(s => <option key={s.id} value={s.id}>{s.name}{s.active ? "" : " (inactive)"}</option>)}
          </select>
          <button onClick={() => setDrips(a => (a ?? []).filter((_, j) => j !== i))} className="p-1 text-ink-400 hover:text-red-500 shrink-0"><X className="w-4 h-4" /></button>
        </div>
      ))}
      <div className="flex items-center gap-2 flex-wrap">
        <button onClick={() => setDrips(a => [...(a ?? []), { score: "", sequenceId: "" }])} className="text-xs font-semibold text-brand-700 flex items-center gap-1 hover:underline"><Plus className="w-3.5 h-3.5" /> Add score rule</button>
        <button onClick={save} disabled={busy || clash} className="px-3 py-1 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">{busy ? "…" : "Save rules"}</button>
        {clash && <span className="text-[11px] text-red-500">Duplicate score.</span>}
        {msg && <span className="text-[11px] text-ink-500">{msg}</span>}
      </div>
      <p className="text-[11px] text-ink-400">A counsellor grading a lead is almost never inside Meta&apos;s 24h window — make each mapped sequence&apos;s <b>step 1 an approved template</b> or it will be skipped.</p>
    </div>
  );
}

// Run a drip from LeadSquared: pull leads matching an advanced (multi-condition)
// search and enroll them into a sequence. Preview before enrolling.
const LSQ_OPS: [string, string][] = [["eq", "equals"], ["contains", "contains"], ["gt", "after / greater"], ["lt", "before / less"]];
// Suggestions for the condition field box (a datalist, so anything else can
// still be typed). mx_Lead_Score leads because grading a lead by hand is the
// most common reason to build an audience, and it was absent — typeable in
// principle, undiscoverable in practice.
const LSQ_FIELDS = ["mx_Lead_Score", "ProspectStage", "Source", "Owner", "OwnerIdName", "mx_City", "CreatedOn", "EmailAddress", "Score", "EngagementScore"];
function LsqDripPanel({ seqs }: { seqs: SeqRow[] }) {
  const ask = useConfirm();
  const [conds, setConds] = useState<{ field: string; op: string; value: string }[]>([{ field: "ProspectStage", op: "eq", value: "" }]);
  const [seqId, setSeqId] = useState("");
  const [preview, setPreview] = useState<{ count: number; scanned: number; truncated: boolean; sample: string[] } | null>(null);
  const [busy, setBusy] = useState<"" | "preview" | "enroll">("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const valid = conds.filter(c => c.field.trim() && c.value.trim());
  const hasAnchor = valid.some(c => c.op === "eq");
  const setCond = (i: number, patch: Partial<{ field: string; op: string; value: string }>) => setConds(cs => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  async function run(action: "preview" | "enroll") {
    if (action === "enroll") {
      if (!seqId) { setMsg({ ok: false, text: "Pick a sequence to enroll into." }); return; }
      if (!(await ask({
        title: "Enrol these leads into the drip?", tone: "caution", confirmLabel: "Enrol leads", typeToConfirm: "ENROL",
        message: "Everyone enrolled starts receiving this sequence's messages on its schedule. Enrolments cannot be un-sent once a message has gone.",
        facts: [{ label: "Leads", value: preview?.count != null ? `${preview.count.toLocaleString()} matching` : "all matching leads" }],
      }))) return;
    }
    setBusy(action); setMsg(null); if (action === "preview") setPreview(null);
    try {
      const res = await fetch("/api/admin/leadsquared/enroll", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, conditions: valid, sequenceId: seqId || undefined }) });
      const d = await res.json();
      if (!res.ok) { setMsg({ ok: false, text: d.error || "Failed" }); return; }
      if (action === "preview") setPreview(d);
      else setMsg({ ok: true, text: `Enrolled ${d.enrolled} lead(s)${d.skippedOptout ? `, skipped ${d.skippedOptout} opted-out` : ""}${d.truncated ? " (capped at 5000 — refine to reach the rest)" : ""}.` });
    } catch { setMsg({ ok: false, text: "Connection error" }); }
    finally { setBusy(""); }
  }

  return (
    <div className="bg-white rounded-card border border-line p-4 space-y-3">
      <div>
        <p className="text-sm font-bold text-ink-900 flex items-center gap-1.5"><Database className="w-4 h-4 text-brand-700" /> Run a drip from LeadSquared</p>
        <p className="text-[11px] text-ink-400">Pull leads matching these conditions and enroll them into a sequence. Needs ≥1 <b>equals</b> condition (the anchor); the rest refine the list.</p>
      </div>
      <div className="space-y-1.5">
        {conds.map((c, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <input list="lsq-fields" className={`${inp} flex-1`} placeholder="Field (e.g. ProspectStage)" value={c.field} onChange={e => setCond(i, { field: e.target.value })} />
            <select className={`${inp} w-32 shrink-0`} value={c.op} onChange={e => setCond(i, { op: e.target.value })}>{LSQ_OPS.map(o => <option key={o[0]} value={o[0]}>{o[1]}</option>)}</select>
            <input className={`${inp} flex-1`} placeholder="Value (e.g. Prospect)" value={c.value} onChange={e => setCond(i, { value: e.target.value })} />
            {conds.length > 1 && <button onClick={() => setConds(cs => cs.filter((_, j) => j !== i))} className="p-1 text-ink-400 hover:text-red-500 shrink-0"><X className="w-4 h-4" /></button>}
          </div>
        ))}
        <datalist id="lsq-fields">{LSQ_FIELDS.map(f => <option key={f} value={f} />)}</datalist>
        {conds.length < 6 && <button onClick={() => setConds(cs => [...cs, { field: "", op: "eq", value: "" }])} className="text-xs font-semibold text-brand-700 flex items-center gap-1 hover:underline"><Plus className="w-3.5 h-3.5" /> Add condition</button>}
      </div>
      {!hasAnchor && valid.length > 0 && <p className="text-[11px] text-amber-600">Add at least one <b>equals</b> condition — it anchors the LeadSquared search.</p>}
      <div className="flex items-center gap-2">
        <select className={`${inp} flex-1`} value={seqId} onChange={e => setSeqId(e.target.value)}>
          <option value="">Enroll into sequence…</option>
          {seqs.filter(s => s.active).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <button onClick={() => run("preview")} disabled={!hasAnchor || busy !== ""} className="px-3 py-2 rounded-control border border-brand-700 text-brand-700 text-xs font-bold hover:bg-brand-50 disabled:opacity-50 shrink-0">
          {busy === "preview" ? <Loader2 className="w-4 h-4 animate-spin" /> : "Preview count"}
        </button>
        <button onClick={() => run("enroll")} disabled={!hasAnchor || !seqId || busy !== ""} className="px-3 py-2 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-50 shrink-0">
          {busy === "enroll" ? <Loader2 className="w-4 h-4 animate-spin" /> : "Enroll"}
        </button>
      </div>
      {preview && <p className="text-[11px] text-ink-600"><b className="text-brand-700">{preview.count}</b> lead(s) match{preview.truncated ? " (capped at 5000)" : ""} · scanned {preview.scanned}{preview.sample.length ? ` · e.g. ${preview.sample.join(", ")}` : ""}</p>}
      {msg && <p className={`text-[11px] font-semibold ${msg.ok ? "text-brand-700" : "text-red-600"}`}>{msg.text}</p>}
      <p className="text-[10px] text-ink-400">Cold leads (no recent chat) only receive a message if the sequence&apos;s first step is an approved <b>template</b> — the 24h window is closed until they reply. Opt-outs are skipped automatically.</p>
    </div>
  );
}

// Test + monitor a drip: enroll one number on demand, force the due steps to run
// (without waiting for the 5-minute cron), and watch every enrollment's progress
// + errors. This is what turns "is it even working?" into a yes/no you can see.
type EnrRow = { id: string; sequenceName: string; phone: string; platform: string; currentStep: number; status: string; nextRunAt: string | null; lastError: string | null; updatedAt: string | null };
function fmtWhen(s: string | null): string {
  if (!s) return "—";
  const d = new Date(s); if (isNaN(d.getTime())) return "—";
  const diff = d.getTime() - Date.now();
  const abs = Math.abs(diff), m = Math.round(abs / 60000), h = Math.round(abs / 3600000), days = Math.round(abs / 86400000);
  const rel = m < 1 ? "now" : m < 60 ? `${m}m` : h < 48 ? `${h}h` : `${days}d`;
  return diff >= 0 ? `in ${rel}` : `${rel} ago`;
}
const ENR_BADGE: Record<string, string> = { active: "bg-blue-50 text-blue-600", completed: "bg-emerald-50 text-emerald-600", stopped: "bg-slate-100 text-slate-500", failed: "bg-red-50 text-red-600" };
function SeqMonitorPanel({ seqs }: { seqs: SeqRow[] }) {
  const [enr, setEnr] = useState<EnrRow[]>([]);
  const [seqId, setSeqId] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState<"" | "test" | "run" | "refresh">("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [contacts, setContacts] = useState<{ phone: string; name: string; withinWindow: boolean }[]>([]);
  const loadEnr = useCallback(() => { fetch("/api/admin/sequences/enrollments").then(r => r.json()).then(d => setEnr(d.enrollments ?? [])).catch(() => {}); }, []);
  useEffect(() => { loadEnr(); }, [loadEnr]);

  // The picked sequence drives the platform — and the test sends on THAT platform
  // (a WhatsApp sequence can't reach Instagram). Load valid contacts for it.
  const selSeq = seqs.find(s => s.id === seqId) || null;
  const platform = selSeq?.platform ?? "whatsapp";
  useEffect(() => {
    if (!seqId) { setContacts([]); return; }
    fetch(`/api/admin/sequences/test-contacts?platform=${platform}`).then(r => r.json()).then(d => setContacts(d.contacts ?? [])).catch(() => setContacts([]));
  }, [seqId, platform]);

  async function testEnroll() {
    if (!seqId) { setMsg({ ok: false, text: "Pick a sequence to test." }); return; }
    if (!phone.trim()) { setMsg({ ok: false, text: platform === "instagram" ? "Pick an Instagram contact (you can't message a handle)." : "Enter a WhatsApp number to test with." }); return; }
    setBusy("test"); setMsg(null);
    try {
      const res = await fetch("/api/admin/sequences/test-enroll", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sequenceId: seqId, phone }) });
      const d = await res.json();
      setMsg(res.ok ? { ok: true, text: d.note || "Enrolled." } : { ok: false, text: d.error || "Failed" });
      loadEnr();
    } catch { setMsg({ ok: false, text: "Connection error" }); }
    finally { setBusy(""); }
  }
  async function runNow() {
    setBusy("run"); setMsg(null);
    try {
      const res = await fetch("/api/admin/sequences/run", { method: "POST" });
      const d = await res.json();
      setMsg(res.ok ? { ok: true, text: `Processed ${d.processed} due step(s) now.` } : { ok: false, text: d.error || "Failed" });
      loadEnr();
    } catch { setMsg({ ok: false, text: "Connection error" }); }
    finally { setBusy(""); }
  }

  return (
    <div className="bg-white rounded-card border border-line p-4 space-y-3">
      <div>
        <p className="text-sm font-bold text-ink-900 flex items-center gap-1.5"><FlaskConical className="w-4 h-4 text-brand-700" /> Test &amp; monitor</p>
        <p className="text-[11px] text-ink-400">Enroll your own number to test a drip, force due steps to send now (instead of waiting up to 5 min for the scheduler), and watch every enrollment below.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select className={`${inp} flex-1 min-w-[10rem]`} value={seqId} onChange={e => { setSeqId(e.target.value); setPhone(""); setMsg(null); }}>
          <option value="">Test sequence…</option>
          {seqs.map(s => <option key={s.id} value={s.id}>{s.name}{!s.active ? " (off)" : ""}</option>)}
        </select>
        {selSeq && <span className={`px-2 py-1.5 rounded-control text-[11px] font-bold shrink-0 ${platform === "instagram" ? "bg-pink-50 text-pink-600" : "bg-emerald-50 text-emerald-700"}`}>sends on {platform === "instagram" ? "Instagram" : "WhatsApp"}</span>}
        {seqId && (
          <select className={`${inp} w-48`} value="" onChange={e => { if (e.target.value) setPhone(e.target.value); }}>
            <option value="">{contacts.length ? "Pick a contact who messaged you…" : "No contacts on this platform yet"}</option>
            {contacts.map(c => <option key={c.phone} value={c.phone}>{c.name}{c.withinWindow ? " ✅" : ""}</option>)}
          </select>
        )}
        <input className={`${inp} w-44`} placeholder={platform === "instagram" ? "IG id — pick a contact ↑" : "WhatsApp number"} value={phone} onChange={e => setPhone(e.target.value)} />
        <button onClick={testEnroll} disabled={busy !== "" || !seqId} className="px-3 py-2 rounded-control border border-brand-700 text-brand-700 text-xs font-bold hover:bg-brand-50 disabled:opacity-50 shrink-0 flex items-center gap-1.5">{busy === "test" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-3.5 h-3.5" />} Enroll &amp; send</button>
        <button onClick={runNow} disabled={busy !== ""} className="px-3 py-2 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-50 shrink-0 flex items-center gap-1.5">{busy === "run" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-3.5 h-3.5" />} Run due steps now</button>
        <button onClick={loadEnr} className="p-2 rounded-control border border-line text-ink-500 hover:bg-canvas shrink-0" title="Refresh"><RefreshCw className="w-3.5 h-3.5" /></button>
      </div>
      {msg && <p className={`text-[11px] font-semibold ${msg.ok ? "text-brand-700" : "text-red-600"}`}>{msg.text}</p>}
      <p className="text-[10px] text-ink-400">The test sends on the <b>sequence&apos;s platform</b> — to test Instagram, pick an <b>Instagram</b> sequence. Instagram can only message someone who <b>DMed your IG first</b> (so pick them from the list — you can&apos;t message a @handle). <b>✅</b> = messaged in the last 24h, so a plain <b>text</b> step will deliver; otherwise use an approved <b>template</b> step.</p>

      {/* Enrollment monitor */}
      <div className="border border-line rounded-control overflow-hidden">
        <div className="grid grid-cols-12 gap-2 px-3 py-1.5 bg-canvas text-[10px] font-bold text-ink-400 uppercase">
          <div className="col-span-3">Sequence</div><div className="col-span-3">Contact</div><div className="col-span-2">Step</div><div className="col-span-2">Status</div><div className="col-span-2">Next / error</div>
        </div>
        {enr.length === 0 && <p className="px-3 py-3 text-xs text-ink-400">No enrollments yet. Enroll a number above, or wire a trigger (keyword / growth tool) and have someone message you.</p>}
        {enr.map(e => (
          <div key={e.id} className="grid grid-cols-12 gap-2 px-3 py-2 border-t border-line text-[12px] items-center">
            <div className="col-span-3 truncate font-medium text-ink-800">{e.sequenceName}</div>
            <div className="col-span-3 truncate font-mono text-ink-600">{e.phone}<span className="text-ink-300"> · {e.platform === "instagram" ? "IG" : "WA"}</span></div>
            <div className="col-span-2 text-ink-600">#{(e.currentStep ?? 0) + 1}</div>
            <div className="col-span-2"><span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${ENR_BADGE[e.status] ?? "bg-slate-100 text-slate-500"}`}>{e.status}</span></div>
            <div className="col-span-2 truncate text-[11px]">{e.lastError ? <span className="text-red-600" title={e.lastError}>⚠ {e.lastError}</span> : <span className="text-ink-400">{e.status === "active" ? fmtWhen(e.nextRunAt) : fmtWhen(e.updatedAt)}</span>}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function SequencesTab() {
  const ask = useConfirm();
  const [seqs, setSeqs] = useState<SeqRow[]>([]);
  const [form, setForm] = useState<SeqDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(() => { fetch("/api/admin/sequences").then(r => r.json()).then(d => setSeqs(d.sequences ?? [])).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);

  function editRow(s: SeqRow) {
    setForm({ id: s.id, name: s.name, platform: s.platform, triggerKind: s.triggerKind, triggerValue: s.triggerValue ?? "", channelId: s.channelId, active: s.active, team: s.team ?? null, aidaStage: s.aidaStage ?? null, steps: s.steps.length ? s.steps.map(st => ({ delayMinutes: st.delayMinutes, audience: st.audience ?? null, action: st.action })) : EMPTY_SEQ.steps });
    setMsg(null);
  }

  async function save() {
    if (!form) return;
    if (!form.name.trim()) { setMsg("Give the sequence a name."); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/sequences", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...form, triggerValue: form.triggerValue || null }) });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || "Save failed"); else { setForm(null); load(); }
    } finally { setBusy(false); }
  }
  async function remove(id: string) {
    if (!(await ask({
      title: "Delete this sequence?", tone: "danger", confirmLabel: "Delete sequence",
      message: "Anyone part-way through it stops receiving the rest of its messages.",
    }))) return;
    await fetch("/api/admin/sequences", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
    closeIfDeleted(setForm, id);
    load();
  }
  const setStep = (i: number, patch: Partial<StepDraft>) => setForm(f => f ? { ...f, steps: f.steps.map((s, j) => j === i ? { ...s, ...patch } : s) } : f);
  const setStepAction = (i: number, patch: Partial<StepDraft["action"]>) => setForm(f => f ? { ...f, steps: f.steps.map((s, j) => j === i ? { ...s, action: { ...s.action, ...patch } } : s) } : f);

  const editorRef = useRevealOnOpen(!!form);
  return (
    <div className="max-w-5xl space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-extrabold text-brand-dark flex items-center gap-2"><Workflow className="w-5 h-5" /> Sequences</h2>
          <p className="text-sm text-slate-500">Timed multi-step follow-ups. Triggered by keywords, opt-ins, story replies, abandoned carts, and more — they run automatically and respect the 24-hour window.</p>
        </div>
        <button onClick={() => { setForm({ ...EMPTY_SEQ }); setMsg(null); }} className="shrink-0 px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold flex items-center gap-1.5"><Plus className="w-3.5 h-3.5" /> New sequence</button>
      </div>

      {/* How a sequence actually fires — the part that's easy to miss. */}
      <div className="bg-brand-50/60 border border-brand-700/15 rounded-card p-4 text-[12px] text-ink-700 space-y-1.5">
        <p className="font-bold text-ink-900 flex items-center gap-1.5"><Sparkles className="w-3.5 h-3.5 text-brand-700" /> How a sequence runs</p>
        <p><b>1. A trigger enrols someone.</b> A sequence does nothing on its own — it needs an entry point: a <b>keyword</b> they send, a <b>growth tool</b> opt-in, an Instagram <b>story reply</b>, a cart/order event, or the <b>Test</b> box below. Set the trigger on the sequence, then make sure that path exists.</p>
        <p><b>2. The schedule sends the steps.</b> A background job runs <b>every ~5 minutes</b> and delivers each step once its wait is up. <b>Step 1&apos;s wait</b> counts from enrolment (0 = send immediately); every later step&apos;s wait counts from the previous step.</p>
        <p><b>3. The 24-hour rule applies.</b> Plain <b>text/media</b> steps only deliver if the contact messaged you in the last 24h. To reach people outside that window, make the step an approved <b>template</b>.</p>
        <p className="text-ink-400">Not sure it&apos;s working? Use <b>Test &amp; monitor</b> below — enroll your own number and click <b>Run due steps now</b>.</p>
      </div>

      {seqs.map(s => (
        <div key={s.id} className="bg-white rounded-card border border-line p-4 flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-brand-50 text-brand-700 flex items-center justify-center shrink-0"><Workflow className="w-4 h-4" /></div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink-900 truncate">{s.name} {!s.active && <span className="text-[10px] font-bold text-red-500">· OFF</span>}</p>
            <p className="text-[11px] text-ink-400">{s.team ? <span className="font-semibold text-ink-600">{s.team === "sales" ? "Sales" : "Marketing"}{s.aidaStage ? ` · ${AIDA_LABELS[s.aidaStage].label}` : ""} · </span> : <span className="text-amber-600 font-semibold">Unassigned · </span>}{s.platform} · starts when: {triggerLabel(s.triggerKind)}{s.triggerValue ? ` “${s.triggerValue}”` : ""} · {s.steps.length} step{s.steps.length === 1 ? "" : "s"}</p>
          </div>
          <button onClick={() => editRow(s)} className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0">Edit</button>
          <button onClick={() => remove(s.id)} className="p-1.5 text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-lg shrink-0"><Trash2 className="w-4 h-4" /></button>
        </div>
      ))}
      {!seqs.length && !form && <p className="text-xs text-ink-400">No sequences yet.</p>}

      {form && (
        <div ref={editorRef} className="bg-white rounded-card border-2 border-brand-700/30 p-4 flex flex-col xl:flex-row gap-5">
          <div className="flex-1 min-w-0 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <SeqField label="Name it" hint="Only you see this.">
              <input className={`${inp} w-full`} placeholder="Brochure follow-up" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
            </SeqField>
            <SeqField label="Where it sends" hint="Changing this changes which triggers are available.">
              <select className={`${inp} w-full`} value={form.platform}
                onChange={e => {
                  // A trigger that does not exist on the new platform would stay
                  // selected and invisible, so move to one that does.
                  const platform = e.target.value as SeqDraft["platform"];
                  const keep = triggerSpec(form.triggerKind)?.platforms.includes(platform);
                  setForm({ ...form, platform, channelId: null, triggerKind: keep ? form.triggerKind : "manual", triggerValue: keep ? form.triggerValue : "" });
                }}>
                <option value="whatsapp">WhatsApp</option><option value="instagram">Instagram</option>
              </select>
            </SeqField>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <SeqField label="Which team runs this" hint="Marketing speaks to leads nobody owns yet. Sales speaks to leads a counsellor already has. A journey never reaches the other team's leads.">
              <select className={`${inp} w-full`} value={form.team ?? ""}
                onChange={e => setForm({ ...form, team: (e.target.value || null) as Lane | null })}>
                <option value="">Unassigned — reaches anyone (old behaviour)</option>
                {LANES.map(l => <option key={l} value={l}>{l === "marketing" ? "Marketing — leads nobody owns yet" : "Sales — leads a counsellor owns"}</option>)}
              </select>
            </SeqField>
            <SeqField label="What job it does" hint={form.aidaStage ? AIDA_LABELS[form.aidaStage].job : "Used to show which part of the funnel has no journey yet. It does not change how anything sends."}>
              <select className={`${inp} w-full`} value={form.aidaStage ?? ""}
                onChange={e => setForm({ ...form, aidaStage: (e.target.value || null) as AidaStage | null })}>
                <option value="">Not set</option>
                {AIDA_STAGES.map(st => <option key={st} value={st}>{AIDA_LABELS[st].label}</option>)}
              </select>
            </SeqField>
          </div>

          <SeqField label="What starts it" hint="A sequence sends nothing until something enrols a contact.">
            <div className="space-y-1.5">
              {SEQ_TRIGGERS.filter(t => t.platforms.includes(form.platform)).map(t => {
                const on = form.triggerKind === t.value;
                return (
                  <label key={t.value}
                    className={`flex gap-2.5 items-start rounded-control border p-2.5 cursor-pointer transition-colors ${on ? "border-brand-700 bg-brand-50/60" : "border-line hover:bg-canvas"}`}>
                    <input type="radio" name="seq-trigger" className="accent-brand-700 mt-0.5" checked={on}
                      onChange={() => setForm({ ...form, triggerKind: t.value, triggerValue: "" })} />
                    <span className="min-w-0">
                      <span className="block text-[13px] font-semibold text-ink-900">{t.label}</span>
                      <span className="block text-[11px] text-ink-600">{t.when}</span>
                      {t.note && <span className="block text-[11px] text-ink-400 mt-0.5">{t.note}</span>}
                    </span>
                  </label>
                );
              })}
              {/* Only ever rendered for a sequence already saved on one of the
                  dead four, so the setting is visible instead of silently kept. */}
              {SEQ_TRIGGERS_DEAD[form.triggerKind] && (
                <label className="flex gap-2.5 items-start rounded-control border border-amber-300 bg-amber-50 p-2.5">
                  <input type="radio" name="seq-trigger" className="accent-amber-500 mt-0.5" checked readOnly />
                  <span className="min-w-0">
                    <span className="block text-[13px] font-semibold text-ink-900">{SEQ_TRIGGERS_DEAD[form.triggerKind]}</span>
                    <span className="block text-[11px] text-ink-700">This one was never connected to anything — nobody is being enrolled by it. Pick one above instead.</span>
                  </span>
                </label>
              )}
            </div>
          </SeqField>

          {triggerSpec(form.triggerKind)?.field && (() => {
            const f = triggerSpec(form.triggerKind)!.field!;
            return (
              <SeqField label={f.label} hint={f.help}>
                <input className={`${inp} w-full max-w-xs`} inputMode={f.numeric ? "numeric" : undefined}
                  placeholder={f.placeholder} value={form.triggerValue}
                  onChange={e => setForm({ ...form, triggerValue: e.target.value })} />
              </SeqField>
            );
          })()}

          <div className="grid grid-cols-2 gap-3">
            <SeqField label={form.platform === "instagram" ? "Which account it sends from" : "Which number it sends from"}
              hint="Templates only work on the account they were approved for.">
              <ChannelSelect kind={form.platform} value={form.channelId} onChange={v => setForm({ ...form, channelId: v })} allLabel={form.platform === "instagram" ? "Account: default" : "Number: default"} className={`${inp} w-full`} />
            </SeqField>
            <SeqField label="Live?" hint="Switching this off also stops everyone part-way through.">
              <label className="flex items-center gap-2 text-sm text-ink-700 cursor-pointer py-2">
                <input type="checkbox" className="accent-brand-700" checked={form.active} onChange={e => setForm({ ...form, active: e.target.checked })} />
                {form.active ? "On — it can enrol people" : "Off — nothing will be sent"}
              </label>
            </SeqField>
          </div>

          <p className="text-xs font-bold text-slate-400 uppercase pt-1">Steps</p>
          {form.steps.map((st, i) => {
            // Minutes from enrolment, so a step that will land outside the
            // 24-hour window can be flagged where the mistake is being made
            // rather than discovered as a campaign that went quiet after day
            // one. Text and media steps are SKIPPED outside the window, not
            // failed, so nothing else would ever draw attention to it.
            const elapsed = form.steps.slice(0, i + 1).reduce((n, x) => n + Math.max(0, x.delayMinutes), 0);
            const willBeSkipped = elapsed >= 1440 && st.action.type !== "template";
            return (
            <div key={i} className="border border-line rounded-control p-2.5 space-y-2">
              <div className="flex items-center gap-2 text-xs text-ink-500 flex-wrap">
                <span className="font-bold">#{i + 1}</span>
                <span>{i === 0 ? "after enrolling, wait" : "then wait"}</span>
                <DelayPicker minutes={st.delayMinutes} onChange={m => setStep(i, { delayMinutes: m })} />
                <span>and send</span>
                <select className={`${inp} !py-1`} value={st.action.type} onChange={e => setStepAction(i, { type: e.target.value as StepDraft["action"]["type"] })}>
                  <option value="text">Text</option><option value="template">Template</option><option value="media">Media</option>
                </select>
                <div className="flex-1" />
                {form.steps.length > 1 && <button onClick={() => setForm({ ...form, steps: form.steps.filter((_, j) => j !== i) })} className="p-1 text-ink-400 hover:text-red-600"><X className="w-3.5 h-3.5" /></button>}
              </div>
              {st.action.type === "text" && <textarea className={`${inp} w-full`} rows={2} placeholder="Message text (sends inside the 24h window)" value={st.action.text ?? ""} onChange={e => setStepAction(i, { text: e.target.value })} />}
              {st.action.type === "template" && <SeqTemplatePicker channelId={form.channelId} action={st.action} onChange={patch => setStepAction(i, patch)} />}
              {/* Set by the RNR seeder; there is no editor for it yet. Shown
                  so nobody wonders why a step reached fewer people than the
                  enrolment count, and carried through the save untouched. */}
              {st.audience && (
                <p className="text-[11px] text-ink-600 bg-canvas border border-line rounded-control px-2.5 py-1.5">
                  <b>Only some leads get this step.</b> {describeSeqAudience(st.audience)}
                </p>
              )}
              {st.action.type === "media" && <SeqMediaPicker action={st.action} onChange={patch => setStepAction(i, patch)} />}
              {willBeSkipped && (
                <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-control px-2.5 py-1.5 leading-snug">
                  <b>This step will be skipped.</b> It lands more than 24 hours after the contact
                  wrote to you, and WhatsApp only allows an approved template that far out. Change
                  it to a <b>Template</b>, or move it earlier.
                </p>
              )}
            </div>
          );})}
          <button onClick={() => setForm({ ...form, steps: [...form.steps, { delayMinutes: 60, action: { type: "text", text: "" } }] })} className="text-xs font-bold text-brand-700 hover:text-brand-600 flex items-center gap-1"><Plus className="w-3.5 h-3.5" /> Add step</button>

          <div className="flex items-center gap-2 pt-1">
            <button onClick={save} disabled={busy} className="px-4 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">{busy ? "Saving…" : "Save sequence"}</button>
            <button onClick={() => setForm(null)} className="px-2 py-1.5 text-xs font-semibold text-ink-400 hover:text-ink-900">Cancel</button>
            {msg && <span className="text-xs text-red-500">{msg}</span>}
          </div>
          </div>
          <SequencePreview platform={form.platform} steps={form.steps} channelId={form.channelId} />
        </div>
      )}

      <FunnelCoverage seqs={seqs} />
      <SeqMonitorPanel seqs={seqs} />
      <LeadWelcomePanel />
      <SeedRnrPanel seqs={seqs} onBuilt={load} />
      <StagePollPanel seqs={seqs} />
      <StageDripsPanel seqs={seqs} />
      <ScoreDripsPanel seqs={seqs} />
      <LsqDripPanel seqs={seqs} />

    </div>
  );
}

// ── Catalog (commerce) ────────────────────────────────────────────────────────
type ProductRow = { id: string; name: string; description: string | null; priceCents: number; currency: string; imageUrl: string | null; retailerId: string | null; metaProductId: string | null; catalogId: string | null; available: boolean; buttonText: string | null; buttonUrl: string | null };
const EMPTY_PRODUCT = { id: undefined as string | undefined, name: "", description: "", price: "", currency: "INR", imageUrl: "", retailerId: "", metaProductId: "", catalogId: "", available: true, buttonText: "", buttonUrl: "" };

// Image that falls back to a placeholder icon when the URL is missing or fails
// to load (e.g. a non-image link was pasted), instead of a broken-image glyph.
function ImgFallback({ url, imgClass, boxClass, icon }: { url: string; imgClass: string; boxClass: string; icon: React.ReactNode }) {
  const [err, setErr] = useState(false);
  useEffect(() => setErr(false), [url]);
  // eslint-disable-next-line @next/next/no-img-element
  if (url && !err) return <img src={url} alt="" className={imgClass} onError={() => setErr(true)} />;
  return <div className={boxClass}>{icon}</div>;
}

function CatalogTab() {
  const ask = useConfirm();
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [form, setForm] = useState<typeof EMPTY_PRODUCT | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutId, setCheckoutId] = useState<string | null>(null);
  const load = useCallback(() => { fetch("/api/admin/products").then(r => r.json()).then(d => setProducts(d.products ?? [])).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);

  async function makeCheckout() {
    setCheckoutBusy(true); setMsg(null); setCheckoutId(null);
    try {
      const res = await fetch("/api/admin/checkout-flow", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Checkout" }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setMsg(d.error || `Could not create checkout flow (HTTP ${res.status})`);
      else if (d.published) setCheckoutId(d.id);
      else setMsg(`Created the flow but Meta couldn't publish it: ${(d.validationErrors?.length ? d.validationErrors.join("; ") : d.publishError) || "the Flow JSON didn't pass validation"}`);
    } catch {
      setMsg("Could not reach the server to create the checkout flow.");
    } finally { setCheckoutBusy(false); }
  }

  async function save() {
    if (!form) return;
    if (!form.name.trim()) { setMsg("Product name is required."); return; }
    // Left to the old `|| 0`, "abc" became a free product with no warning.
    if (!/^\d+(\.\d{1,2})?$/.test(form.price.trim())) { setMsg("Enter a price as a number, for example 4999 or 4999.00."); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/products", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: form.id, name: form.name, description: form.description, priceCents: Math.round(Number(form.price) * 100), currency: form.currency, imageUrl: form.imageUrl || null, retailerId: form.retailerId || null, metaProductId: form.metaProductId || null, catalogId: form.catalogId || null, available: form.available, buttonText: form.buttonText || null, buttonUrl: form.buttonUrl || null }) });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || "Save failed"); else { setForm(null); load(); }
    } finally { setBusy(false); }
  }
  async function remove(id: string) {
    if (!(await ask({ title: "Delete this product?", tone: "danger", confirmLabel: "Delete product" }))) return;
    await fetch("/api/admin/products", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
    closeIfDeleted(setForm, id);
    load();
  }

  const editorRef = useRevealOnOpen(!!form);
  return (
    <div className="max-w-5xl space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-extrabold text-brand-dark flex items-center gap-2"><ShoppingBag className="w-5 h-5" /> Catalog</h2>
          <p className="text-sm text-slate-500">Products you can send in chat and sell via in-chat checkout. Abandoned carts auto-enroll into your cart-recovery sequence.</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button onClick={makeCheckout} disabled={checkoutBusy} className="px-3 py-1.5 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas flex items-center gap-1.5 disabled:opacity-60"><Workflow className="w-3.5 h-3.5" /> {checkoutBusy ? "Creating…" : "Create checkout flow"}</button>
          <button onClick={() => { setForm({ ...EMPTY_PRODUCT }); setMsg(null); }} className="px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold flex items-center gap-1.5"><Plus className="w-3.5 h-3.5" /> Add product</button>
        </div>
      </div>
      {checkoutId && <p className="text-[11px] text-emerald-700 bg-emerald-50 rounded-control px-3 py-2">Published a multi-screen checkout flow — id <code className="font-mono">{checkoutId}</code>. Use it in a flow&apos;s “WhatsApp form” node; on submit, the order is created from the contact&apos;s open cart.</p>}
      {!form && msg && <p className="text-[11px] text-red-600 bg-red-50 border border-red-200 rounded-control px-3 py-2">⚠ {msg}{/credential|token|WABA|not configured/i.test(msg) ? " — checkout flows need a connected WhatsApp number with WhatsApp Flows access." : ""}</p>}

      {products.map(p => (
        <div key={p.id} className="bg-white rounded-card border border-line p-3 flex items-center gap-3">
          <ImgFallback url={p.imageUrl ?? ""} imgClass="w-12 h-12 rounded-lg object-cover shrink-0" boxClass="w-12 h-12 rounded-lg bg-canvas flex items-center justify-center shrink-0" icon={<ShoppingBag className="w-5 h-5 text-ink-300" />} />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink-900 truncate">{p.name} {!p.available && <span className="text-[10px] font-bold text-red-500">· hidden</span>}</p>
            <p className="text-[11px] text-ink-400">{p.currency} {(p.priceCents / 100).toFixed(2)}{p.retailerId ? ` · SKU ${p.retailerId}` : ""}</p>
          </div>
          <button onClick={() => setForm({ id: p.id, name: p.name, description: p.description ?? "", price: String(p.priceCents / 100), currency: p.currency, imageUrl: p.imageUrl ?? "", retailerId: p.retailerId ?? "", metaProductId: p.metaProductId ?? "", catalogId: p.catalogId ?? "", available: p.available, buttonText: p.buttonText ?? "", buttonUrl: p.buttonUrl ?? "" })} className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0">Edit</button>
          <button onClick={() => remove(p.id)} className="p-1.5 text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-lg shrink-0"><Trash2 className="w-4 h-4" /></button>
        </div>
      ))}
      {!products.length && !form && <p className="text-xs text-ink-400">No products yet.</p>}

      {form && (
        <div ref={editorRef} className="bg-white rounded-card border-2 border-brand-700/30 p-4 flex flex-col xl:flex-row gap-5">
          <div className="flex-1 space-y-2 min-w-0">
          <div className="grid grid-cols-2 gap-2">
            <input className={inp} placeholder="Product name" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
            <div className="flex gap-2"><input className={inp} placeholder="Price" value={form.price} onChange={e => setForm({ ...form, price: e.target.value })} /><input className={`${inp} w-20`} placeholder="INR" value={form.currency} onChange={e => setForm({ ...form, currency: e.target.value.toUpperCase() })} /></div>
            <div className="col-span-2 flex items-center gap-3">
              <ImgFallback url={form.imageUrl} imgClass="w-14 h-14 rounded-lg object-cover border border-line shrink-0" boxClass="w-14 h-14 rounded-lg bg-canvas flex items-center justify-center shrink-0" icon={<ImageIcon className="w-5 h-5 text-ink-300" />} />
              <div className="flex-1 space-y-1 min-w-0">
                <div className="flex items-center gap-2">
                  <ImageUpload onUploaded={url => setForm({ ...form, imageUrl: url })} />
                  {form.imageUrl && <button onClick={() => setForm({ ...form, imageUrl: "" })} className="text-[11px] font-semibold text-ink-400 hover:text-red-600">Remove</button>}
                </div>
                <input className={`${inp} w-full`} placeholder="…or paste an image link" value={form.imageUrl} onChange={e => setForm({ ...form, imageUrl: e.target.value })} />
              </div>
            </div>
            <textarea className={`${inp} col-span-2`} rows={2} placeholder="Description" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
            <input className={inp} placeholder={form.id ? "Your SKU / retailer id" : "SKU / retailer id — auto-generated if blank"} value={form.retailerId} onChange={e => setForm({ ...form, retailerId: e.target.value })} />
            <input className={inp} placeholder="Meta catalog product id (optional)" value={form.metaProductId} onChange={e => setForm({ ...form, metaProductId: e.target.value })} />
            <input className={inp} maxLength={20} placeholder='Button label (e.g. "Buy now") — max 20' value={form.buttonText} onChange={e => setForm({ ...form, buttonText: e.target.value })} />
            <input className={inp} placeholder="Button link (https://… — required to use a custom button)" value={form.buttonUrl} onChange={e => setForm({ ...form, buttonUrl: e.target.value })} />
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-ink-600 cursor-pointer"><input type="checkbox" className="accent-brand-700" checked={form.available} onChange={e => setForm({ ...form, available: e.target.checked })} /> available</label>
            <div className="flex-1" />
            <button onClick={save} disabled={busy} className="px-4 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">{busy ? "Saving…" : "Save product"}</button>
            <button onClick={() => setForm(null)} className="px-2 py-1.5 text-xs font-semibold text-ink-400 hover:text-ink-900">Cancel</button>
          </div>
          {msg && <p className="text-xs text-red-500">{msg}</p>}
          </div>
          <div className="xl:w-64 shrink-0">
            <p className="text-[10px] font-medium text-ink-400 uppercase tracking-[0.06em] mb-1.5">Preview in chat</p>
            <div className="bg-[#e5ddd5] rounded-control p-3">
              <div className="bg-white rounded-lg shadow-sm overflow-hidden">
                <ImgFallback url={form.imageUrl} imgClass="w-full h-32 object-cover" boxClass="h-32 bg-slate-100 flex items-center justify-center text-slate-300" icon={<ImageIcon className="w-7 h-7" />} />
                <div className="p-2.5 space-y-0.5">
                  <p className="text-[13px] font-semibold text-slate-800 break-words">{form.name || "Product name"}</p>
                  <p className="text-[13px] font-bold text-slate-900">{form.currency || "INR"} {(Number(form.price) || 0).toFixed(2)}</p>
                  {form.description.trim() && <p className="text-[11px] text-slate-500 break-words line-clamp-2">{form.description}</p>}
                </div>
                <div className="border-t border-slate-100 py-1.5 text-center text-[12px] font-semibold text-sky-600">{form.buttonText.trim() || "View"}</div>
              </div>
            </div>
            <p className="mt-1.5 text-[10px] text-ink-400 leading-snug">
              {form.buttonUrl.trim()
                ? <>Custom card: image + this button → <span className="font-mono break-all">{form.buttonUrl}</span>. Use the “Custom card” style on a flow’s Product node.</>
                : <>Native catalog card shows WhatsApp’s own “View” button. Add a button link above to send a custom card with your label instead.</>}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Sales Pipeline (Kanban; stage-on-contact) ─────────────────────────────────
type PStage = { id: string; name: string; position: number; color: string | null; lsqStage: string | null; onEnterTag: string | null; onEnterSequenceId: string | null; isWon: boolean; isLost: boolean };
type PCard = { contactId: string; name: string; phone: string; tags: string[]; stageId: string; lastMessage: string | null; lastInboundAt: string | null };

function StageManager({ stages, seqs, onChange }: { stages: PStage[]; seqs: { id: string; name: string }[]; onChange: () => void }) {
  const [adding, setAdding] = useState(false);
  async function addStage() {
    setAdding(true);
    await fetch("/api/admin/pipeline/stages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "New stage", color: "#64748b" }) }).catch(() => {});
    setAdding(false); onChange();
  }
  async function reorder(ids: string[]) {
    await fetch("/api/admin/pipeline/stages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order: ids }) }).catch(() => {});
    onChange();
  }
  return (
    <div className="bg-white rounded-card border border-line p-4 space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-sm font-bold text-ink-900">Manage stages</p>
        <button onClick={addStage} disabled={adding} className="px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-60"><Plus className="w-3.5 h-3.5" /> Add stage</button>
      </div>
      <p className="text-[11px] text-ink-400">Columns are your stages. A stage can map to a LeadSquared <b>ProspectStage</b> (synced on move), and fire automation on entry — auto-tag the contact and/or enrol them in a sequence.</p>
      <div className="space-y-2">
        {stages.map((s, i) => (
          <StageRowWithReorder key={s.id} stage={s} seqs={seqs} first={i === 0} last={i === stages.length - 1}
            onReorder={dir => { const ids = stages.map(x => x.id); const j = i + dir; if (j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]]; reorder(ids); }}
            onSaved={onChange} />
        ))}
      </div>
    </div>
  );
}

// One editable stage row in the "Manage stages" panel. Reorder is driven by the
// parent (onReorder) so the closure over the full stage list stays clean.
function StageRowWithReorder({ stage, seqs, first, last, onReorder, onSaved }: { stage: PStage; seqs: { id: string; name: string }[]; first: boolean; last: boolean; onReorder: (dir: -1 | 1) => void; onSaved: () => void }) {
  const ask = useConfirm();
  const [s, setS] = useState<PStage>(stage);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setS(stage); }, [stage]);
  const dirty = JSON.stringify(s) !== JSON.stringify(stage);
  async function save() {
    setBusy(true);
    await fetch("/api/admin/pipeline/stages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(s) }).catch(() => {});
    setBusy(false); onSaved();
  }
  async function del() {
    if (!(await ask({
      title: "Delete this pipeline stage?", tone: "danger", confirmLabel: "Delete stage",
      message: "Its leads stay as contacts but drop off the board, and which stage they were in is not kept.",
      facts: [{ label: "Stage", value: stage.name }],
    }))) return;
    await fetch("/api/admin/pipeline/stages", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: stage.id }) }).catch(() => {});
    onSaved();
  }
  return (
    <div className="flex flex-wrap items-center gap-2 border border-line rounded-control p-2">
      <input type="color" className="w-7 h-7 rounded cursor-pointer bg-transparent border-0 p-0 shrink-0" value={/^#[0-9a-fA-F]{6}$/.test(s.color || "") ? s.color! : "#64748b"} onChange={e => setS({ ...s, color: e.target.value })} />
      <input className={`${inp} w-32`} value={s.name} maxLength={40} onChange={e => setS({ ...s, name: e.target.value })} placeholder="Stage name" />
      <input className={`${inp} w-36`} value={s.lsqStage ?? ""} onChange={e => setS({ ...s, lsqStage: e.target.value })} placeholder="LeadSquared stage" title="Maps to a LeadSquared ProspectStage (optional)" />
      <input className={`${inp} w-28`} value={s.onEnterTag ?? ""} onChange={e => setS({ ...s, onEnterTag: e.target.value })} placeholder="Tag on enter" />
      <select className={`${inp} w-40`} value={s.onEnterSequenceId ?? ""} onChange={e => setS({ ...s, onEnterSequenceId: e.target.value || null })} title="Enrol into this sequence on entry">
        <option value="">No sequence on enter</option>
        {seqs.map(q => <option key={q.id} value={q.id}>Enrol: {q.name}</option>)}
      </select>
      <label className="flex items-center gap-1 text-[11px] text-ink-500"><input type="checkbox" className="accent-brand-700" checked={s.isWon} onChange={e => setS({ ...s, isWon: e.target.checked, isLost: e.target.checked ? false : s.isLost })} /> won</label>
      <label className="flex items-center gap-1 text-[11px] text-ink-500"><input type="checkbox" className="accent-brand-700" checked={s.isLost} onChange={e => setS({ ...s, isLost: e.target.checked, isWon: e.target.checked ? false : s.isWon })} /> lost</label>
      <div className="flex-1" />
      <button onClick={() => onReorder(-1)} disabled={first} className="p-1 text-ink-400 hover:text-ink-900 disabled:opacity-30" title="Move left"><ChevronLeft className="w-4 h-4" /></button>
      <button onClick={() => onReorder(1)} disabled={last} className="p-1 text-ink-400 hover:text-ink-900 disabled:opacity-30" title="Move right"><ChevronRight className="w-4 h-4" /></button>
      {dirty && <button onClick={save} disabled={busy} className="px-2 py-1 rounded-control bg-brand-700 text-white text-[11px] font-bold disabled:opacity-60">{busy ? "…" : "Save"}</button>}
      <button onClick={del} className="p-1 text-ink-400 hover:text-red-600" title="Delete stage"><Trash2 className="w-4 h-4" /></button>
    </div>
  );
}

// Search existing contacts and drop one into a stage.
function AddLeadBox({ onPick, onClose }: { onPick: (contactId: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<{ id: string; name: string; phone: string }[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) { setRes([]); return; }
    const t = setTimeout(() => {
      fetch(`/api/admin/contacts?search=${encodeURIComponent(q.trim())}&limit=8`).then(r => r.json()).then(d => setRes((d.contacts ?? []).map((c: { id: string; name: string; phone: string }) => ({ id: c.id, name: c.name, phone: c.phone })))).catch(() => {});
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="border-2 border-brand-700/30 rounded-control p-2 space-y-1.5 bg-white">
      <div className="flex items-center gap-1.5">
        <input autoFocus className={`${inp} flex-1`} placeholder="Search name / number…" value={q} onChange={e => setQ(e.target.value)} />
        <button onClick={onClose} className="p-1 text-ink-400 hover:text-ink-900"><X className="w-4 h-4" /></button>
      </div>
      {res.map(c => (
        <button key={c.id} onClick={() => onPick(c.id)} className="w-full text-left px-2 py-1.5 rounded-control hover:bg-canvas">
          <p className="text-xs font-semibold text-ink-900 truncate">{c.name || c.phone}</p>
          <p className="text-[10px] text-ink-400 font-mono truncate">{c.phone}</p>
        </button>
      ))}
      {q.trim().length >= 2 && !res.length && <p className="text-[11px] text-ink-400 px-2 py-1">No matching contacts.</p>}
    </div>
  );
}

function PipelineTab({ goTo }: { goTo: GoTo }) {
  const [stages, setStages] = useState<PStage[]>([]);
  const [cards, setCards] = useState<PCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overStage, setOverStage] = useState<string | null>(null);
  const [manage, setManage] = useState(false);
  const [addTo, setAddTo] = useState<string | null>(null);
  const [seqs, setSeqs] = useState<{ id: string; name: string }[]>([]);

  const load = useCallback(() => {
    setLoading(true);
    fetch("/api/admin/pipeline/board").then(r => r.json()).then(d => { setStages(d.stages ?? []); setCards(d.cards ?? []); }).catch(() => {}).finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { fetch("/api/admin/sequences").then(r => r.json()).then(d => setSeqs((d.sequences ?? []).map((s: { id: string; name: string }) => ({ id: s.id, name: s.name })))).catch(() => {}); }, []);

  async function move(contactId: string, stageId: string) {
    const prev = cards;
    setCards(cs => cs.map(c => c.contactId === contactId ? { ...c, stageId } : c));   // optimistic
    const res = await fetch("/api/admin/pipeline/move", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contactId, stageId }) }).catch(() => null);
    if (!res || !res.ok) { setCards(prev); return; }
    // A freshly-added lead may not be on the board yet → refresh to pull it in.
    if (!prev.some(c => c.contactId === contactId)) load();
  }
  function onDropTo(stageId: string) {
    setOverStage(null);
    const id = dragId; setDragId(null);
    if (!id) return;
    const card = cards.find(c => c.contactId === id);
    if (card && card.stageId !== stageId) move(id, stageId);
  }

  const total = cards.length;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-extrabold text-brand-dark flex items-center gap-2"><KanbanSquare className="w-5 h-5" /> Sales Pipeline</h2>
          <p className="text-sm text-slate-500">Drag a lead between stages. Each card is a contact with their latest WhatsApp message — moving it can auto-tag, start a sequence, and sync the stage to LeadSquared. {total} lead{total === 1 ? "" : "s"} on the board.</p>
        </div>
        <button onClick={() => setManage(m => !m)} className="shrink-0 px-3 py-1.5 rounded-control bg-white border border-line hover:bg-canvas text-ink-700 text-xs font-bold flex items-center gap-1.5"><Settings className="w-3.5 h-3.5" /> {manage ? "Done" : "Manage stages"}</button>
      </div>

      {manage && <StageManager stages={stages} seqs={seqs} onChange={load} />}

      {loading ? <div className="flex items-center gap-2 text-sm text-ink-400 py-10"><Loader2 className="w-4 h-4 animate-spin" /> Loading board…</div> : (
        <div className="flex gap-3 overflow-x-auto pb-4 items-start">
          {stages.map(s => {
            const list = cards.filter(c => c.stageId === s.id);
            const accent = /^#[0-9a-fA-F]{6}$/.test(s.color || "") ? s.color! : "#64748b";
            return (
              <div key={s.id}
                onDragOver={e => { e.preventDefault(); setOverStage(s.id); }}
                onDragLeave={() => setOverStage(o => (o === s.id ? null : o))}
                onDrop={() => onDropTo(s.id)}
                className={`w-72 shrink-0 rounded-card border bg-canvas/60 ${overStage === s.id ? "border-brand-600 ring-2 ring-brand-600/30" : "border-line"}`}>
                <div className="flex items-center gap-2 px-3 py-2 border-b border-line">
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: accent }} />
                  <p className="text-sm font-bold text-ink-900 truncate flex-1">{s.name}{s.isWon && " ✓"}{s.isLost && " ✕"}</p>
                  <span className="text-[11px] font-bold text-ink-400">{list.length}</span>
                  <button onClick={() => setAddTo(a => (a === s.id ? null : s.id))} className="p-0.5 text-ink-400 hover:text-brand-700" title="Add a lead here"><Plus className="w-4 h-4" /></button>
                </div>
                <div className="p-2 space-y-2 min-h-[80px] max-h-[calc(100vh-260px)] overflow-y-auto">
                  {addTo === s.id && <AddLeadBox onPick={id => { move(id, s.id); setAddTo(null); }} onClose={() => setAddTo(null)} />}
                  {list.map(c => (
                    <div key={c.contactId} draggable
                      onDragStart={() => setDragId(c.contactId)} onDragEnd={() => setDragId(null)}
                      className={`bg-white rounded-control border border-line p-2.5 cursor-grab active:cursor-grabbing ${dragId === c.contactId ? "opacity-50" : "hover:shadow-sm"}`}>
                      <div className="flex items-start gap-1.5">
                        <GripVertical className="w-3.5 h-3.5 text-ink-300 shrink-0 mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-ink-900 truncate">{c.name || c.phone}</p>
                          <p className="text-[10px] text-ink-400 font-mono truncate">{c.phone}</p>
                          {c.lastMessage && <p className="text-[11px] text-ink-500 truncate mt-1">{c.lastMessage}</p>}
                          {!!c.tags.length && <div className="flex flex-wrap gap-1 mt-1.5">{c.tags.slice(0, 3).map(t => <span key={t} className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-brand-50 text-brand-700">{t}</span>)}</div>}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 mt-2">
                        <select className={`${inp} !py-1 text-[11px] flex-1`} value={c.stageId} onChange={e => move(c.contactId, e.target.value)} title="Move to stage">
                          {stages.map(st => <option key={st.id} value={st.id}>{st.name}</option>)}
                        </select>
                        <button onClick={() => goTo("livechat", { openPhone: c.phone })} className="p-1 rounded-control border border-line text-ink-500 hover:bg-canvas shrink-0" title="Open in Live Chat"><ExternalLink className="w-3.5 h-3.5" /></button>
                      </div>
                    </div>
                  ))}
                  {!list.length && addTo !== s.id && <p className="text-[11px] text-ink-300 text-center py-4">Drop leads here</p>}
                </div>
              </div>
            );
          })}
          {!stages.length && <p className="text-xs text-ink-400">No stages yet — they’ll appear once the pipeline is set up.</p>}
        </div>
      )}
    </div>
  );
}

// ── Growth tools ──────────────────────────────────────────────────────────────
type GrowthRow = { id: string; name: string; kind: string; slug: string; prefill: string | null; tag: string | null; sequenceId: string | null; config: { number?: string; url?: string; igUsername?: string }; clicks: number; conversions: number; active: boolean };
const GROWTH_KINDS: [string, string][] = [["ref_link", "Referral link"], ["qr", "QR code"], ["widget_popup", "Website popup"], ["widget_bar", "Website bar"], ["landing", "Landing page"]];
const EMPTY_GROWTH = { id: undefined as string | undefined, name: "", kind: "ref_link", slug: "", prefill: "", number: "", igUsername: "", url: "", tag: "", sequenceId: "", active: true };

function GrowthTab() {
  const ask = useConfirm();
  const [tools, setTools] = useState<GrowthRow[]>([]);
  const [seqs, setSeqs] = useState<{ id: string; name: string }[]>([]);
  const [form, setForm] = useState<typeof EMPTY_GROWTH | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");
  const load = useCallback(() => { fetch("/api/admin/growth").then(r => r.json()).then(d => setTools(d.tools ?? [])).catch(() => {}); }, []);
  useEffect(() => { load(); setOrigin(window.location.origin); }, [load]);
  useEffect(() => { fetch("/api/admin/sequences").then(r => r.json()).then(d => setSeqs((d.sequences ?? []).map((s: { id: string; name: string }) => ({ id: s.id, name: s.name })))).catch(() => {}); }, []);

  async function save() {
    if (!form) return;
    if (!form.name.trim() || !form.slug.trim()) { setMsg("Name and slug are required."); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/growth", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: form.id, name: form.name, kind: form.kind, slug: form.slug, prefill: form.prefill || null, tag: form.tag || null, sequenceId: form.sequenceId || null, config: { number: form.number || undefined, igUsername: form.igUsername || undefined, url: form.url || undefined }, active: form.active }) });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || "Save failed"); else { setForm(null); load(); }
    } finally { setBusy(false); }
  }
  async function remove(id: string) {
    if (!(await ask({ title: "Delete this growth tool?", tone: "danger", confirmLabel: "Delete tool" }))) return;
    await fetch("/api/admin/growth", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
    closeIfDeleted(setForm, id);
    load();
  }

  const editorRef = useRevealOnOpen(!!form);
  return (
    <div className="max-w-3xl space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-extrabold text-brand-dark flex items-center gap-2"><TrendingUp className="w-5 h-5" /> Growth Tools</h2>
          <p className="text-sm text-slate-500">Ref links, QR codes and opt-in widgets that send people into WhatsApp/Instagram with a prefilled message — then start a flow or sequence and tag them.</p>
        </div>
        <button onClick={() => { setForm({ ...EMPTY_GROWTH }); setMsg(null); }} className="shrink-0 px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold flex items-center gap-1.5"><Plus className="w-3.5 h-3.5" /> New tool</button>
      </div>

      {/* How a growth tool actually works — the 3-step opt-in chain. */}
      <div className="bg-brand-50/60 border border-brand-700/15 rounded-card p-4 text-[12px] text-ink-700 space-y-1.5">
        <p className="font-bold text-ink-900 flex items-center gap-1.5"><Sparkles className="w-3.5 h-3.5 text-brand-700" /> How a growth tool works</p>
        <p><b>1. Share the link or QR.</b> Every tool is one short link <span className="font-mono">{origin || "…"}/g/&lt;slug&gt;</span> (and a matching QR). Put it in a bio, ad, poster or email.</p>
        <p><b>2. It opens WhatsApp/Instagram pre-filled.</b> Clicking it sends the person into a chat with your <b>opt-in message</b> already typed (from the WhatsApp number, IG username, or custom URL you set).</p>
        <p><b>3. When they hit send, we act.</b> The webhook spots the opt-in text and <b>tags</b> them + <b>enrolls</b> them into the sequence you chose, and counts a conversion. Matching is case-insensitive &amp; “contains”, so keep the opt-in text <b>distinctive</b> (e.g. <span className="font-mono">GET GUIDE</span>, not <span className="font-mono">hi</span>).</p>
        <p className="text-ink-400">The <b>Type</b> dropdown is just a label for you — every type produces the same link + QR.</p>
      </div>

      {tools.map(t => {
        const dest = t.config?.url ? t.config.url : t.config?.number ? `wa.me/${t.config.number.replace(/\D/g, "")}` : t.config?.igUsername ? `ig.me/${t.config.igUsername.replace(/^@/, "")}` : "no destination set";
        return (
        <div key={t.id} className="bg-white rounded-card border border-line p-3 flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-brand-50 text-brand-700 flex items-center justify-center shrink-0"><TrendingUp className="w-4 h-4" /></div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink-900 truncate">{t.name} <span className="text-[10px] font-bold text-ink-400">· {GROWTH_KINDS.find(k => k[0] === t.kind)?.[1] ?? t.kind}</span></p>
            <p className="text-[11px] text-ink-400 font-mono truncate">{origin}/g/{t.slug} → {dest} · {t.clicks} clicks · {t.conversions} conv.</p>
          </div>
          <button onClick={() => navigator.clipboard.writeText(`${origin}/g/${t.slug}`)} className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0 flex items-center gap-1"><Copy className="w-3 h-3" /> Link</button>
          <a href={`/api/admin/growth/qr?slug=${encodeURIComponent(t.slug)}`} download={`qr-${t.slug}.png`} className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0 flex items-center gap-1"><Download className="w-3 h-3" /> QR</a>
          <button onClick={() => setForm({ id: t.id, name: t.name, kind: t.kind, slug: t.slug, prefill: t.prefill ?? "", number: t.config?.number ?? "", igUsername: t.config?.igUsername ?? "", url: t.config?.url ?? "", tag: t.tag ?? "", sequenceId: t.sequenceId ?? "", active: t.active })} className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0">Edit</button>
          <button onClick={() => remove(t.id)} className="p-1.5 text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-lg shrink-0"><Trash2 className="w-4 h-4" /></button>
        </div>
        );
      })}
      {!tools.length && !form && <p className="text-xs text-ink-400">No growth tools yet.</p>}

      {form && (
        <div ref={editorRef} className="bg-white rounded-card border-2 border-brand-700/30 p-4 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <input className={inp} placeholder="Name" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
            <select className={inp} value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value })}>{GROWTH_KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            <input className={inp} placeholder="Slug (used in /g/slug)" value={form.slug} onChange={e => setForm({ ...form, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-") })} />
            <input className={inp} placeholder="Prefilled opt-in message (e.g. GUIDE)" value={form.prefill} onChange={e => setForm({ ...form, prefill: e.target.value })} />
            <input className={inp} placeholder="WhatsApp number (e.g. 9198…)" value={form.number} onChange={e => setForm({ ...form, number: e.target.value })} />
            <input className={inp} placeholder="…or Instagram username" value={form.igUsername} onChange={e => setForm({ ...form, igUsername: e.target.value })} />
            <input className={`${inp} col-span-2`} placeholder="…or a full custom URL (overrides the above)" value={form.url} onChange={e => setForm({ ...form, url: e.target.value })} />
            <input className={inp} placeholder="Tag the contact on opt-in (optional)" value={form.tag} onChange={e => setForm({ ...form, tag: e.target.value })} />
            <select className={inp} value={form.sequenceId} onChange={e => setForm({ ...form, sequenceId: e.target.value })}>
              <option value="">Enroll in sequence: none</option>
              {seqs.map(s => <option key={s.id} value={s.id}>Enroll: {s.name}</option>)}
            </select>
          </div>
          <p className="text-[11px] text-ink-400">Set <b>one</b> destination — a WhatsApp number, an Instagram username, <i>or</i> a custom URL. The <b>opt-in message</b> is what gets pre-typed in the chat and what we match on when they reply, so keep it distinctive. To start a drip on opt-in, pick a sequence above.</p>

          {/* Shareable link + QR for the saved tool */}
          {form.id && form.slug ? (
            <div className="flex items-center gap-3 bg-canvas border border-line rounded-control p-3">
              <img src={`/api/admin/growth/qr?slug=${encodeURIComponent(form.slug)}`} alt="QR code" className="w-24 h-24 rounded bg-white border border-line shrink-0" />
              <div className="min-w-0 space-y-1.5">
                <p className="text-[11px] font-semibold text-ink-500">Share this link or QR</p>
                <code className="block truncate text-[11px] font-mono text-ink-700">{origin}/g/{form.slug}</code>
                <div className="flex gap-2">
                  <button type="button" onClick={() => navigator.clipboard.writeText(`${origin}/g/${form.slug}`)} className="px-2.5 py-1 rounded-control border border-line text-[11px] font-bold text-ink-600 hover:bg-white flex items-center gap-1"><Copy className="w-3 h-3" /> Copy link</button>
                  <a href={`/api/admin/growth/qr?slug=${encodeURIComponent(form.slug)}`} download={`qr-${form.slug}.png`} className="px-2.5 py-1 rounded-control border border-line text-[11px] font-bold text-ink-600 hover:bg-white flex items-center gap-1"><Download className="w-3 h-3" /> Download QR</a>
                </div>
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-ink-400">💡 Save the tool to generate its shareable link + QR code.</p>
          )}

          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-ink-600 cursor-pointer"><input type="checkbox" className="accent-brand-700" checked={form.active} onChange={e => setForm({ ...form, active: e.target.checked })} /> active</label>
            <div className="flex-1" />
            <button onClick={save} disabled={busy} className="px-4 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">{busy ? "Saving…" : "Save tool"}</button>
            <button onClick={() => setForm(null)} className="px-2 py-1.5 text-xs font-semibold text-ink-400 hover:text-ink-900">Cancel</button>
          </div>
          {msg && <p className="text-xs text-red-500">{msg}</p>}
        </div>
      )}
    </div>
  );
}

// ── Tracked Links (Handle Hub) ─────────────────────────────────────────────────
// Multiple WhatsApp numbers, each an "entry point" with its own set of sources.
// Each source embeds a "[ref:CODE]" token in the click-to-chat prefilled text;
// on the first inbound the webhook resolves it, stamps the contact's origin AND
// creates the CRM lead under the source's LABEL (so a paid-ad chat lands in
// LeadSquared as e.g. "ppc-whatsapp", not "WhatsApp").
type HHSource = { id: string; entryPointId: string; label: string; refCode: string; kind: string; message: string; touches: number; shortSlug: string | null; shortClicks: number; short: string | null; link: string | null; bridge: string; starter: string; qr: string | null };
type HHEntryPoint = { id: string; label: string; number: string; handle: string; greeting: string; sources: HHSource[] };
const HH_KINDS: [string, string][] = [["ad", "Paid ad"], ["listing", "Listing / Maps"], ["link", "Link"], ["qr", "QR code"], ["bio", "Bio / profile"], ["poster", "Poster / offline"]];
const EMPTY_HH_DRAFT = { label: "", number: "", handle: "", greeting: "" };

function HandleHubTab() {
  const ask = useConfirm();
  const [entryPoints, setEntryPoints] = useState<HHEntryPoint[]>([]);
  const [newEp, setNewEp] = useState(EMPTY_HH_DRAFT);
  const [editDraft, setEditDraft] = useState<Record<string, typeof EMPTY_HH_DRAFT>>({});
  const [sourceDraft, setSourceDraft] = useState<Record<string, { label: string; kind: string }>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch("/api/admin/handle-hub").then(r => r.json()).then(d => setEntryPoints(d.entryPoints ?? [])).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  async function addEntryPoint() {
    const number = newEp.number.trim();
    if (!number) { setMsg("Enter a WhatsApp number (digits only, with country code)."); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/handle-hub", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entryPoint: newEp }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setMsg(d.error || "Could not add this number"); else { setNewEp(EMPTY_HH_DRAFT); load(); }
    } finally { setBusy(false); }
  }
  async function saveEdit(id: string) {
    const draft = editDraft[id]; if (!draft) return;
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/handle-hub", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entryPoint: { id, ...draft } }) });
      if (!res.ok) { const d = await res.json().catch(() => ({})); setMsg(d.error || "Save failed"); }
      else { setEditDraft(d => { const n = { ...d }; delete n[id]; return n; }); load(); }
    } finally { setBusy(false); }
  }
  // Save a source's own starter message (Google Ads Message assets need their
  // own wording per campaign). The ref code is untouched — it's already live
  // inside running ads.
  async function saveSourceMessage(id: string, message: string) {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/handle-hub", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: { id, message } }) });
      if (!res.ok) { const d = await res.json().catch(() => ({})); setMsg(d.error || "Could not save the starter message"); }
      else load();
    } finally { setBusy(false); }
  }
  // Changing a slug BREAKS every copy of the old one already in the world — a
  // printed poster cannot be recalled. So this confirms, and says so plainly.
  async function saveSourceSlug(s: HHSource, slug: string) {
    if (!slug || slug === s.shortSlug) return;
    if (s.shortSlug && !(await ask({
      title: "Change this short link?", tone: "danger", confirmLabel: "Change the link",
      message: "The old short link stops working immediately. Anywhere it is already printed or posted becomes a dead link, and there is no way to reach those copies.",
      facts: [
        { label: "Source", value: s.label },
        { label: "Now", value: `/s/${s.shortSlug}` },
        { label: "Becomes", value: `/s/${slug}` },
        { label: "Opens so far", value: `${s.shortClicks}` },
      ],
    }))) { load(); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/handle-hub", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: { id: s.id, shortSlug: slug } }) });
      if (!res.ok) { const d = await res.json().catch(() => ({})); setMsg(d.error || "Could not save that short link"); load(); }
      else load();
    } finally { setBusy(false); }
  }
  async function removeEntryPoint(ep: HHEntryPoint) {
    if (!(await ask({
      title: "Delete this entry point?", tone: "danger", confirmLabel: "Delete entry point",
      message: "Its tracked links go too. Links already shared keep working as plain chat links, but new chats from them will no longer be attributed to any source.",
      facts: [
        { label: "Entry point", value: ep.label },
        { label: "Tracked links", value: `${ep.sources.length} will be deleted` },
      ],
    }))) return;
    await fetch(`/api/admin/handle-hub?entryPointId=${encodeURIComponent(ep.id)}`, { method: "DELETE" });
    load();
  }
  async function addSource(entryPointId: string) {
    const draft = sourceDraft[entryPointId] ?? { label: "", kind: "ad" };
    const l = draft.label.trim();
    if (!l) { setMsg("Give the source a name (this becomes the CRM lead Source)."); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/handle-hub", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: { entryPointId, label: l, kind: draft.kind } }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setMsg(d.error || "Could not create source"); else { setSourceDraft(s => ({ ...s, [entryPointId]: { label: "", kind: draft.kind } })); load(); }
    } finally { setBusy(false); }
  }
  async function removeSource(id: string) {
    if (!(await ask({
      title: "Delete this tracked link?", tone: "danger", confirmLabel: "Delete link",
      message: "The link keeps working as a plain chat link, but new chats from it will no longer be attributed to any source.",
    }))) return;
    await fetch(`/api/admin/handle-hub?sourceId=${encodeURIComponent(id)}`, { method: "DELETE" });
    load();
  }
  function copy(link: string, id: string) { navigator.clipboard.writeText(link); setCopied(id); setTimeout(() => setCopied(c => c === id ? null : c), 1500); }

  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h2 className="text-xl font-extrabold text-brand-dark flex items-center gap-2"><Link2 className="w-5 h-5" /> Tracked Links</h2>
        <p className="text-sm text-slate-500">One WhatsApp link per campaign. Each carries a hidden tag so every chat it starts is attributed — and its new CRM leads land under the source name you choose. Run this on as many WhatsApp numbers as you like.</p>
      </div>

      {/* How it works + the CRM-source promise */}
      <div className="bg-brand-50/60 border border-brand-700/15 rounded-card p-4 text-[12px] text-ink-700 space-y-1.5">
        <p className="font-bold text-ink-900 flex items-center gap-1.5"><Sparkles className="w-3.5 h-3.5 text-brand-700" /> How tracked links work</p>
        <p><b>1. Add a number, then name a source.</b> The source name is written to LeadSquared as the lead <b>Source</b> — so for your Google WhatsApp ads, name it exactly <span className="font-mono">ppc-whatsapp</span>.</p>
        <p><b>2. Use its link on the ad.</b> Copy the generated <span className="font-mono">wa.me</span> link into your ad&apos;s &ldquo;Chat on WhatsApp&rdquo; button. The tracking code is invisible in the pre-filled message — the customer sees only your clean greeting, nothing bracketed.</p>
        <p><b>2b. For Google Ads, use the <span className="font-mono">Google</span> link instead.</b> Google requires the destination to be a page on your own domain and rejects an automatic bounce to <span className="font-mono">wa.me</span>, so that button copies a <span className="font-mono">/chat</span> link here that the customer taps through — the tracking code still rides along. (Call-only assets take a bare number and can&apos;t be tracked at all.)</p>
        <p><b>3. New leads are auto-tagged.</b> When someone messages from that link, the lead is created in the CRM with that Source. Organic chats stay the number&apos;s default; returning leads keep their original source.</p>
      </div>

      {/* Add a number */}
      <div className="bg-white rounded-card border border-line p-4 space-y-2">
        <p className="text-sm font-bold text-ink-900 flex items-center gap-1.5"><Plus className="w-3.5 h-3.5" /> Add a WhatsApp number</p>
        <p className="text-[11px] text-ink-400">Each number gets its own set of tracked links — e.g. one entry for your PPC number, another for your organic number.</p>
        <div className="grid grid-cols-3 gap-2">
          <input className={inp} placeholder="Label, e.g. PPC WhatsApp" value={newEp.label} onChange={e => setNewEp({ ...newEp, label: e.target.value })} />
          <input className={inp} placeholder="Number, e.g. 9198…" value={newEp.number} onChange={e => setNewEp({ ...newEp, number: e.target.value.replace(/\D/g, "") })} />
          <input className={inp} placeholder="Pre-filled greeting (optional)" value={newEp.greeting} onChange={e => setNewEp({ ...newEp, greeting: e.target.value })} />
        </div>
        <button onClick={addEntryPoint} disabled={busy} className="px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">{busy ? "Adding…" : "Add number"}</button>
      </div>

      {msg && <p className="text-xs text-red-500">{msg}</p>}

      {/* Per-number sections */}
      {entryPoints.map(ep => {
        const draft = editDraft[ep.id];
        const src = sourceDraft[ep.id] ?? { label: "", kind: "ad" };
        return (
          <div key={ep.id} className="bg-white rounded-card border border-line p-4 space-y-3">
            <div className="flex items-start justify-between gap-2 border-b border-line pb-3">
              {draft ? (
                <div className="grid grid-cols-3 gap-2 flex-1">
                  <input className={inp} placeholder="Label" value={draft.label} onChange={e => setEditDraft(d => ({ ...d, [ep.id]: { ...draft, label: e.target.value } }))} />
                  <input className={inp} placeholder="Number" value={draft.number} onChange={e => setEditDraft(d => ({ ...d, [ep.id]: { ...draft, number: e.target.value.replace(/\D/g, "") } }))} />
                  <input className={inp} placeholder="Pre-filled greeting" value={draft.greeting} onChange={e => setEditDraft(d => ({ ...d, [ep.id]: { ...draft, greeting: e.target.value } }))} />
                </div>
              ) : (
                <div className="min-w-0">
                  <p className="text-base font-bold text-ink-900 truncate flex items-center gap-2">
                    {ep.label}
                    <span className="shrink-0 text-[10px] font-bold text-ink-500 bg-canvas border border-line rounded-full px-2 py-0.5">
                      {ep.sources.length} {ep.sources.length === 1 ? "link" : "links"}
                    </span>
                  </p>
                  <p className="text-[11px] text-ink-400 font-mono truncate">{ep.number} · &ldquo;{ep.greeting}&rdquo;</p>
                </div>
              )}
              <div className="flex gap-1.5 shrink-0">
                {draft ? (
                  <>
                    <button onClick={() => saveEdit(ep.id)} disabled={busy} className="px-2.5 py-1 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">Save</button>
                    <button onClick={() => setEditDraft(d => { const n = { ...d }; delete n[ep.id]; return n; })} className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas">Cancel</button>
                  </>
                ) : (
                  <button onClick={() => setEditDraft(d => ({ ...d, [ep.id]: { label: ep.label, number: ep.number, handle: ep.handle, greeting: ep.greeting } }))} className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas">Edit</button>
                )}
                <button onClick={() => removeEntryPoint(ep)} className="p-1.5 text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-lg shrink-0"><Trash2 className="w-4 h-4" /></button>
              </div>
            </div>

            {/* The links belonging to this number, visibly inside it. */}
            <div className={groupWell}>
            {ep.sources.map(s => (
              <div key={s.id} className={`${groupRow} space-y-2`}>
              <div className="flex items-center gap-3">
                {s.qr ? <img src={s.qr} alt="QR" className="w-16 h-16 rounded bg-white border border-line shrink-0" /> : <div className="w-16 h-16 rounded bg-canvas border border-line shrink-0 flex items-center justify-center text-ink-300"><Link2 className="w-5 h-5" /></div>}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-ink-900 truncate flex items-center gap-1.5"><Tag className="w-3.5 h-3.5 text-brand-700" /> {s.label} <span className="text-[10px] font-bold text-ink-400">· {HH_KINDS.find(k => k[0] === s.kind)?.[1] ?? s.kind} · {s.shortClicks} opens · {s.touches} chats</span></p>
                  {/* Short link first: it's the one that gets pasted into a bio
                      or printed. The full wa.me URL is 532 characters and is
                      shown below it only so it's verifiable. */}
                  {s.short && <p className="text-[11px] text-brand-700 font-mono font-bold truncate" title="Short link — for Instagram bios, posters, SMS and forwards">{s.short}</p>}
                  <p className="text-[11px] text-ink-400 font-mono truncate" title={s.link || ""}>{s.link || "—"}</p>
                  <p className="text-[11px] text-ink-400 font-mono truncate" title="Use this on Google Ads — it must land on our own domain, not wa.me">↳ {s.bridge}</p>
                </div>
                {s.short && <button onClick={() => copy(s.short!, `${s.id}-short`)} title="Short link — paste this into an Instagram bio, a poster or a message" className="px-2.5 py-1 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold shrink-0 flex items-center gap-1">{copied === `${s.id}-short` ? <><Check className="w-3 h-3" /> Copied</> : <><Copy className="w-3 h-3" /> Short</>}</button>}
                {s.link && <button onClick={() => copy(s.link!, s.id)} title="The full wa.me link, invisible tracking code and all" className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0 flex items-center gap-1">{copied === s.id ? <><Check className="w-3 h-3 text-brand-700" /> Copied</> : <><Copy className="w-3 h-3" /> Full</>}</button>}
                {s.link && <button onClick={() => copy(s.bridge, `${s.id}-bridge`)} title="Google Ads needs a destination on your own domain — copy this one for Google" className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0 flex items-center gap-1">{copied === `${s.id}-bridge` ? <><Check className="w-3 h-3 text-brand-700" /> Copied</> : <><Copy className="w-3 h-3" /> Google</>}</button>}
                {s.qr && <a href={s.qr} download={`qr-${s.label.replace(/[^a-z0-9]+/gi, "-")}.png`} className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0 flex items-center gap-1"><Download className="w-3 h-3" /> QR</a>}
                <button onClick={() => removeSource(s.id)} className="p-1.5 text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-lg shrink-0"><Trash2 className="w-4 h-4" /></button>
              </div>

              {/* Google Ads "Message asset" takes a number + a starter message
                  and no URL at all, so the tracking code has to ride inside the
                  message. Set that campaign's exact wording here, then copy. */}
              <div className="flex items-end gap-2">
                <label className="shrink-0" style={{ width: 170 }}>
                  <span className="text-[10px] font-bold text-ink-400">Short link — /s/…</span>
                  <input
                    className={inp}
                    defaultValue={s.shortSlug ?? ""}
                    placeholder="auto"
                    onBlur={e => saveSourceSlug(s, e.target.value.trim().toLowerCase())}
                    onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                  />
                </label>
                <label className="flex-1 min-w-0">
                  <span className="text-[10px] font-bold text-ink-400">Starter message (Google Ads Message asset) — blank uses the number&apos;s greeting</span>
                  <input
                    className={inp}
                    defaultValue={s.message}
                    placeholder={ep.greeting}
                    onBlur={e => { const v = e.target.value.trim(); if (v !== s.message) saveSourceMessage(s.id, v); }}
                    onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                  />
                </label>
                <button onClick={() => copy(s.starter, `${s.id}-starter`)} title="Copy the exact starter message, tracking code included, to paste into the Google Ads Message asset" className="px-2.5 py-2 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0 flex items-center gap-1">{copied === `${s.id}-starter` ? <><Check className="w-3 h-3 text-brand-700" /> Copied</> : <><Copy className="w-3 h-3" /> Message</>}</button>
              </div>
              </div>
            ))}
            {!ep.sources.length && <p className="text-xs text-ink-400 px-1 py-2">No tracked links for this number yet — add one below.</p>}
            </div>

            {/* Adding one comes after the list, the way a compose box does. */}
            <div className="grid grid-cols-[1fr_auto_auto] gap-2">
              <input className={inp} placeholder="Source name → CRM Source (e.g. ppc-whatsapp)" value={src.label} onChange={e => setSourceDraft(s => ({ ...s, [ep.id]: { ...src, label: e.target.value } }))} onKeyDown={e => { if (e.key === "Enter") addSource(ep.id); }} />
              <select className={inp} value={src.kind} onChange={e => setSourceDraft(s => ({ ...s, [ep.id]: { ...src, kind: e.target.value } }))}>{HH_KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              <button onClick={() => addSource(ep.id)} disabled={busy} className="px-4 py-2 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">Create</button>
            </div>
          </div>
        );
      })}
      {!entryPoints.length && <p className="text-xs text-ink-400">Add a WhatsApp number above to start creating tracked links (name a source <span className="font-mono">ppc-whatsapp</span> for your Google WhatsApp ads).</p>}
    </div>
  );
}

// Dedicated Instagram section (its own nav tab).
function InstagramTab() {
  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h2 className="text-xl font-extrabold text-brand-dark flex items-center gap-2"><Instagram className="w-5 h-5 text-pink-600" /> Instagram</h2>
        <p className="text-sm text-slate-500">Auto-reply to Instagram DMs with your AI, and turn post comments into DMs — all within Meta&apos;s rules (24-hour window, no cold DMs, one reply per comment).</p>
      </div>

      {/* What you need to connect */}
      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <p className="text-xs font-bold text-slate-400 uppercase">Before you connect</p>
        <ol className="space-y-2 text-sm text-ink-700">
          <li className="flex gap-2.5"><span className="shrink-0 w-5 h-5 rounded-full bg-brand-50 text-brand-700 text-[11px] font-bold flex items-center justify-center">1</span><span>An Instagram <b>Professional</b> account (Business or Creator). In the IG app: Settings → Account type → switch to Professional. <b>No Facebook Page needed</b> — this connects through Instagram directly.</span></li>
          <li className="flex gap-2.5"><span className="shrink-0 w-5 h-5 rounded-full bg-brand-50 text-brand-700 text-[11px] font-bold flex items-center justify-center">2</span><span>In <b>Instagram → Settings → Messages → Connected Tools</b>, turn ON <i>“Allow access to messages”</i> so the API can read and reply to DMs.</span></li>
          <li className="flex gap-2.5"><span className="shrink-0 w-5 h-5 rounded-full bg-brand-50 text-brand-700 text-[11px] font-bold flex items-center justify-center">3</span><span>Click <b>Connect with Instagram</b> below. You sign in on instagram.com and approve the permissions — nothing to copy, no access token to create.</span></li>
        </ol>
        <p className="text-[11px] text-ink-400 bg-canvas rounded-control px-3 py-2">Heads-up on Meta&apos;s rules (enforced automatically): you can only DM someone within <b>24 hours</b> of their last message, never cold-DM, and a comment reply is a single message. Staying inside these keeps the account safe from blocks.</p>
      </section>

      <InstagramManager />
    </div>
  );
}

const EMPTY_IG = { id: undefined as string | undefined, name: "", igUserId: "", pageId: "", token: "", agentId: "", kbTag: "", active: true, isDefault: false };

type CommentRule = {
  id?: string; channelId: string | null; name: string; enabled: boolean;
  postId: string | null; postCaption: string | null; postPermalink: string | null; postThumbnail: string | null;
  keyword: string; dmMessage: string; buttonLabel: string; buttonUrl: string; publicReply: string;
  requireFollow: boolean; followPrompt: string; matchCount?: number;
};
type IgPost = { id: string; caption: string; permalink: string; thumbnail: string; mediaType: string; timestamp: string };
const BLANK_RULE: CommentRule = { channelId: null, name: "", enabled: true, postId: null, postCaption: null, postPermalink: null, postThumbnail: null, keyword: "", dmMessage: "", buttonLabel: "", buttonUrl: "", publicReply: "", requireFollow: false, followPrompt: "" };

function InstagramManager() {
  const ask = useConfirm();
  const [channels, setChannels] = useState<ChannelRow[]>([]);
  const [agents, setAgents] = useState<{ id: string; name: string }[]>([]);
  const [kbTags, setKbTags] = useState<string[]>([]);
  const [form, setForm] = useState<typeof EMPTY_IG | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  // Comment-to-DM rules (ManyChat-style: multiple rules, per-post targeting)
  const [rules, setRules] = useState<CommentRule[]>([]);
  const [posts, setPosts] = useState<IgPost[]>([]);
  // Loading is a THIRD state, not "no posts yet". Without it the picker renders
  // its empty-state warning for the whole round-trip — and a reviewer watching
  // the screen sees a permission error on a feature that works.
  const [postsState, setPostsState] = useState<"loading" | "ready">("loading");
  const [postsError, setPostsError] = useState<string | null>(null);
  const [ruleForm, setRuleForm] = useState<CommentRule | null>(null);
  const [pickAccount, setPickAccount] = useState(false);
  const [ruleBusy, setRuleBusy] = useState(false);
  // Connect/save outcomes are not all failures: a saved-but-degraded Page has to
  // look different from a clean success and from an error.
  const [msgTone, setMsgTone] = useState<"error" | "ok" | "warn">("error");
  const [connecting, setConnecting] = useState(false);
  const loadRules = useCallback(() => { fetch("/api/admin/ig-comment-rules").then(r => r.json()).then(d => setRules(d.rules ?? [])).catch(() => {}); }, []);

  const load = useCallback(async () => {
    const d = await fetch("/api/admin/channels").then(r => r.json()).catch(() => ({ channels: [] }));
    setChannels((d.channels ?? []).filter((c: ChannelRow) => c.kind === "instagram"));
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { fetch("/api/admin/ai/agents").then(r => r.json()).then(d => setAgents((d.agents ?? []).map((a: { id: string; name: string }) => ({ id: a.id, name: a.name })))).catch(() => {}); }, []);
  useEffect(() => { fetchKbTags().then(setKbTags); }, []);
  useEffect(() => { loadRules(); }, [loadRules]);
  // Load the post grid for the account the rule editor is targeting. `null` when
  // the editor is closed; only changes when it opens or the account changes —
  // so this won't refetch on every keystroke.
  const editorChannel = ruleForm ? (ruleForm.channelId ?? "") : null;
  useEffect(() => {
    if (editorChannel === null) return;
    const qs = editorChannel ? `?channelId=${encodeURIComponent(editorChannel)}` : "";
    setPosts([]); setPostsError(null); setPostsState("loading");
    fetch(`/api/admin/ig-media${qs}`)
      .then(r => r.json())
      .then(d => { setPosts(d.media ?? []); setPostsError(d.error ?? null); })
      // A dropped request is a real failure and must say so — swallowing it left
      // the picker looking permanently broken with no way to tell why.
      .catch(() => setPostsError("Couldn't reach the server to load your posts."))
      .finally(() => setPostsState("ready"));
  }, [editorChannel]);

  async function save() {
    if (!form) return;
    if (!form.name.trim() || !form.igUserId.trim()) { setMsg("Label and Instagram account id are required."); return; }
    if (!form.id && !form.token.trim()) { setMsg("Access token is required to connect."); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/channels/instagram", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, agentId: form.agentId || null, kbTag: form.kbTag || null, pageId: form.pageId || null }),
      });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || "Save failed");
      else if (d.webhook && !d.webhook.ok) { setMsg(`Saved, but Meta refused the webhook subscription: ${d.webhook.detail}. DMs won't arrive until this is fixed — check the token's permissions.`); load(); }
      else { setForm(null); load(); }
    } finally { setBusy(false); }
  }

  async function remove(id: string) {
    if (!(await ask({
      title: "Disconnect this Instagram account?", tone: "danger", confirmLabel: "Disconnect",
      message: "Its conversations stay in Live Chat, but the app stops answering comments and DMs on it. You will need the access token again to reconnect.",
    }))) return;
    await fetch("/api/admin/channels", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
    closeIfDeleted(setForm, id);
    load();
  }

  async function saveRule() {
    if (!ruleForm) return;
    if (!ruleForm.dmMessage.trim()) { setMsg("DM message is required"); return; }
    setRuleBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/ig-comment-rules", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ruleForm) });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || "Save failed");
      else { setRuleForm(null); loadRules(); }
    } finally { setRuleBusy(false); }
  }
  async function toggleRule(r: CommentRule) {
    await fetch("/api/admin/ig-comment-rules", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...r, enabled: !r.enabled }) }).catch(() => {});
    loadRules();
  }
  async function delRule(id?: string) {
    if (!id || !(await ask({
      title: "Delete this comment rule?", tone: "danger", confirmLabel: "Delete rule",
      message: "Comments matching it stop getting a reply or a DM.",
    }))) return;
    await fetch("/api/admin/ig-comment-rules", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) }).catch(() => {});
    closeIfDeleted(setRuleForm, id);
    loadRules();
  }

  // Business Login for Instagram — a redirect flow, not FB.login().
  //
  // Instagram's own permissions (instagram_business_*) cannot even be selected in
  // a Facebook Login for Business configuration, so there is no popup SDK call to
  // make here: the window opens our /start route, which redirects to
  // instagram.com and comes back through /callback. That callback page posts the
  // outcome back to us and closes itself.
  function connectWithInstagram() {
    setMsg(null);
    const w = window.open("/api/admin/onboarding/instagram/start", "alabs-ig-login", "width=620,height=760,menubar=no,toolbar=no");
    if (!w) { setMsgTone("error"); setMsg("Your browser blocked the Instagram window. Allow pop-ups for this site and try again."); return; }
    setConnecting(true);

    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;              // only our own callback page
      const d = e.data as { source?: string; ok?: boolean; warn?: boolean; error?: string; detail?: string } | null;
      if (!d || d.source !== "alabs-ig-login") return;
      cleanup();
      if (d.ok) { setMsgTone(d.warn ? "warn" : "ok"); setMsg(d.detail ?? "Instagram connected."); load(); }
      else { setMsgTone("error"); setMsg(d.error || "Couldn't connect Instagram."); }
    };
    // The popup can also just be closed. Without this the button would spin
    // forever on the most ordinary outcome there is.
    const poll = window.setInterval(() => { if (w.closed) { cleanup(); } }, 700);
    function cleanup() {
      window.removeEventListener("message", onMessage);
      window.clearInterval(poll);
      setConnecting(false);
    }
    window.addEventListener("message", onMessage);
  }

  const editorRef = useRevealOnOpen(!!form);
  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-bold text-slate-400 uppercase flex items-center gap-1.5"><Instagram className="w-3.5 h-3.5 text-pink-600" /> Instagram</p>
          <p className="text-xs text-slate-500 mt-0.5">Connect an Instagram professional account to auto-reply to DMs and turn post comments into DMs — all within Meta&apos;s rules (24-hour window, no cold DMs).</p>
        </div>
        <div className="shrink-0 flex items-center gap-2">
          <button onClick={connectWithInstagram} disabled={connecting} className="px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5">
            {connecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Instagram className="w-3.5 h-3.5" />} Connect with Instagram
          </button>
          {/* Kept for the cases the popup can't serve: a deployment where the
              Instagram app isn't configured yet, or an account whose token was
              issued elsewhere. */}
          <button onClick={() => { setForm({ ...EMPTY_IG }); setMsg(null); }} className="px-3 py-1.5 rounded-control border border-line text-ink-600 hover:bg-canvas text-xs font-semibold flex items-center gap-1.5"><Plus className="w-3.5 h-3.5" /> Add manually</button>
        </div>
      </div>

      {/* Connect outcomes render HERE, at card level. They used to be inside the
          {form && …} block, so a failure with no form open set a message that was
          never displayed — the Facebook flow could fail with a precise diagnostic
          and the screen just sat there unchanged. */}
      {msg && (
        <p className={`text-xs rounded-control px-3 py-2 ${
          msgTone === "ok" ? "bg-brand-50 text-brand-700"
          : msgTone === "warn" ? "bg-amber-50 text-amber-800"
          : "bg-red-50 text-red-700"}`}>{msg}</p>
      )}

      {channels.map(c => (
        <div key={c.id} className="flex items-center gap-3 border border-line rounded-control px-3 py-2.5">
          <div className="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 flex items-center justify-center shrink-0"><Instagram className="w-4 h-4" /></div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink-900 truncate">{c.name} {c.isDefault && <span className="text-[10px] font-bold text-brand-700">· DEFAULT</span>}{!c.active && <span className="text-[10px] font-bold text-red-500"> · OFF</span>}</p>
            <p className="text-[11px] text-ink-400 font-mono truncate">ig {c.igUserId}{c.pageId ? ` · page ${c.pageId}` : ""} · {c.agentId ? `AI: ${agents.find(a => a.id === c.agentId)?.name ?? "custom"}` : "AI: global default"}</p>
          </div>
          <button onClick={() => { setForm({ id: c.id, name: c.name, igUserId: c.igUserId ?? "", pageId: c.pageId ?? "", token: "", agentId: c.agentId ?? "", kbTag: c.kbTag ?? "", active: c.active, isDefault: c.isDefault }); setMsg(null); }}
            className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0">Edit</button>
          <button onClick={() => remove(c.id)} className="p-1.5 text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-lg shrink-0"><Trash2 className="w-4 h-4" /></button>
        </div>
      ))}

      {form && (
        <div ref={editorRef} className="border-2 border-pink-500/30 rounded-control p-3 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <input className={inp} placeholder="Label, e.g. @analytixlabs" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
            <input className={inp} placeholder="Instagram account id (IG professional id)" value={form.igUserId} onChange={e => setForm({ ...form, igUserId: e.target.value.trim() })} />
            <input className={inp} placeholder="Facebook Page id (optional)" value={form.pageId} onChange={e => setForm({ ...form, pageId: e.target.value.trim() })} />
            <select className={inp} value={form.agentId} onChange={e => setForm({ ...form, agentId: e.target.value })} title="Default AI persona for this account">
              <option value="">AI persona: global default</option>
              {agents.map(a => <option key={a.id} value={a.id}>AI persona: {a.name}</option>)}
            </select>
            <select className={inp} value={form.kbTag} onChange={e => setForm({ ...form, kbTag: e.target.value })} title="AI on this account answers from KB docs with this tag first, falling back to the full knowledge base. Tag docs in the AI Knowledge Base tab.">
              <option value="">Knowledge: global (all docs)</option>
              {kbTags.map(t => <option key={t} value={t}>Knowledge: {t}</option>)}
              {form.kbTag && !kbTags.includes(form.kbTag) && <option value={form.kbTag}>Knowledge: {form.kbTag}</option>}
            </select>
          </div>
          <input className={`${inp} w-full font-mono`} placeholder={form.id ? "Access token — leave blank to keep the current one" : "Access token (instagram_business_manage_messages)"} value={form.token} onChange={e => setForm({ ...form, token: e.target.value.trim() })} />
          <div className="flex items-center gap-3 flex-wrap">
            <label className="flex items-center gap-1.5 text-xs text-ink-600 cursor-pointer"><input type="checkbox" className="accent-brand-700" checked={form.isDefault} onChange={e => setForm({ ...form, isDefault: e.target.checked })} /> default for sends</label>
            <label className="flex items-center gap-1.5 text-xs text-ink-600 cursor-pointer"><input type="checkbox" className="accent-brand-700" checked={form.active} onChange={e => setForm({ ...form, active: e.target.checked })} /> active</label>
            <div className="flex-1" />
            <button onClick={save} disabled={busy} className="px-4 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">{busy ? "Saving…" : "Save account"}</button>
            <button onClick={() => setForm(null)} className="px-2 py-1.5 text-xs font-semibold text-ink-400 hover:text-ink-900">Cancel</button>
          </div>
          <p className="text-[11px] text-ink-400 bg-canvas rounded-control px-3 py-2">Needs an IG <b>professional</b> account and an Instagram user token carrying <code className="font-mono">instagram_business_manage_messages</code> — the Instagram-Login family, not the Facebook-Login <code className="font-mono">instagram_*</code> one, which this app cannot use. <b>Connect with Instagram</b> gets all of this right on its own; paste by hand only if that flow isn&apos;t available to you.</p>
        </div>
      )}
      {!channels.length && !form && <p className="text-xs text-ink-400">No Instagram accounts connected yet.</p>}

      {/* Comment-to-DM automation (ManyChat-style: multiple rules + per-post targeting) */}
      <div className="border-t border-line pt-3 mt-1 space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-xs font-bold text-slate-400 uppercase flex items-center gap-1.5"><MessageCircle className="w-3.5 h-3.5" /> Comment-to-DM automation</p>
          <button onClick={() => { setMsg(null); if (channels.length > 1) { setRuleForm(null); setPickAccount(true); } else { setPickAccount(false); setRuleForm({ ...BLANK_RULE, channelId: channels[0]?.id ?? null }); } }} className="shrink-0 px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold flex items-center gap-1.5"><Plus className="w-3.5 h-3.5" /> New rule</button>
        </div>
        <p className="text-[11px] text-ink-400">When someone comments, send them ONE private DM (Meta allows a single reply per comment). Target a specific post or all posts, gate by a keyword, and attach a link button — like ManyChat.</p>

        {rules.map(r => {
          const post = posts.find(p => p.id === r.postId);
          const thumb = r.postThumbnail || post?.thumbnail;
          return (
            <div key={r.id} className="flex items-center gap-3 border border-line rounded-control px-3 py-2.5">
              {thumb
                ? <img src={thumb} alt="" className="w-10 h-10 rounded-lg object-cover shrink-0" />
                : <div className="w-10 h-10 rounded-lg bg-pink-50 text-pink-600 flex items-center justify-center shrink-0"><MessageCircle className="w-4 h-4" /></div>}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-ink-900 truncate">{r.name || (r.keyword ? `“${r.keyword}”` : "Any comment")}{channels.length > 1 && r.channelId && <span className="text-[10px] font-bold text-pink-600"> · {channels.find(c => c.id === r.channelId)?.name ?? "IG"}</span>}{!r.enabled && <span className="text-[10px] font-bold text-red-500"> · OFF</span>}</p>
                <p className="text-[11px] text-ink-400 truncate">{r.postId ? `Post: ${(r.postCaption || post?.caption || r.postId).slice(0, 38) || r.postId}` : "All posts"} · {r.keyword ? `keyword “${r.keyword}”` : "any comment"}{r.buttonUrl ? " · 🔗 button" : ""}{r.requireFollow ? " · 🔒 follow" : ""} · {r.matchCount ?? 0} sent</p>
              </div>
              <label className="flex items-center gap-1 text-[11px] text-ink-500 cursor-pointer shrink-0"><input type="checkbox" className="accent-brand-700" checked={r.enabled} onChange={() => toggleRule(r)} /> on</label>
              <button onClick={() => { setRuleForm({ ...r, name: r.name ?? "", keyword: r.keyword ?? "", buttonLabel: r.buttonLabel ?? "", buttonUrl: r.buttonUrl ?? "", publicReply: r.publicReply ?? "", requireFollow: r.requireFollow ?? false, followPrompt: r.followPrompt ?? "" }); setMsg(null); }} className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0">Edit</button>
              <button onClick={() => delRule(r.id)} className="p-1.5 text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-lg shrink-0"><Trash2 className="w-4 h-4" /></button>
            </div>
          );
        })}
        {!rules.length && !ruleForm && !pickAccount && <p className="text-xs text-ink-400">No comment rules yet — create one to turn post comments into DMs.</p>}

        {/* Step 1: pick the Instagram account so posts are never mixed across accounts. */}
        {pickAccount && (
          <div className="border-2 border-pink-500/30 rounded-control p-3 space-y-2">
            <p className="text-xs font-bold text-ink-700">Which Instagram account is this rule for?</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {channels.map(c => (
                <button key={c.id} type="button" onClick={() => { setRuleForm({ ...BLANK_RULE, channelId: c.id }); setPickAccount(false); }}
                  className="flex items-center gap-2 border border-line rounded-control px-3 py-2 text-left hover:border-pink-500 hover:bg-pink-50 transition-colors">
                  <div className="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 flex items-center justify-center shrink-0"><Instagram className="w-4 h-4" /></div>
                  <div className="min-w-0"><p className="text-sm font-semibold text-ink-900 truncate">{c.name}</p><p className="text-[10px] text-ink-400 font-mono truncate">{c.igUserId}</p></div>
                </button>
              ))}
            </div>
            <button onClick={() => setPickAccount(false)} className="px-2 py-1.5 text-xs font-semibold text-ink-400 hover:text-ink-900">Cancel</button>
          </div>
        )}

        {ruleForm && (
          <div className="border-2 border-pink-500/30 rounded-control p-3 space-y-2">
            {channels.length > 1 && (
              <div className="flex items-center gap-2 text-xs">
                <span className="px-2 py-1 rounded-control bg-pink-50 text-pink-600 font-bold flex items-center gap-1"><Instagram className="w-3.5 h-3.5" /> {channels.find(c => c.id === ruleForm.channelId)?.name ?? "Account"}</span>
                <button type="button" onClick={() => { setRuleForm(null); setPickAccount(true); }} className="text-ink-400 hover:text-ink-900 font-semibold">Change account</button>
              </div>
            )}
            <input className={`${inp} w-full`} placeholder="Rule name (internal)" value={ruleForm.name} onChange={e => setRuleForm({ ...ruleForm, name: e.target.value })} />
            <div>
              <p className="text-[11px] font-bold text-ink-500 mb-1.5">Target post {channels.length > 1 && ruleForm.channelId && <span className="text-ink-400 font-normal">· {channels.find(c => c.id === ruleForm.channelId)?.name}</span>}</p>
              <div className="grid grid-cols-5 sm:grid-cols-6 gap-1.5 max-h-60 overflow-y-auto pr-0.5">
                <button type="button" onClick={() => setRuleForm({ ...ruleForm, postId: null, postCaption: null, postPermalink: null, postThumbnail: null })}
                  className={`aspect-square rounded-lg flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold border transition-colors ${!ruleForm.postId ? "ring-2 ring-pink-500 border-pink-500 text-pink-600 bg-pink-50" : "border-line text-ink-500 hover:bg-canvas"}`}>
                  <Instagram className="w-4 h-4" /> All
                </button>
                {posts.map(p => {
                  const sel = ruleForm.postId === p.id;
                  return (
                    <button type="button" key={p.id} title={p.caption || "(no caption)"} onClick={() => setRuleForm({ ...ruleForm, postId: p.id, postCaption: p.caption, postPermalink: p.permalink, postThumbnail: p.thumbnail })}
                      className={`relative aspect-square rounded-lg overflow-hidden border transition-all ${sel ? "ring-2 ring-pink-500 border-pink-500" : "border-line hover:opacity-90"}`}>
                      {p.thumbnail
                        ? <img src={p.thumbnail} alt="" className="w-full h-full object-cover" />
                        : <div className="w-full h-full bg-canvas flex items-center justify-center text-ink-300"><Instagram className="w-4 h-4" /></div>}
                      {p.mediaType === "VIDEO" && <Video className="absolute top-1 right-1 w-3 h-3 text-white drop-shadow" />}
                      {sel && <span className="absolute inset-0 bg-pink-500/15 flex items-center justify-center"><Check className="w-5 h-5 text-white drop-shadow" /></span>}
                    </button>
                  );
                })}
              </div>
              {/* Three outcomes, three messages. The old single line claimed a
                  missing permission for ALL of them, including the two that are
                  not errors at all. */}
              {postsState === "loading" && (
                <p className="text-[11px] text-ink-400 mt-1.5 flex items-center gap-1.5"><Loader2 className="w-3 h-3 animate-spin" /> Loading your posts…</p>
              )}
              {postsState === "ready" && postsError && (
                <p className="text-[11px] text-amber-600 mt-1.5">Couldn&apos;t load posts: {postsError} You can still create an &ldquo;All&rdquo; rule.</p>
              )}
              {postsState === "ready" && !postsError && !posts.length && (
                <p className="text-[11px] text-ink-400 mt-1.5">This account hasn&apos;t posted yet. An &ldquo;All&rdquo; rule will cover every future post.</p>
              )}
            </div>
            <input className={`${inp} w-full`} placeholder="Trigger keyword (optional — blank = any comment)" value={ruleForm.keyword} onChange={e => setRuleForm({ ...ruleForm, keyword: e.target.value })} />
            <textarea className={`${inp} w-full`} rows={2} placeholder="DM message, e.g. Thanks for commenting! Here's your guide 📄" value={ruleForm.dmMessage} onChange={e => setRuleForm({ ...ruleForm, dmMessage: e.target.value })} />
            <div className="grid grid-cols-2 gap-2">
              <input className={inp} placeholder="Button label (optional, e.g. Download)" maxLength={20} value={ruleForm.buttonLabel} onChange={e => setRuleForm({ ...ruleForm, buttonLabel: e.target.value })} />
              <input className={inp} placeholder="Button link https://… (optional)" value={ruleForm.buttonUrl} onChange={e => setRuleForm({ ...ruleForm, buttonUrl: e.target.value.trim() })} />
            </div>
            <input className={`${inp} w-full`} placeholder="Public reply under the comment (optional, e.g. Sent you a DM! 📩)" value={ruleForm.publicReply} onChange={e => setRuleForm({ ...ruleForm, publicReply: e.target.value })} />

            {/* Follow-to-unlock gate */}
            <div className="rounded-control bg-canvas border border-line p-2.5 space-y-2">
              <label className="flex items-center gap-2 text-xs font-semibold text-ink-700 cursor-pointer">
                <input type="checkbox" className="accent-brand-700" checked={ruleForm.requireFollow} onChange={e => setRuleForm({ ...ruleForm, requireFollow: e.target.checked })} />
                🔒 Require a follow before sending the link
              </label>
              {ruleForm.requireFollow && <>
                <textarea className={`${inp} w-full`} rows={2} placeholder="Follow prompt, e.g. Almost there! Follow us, then tap “I've followed” to unlock your guide 🎁" value={ruleForm.followPrompt} onChange={e => setRuleForm({ ...ruleForm, followPrompt: e.target.value })} />
                <p className="text-[11px] text-ink-400">We DM a “Visit profile” + “I&apos;ve followed ✅” button. On tap we re-check the follow and then send the link above. Verified blocking needs Meta App Review (<code className="font-mono">is_user_follow_business</code>); until then we trust the tap.</p>
              </>}
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              <label className="flex items-center gap-1.5 text-xs text-ink-600 cursor-pointer"><input type="checkbox" className="accent-brand-700" checked={ruleForm.enabled} onChange={e => setRuleForm({ ...ruleForm, enabled: e.target.checked })} /> enabled</label>
              <div className="flex-1" />
              <button onClick={saveRule} disabled={ruleBusy} className="px-4 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">{ruleBusy ? "Saving…" : "Save rule"}</button>
              <button onClick={() => setRuleForm(null)} className="px-2 py-1.5 text-xs font-semibold text-ink-400 hover:text-ink-900">Cancel</button>
            </div>
            {msg && <p className="text-xs text-red-500">{msg}</p>}
          </div>
        )}
      </div>
    </section>
  );
}

// ── Facebook Messenger Pages (connect a Page to auto-reply to DMs) ─────────────
const EMPTY_FB_PAGE = { id: undefined as string | undefined, name: "", pageId: "", token: "", agentId: "", kbTag: "", active: true, isDefault: false };

// Comment-to-DM rules (ManyChat-style: multiple rules, per-post targeting). No
// follow-gate — Facebook Pages have no is_user_follow_business comment flow.
type FbCommentRule = {
  id?: string; channelId: string | null; name: string; enabled: boolean;
  postId: string | null; postCaption: string | null; postPermalink: string | null; postThumbnail: string | null;
  keyword: string; dmMessage: string; buttonLabel: string; buttonUrl: string; publicReply: string; matchCount?: number;
};
type FbPost = { id: string; caption: string; permalink: string; thumbnail: string; mediaType: string; timestamp: string };
const BLANK_FB_RULE: FbCommentRule = { channelId: null, name: "", enabled: true, postId: null, postCaption: null, postPermalink: null, postThumbnail: null, keyword: "", dmMessage: "", buttonLabel: "", buttonUrl: "", publicReply: "" };

function MessengerCard() {
  const ask = useConfirm();
  const [pages, setPages] = useState<ChannelRow[]>([]);
  const [form, setForm] = useState<typeof EMPTY_FB_PAGE | null>(null);
  // Connect/save outcomes are not all failures: a saved-but-degraded Page has to
  // look different from a clean success and from an error.
  const [msgTone, setMsgTone] = useState<"error" | "ok" | "warn">("error");
  const [connecting, setConnecting] = useState(false);
  // Held only for the length of a Page choice, so picking needs no second login.
  const [fbToken, setFbToken] = useState<string | null>(null);
  const [pagePick, setPagePick] = useState<{ id: string; name: string }[] | null>(null);
  const [agents, setAgents] = useState<{ id: string; name: string }[]>([]);
  const [kbTags, setKbTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  // Comment-to-DM rules
  const [rules, setRules] = useState<FbCommentRule[]>([]);
  const [posts, setPosts] = useState<FbPost[]>([]);
  const [postsState, setPostsState] = useState<"loading" | "ready">("loading");
  const [postsError, setPostsError] = useState<string | null>(null);
  const [ruleForm, setRuleForm] = useState<FbCommentRule | null>(null);
  const [pickAccount, setPickAccount] = useState(false);
  const [ruleBusy, setRuleBusy] = useState(false);
  const loadRules = useCallback(() => { fetch("/api/admin/fb-comment-rules").then(r => r.json()).then(d => setRules(d.rules ?? [])).catch(() => {}); }, []);

  const load = useCallback(async () => {
    const d = await fetch("/api/admin/channels").then(r => r.json()).catch(() => ({ channels: [] }));
    setPages((d.channels ?? []).filter((c: ChannelRow) => c.kind === "messenger"));
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadRules(); }, [loadRules]);
  useEffect(() => { fetch("/api/admin/ai/agents").then(r => r.json()).then(d => setAgents((d.agents ?? []).map((a: { id: string; name: string }) => ({ id: a.id, name: a.name })))).catch(() => {}); }, []);
  useEffect(() => { fetchKbTags().then(setKbTags); }, []);
  // Load the post grid for the Page the rule editor is targeting (only when the
  // editor opens or the Page changes — so it won't refetch on every keystroke).
  const editorChannel = ruleForm ? (ruleForm.channelId ?? "") : null;
  useEffect(() => {
    if (editorChannel === null) return;
    const qs = editorChannel ? `?channelId=${encodeURIComponent(editorChannel)}` : "";
    setPosts([]); setPostsError(null); setPostsState("loading");
    fetch(`/api/admin/fb-posts${qs}`)
      .then(r => r.json())
      .then(d => { setPosts(d.media ?? []); setPostsError(d.error ?? null); })
      .catch(() => setPostsError("Couldn't reach the server to load your posts."))
      .finally(() => setPostsState("ready"));
  }, [editorChannel]);

  async function save() {
    if (!form) return;
    if (!form.name.trim() || !form.pageId.trim()) { setMsg("Label and Facebook Page id are required."); return; }
    if (!form.id && !form.token.trim()) { setMsg("Page access token is required for a new Page."); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/channels/messenger", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...form, agentId: form.agentId || null, kbTag: form.kbTag || null }) });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || "Save failed");
      else if (d.webhook && !d.webhook.ok) { setMsg(`Saved, but Meta refused the webhook subscription: ${d.webhook.detail}. Messages won't arrive until this is fixed — check the Page token's permissions (pages_messaging).`); load(); }
      else { setForm(null); load(); }
    } finally { setBusy(false); }
  }
  async function remove(id: string) {
    if (!(await ask({
      title: "Remove this Facebook Page?", tone: "danger", confirmLabel: "Remove Page",
      message: "Its conversations stay in Live Chat, but the app stops replying to comments and messages on it. You will need the Page access token again to reconnect.",
    }))) return;
    await fetch("/api/admin/channels", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
    closeIfDeleted(setForm, id);
    load();
  }

  async function saveRule() {
    if (!ruleForm) return;
    if (!ruleForm.dmMessage.trim()) { setMsg("DM message is required"); return; }
    setRuleBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/fb-comment-rules", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ruleForm) });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || "Save failed");
      else { setRuleForm(null); loadRules(); }
    } finally { setRuleBusy(false); }
  }
  async function toggleRule(r: FbCommentRule) {
    await fetch("/api/admin/fb-comment-rules", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...r, enabled: !r.enabled }) }).catch(() => {});
    loadRules();
  }
  async function delRule(id?: string) {
    if (!id || !(await ask({
      title: "Delete this comment rule?", tone: "danger", confirmLabel: "Delete rule",
      message: "Comments matching it stop getting a reply or a DM.",
    }))) return;
    await fetch("/api/admin/fb-comment-rules", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) }).catch(() => {});
    closeIfDeleted(setRuleForm, id);
    loadRules();
  }

  // Facebook Login for Business → one POST. The popup hands back a short-lived
  // USER token; the server upgrades it, derives each Page's own token and
  // subscribes the Page. Page tokens never touch the browser.
  async function connectWithFacebook(pageId?: string) {
    setMsg(null);
    if (!facebookSignupReady()) {
      setMsgTone("error"); setMsg(`Facebook connect isn't switched on for this deployment yet — missing ${facebookSignupMissing().join(" + ")}. Use “Add Page” meanwhile.`);
      return;
    }
    setConnecting(true);
    try {
      // Re-use the token from the first popup when the admin is choosing a Page,
      // so picking costs no second sign-in.
      const token = pageId ? fbToken : (await launchFacebookSignup()).token;
      if (!token) { setMsgTone("error"); setMsg("That Page choice expired. Click Connect with Facebook again."); return; }
      if (!pageId) setFbToken(token);

      const d = await fetch("/api/admin/onboarding/messenger", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, ...(pageId ? { pageId } : {}) }),
      }).then(r => r.json());

      // Several Pages on this login — ask which one rather than guessing.
      if (d.needsPageChoice) { setPagePick(d.pages ?? []); return; }
      setPagePick(null);
      setFbToken(null);
      if (!d.success) { setMsgTone("error"); setMsg(d.error || "Couldn't connect the Page."); return; }
      // A degraded connect is NOT a clean one: DMs work, comment rules cannot.
      setMsgTone(d.webhook?.degraded ? "warn" : "ok");
      setMsg(d.webhook?.degraded ? d.webhook.detail : `${d.channel?.name ?? "Page"} is connected and receiving.`);
      load();
    } catch (e) {
      setMsgTone("error"); setMsg(e instanceof Error ? e.message : "Couldn't connect the Page.");
    } finally { setConnecting(false); }
  }

  const editorRef = useRevealOnOpen(!!form);
  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-xs font-bold text-slate-400 uppercase flex items-center gap-1.5"><Facebook className="w-3.5 h-3.5 text-blue-600" /> Facebook Messenger</p>
          <p className="text-xs text-slate-500 mt-0.5">Connect a Facebook Page to auto-reply to Messenger DMs with your AI — within Meta&apos;s rules (24-hour window, no cold messages). Page DMs land in the same Live Chat inbox.</p>
        </div>
        <div className="shrink-0 flex items-center gap-2">
          <button onClick={() => connectWithFacebook()} disabled={connecting} className="px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5">
            {connecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Facebook className="w-3.5 h-3.5" />} Connect with Facebook
          </button>
          {/* Kept for the cases the popup can't serve: a deployment without the
              Messenger login configuration, or a Page token issued elsewhere. */}
          <button onClick={() => { setForm({ ...EMPTY_FB_PAGE }); setMsg(null); }} className="px-3 py-1.5 rounded-control bg-white border border-line hover:bg-canvas text-ink-700 text-xs font-semibold flex items-center gap-1.5"><Plus className="w-3.5 h-3.5" /> Add Page</button>
        </div>
      </div>

      {/* Connect outcomes render HERE, at card level. They used to be inside the
          {form && …} block, so a failure with no form open set a message that was
          never displayed — the Facebook flow could fail with a precise diagnostic
          and the screen just sat there unchanged. */}
      {msg && (
        <p className={`text-xs rounded-control px-3 py-2 ${
          msgTone === "ok" ? "bg-brand-50 text-brand-700"
          : msgTone === "warn" ? "bg-amber-50 text-amber-800"
          : "bg-red-50 text-red-700"}`}>{msg}</p>
      )}

      {/* Several Pages on this login. Asking beats guessing: connecting the wrong
          Page means DMs arriving for an audience nobody is watching. */}
      {pagePick && (
        <div className="border border-brand-200 bg-brand-50/40 rounded-control p-3 space-y-2">
          <p className="text-xs font-bold text-ink-900">Which Page should we connect?</p>
          <p className="text-[11px] text-ink-500">Facebook gave us access to {pagePick.length} Pages. Picking one needs no second sign-in.</p>
          <div className="space-y-1.5">
            {pagePick.map(pg => (
              <button key={pg.id} onClick={() => connectWithFacebook(pg.id)} disabled={connecting}
                className="w-full text-left px-3 py-2 rounded-control bg-white border border-line hover:border-brand-500 disabled:opacity-50 flex items-center gap-2.5">
                <Facebook className="w-4 h-4 text-blue-600 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-ink-900 truncate">{pg.name}</span>
                  <span className="block text-[11px] text-ink-400 font-mono truncate">page {pg.id}</span>
                </span>
              </button>
            ))}
          </div>
          <button onClick={() => { setPagePick(null); setFbToken(null); }} className="text-[11px] font-semibold text-ink-400 hover:text-ink-600">Cancel</button>
        </div>
      )}

      {pages.map(c => (
        <div key={c.id} className="flex items-center gap-3 border border-line rounded-control px-3 py-2.5">
          <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0"><Facebook className="w-4 h-4" /></div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink-900 truncate">{c.name}{c.isDefault && <span className="text-[10px] font-bold text-brand-700"> · DEFAULT</span>}{!c.active && <span className="text-[10px] font-bold text-red-500"> · OFF</span>}</p>
            <p className="text-[11px] text-ink-400 font-mono truncate">page {c.pageId} · {c.agentId ? `AI: ${agents.find(a => a.id === c.agentId)?.name ?? "custom"}` : "AI: global default"}</p>
          </div>
          <button onClick={() => { setForm({ id: c.id, name: c.name, pageId: c.pageId ?? "", token: "", agentId: c.agentId ?? "", kbTag: c.kbTag ?? "", active: c.active, isDefault: c.isDefault }); setMsg(null); }}
            className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0">Edit</button>
          <button onClick={() => remove(c.id)} className="p-1.5 text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-lg shrink-0"><Trash2 className="w-4 h-4" /></button>
        </div>
      ))}

      {form && (
        <div ref={editorRef} className="border-2 border-blue-500/30 rounded-control p-3 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <input className={inp} placeholder="Label, e.g. Main Page" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
            <input className={inp} placeholder="Facebook Page ID" value={form.pageId} onChange={e => setForm({ ...form, pageId: e.target.value.trim() })} />
          </div>
          <input className={`${inp} w-full font-mono`} placeholder={form.id ? "Page access token — leave blank to keep the current one" : "Page access token (pages_messaging)"} value={form.token} onChange={e => setForm({ ...form, token: e.target.value.trim() })} />
          <div className="grid grid-cols-2 gap-2">
            <select className={inp} value={form.agentId} onChange={e => setForm({ ...form, agentId: e.target.value })} title="Default AI persona for this Page">
              <option value="">AI persona: global default</option>
              {agents.map(a => <option key={a.id} value={a.id}>AI persona: {a.name}</option>)}
            </select>
            <select className={inp} value={form.kbTag} onChange={e => setForm({ ...form, kbTag: e.target.value })} title="AI on this Page answers from KB docs with this tag first, falling back to the full knowledge base. Tag docs in the AI Knowledge Base tab.">
              <option value="">Knowledge: global (all docs)</option>
              {kbTags.map(t => <option key={t} value={t}>Knowledge: {t}</option>)}
              {form.kbTag && !kbTags.includes(form.kbTag) && <option value={form.kbTag}>Knowledge: {form.kbTag}</option>}
            </select>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <label className="flex items-center gap-1.5 text-xs text-ink-600 cursor-pointer"><input type="checkbox" className="accent-brand-700" checked={form.isDefault} onChange={e => setForm({ ...form, isDefault: e.target.checked })} /> default for sends</label>
            <label className="flex items-center gap-1.5 text-xs text-ink-600 cursor-pointer"><input type="checkbox" className="accent-brand-700" checked={form.active} onChange={e => setForm({ ...form, active: e.target.checked })} /> active</label>
            <div className="flex-1" />
            <button onClick={save} disabled={busy} className="px-4 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">{busy ? "Saving…" : "Save Page"}</button>
            <button onClick={() => setForm(null)} className="px-2 py-1.5 text-xs font-semibold text-ink-400 hover:text-ink-900">Cancel</button>
          </div>
        </div>
      )}
      {!pages.length && !form && <p className="text-xs text-ink-400">No Facebook Pages connected yet. Subscribe your Page to the <code className="font-mono">messenger</code> webhook at <code className="font-mono">/api/webhooks/messenger</code>.</p>}

      {/* Comment-to-DM automation (ManyChat-style: multiple rules + per-post targeting) */}
      <div className="border-t border-line pt-3 mt-1 space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-xs font-bold text-slate-400 uppercase flex items-center gap-1.5"><MessageCircle className="w-3.5 h-3.5" /> Comment-to-DM automation</p>
          <button onClick={() => { setMsg(null); if (pages.length > 1) { setRuleForm(null); setPickAccount(true); } else { setPickAccount(false); setRuleForm({ ...BLANK_FB_RULE, channelId: pages[0]?.id ?? null }); } }} className="shrink-0 px-3 py-1.5 rounded-control bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1.5"><Plus className="w-3.5 h-3.5" /> New rule</button>
        </div>
        <p className="text-[11px] text-ink-400">When someone comments on a post, send them ONE private DM (Meta allows a single reply per comment). Target a specific post or all posts, gate by a keyword, and attach a link button — like ManyChat.</p>

        {rules.map(r => {
          const post = posts.find(p => p.id === r.postId);
          const thumb = r.postThumbnail || post?.thumbnail;
          return (
            <div key={r.id} className="flex items-center gap-3 border border-line rounded-control px-3 py-2.5">
              {thumb
                ? <img src={thumb} alt="" className="w-10 h-10 rounded-lg object-cover shrink-0" />
                : <div className="w-10 h-10 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0"><MessageCircle className="w-4 h-4" /></div>}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-ink-900 truncate">{r.name || (r.keyword ? `“${r.keyword}”` : "Any comment")}{pages.length > 1 && r.channelId && <span className="text-[10px] font-bold text-blue-600"> · {pages.find(c => c.id === r.channelId)?.name ?? "Page"}</span>}{!r.enabled && <span className="text-[10px] font-bold text-red-500"> · OFF</span>}</p>
                <p className="text-[11px] text-ink-400 truncate">{r.postId ? `Post: ${(r.postCaption || post?.caption || r.postId).slice(0, 38) || r.postId}` : "All posts"} · {r.keyword ? `keyword “${r.keyword}”` : "any comment"}{r.buttonUrl ? " · 🔗 button" : ""} · {r.matchCount ?? 0} sent</p>
              </div>
              <label className="flex items-center gap-1 text-[11px] text-ink-500 cursor-pointer shrink-0"><input type="checkbox" className="accent-blue-600" checked={r.enabled} onChange={() => toggleRule(r)} /> on</label>
              <button onClick={() => { setRuleForm({ ...r, name: r.name ?? "", keyword: r.keyword ?? "", buttonLabel: r.buttonLabel ?? "", buttonUrl: r.buttonUrl ?? "", publicReply: r.publicReply ?? "" }); setMsg(null); }} className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0">Edit</button>
              <button onClick={() => delRule(r.id)} className="p-1.5 text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-lg shrink-0"><Trash2 className="w-4 h-4" /></button>
            </div>
          );
        })}
        {!rules.length && !ruleForm && !pickAccount && <p className="text-xs text-ink-400">No comment rules yet — create one to turn post comments into DMs.</p>}

        {/* Step 1: pick the Page so posts are never mixed across Pages. */}
        {pickAccount && (
          <div className="border-2 border-blue-500/30 rounded-control p-3 space-y-2">
            <p className="text-xs font-bold text-ink-700">Which Facebook Page is this rule for?</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {pages.map(c => (
                <button key={c.id} type="button" onClick={() => { setRuleForm({ ...BLANK_FB_RULE, channelId: c.id }); setPickAccount(false); }}
                  className="flex items-center gap-2 border border-line rounded-control px-3 py-2 text-left hover:border-blue-500 hover:bg-blue-50 transition-colors">
                  <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0"><Facebook className="w-4 h-4" /></div>
                  <div className="min-w-0"><p className="text-sm font-semibold text-ink-900 truncate">{c.name}</p><p className="text-[10px] text-ink-400 font-mono truncate">{c.pageId}</p></div>
                </button>
              ))}
            </div>
            <button onClick={() => setPickAccount(false)} className="px-2 py-1.5 text-xs font-semibold text-ink-400 hover:text-ink-900">Cancel</button>
          </div>
        )}

        {ruleForm && (
          <div className="border-2 border-blue-500/30 rounded-control p-3 space-y-2">
            {pages.length > 1 && (
              <div className="flex items-center gap-2 text-xs">
                <span className="px-2 py-1 rounded-control bg-blue-50 text-blue-600 font-bold flex items-center gap-1"><Facebook className="w-3.5 h-3.5" /> {pages.find(c => c.id === ruleForm.channelId)?.name ?? "Page"}</span>
                <button type="button" onClick={() => { setRuleForm(null); setPickAccount(true); }} className="text-ink-400 hover:text-ink-900 font-semibold">Change Page</button>
              </div>
            )}
            <input className={`${inp} w-full`} placeholder="Rule name (internal)" value={ruleForm.name} onChange={e => setRuleForm({ ...ruleForm, name: e.target.value })} />
            <div>
              <p className="text-[11px] font-bold text-ink-500 mb-1.5">Target post {pages.length > 1 && ruleForm.channelId && <span className="text-ink-400 font-normal">· {pages.find(c => c.id === ruleForm.channelId)?.name}</span>}</p>
              <div className="grid grid-cols-5 sm:grid-cols-6 gap-1.5 max-h-60 overflow-y-auto pr-0.5">
                <button type="button" onClick={() => setRuleForm({ ...ruleForm, postId: null, postCaption: null, postPermalink: null, postThumbnail: null })}
                  className={`aspect-square rounded-lg flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold border transition-colors ${!ruleForm.postId ? "ring-2 ring-blue-500 border-blue-500 text-blue-600 bg-blue-50" : "border-line text-ink-500 hover:bg-canvas"}`}>
                  <Facebook className="w-4 h-4" /> All
                </button>
                {posts.map(p => {
                  const sel = ruleForm.postId === p.id;
                  return (
                    <button type="button" key={p.id} title={p.caption || "(no caption)"} onClick={() => setRuleForm({ ...ruleForm, postId: p.id, postCaption: p.caption, postPermalink: p.permalink, postThumbnail: p.thumbnail })}
                      className={`relative aspect-square rounded-lg overflow-hidden border transition-all ${sel ? "ring-2 ring-blue-500 border-blue-500" : "border-line hover:opacity-90"}`}>
                      {p.thumbnail
                        ? <img src={p.thumbnail} alt="" className="w-full h-full object-cover" />
                        : <div className="w-full h-full bg-canvas flex items-center justify-center text-ink-300"><Facebook className="w-4 h-4" /></div>}
                      {sel && <span className="absolute inset-0 bg-blue-500/15 flex items-center justify-center"><Check className="w-5 h-5 text-white drop-shadow" /></span>}
                    </button>
                  );
                })}
              </div>
              {postsState === "loading" && (
                <p className="text-[11px] text-ink-400 mt-1.5 flex items-center gap-1.5"><Loader2 className="w-3 h-3 animate-spin" /> Loading your posts…</p>
              )}
              {postsState === "ready" && postsError && (
                <p className="text-[11px] text-amber-600 mt-1.5">Couldn&apos;t load posts: {postsError} You can still create an &ldquo;All&rdquo; rule.</p>
              )}
              {postsState === "ready" && !postsError && !posts.length && (
                <p className="text-[11px] text-ink-400 mt-1.5">This Page hasn&apos;t posted yet. An &ldquo;All&rdquo; rule will cover every future post.</p>
              )}
            </div>
            <input className={`${inp} w-full`} placeholder="Trigger keyword (optional — blank = any comment)" value={ruleForm.keyword} onChange={e => setRuleForm({ ...ruleForm, keyword: e.target.value })} />
            <textarea className={`${inp} w-full`} rows={2} placeholder="DM message, e.g. Thanks for commenting! Here's your guide 📄" value={ruleForm.dmMessage} onChange={e => setRuleForm({ ...ruleForm, dmMessage: e.target.value })} />
            <div className="grid grid-cols-2 gap-2">
              <input className={inp} placeholder="Button label (optional, e.g. Download)" maxLength={20} value={ruleForm.buttonLabel} onChange={e => setRuleForm({ ...ruleForm, buttonLabel: e.target.value })} />
              <input className={inp} placeholder="Button link https://… (optional)" value={ruleForm.buttonUrl} onChange={e => setRuleForm({ ...ruleForm, buttonUrl: e.target.value.trim() })} />
            </div>
            <input className={`${inp} w-full`} placeholder="Public reply under the comment (optional, e.g. Sent you a DM! 📩)" value={ruleForm.publicReply} onChange={e => setRuleForm({ ...ruleForm, publicReply: e.target.value })} />

            <div className="flex items-center gap-3 flex-wrap">
              <label className="flex items-center gap-1.5 text-xs text-ink-600 cursor-pointer"><input type="checkbox" className="accent-blue-600" checked={ruleForm.enabled} onChange={e => setRuleForm({ ...ruleForm, enabled: e.target.checked })} /> enabled</label>
              <div className="flex-1" />
              <button onClick={saveRule} disabled={ruleBusy} className="px-4 py-1.5 rounded-control bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold disabled:opacity-60">{ruleBusy ? "Saving…" : "Save rule"}</button>
              <button onClick={() => setRuleForm(null)} className="px-2 py-1.5 text-xs font-semibold text-ink-400 hover:text-ink-900">Cancel</button>
            </div>
            {msg && <p className="text-xs text-red-500">{msg}</p>}
          </div>
        )}
      </div>
    </section>
  );
}

// ── Website web-chat widget (embed a live chat bubble on any site) ────────────
type WcCfg = { color?: string; title?: string; welcome?: string; position?: "right" | "left"; iconUrl?: string; logoFit?: "cover" | "contain"; badgeColor?: string; logoScale?: number; offsetSide?: number; offsetBottom?: number };
type WcRow = ChannelRow & { siteKey?: string | null; allowedOrigins?: string[]; widgetConfig?: WcCfg };
type WcForm = { id?: string; name: string; origins: string; active: boolean; agentId: string; kbTag: string; color: string; title: string; welcome: string; position: "right" | "left"; iconUrl: string; logoFit: "cover" | "contain"; badgeColor: string; logoScale: number; offsetSide: string; offsetBottom: string };
const BLANK_WC: WcForm = { name: "", origins: "", active: true, agentId: "", kbTag: "", color: "#0f7a4d", title: "Chat with us", welcome: "", position: "right", iconUrl: "", logoFit: "cover", badgeColor: "#ffffff", logoScale: 100, offsetSide: "", offsetBottom: "" };

function WebchatCard() {
  const ask = useConfirm();
  const [list, setList] = useState<WcRow[]>([]);
  const [form, setForm] = useState<WcForm | null>(null);
  const [agents, setAgents] = useState<{ id: string; name: string }[]>([]);
  const [kbTags, setKbTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [iconBusy, setIconBusy] = useState(false);
  const iconRef = useRef<HTMLInputElement | null>(null);
  const origin = typeof window !== "undefined" ? window.location.origin : "";

  // Upload a launcher icon image → public URL → stored in the widget config.
  async function uploadIcon(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !form) return;
    setIconBusy(true); setMsg(null);
    try {
      const fd = new FormData(); fd.append("file", file);
      const up = await fetch("/api/upload", { method: "POST", body: fd }).then(r => r.json()).catch(() => ({}));
      if (up.url) setForm(f => (f ? { ...f, iconUrl: up.url } : f));
      else setMsg(up.error || "Icon upload failed");
    } finally { setIconBusy(false); }
  }

  const load = useCallback(async () => {
    const d = await fetch("/api/admin/channels").then(r => r.json()).catch(() => ({ channels: [] }));
    setList((d.channels ?? []).filter((c: WcRow) => c.kind === "webchat"));
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { fetch("/api/admin/ai/agents").then(r => r.json()).then(d => setAgents((d.agents ?? []).map((a: { id: string; name: string }) => ({ id: a.id, name: a.name })))).catch(() => {}); }, []);
  useEffect(() => { fetchKbTags().then(setKbTags); }, []);

  const snippet = (siteKey: string) => `<script src="${origin}/api/widget/${siteKey}/loader.js" async></script>`;
  function copy(text: string, key: string) { navigator.clipboard?.writeText(text); setCopied(key); setTimeout(() => setCopied(c => (c === key ? null : c)), 1500); }

  async function save() {
    if (!form) return;
    if (!form.name.trim()) { setMsg("Give this widget a name."); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await fetch("/api/admin/channels/webchat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: form.id, name: form.name, allowedOrigins: form.origins, active: form.active, agentId: form.agentId || null, kbTag: form.kbTag || null, widgetConfig: { color: form.color, title: form.title, welcome: form.welcome, position: form.position, iconUrl: form.iconUrl, logoFit: form.logoFit, badgeColor: form.badgeColor, logoScale: form.logoScale, ...(form.offsetSide.trim() !== "" ? { offsetSide: Number(form.offsetSide) } : {}), ...(form.offsetBottom.trim() !== "" ? { offsetBottom: Number(form.offsetBottom) } : {}) } }) });
      const d = await res.json();
      if (!res.ok) setMsg(d.error || "Save failed"); else { setForm(null); load(); }
    } finally { setBusy(false); }
  }
  async function remove(id: string) {
    if (!(await ask({
      title: "Remove this web-chat widget?", tone: "danger", confirmLabel: "Remove widget",
      message: "The embed snippet already on the site stops working, so the chat bubble disappears for visitors.",
    }))) return;
    await fetch("/api/admin/channels", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
    closeIfDeleted(setForm, id);
    load();
  }

  const editorRef = useRevealOnOpen(!!form);
  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-xs font-bold text-slate-400 uppercase flex items-center gap-1.5"><MessageSquare className="w-3.5 h-3.5 text-brand-600" /> Website web chat</p>
          <p className="text-xs text-slate-500 mt-0.5">Add a live-chat bubble to your website with one line of code. Visitor chats land in the same Live Chat inbox and your AI replies instantly.</p>
        </div>
        <button onClick={() => { setForm({ ...BLANK_WC }); setMsg(null); }} className="shrink-0 px-3 py-1.5 rounded-control bg-white border border-line hover:bg-canvas text-ink-700 text-xs font-bold flex items-center gap-1.5"><Plus className="w-3.5 h-3.5" /> New widget</button>
      </div>

      {list.map(c => (
        <div key={c.id} className="border border-line rounded-control px-3 py-2.5 space-y-2">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-brand-50 text-brand-600 flex items-center justify-center shrink-0"><MessageSquare className="w-4 h-4" /></div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-ink-900 truncate">{c.name}{!c.active && <span className="text-[10px] font-bold text-red-500"> · OFF</span>}</p>
              <p className="text-[11px] text-ink-400 truncate">{(c.allowedOrigins && c.allowedOrigins.length) ? c.allowedOrigins.join(", ") : "any origin (lock this down by adding your domains)"}</p>
            </div>
            <button onClick={() => { const w = c.widgetConfig ?? {}; setForm({ id: c.id, name: c.name, origins: (c.allowedOrigins ?? []).join("\n"), active: c.active, agentId: c.agentId ?? "", kbTag: c.kbTag ?? "", color: w.color || "#0f7a4d", title: w.title || "Chat with us", welcome: w.welcome || "", position: w.position === "left" ? "left" : "right", iconUrl: w.iconUrl || "", logoFit: w.logoFit === "contain" ? "contain" : "cover", badgeColor: w.badgeColor || "#ffffff", logoScale: typeof w.logoScale === "number" ? w.logoScale : 100, offsetSide: w.offsetSide != null ? String(w.offsetSide) : "", offsetBottom: w.offsetBottom != null ? String(w.offsetBottom) : "" }); setMsg(null); }} className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas shrink-0">Edit</button>
            <button onClick={() => remove(c.id)} className="p-1.5 text-ink-400 hover:text-red-600 hover:bg-red-50 rounded-lg shrink-0"><Trash2 className="w-4 h-4" /></button>
          </div>
          {c.siteKey && (
            <div className="flex items-center gap-2">
              <code className="flex-1 min-w-0 truncate bg-canvas border border-line rounded-control px-2.5 py-1.5 text-[11px] font-mono text-ink-700">{snippet(c.siteKey)}</code>
              <button onClick={() => copy(snippet(c.siteKey!), c.id)} className="shrink-0 px-2.5 py-1.5 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas flex items-center gap-1">
                {copied === c.id ? <><Check className="w-3.5 h-3.5 text-emerald-600" /> Copied</> : <><Copy className="w-3.5 h-3.5" /> Copy</>}
              </button>
            </div>
          )}
        </div>
      ))}

      {form && (
        <div ref={editorRef} className="border-2 border-brand-700/30 rounded-control p-3 space-y-2">
          <input className={`${inp} w-full`} placeholder="Widget name, e.g. Marketing site" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
          <div>
            <p className="text-[11px] font-bold text-slate-400 uppercase mb-1">Allowed website origins (one per line — blank = allow anywhere)</p>
            <textarea className={`${inp} w-full resize-none font-mono text-xs`} rows={3} placeholder={"https://www.yoursite.com\nhttps://shop.yoursite.com"} value={form.origins} onChange={e => setForm({ ...form, origins: e.target.value })} />
          </div>

          {/* ── AI ── */}
          <div className="grid grid-cols-2 gap-2">
            <select className={inp} value={form.agentId} onChange={e => setForm({ ...form, agentId: e.target.value })} title="Default AI persona for this widget">
              <option value="">AI persona: global default</option>
              {agents.map(a => <option key={a.id} value={a.id}>AI persona: {a.name}</option>)}
            </select>
            <select className={inp} value={form.kbTag} onChange={e => setForm({ ...form, kbTag: e.target.value })} title="AI on this widget answers from KB docs with this tag first, falling back to the full knowledge base. Tag docs in the AI Knowledge Base tab.">
              <option value="">Knowledge: global (all docs)</option>
              {kbTags.map(t => <option key={t} value={t}>Knowledge: {t}</option>)}
              {form.kbTag && !kbTags.includes(form.kbTag) && <option value={form.kbTag}>Knowledge: {form.kbTag}</option>}
            </select>
          </div>

          {/* ── Appearance ── */}
          <p className="text-[11px] font-bold text-slate-400 uppercase pt-1">Appearance</p>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex items-center gap-2 text-xs text-ink-600 border border-line rounded-control px-2.5 py-1.5">
              <span className="shrink-0">Brand colour</span>
              <input type="color" className="w-7 h-7 rounded cursor-pointer bg-transparent border-0 p-0" value={/^#[0-9a-fA-F]{6}$/.test(form.color) ? form.color : "#0f7a4d"} onChange={e => setForm({ ...form, color: e.target.value })} />
              <input className={`${inp} flex-1 font-mono text-xs`} maxLength={7} value={form.color} onChange={e => setForm({ ...form, color: e.target.value })} />
            </label>
            <select className={inp} value={form.position} onChange={e => setForm({ ...form, position: e.target.value as "right" | "left" })}>
              <option value="right">Bottom-right</option>
              <option value="left">Bottom-left</option>
            </select>
          </div>
          {/* Bubble offsets — lift/shift the launcher clear of the site's own floating
              buttons (scroll-to-top, call widget). Blank = defaults (20px / 20px). */}
          <div className="grid grid-cols-2 gap-2">
            <label className="flex items-center gap-2 text-xs text-ink-600 border border-line rounded-control px-2.5 py-1.5">
              <span className="shrink-0">Gap from bottom</span>
              <input type="number" min={0} max={600} className={`${inp} flex-1 text-xs !py-1`} placeholder="20" value={form.offsetBottom} onChange={e => setForm({ ...form, offsetBottom: e.target.value })} />
              <span className="text-ink-400">px</span>
            </label>
            <label className="flex items-center gap-2 text-xs text-ink-600 border border-line rounded-control px-2.5 py-1.5">
              <span className="shrink-0">Gap from side</span>
              <input type="number" min={0} max={600} className={`${inp} flex-1 text-xs !py-1`} placeholder="20" value={form.offsetSide} onChange={e => setForm({ ...form, offsetSide: e.target.value })} />
              <span className="text-ink-400">px</span>
            </label>
          </div>
          <p className="text-[11px] text-ink-400 -mt-1">If the bubble covers your site&apos;s scroll-to-top or call button, raise &quot;Gap from bottom&quot; (e.g. 100).</p>
          <input className={`${inp} w-full`} maxLength={40} placeholder="Header title, e.g. AnalytixLabs Support" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} />
          <textarea className={`${inp} w-full resize-none`} rows={2} maxLength={300} placeholder="Welcome greeting shown when the chat opens (optional)" value={form.welcome} onChange={e => setForm({ ...form, welcome: e.target.value })} />
          {/* Chat-icon upload — upload your logo (e.g. WhatsApp) or leave blank for the default bubble */}
          <div className="flex items-center gap-2.5 border border-line rounded-control px-2.5 py-2">
            <span className="text-xs text-ink-600 shrink-0">Chat icon</span>
            <input ref={iconRef} type="file" accept="image/*" hidden onChange={uploadIcon} />
            <button onClick={() => iconRef.current?.click()} disabled={iconBusy} className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas disabled:opacity-60 flex items-center gap-1.5">
              {iconBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UploadCloud className="w-3.5 h-3.5" />} Upload logo
            </button>
            {form.iconUrl && <button onClick={() => setForm({ ...form, iconUrl: "" })} className="text-[11px] font-semibold text-ink-400 hover:text-red-600">Remove</button>}
            <span className="text-[11px] text-ink-400 truncate">{form.iconUrl ? "custom logo set" : "default chat bubble"}</span>
          </div>
          {form.iconUrl && (
            <label className="flex items-center gap-2 text-xs text-ink-600 cursor-pointer select-none" title="Crop fills a circle (may clip a non-square logo). Fit shows the whole logo, any shape.">
              <input type="checkbox" checked={form.logoFit === "contain"} onChange={e => setForm({ ...form, logoFit: e.target.checked ? "contain" : "cover" })} />
              Fit whole logo (don&apos;t crop) — for any logo shape
            </label>
          )}
          {form.iconUrl && form.logoFit === "contain" && (
            <div className="grid grid-cols-2 gap-2">
              <label className="flex items-center gap-2 text-xs text-ink-600 border border-line rounded-control px-2.5 py-1.5" title="How much of the circular button the logo fills. Above 100% zooms INTO the logo — use this when the logo file has its own built-in padding or bubble.">
                <span className="shrink-0">Logo size</span>
                <input type="range" min={30} max={200} step={5} className="flex-1 accent-brand-700" value={form.logoScale} onChange={e => setForm({ ...form, logoScale: Number(e.target.value) })} />
                <span className="text-ink-400 w-10 text-right">{form.logoScale}%</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-ink-600 border border-line rounded-control px-2.5 py-1.5" title="Colour of the circular block behind the logo">
                <span className="shrink-0">Circle colour</span>
                <input type="color" className="w-7 h-7 rounded cursor-pointer bg-transparent border-0 p-0" value={/^#[0-9a-fA-F]{6}$/.test(form.badgeColor) ? form.badgeColor : "#ffffff"} onChange={e => setForm({ ...form, badgeColor: e.target.value })} />
                <input className={`${inp} flex-1 font-mono text-xs`} maxLength={7} value={form.badgeColor} onChange={e => setForm({ ...form, badgeColor: e.target.value })} />
              </label>
            </div>
          )}
          {/* Live preview — the launcher and the chat panel as the site renders them */}
          {(() => {
            const brand = /^#[0-9a-fA-F]{3,6}$/.test(form.color) ? form.color : "#0f7a4d";
            const badge = /^#[0-9a-fA-F]{3,6}$/.test(form.badgeColor) ? form.badgeColor : "#ffffff";
            const scale = Math.min(200, Math.max(30, form.logoScale || 100));
            const contain = !!form.iconUrl && form.logoFit === "contain";
            const avatar = (cls: string, pct: number) => (
              <span className={`shrink-0 ${cls} rounded-full flex items-center justify-center text-white overflow-hidden`} style={{ background: form.iconUrl ? (contain ? badge : "transparent") : "rgba(255,255,255,.25)", boxShadow: "0 0 0 1px rgba(15,23,42,.08)" }}>
                {form.iconUrl ? <img src={form.iconUrl} alt="" style={contain ? { width: `${pct}%`, height: `${pct}%`, objectFit: "contain" } : { width: "100%", height: "100%", objectFit: "cover" }} /> : <MessageSquare className="w-3.5 h-3.5" />}
              </span>
            );
            return (
              <div className="rounded-control border border-line bg-slate-200/70 p-4">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wide mb-3">Live preview</p>
                <div className={`flex items-end gap-4 ${form.position === "left" ? "flex-row-reverse justify-end" : "justify-end"}`}>
                  <div className="w-[270px] rounded-2xl overflow-hidden shadow-xl bg-white border border-black/5">
                    <div className="px-3.5 py-3 flex items-center gap-2.5 text-white" style={{ background: brand }}>
                      {avatar("w-9 h-9", 84)}
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] font-bold truncate">{form.title || "Chat with us"}</p>
                        <p className="text-[10.5px] opacity-85 flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block" /> Typically replies instantly</p>
                      </div>
                      <span className="opacity-85 text-lg leading-none">&times;</span>
                    </div>
                    <div className="bg-[#f5f6f8] px-3 py-3 space-y-2">
                      <div className="flex items-end gap-1.5">
                        {avatar("w-6 h-6", 84)}
                        <div className="bg-white text-ink-900 text-[12px] leading-snug rounded-2xl rounded-bl-[4px] px-3 py-2 shadow-sm max-w-[75%]">{form.welcome || "Hi! How can we help you today?"}</div>
                      </div>
                      <div className="flex justify-end">
                        <div className="text-white text-[12px] leading-snug rounded-2xl rounded-br-[4px] px-3 py-2 shadow-sm max-w-[75%]" style={{ background: brand }}>Hi! I&apos;d like to know more.</div>
                      </div>
                    </div>
                    <div className="px-3 py-2 bg-white border-t border-line flex items-center gap-2">
                      <span className="flex-1 text-[11px] text-ink-400 bg-canvas border border-line rounded-full px-3 py-1.5">Type a message...</span>
                      <span className="w-7 h-7 rounded-full shrink-0 flex items-center justify-center text-white text-[10px]" style={{ background: brand }}>&#10148;</span>
                    </div>
                  </div>
                  <span className="shrink-0 w-[60px] h-[60px] rounded-full flex items-center justify-center overflow-hidden" style={{ background: form.iconUrl ? (contain ? badge : "transparent") : brand, boxShadow: "0 6px 20px rgba(15,23,42,.18), 0 0 0 1px rgba(15,23,42,.06)" }}>
                    {form.iconUrl ? <img src={form.iconUrl} alt="" style={contain ? { width: `${scale}%`, height: `${scale}%`, objectFit: "contain", flexShrink: 0, maxWidth: "none", maxHeight: "none" } : { width: "100%", height: "100%", objectFit: "cover", borderRadius: "50%" }} /> : <MessageSquare className="w-6 h-6 text-white" />}
                  </span>
                </div>
                <p className="text-[10px] text-slate-400 mt-2 text-right">{form.position === "left" ? "bottom-left" : "bottom-right"} · gap {form.offsetBottom || "20"}px &uarr; {form.offsetSide || "20"}px &rarr;</p>
              </div>
            );
          })()}

          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-ink-600 cursor-pointer"><input type="checkbox" className="accent-brand-700" checked={form.active} onChange={e => setForm({ ...form, active: e.target.checked })} /> active</label>
            <div className="flex-1" />
            <button onClick={save} disabled={busy} className="px-4 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60">{busy ? "Saving…" : "Save widget"}</button>
            <button onClick={() => setForm(null)} className="px-2 py-1.5 text-xs font-semibold text-ink-400 hover:text-ink-900">Cancel</button>
          </div>
          {msg && <p className="text-xs text-red-500">{msg}</p>}
        </div>
      )}
      {!list.length && !form && <p className="text-xs text-ink-400">No web-chat widget yet. Create one to get a copy-paste embed snippet.</p>}
    </section>
  );
}

// Facebook Messenger — first-class channel page (mirrors the Instagram tab).
function FacebookTab() {
  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h2 className="text-xl font-extrabold text-brand-dark flex items-center gap-2"><Facebook className="w-5 h-5 text-blue-600" /> Facebook Messenger</h2>
        <p className="text-sm text-slate-500">Auto-reply to Facebook Page DMs with your AI — all within Meta&apos;s rules (24-hour window, no cold messages). Page DMs land in the same Live Chat inbox.</p>
      </div>

      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <p className="text-xs font-bold text-slate-400 uppercase">Before you connect</p>
        <ol className="space-y-2 text-sm text-ink-700">
          <li className="flex gap-2.5"><span className="shrink-0 w-5 h-5 rounded-full bg-brand-50 text-brand-700 text-[11px] font-bold flex items-center justify-center">1</span><span>A <b>Facebook Page</b> you manage, with a role that can read and reply to its messages.</span></li>
          <li className="flex gap-2.5"><span className="shrink-0 w-5 h-5 rounded-full bg-brand-50 text-brand-700 text-[11px] font-bold flex items-center justify-center">2</span><span>Click <b>Connect with Facebook</b> below and pick the Page. Nothing to copy — no Page ID, no access token. If the login can reach several Pages, we ask which one.</span></li>
          <li className="flex gap-2.5"><span className="shrink-0 w-5 h-5 rounded-full bg-brand-50 text-brand-700 text-[11px] font-bold flex items-center justify-center">3</span><span>The Page is subscribed to the <code className="font-mono text-[12px]">messenger</code> webhook automatically. Comment-to-DM additionally needs <code className="font-mono text-[12px]">pages_read_user_content</code> approved on the Meta app — until then DMs work and comment rules stay dormant, and the connect says so.</span></li>
        </ol>
        <p className="text-[11px] text-ink-400 bg-canvas rounded-control px-3 py-2">Heads-up on Meta&apos;s rules (enforced automatically): you can only message someone within <b>24 hours</b> of their last message, and never cold-message. Comment-to-DM is the exception — a comment is an opt-in, so we may send <b>one</b> private reply per comment. Staying inside these keeps the Page safe from blocks.</p>
      </section>

      <MessengerCard />
    </div>
  );
}

// Website web-chat widget — first-class channel page.
function WebchatTab() {
  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h2 className="text-xl font-extrabold text-brand-dark flex items-center gap-2"><MessageSquare className="w-5 h-5 text-brand-600" /> Website Web Chat</h2>
        <p className="text-sm text-slate-500">Add a live-chat bubble to your website with one line of code. Visitor chats land in the same Live Chat inbox and your AI replies instantly — no Meta setup needed.</p>
      </div>

      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <p className="text-xs font-bold text-slate-400 uppercase">How it works</p>
        <ol className="space-y-2 text-sm text-ink-700">
          <li className="flex gap-2.5"><span className="shrink-0 w-5 h-5 rounded-full bg-brand-50 text-brand-700 text-[11px] font-bold flex items-center justify-center">1</span><span>Create a widget below and (optionally) lock it to your website&apos;s domains.</span></li>
          <li className="flex gap-2.5"><span className="shrink-0 w-5 h-5 rounded-full bg-brand-50 text-brand-700 text-[11px] font-bold flex items-center justify-center">2</span><span>Copy the one-line <code className="font-mono text-[12px]">&lt;script&gt;</code> snippet and paste it into your site&apos;s HTML (before <code className="font-mono text-[12px]">&lt;/body&gt;</code>).</span></li>
          <li className="flex gap-2.5"><span className="shrink-0 w-5 h-5 rounded-full bg-brand-50 text-brand-700 text-[11px] font-bold flex items-center justify-center">3</span><span>A chat bubble appears on your site. Messages flow into Live Chat and the AI answers instantly; your team can take over anytime.</span></li>
        </ol>
      </section>

      <WebchatCard />
    </div>
  );
}

type SecretState = {
  key: string; label: string; hint: string;
  set: boolean; source: "tenant" | "platform" | "none";
  updatedAt: string | null; updatedBy: string | null;
};

// This business's own integration credentials.
//
// Until these existed there was one LeadSquared account for the whole platform,
// so every tenant's leads pushed into the company's CRM. The panel shows what
// each integration is actually using right now — the tenant's own key, the
// platform's, or nothing — because "not configured" and "quietly using someone
// else's" look identical from the outside and only one of them is acceptable.
//
// A stored value is never sent back to the browser. The person who typed it has
// it; anyone else reading it is what the encryption is for. So a set credential
// shows as dots and is replaced rather than edited.
function CredentialsPanel() {
  const [secrets, setSecrets] = useState<SecretState[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(() => {
    fetch("/api/admin/settings/secrets")
      .then(r => r.json())
      .then(d => { if (d.error) setError(d.error); else setSecrets(d.secrets ?? []); })
      .catch(() => setError("Could not load credentials"));
  }, []);
  useEffect(load, [load]);

  async function save(key: string) {
    setBusy(key); setError("");
    try {
      const r = await fetch("/api/admin/settings/secrets", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, value: drafts[key] ?? "" }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setSecrets(d.secrets); setDrafts(p => ({ ...p, [key]: "" }));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(""); }
  }

  async function clear(key: string) {
    setBusy(key); setError("");
    try {
      const r = await fetch(`/api/admin/settings/secrets?key=${encodeURIComponent(key)}`, { method: "DELETE" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setSecrets(d.secrets);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(""); }
  }

  if (!secrets) return null;

  return (
    <section className="bg-white rounded-card border border-line p-5 space-y-4">
      <div>
        <p className="text-xs font-bold text-slate-400 uppercase">Your integration credentials</p>
        <p className="text-xs text-ink-400 mt-1">
          Used for this business only. Stored encrypted — once saved a credential is never shown again,
          only replaced.
        </p>
      </div>
      {error && <p className="text-xs text-red-700 bg-red-50 rounded-control px-3 py-2">{error}</p>}

      {secrets.map(s => (
        <div key={s.key} className="border-t border-line pt-3 first:border-0 first:pt-0">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink-900">{s.label}</p>
              <p className="text-xs text-ink-400">{s.hint}</p>
            </div>
            <span className={`text-[11px] px-2 py-1 rounded-full font-medium shrink-0 ${
              s.source === "tenant" ? "bg-brand-50 text-brand-700"
              : s.source === "platform" ? "bg-blue-50 text-blue-700"
              : "bg-ink-100 text-ink-500"}`}>
              {s.source === "tenant" ? "yours" : s.source === "platform" ? "Mindbird's" : "not set"}
            </span>
          </div>

          {/* The honest part: say what is actually happening, including when the
              answer is "this integration is off for you". */}
          <p className="text-xs text-ink-400 mt-1.5">
            {s.source === "tenant" ? `Set${s.updatedBy ? ` by ${s.updatedBy}` : ""}. Enter a new value to replace it.`
             : s.source === "platform" ? "Using Mindbird's key — billed to the platform. Add your own to use your account."
             : "Not configured, so this integration is switched off for you."}
          </p>

          <div className="flex gap-2 mt-2">
            <input
              type="password" autoComplete="off"
              value={drafts[s.key] ?? ""}
              onChange={e => setDrafts(p => ({ ...p, [s.key]: e.target.value }))}
              placeholder={s.set ? "••••••••  enter a new value to replace" : "Paste your key"}
              className="flex-1 border border-line rounded-control px-3 py-2 text-sm text-ink-900 placeholder:text-ink-400" />
            <button disabled={busy === s.key || !(drafts[s.key] ?? "").trim()} onClick={() => save(s.key)}
              className="px-3 py-2 rounded-control bg-ink-900 text-white text-xs font-semibold disabled:opacity-40">
              Save
            </button>
            {s.set && (
              <button disabled={busy === s.key} onClick={() => clear(s.key)}
                className="px-3 py-2 rounded-control border border-line text-ink-500 text-xs font-medium hover:text-ink-900">
                Remove
              </button>
            )}
          </div>
        </div>
      ))}
    </section>
  );
}

function SettingsTab({ goTo }: { goTo: (t: Tab) => void }) {
  const [welcome, setWelcome] = useState<WelcomeS | null>(null);
  const [away, setAway] = useState<AwayS | null>(null);
  const [aiOn, setAiOn] = useState<boolean | null>(null);
  const [nudgeOn, setNudgeOn] = useState<boolean | null>(null);
  const [nudgeVars, setNudgeVars] = useState<string[]>([]);
  const [remOn, setRemOn] = useState<boolean | null>(null);
  const [remSteps, setRemSteps] = useState<{ minutes: number; text: string }[]>([]);
  const [isAdmin, setIsAdmin] = useState(true);
  useEffect(() => { fetch("/api/admin/me").then(r => r.json()).then(d => setIsAdmin(d.user?.role === "admin")).catch(() => {}); }, []);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [quickReplies, setQuickReplies] = useState<{ id: string; shortcut: string; body: string }[]>([]);
  const [qrShortcut, setQrShortcut] = useState("");
  const [qrBody, setQrBody] = useState("");

  // Follow LeadSquared ownership. null = still loading; false is a real value
  // here (unlike the other toggles it defaults OFF), so `!== false` would be wrong.
  const [crmOwnerOn, setCrmOwnerOn] = useState<boolean | null>(null);
  // Sync pause. Also defaults OFF (i.e. not paused), so `=== true` not `!== false`.
  const [crmPaused, setCrmPaused] = useState<boolean | null>(null);
  const [crmBuffered, setCrmBuffered] = useState<number | null>(null);

  const loadQr = useCallback(() => { fetch("/api/admin/quick-replies").then(r => r.json()).then(d => setQuickReplies(d.quickReplies ?? [])).catch(() => {}); }, []);
  useEffect(() => {
    fetch("/api/admin/settings").then(r => r.json()).then(d => {
      setWelcome(d.welcome); setAway(d.away); setAiOn(d.ai?.enabled !== false);
      setNudgeOn(d.flowNudge?.enabled !== false); setNudgeVars((d.flowNudge?.variations ?? []) as string[]);
      setRemOn(d.flowReminders?.enabled !== false); setRemSteps((d.flowReminders?.steps ?? []) as { minutes: number; text: string }[]);
      setCrmOwnerOn(d.crmOwnerSync?.enabled === true);
      setCrmPaused(d.crmPaused?.enabled === true);
    }).catch(() => {});
    loadQr();
  }, [loadQr]);

  // Every write on this tab goes through here.
  //
  // These switches decide whether the AI answers customers and whether the CRM
  // is being written to, and the old code reported "Saved \u2713" whether the
  // request succeeded or returned a 500. An operator who pauses automation and
  // is told it is paused, while it keeps running, is the worst outcome this
  // screen can produce.
  //
  // So: nothing claims success unless the server said so, a failure shows what
  // went wrong, and an optimistic pill goes back to where it was.
  async function persist<T = unknown>(patch: unknown, revert?: () => void): Promise<T | null> {
    setSaving(true); setSaveError(null);
    try {
      const d = await postJson<T>("/api/admin/settings", patch);
      setSavedAt(Date.now());
      return d;
    } catch (e) {
      revert?.();
      setSaveError(apiErrorText(e));
      return null;
    } finally { setSaving(false); }
  }

  async function save() {
    if (!welcome || !away) return;
    await persist({ welcome, away });
  }

  // The ON/OFF pills persist instantly (like every other toggle in the app) so a
  // toggle survives a refresh without needing the separate "Save messages" click.
  // We send the full local object so any in-progress text edit is saved too.
  function toggleWelcome() {
    if (!welcome) return;
    const prev = welcome, next = { ...welcome, enabled: !welcome.enabled };
    setWelcome(next);
    void persist({ welcome: next }, () => setWelcome(prev));
  }
  function toggleAway() {
    if (!away) return;
    const prev = away, next = { ...away, enabled: !away.enabled };
    setAway(next);
    void persist({ away: next }, () => setAway(prev));
  }
  // Global AI switch — persists instantly; only a human ever flips this.
  async function toggleAi() {
    if (aiOn === null) return;
    const prev = aiOn, next = !aiOn;
    setAiOn(next);
    await persist({ ai: { enabled: next } }, () => setAiOn(prev));
  }

  // Off-script nudge — persists like the other toggles; the variation boxes have
  // their own Save so mid-edit text isn't half-written by a toggle click. One
  // BOX is one variation (multi-line messages are fine within a box).
  const nudgeList = () => nudgeVars.map(s => s.trim()).filter(Boolean).slice(0, 6);
  async function persistNudge(enabled: boolean, revert?: () => void) {
    const d = await persist<{ flowNudge?: { enabled?: boolean; variations?: string[] } }>(
      { flowNudge: { enabled, variations: nudgeList() } }, revert,
    );
    if (d?.flowNudge) { setNudgeOn(d.flowNudge.enabled !== false); setNudgeVars((d.flowNudge.variations ?? []) as string[]); }
  }
  function toggleNudge() {
    if (nudgeOn === null) return;
    const prev = nudgeOn, next = !nudgeOn;
    setNudgeOn(next);
    void persistNudge(next, () => setNudgeOn(prev));
  }

  // Flow no-reply nudges (default chain) — same persist pattern as the
  // off-script nudge: the toggle saves instantly, the rows have their own Save.
  const remList = () => remSteps.map(s => ({ minutes: Math.max(1, Math.round(Number(s.minutes) || 0)), text: s.text.trim() })).filter(s => s.text).slice(0, 5);
  async function persistReminders(enabled: boolean, revert?: () => void) {
    const d = await persist<{ flowReminders?: { enabled?: boolean; steps?: { minutes: number; text: string }[] } }>(
      { flowReminders: { enabled, steps: remList() } }, revert,
    );
    if (d?.flowReminders) { setRemOn(d.flowReminders.enabled !== false); setRemSteps((d.flowReminders.steps ?? []) as { minutes: number; text: string }[]); }
  }
  function toggleReminders() {
    if (remOn === null) return;
    const prev = remOn, next = !remOn;
    setRemOn(next);
    void persistReminders(next, () => setRemOn(prev));
  }

  // Follow LeadSquared ownership — moves chats between teams' inboxes, so it
  // persists instantly and is logged, like the AI master switch.
  async function toggleCrmOwner() {
    if (crmOwnerOn === null) return;
    const prev = crmOwnerOn, next = !crmOwnerOn;
    setCrmOwnerOn(next);
    await persist({ crmOwnerSync: { enabled: next } }, () => setCrmOwnerOn(prev));
  }

  // Pause / resume all automatic LeadSquared writes. Persists instantly and is
  // logged, like the AI master switch — while it is on the CRM goes stale.
  async function toggleCrmPause() {
    if (crmPaused === null) return;
    const prev = crmPaused, next = !crmPaused;
    setCrmPaused(next);
    const ok = await persist({ crmPaused: { enabled: next } }, () => setCrmPaused(prev));
    if (ok === null) return;
    // Show how much is waiting, so "resume" is an informed decision rather
    // than a blind flip that dumps an unknown backlog into the CRM. Only once
    // the pause itself actually saved — a count beside a switch that did not
    // move would describe a state nobody is in.
    getJson<{ checks?: { key: string; detail?: unknown }[] }>("/api/admin/health")
      .then(d => { const c = (d.checks ?? []).find(x => x.key === "crmsync"); setCrmBuffered(c ? Number((String(c.detail).match(/(\d+)/) ?? [])[1] ?? 0) : null); })
      .catch(() => setCrmBuffered(null));
  }

  async function addQr() {
    if (!qrShortcut.trim() || !qrBody.trim()) return;
    await fetch("/api/admin/quick-replies", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ shortcut: qrShortcut, body: qrBody }) });
    setQrShortcut(""); setQrBody(""); loadQr();
  }

  return (
    <div className="flex gap-6 items-start">
    <div className="flex-1 min-w-0 max-w-2xl space-y-5">
      <div>
        <h2 className="text-xl font-extrabold text-brand-dark">Settings</h2>
        <p className="text-sm text-slate-500">WhatsApp numbers, automatic messages, and canned responses.</p>
      </div>

      {isAdmin && <ChannelsManager />}
      {isAdmin && <SystemHealthCard />}
      {isAdmin && <OtpServiceCard />}
      {isAdmin && <TeamManager />}

      {isAdmin && <CredentialsPanel />}

      {/* Follow LeadSquared ownership — the sales → ops hand-off, driven by the CRM */}
      {isAdmin && (
        <section className="bg-white rounded-card border border-line p-5 space-y-1">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-slate-400 uppercase">Pause LeadSquared sync</p>
              <p className="text-xs text-slate-500 mt-0.5">
                Holds every automatic write to LeadSquared — timeline activities, lead auto-creation, profile
                updates and the ownership sweep. Reading is unaffected, so the CRM panel and lead lookups keep
                working. Nothing is thrown away: conversations keep buffering and replay in order when you resume.
              </p>
            </div>
            {crmPaused === null ? <Loader2 className="w-4 h-4 animate-spin text-slate-300" /> : (
              <button onClick={toggleCrmPause} disabled={saving}
                className={`px-3 py-1.5 rounded-full text-xs font-bold disabled:opacity-60 shrink-0 ${crmPaused ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-500"}`}>
                {crmPaused ? "PAUSED" : "LIVE"}
              </button>
            )}
          </div>
          {crmPaused === true && (
            <p className="text-[11px] text-amber-600">
              Paused — nothing is reaching LeadSquared and the CRM is going stale.
              {crmBuffered ? ` ${crmBuffered} message(s) are waiting to be replayed.` : ""} Resuming sends the whole
              backlog, so if it built up during an incident, clear what you don&apos;t want first.
            </p>
          )}
          {crmPaused === false && (
            <p className="text-[11px] text-slate-500">
              Live — WhatsApp, Instagram and Messenger conversations are posting to the lead timeline as they happen.
            </p>
          )}
        </section>
      )}

      {isAdmin && (
        <section className="bg-white rounded-card border border-line p-5 space-y-1">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-slate-400 uppercase">Follow LeadSquared ownership</p>
              <p className="text-xs text-slate-500 mt-0.5">
                When a lead changes owner in LeadSquared, move its chat onto that person&apos;s number here — so a
                sales → ops hand-off in the CRM lands in the ops inbox without anybody re-doing it. Matches the CRM
                owner&apos;s email to a team member, then to the number set against them in Team above.
              </p>
            </div>
            {crmOwnerOn === null ? <Loader2 className="w-4 h-4 animate-spin text-slate-300" /> : (
              <button onClick={toggleCrmOwner} disabled={saving}
                className={`px-3 py-1.5 rounded-full text-xs font-bold disabled:opacity-60 shrink-0 ${crmOwnerOn ? "bg-brand-100 text-brand-700" : "bg-slate-100 text-slate-500"}`}>
                {crmOwnerOn ? "ON" : "OFF"}
              </button>
            )}
          </div>
          {crmOwnerOn === false && (
            <p className="text-[11px] text-slate-500">
              Off — chats only change hands when someone presses <b>Hand to</b> in Live Chat, or LeadSquared posts an
              owner-changed webhook. Turning this on also checks recently active chats every 10 minutes.
            </p>
          )}
          {crmOwnerOn === true && (
            <p className="text-[11px] text-amber-600">
              On — LeadSquared decides who owns a lead. A chat handed over by hand stays put until the CRM owner
              actually changes; a member with no number of their own moves nothing.
            </p>
          )}
        </section>
      )}

      {isAdmin && <ActivityLog />}

      {/* AI auto-replies — the ONE master switch for the AI on every channel */}
      <section className="bg-white rounded-card border border-line p-5 space-y-1">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-slate-400 uppercase">AI auto-replies</p>
            <p className="text-xs text-slate-500 mt-0.5">
              One switch for the AI assistant everywhere — WhatsApp, Instagram, Facebook Messenger, website chat, and AI follow-ups.
              Chatbot flows, welcome/away messages and human agents keep working when it&apos;s off.
            </p>
          </div>
          {aiOn === null ? <Loader2 className="w-4 h-4 animate-spin text-slate-300" /> : (
            <button onClick={toggleAi} disabled={saving}
              className={`px-3 py-1.5 rounded-full text-xs font-bold disabled:opacity-60 ${aiOn ? "bg-brand-100 text-brand-700" : "bg-slate-100 text-slate-500"}`}>
              {aiOn ? "ON" : "OFF"}
            </button>
          )}
        </div>
        {aiOn === false && <p className="text-[11px] text-amber-600">The AI is silent on all channels — your team replies from Live Chat. Per-conversation “Turn bot off” still works independently.</p>}
      </section>

      <EscalationSweepCard isAdmin={isAdmin} />

      {/* Off-script nudge — what flows say when a typed reply matches no menu option */}
      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-bold text-slate-400 uppercase">Off-script nudge</p>
            <p className="text-xs text-slate-500 mt-0.5">
              When a chatbot flow is showing buttons, a menu, or a WhatsApp form and the person types something else, the
              bot replies with one of these lines to guide them back — a different variation each time, up to 3 per step —
              instead of staying silent. When AI auto-replies are ON, real questions go to the AI instead; with the AI off,
              every off-script message gets a nudge.
            </p>
          </div>
          {nudgeOn === null ? <Loader2 className="w-4 h-4 animate-spin text-slate-300" /> : (
            <button onClick={toggleNudge} disabled={saving}
              className={`px-3 py-1.5 rounded-full text-xs font-bold disabled:opacity-60 shrink-0 ${nudgeOn ? "bg-brand-100 text-brand-700" : "bg-slate-100 text-slate-500"}`}>
              {nudgeOn ? "ON" : "OFF"}
            </button>
          )}
        </div>
        <div className="space-y-2">
          {nudgeVars.map((v, i) => (
            <div key={i} className="flex items-start gap-2">
              <span className="text-[11px] font-bold text-slate-400 pt-2 shrink-0 w-4 text-right">{i + 1}.</span>
              <textarea className={`${inp} flex-1 resize-none text-xs`} rows={2} maxLength={300} placeholder="e.g.  Please tap one of the options above 👆" value={v}
                onChange={e => setNudgeVars(a => a.map((x, j) => (j === i ? e.target.value : x)))} />
              <button onClick={() => setNudgeVars(a => a.filter((_, j) => j !== i))} className="p-1.5 text-ink-300 hover:text-red-500 shrink-0" aria-label="Remove variation">×</button>
            </div>
          ))}
          {nudgeVars.length < 6 && (
            <button onClick={() => setNudgeVars(a => [...a, ""])} className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas">+ Add variation</button>
          )}
        </div>
        <div className="flex items-center justify-between gap-3">
          <p className="text-[11px] text-ink-400">Each box is ONE variation (up to 6, 300 chars, multi-line fine) — the bot rotates through them in order. Remove all to use the built-in defaults.</p>
          <button onClick={() => void persistNudge(nudgeOn !== false)} disabled={saving} className="px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60 shrink-0">{saving ? "Saving…" : "Save nudges"}</button>
        </div>
      </section>

      {/* Flow no-reply nudges — the default reminder chain for waiting flow steps */}
      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-bold text-slate-400 uppercase">Flow no-reply nudges (default chain)</p>
            <p className="text-xs text-slate-500 mt-0.5">
              When a chatbot flow is waiting for an answer and the person goes quiet, these messages nudge them —
              the first after its delay, each next one measured from the previous nudge. Replying stops the chain.
              A flow step with its own reminders configured in the flow editor overrides this chain.
            </p>
          </div>
          {remOn === null ? <Loader2 className="w-4 h-4 animate-spin text-slate-300" /> : (
            <button onClick={toggleReminders} disabled={saving}
              className={`px-3 py-1.5 rounded-full text-xs font-bold disabled:opacity-60 shrink-0 ${remOn ? "bg-brand-100 text-brand-700" : "bg-slate-100 text-slate-500"}`}>
              {remOn ? "ON" : "OFF"}
            </button>
          )}
        </div>
        <div className="space-y-2">
          {remSteps.map((s, i) => (
            <div key={i} className="flex items-start gap-2">
              <span className="text-[11px] font-bold text-slate-400 pt-2 shrink-0 w-4 text-right">{i + 1}.</span>
              <div className="flex items-center gap-1 pt-1 shrink-0" title={i === 0 ? "Minutes after the person goes quiet" : "Minutes after the previous nudge"}>
                <input type="number" min={1} max={4320} className={`${inp} w-20 text-xs`} value={s.minutes}
                  onChange={e => setRemSteps(a => a.map((x, j) => (j === i ? { ...x, minutes: parseInt(e.target.value) || 0 } : x)))} />
                <span className="text-[10px] text-ink-400">min</span>
              </div>
              <textarea className={`${inp} flex-1 resize-none text-xs`} rows={2} maxLength={500} placeholder="Nudge message…" value={s.text}
                onChange={e => setRemSteps(a => a.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
              <button onClick={() => setRemSteps(a => a.filter((_, j) => j !== i))} className="p-1.5 text-ink-300 hover:text-red-500 shrink-0" aria-label="Remove nudge">×</button>
            </div>
          ))}
          {remSteps.length < 5 && (
            <button onClick={() => setRemSteps(a => [...a, { minutes: a.length ? 60 : 10, text: "" }])} className="px-2.5 py-1 rounded-control border border-line text-xs font-bold text-ink-600 hover:bg-canvas">+ Add nudge</button>
          )}
        </div>
        <div className="flex items-center justify-between gap-3">
          <p className="text-[11px] text-ink-400">Up to 5 steps, 500 chars each (multi-line fine). Remove all to use the built-in defaults; turn OFF to send no default nudges at all. Nudges only deliver inside WhatsApp&apos;s 24h window.</p>
          <button onClick={() => void persistReminders(remOn !== false)} disabled={saving} className="px-3 py-1.5 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-xs font-bold disabled:opacity-60 shrink-0">{saving ? "Saving…" : "Save nudges"}</button>
        </div>
      </section>

      {/* Welcome message */}
      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-slate-400 uppercase">Welcome message</p>
            <p className="text-xs text-slate-500 mt-0.5">Sent once, the first time a contact ever messages you (before the AI answers).</p>
          </div>
          {welcome && (
            <button onClick={toggleWelcome} disabled={saving}
              className={`px-3 py-1.5 rounded-full text-xs font-bold disabled:opacity-60 ${welcome.enabled ? "bg-brand-100 text-brand-700" : "bg-slate-100 text-slate-500"}`}>
              {welcome.enabled ? "ON" : "OFF"}
            </button>
          )}
        </div>
        {welcome ? (
          <textarea className={`${inp} w-full resize-none`} rows={3} value={welcome.text} onChange={e => setWelcome({ ...welcome, text: e.target.value })} />
        ) : <Loader2 className="w-4 h-4 animate-spin text-slate-300" />}
      </section>

      {/* Away message */}
      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-slate-400 uppercase">Away message (outside working hours)</p>
            <p className="text-xs text-slate-500 mt-0.5">Sent at most once per 12h per conversation. The AI keeps answering either way.</p>
          </div>
          {away && (
            <button onClick={toggleAway} disabled={saving}
              className={`px-3 py-1.5 rounded-full text-xs font-bold disabled:opacity-60 ${away.enabled ? "bg-brand-100 text-brand-700" : "bg-slate-100 text-slate-500"}`}>
              {away.enabled ? "ON" : "OFF"}
            </button>
          )}
        </div>
        {away ? (
          <>
            <textarea className={`${inp} w-full resize-none`} rows={3} value={away.text} onChange={e => setAway({ ...away, text: e.target.value })} />
            <div className="flex items-center gap-2 text-sm text-slate-600">
              <span>Working hours:</span>
              <input type="number" min={0} max={23} className={`${inp} w-20`} value={away.startHour} onChange={e => setAway({ ...away, startHour: parseInt(e.target.value) || 0 })} />
              <span>to</span>
              <input type="number" min={0} max={24} className={`${inp} w-20`} value={away.endHour} onChange={e => setAway({ ...away, endHour: parseInt(e.target.value) || 0 })} />
              <span className="text-xs text-slate-400">(IST, 24h format)</span>
            </div>
          </>
        ) : <Loader2 className="w-4 h-4 animate-spin text-slate-300" />}
      </section>

      <div className="space-y-2">
        <button onClick={save} disabled={saving || !welcome || !away} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold disabled:opacity-60">
          {saving ? <Loader2 className="w-4 h-4 animate-spin inline" /> : savedAt && !saveError && Date.now() - savedAt < 3000 ? "Saved ✓" : "Save messages"}
        </button>
        {/* Every switch on this tab reports here. A failed save used to say
            "Saved ✓", so a paused automation that never paused looked identical
            to one that did. */}
        {saveError && (
          <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
            Not saved — {saveError}
          </p>
        )}
      </div>

      {isAdmin && <CannedTemplatesCard />}

      {/* Quick replies */}
      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <div>
          <p className="text-xs font-bold text-slate-400 uppercase">Quick replies (canned responses)</p>
          <p className="text-xs text-slate-500 mt-0.5">Available in the Team Inbox composer (⚡ or type /) and the CRM chat panel.</p>
        </div>
        <div className="flex gap-2">
          <input className={`${inp} w-32`} placeholder="shortcut" value={qrShortcut} onChange={e => setQrShortcut(e.target.value)} />
          <input className={`${inp} flex-1`} placeholder="Reply text…" value={qrBody} onChange={e => setQrBody(e.target.value)} onKeyDown={e => { if (e.key === "Enter") addQr(); }} />
          <button onClick={addQr} disabled={!qrShortcut.trim() || !qrBody.trim()} className="px-3 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold disabled:opacity-50"><Plus className="w-4 h-4" /></button>
        </div>
        <div className="divide-y divide-slate-100">
          {quickReplies.map(q => (
            <div key={q.id} className="flex items-center justify-between py-2 gap-3">
              <div className="min-w-0">
                <span className="text-xs font-bold text-brand-dark">/{q.shortcut}</span>
                <p className="text-xs text-slate-500 truncate">{q.body}</p>
              </div>
              <button onClick={() => fetch("/api/admin/quick-replies", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: q.id }) }).then(loadQr)} className="p-1.5 text-red-400 hover:text-red-600 rounded-lg shrink-0"><Trash2 className="w-4 h-4" /></button>
            </div>
          ))}
          {quickReplies.length === 0 && <p className="text-center text-slate-400 text-sm py-4">No quick replies yet — add shortcuts like &quot;fees&quot;, &quot;location&quot;, &quot;demo&quot;.</p>}
        </div>
      </section>
    </div>
    <SettingsRail goTo={goTo} />
    </div>
  );
}

// ── Chatbot Flows: list + create (editor opens at /admin/flows/[id]) ──────────
type FlowSummary = { id: string; name: string; active: boolean; platform?: string; triggerKeywords: string[]; updatedAt: string; graph: { nodes: unknown[] } };

// A flow's platform is a channel kind, a comma-set ("whatsapp,messenger"), or
// legacy "both"/"all". Render a compact badge from the resolved set.
function flowPlatformBadge(p?: string): { label: string; cls: string } {
  const order = ["whatsapp", "instagram", "messenger", "webchat"];
  const v = (p ?? "").trim();
  const set = !v ? new Set(["whatsapp"]) : v === "all" ? new Set(order) : v === "both" ? new Set(["whatsapp", "instagram"]) : new Set(v.split(",").map(s => s.trim()).filter(Boolean));
  const kinds = order.filter(k => set.has(k));
  if (kinds.length >= 4) return { label: "All", cls: "bg-amber-50 text-amber-700" };
  if (kinds.length === 1) {
    const one = kinds[0];
    if (one === "instagram") return { label: "Instagram", cls: "bg-pink-50 text-pink-600" };
    if (one === "messenger") return { label: "Facebook", cls: "bg-blue-50 text-blue-600" };
    if (one === "webchat") return { label: "Website", cls: "bg-sky-50 text-sky-700" };
    return { label: "WhatsApp", cls: "bg-emerald-50 text-emerald-700" };
  }
  const short: Record<string, string> = { whatsapp: "WA", instagram: "IG", messenger: "FB", webchat: "Web" };
  return { label: kinds.map(k => short[k]).join(" · "), cls: "bg-violet-50 text-violet-600" };
}

function FlowsTab() {
  const ask = useConfirm();
  const router = useRouter();
  const [flows, setFlows] = useState<FlowSummary[]>([]);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);

  const load = useCallback(() => { fetch("/api/admin/flows").then(r => r.json()).then(d => setFlows(d.flows ?? [])).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);

  async function create() {
    if (!name.trim()) return;
    setCreating(true);
    try {
      const d = await fetch("/api/admin/flows", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name.trim() }) }).then(r => r.json());
      if (d.flow?.id) router.push(`/admin/flows/${d.flow.id}`);
    } finally { setCreating(false); }
  }

  async function toggle(f: FlowSummary) {
    await fetch(`/api/admin/flows/${f.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ active: !f.active }) });
    load();
  }

  async function remove(id: string) {
    if (!(await ask({
      title: "Delete this flow?", tone: "danger", confirmLabel: "Delete flow",
      message: "Anyone part-way through it stops where they are, and any rule or keyword pointing at it stops working.",
    }))) return;
    await fetch(`/api/admin/flows/${id}`, { method: "DELETE" });
    load();
  }

  return (
    <div className="flex gap-6 items-start">
    <div className="flex-1 min-w-0 max-w-3xl space-y-5">
      <div>
        <h2 className="text-xl font-extrabold text-brand-dark">Chatbot Flows</h2>
        <p className="text-sm text-slate-500">Drag-and-drop conversation flows triggered by keywords (e.g. &quot;hi&quot;, &quot;menu&quot;). Anything a flow can&apos;t handle falls through to the AI assistant — never a dead-end.</p>
      </div>

      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <p className="text-xs font-bold text-slate-400 uppercase">New flow</p>
        <div className="flex gap-2">
          <input className={inp + " flex-1"} placeholder="Flow name (e.g. Course enquiry menu)" value={name} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === "Enter") create(); }} />
          <button onClick={create} disabled={creating || !name.trim()} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold disabled:opacity-50">
            {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : "Create & open builder"}
          </button>
        </div>
      </section>

      <div className="space-y-2">
        {flows.map(f => (
          <div key={f.id} className="bg-white rounded-card border border-line p-4 flex items-center justify-between gap-3">
            <button onClick={() => router.push(`/admin/flows/${f.id}`)} className="text-left min-w-0 flex-1">
              <p className="text-sm font-bold text-brand-dark flex items-center gap-1.5">{f.name}
                {(() => { const b = flowPlatformBadge(f.platform); return <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${b.cls}`}>{b.label}</span>; })()}
              </p>
              <p className="text-[11px] text-slate-400 truncate">
                {f.triggerKeywords.length ? `triggers: ${f.triggerKeywords.join(", ")}` : "no trigger keywords yet"} · {(f.graph?.nodes?.length ?? 1) - 1} steps
              </p>
            </button>
            <button onClick={() => toggle(f)} className={`px-3 py-1 rounded-full text-[11px] font-bold shrink-0 ${f.active ? "bg-brand-100 text-brand-700" : "bg-slate-100 text-slate-500"}`}>{f.active ? "● Active" : "○ Inactive"}</button>
            <button onClick={() => router.push(`/admin/flows/${f.id}`)} className="px-3 py-1 rounded-lg border border-line text-[11px] font-bold text-slate-600 shrink-0">Edit</button>
            <button onClick={() => remove(f.id)} className="p-1.5 text-red-400 hover:text-red-600 shrink-0"><Trash2 className="w-4 h-4" /></button>
          </div>
        ))}
        {flows.length === 0 && <p className="text-center text-slate-400 text-sm py-8">No flows yet — create one above. Example: trigger &quot;hi&quot; → welcome buttons → course info / talk to an agent.</p>}
      </div>
    </div>
    <FlowsRail flows={flows} />
    </div>
  );
}

// ── AI Hub: agent personas, function-calling lead capture, assist prompts ─────
type AiAgentT = { id?: string; name: string; description: string; persona: string; constraintsText: string; productInfo: string; model: string | null; active: boolean; routingKeywords?: string };
type AiParamT = { name: string; description: string; required: boolean; saveToAttribute: string };
type AiFunctionT = { id?: string; name: string; description: string; parameters: AiParamT[]; webhookUrl: string | null; escalate: boolean; active: boolean };
type AiPromptT = { id: string; name: string; prompt: string; active: boolean; sort: number };

const EMPTY_AGENT: AiAgentT = { name: "", description: "", persona: "", constraintsText: "", productInfo: "", model: null, active: false, routingKeywords: "" };
const EMPTY_FN: AiFunctionT = { name: "", description: "", parameters: [{ name: "", description: "", required: true, saveToAttribute: "" }], webhookUrl: null, escalate: false, active: true };

function AiHubTab({ goTo }: { goTo: (t: Tab) => void }) {
  const [sub, setSub] = useState<"agents" | "functions" | "prompts">("agents");
  const [agentFormOpen, setAgentFormOpen] = useState(false);
  const [agents, setAgents] = useState<AiAgentT[]>([]);
  const [agent, setAgent] = useState<AiAgentT>(EMPTY_AGENT);
  const [fns, setFns] = useState<AiFunctionT[]>([]);
  const [fn, setFn] = useState<AiFunctionT | null>(null);
  const [prompts, setPrompts] = useState<AiPromptT[]>([]);
  const [pName, setPName] = useState(""); const [pText, setPText] = useState("");
  const [autoRoute, setAutoRoute] = useState<boolean | null>(null);
  const [tone, setTone] = useState<boolean | null>(null);
  const [busy, setBusy] = useState("");

  const load = useCallback(() => {
    fetch("/api/admin/ai/agents").then(r => r.json()).then(d => setAgents(d.agents ?? [])).catch(() => {});
    fetch("/api/admin/ai/functions").then(r => r.json()).then(d => setFns(d.functions ?? [])).catch(() => {});
    fetch("/api/admin/ai/prompts").then(r => r.json()).then(d => setPrompts(d.prompts ?? [])).catch(() => {});
    fetch("/api/admin/ai/routing").then(r => r.json()).then(d => { setAutoRoute(d.auto === true); setTone(d.tone !== false); }).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  async function generatePersona() {
    if (!agent.description.trim()) return;
    setBusy("gen");
    try {
      const d = await fetch("/api/admin/ai/agents/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: agent.name, description: agent.description }) }).then(r => r.json());
      if (d.persona) setAgent(a => ({ ...a, persona: d.persona }));
      else alert(d.error ?? "Generation failed");
    } finally { setBusy(""); }
  }
  async function saveAgent() {
    if (!agent.name.trim()) return;
    setBusy("agent");
    try { await fetch("/api/admin/ai/agents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(agent) }); setAgent(EMPTY_AGENT); setAgentFormOpen(false); load(); }
    finally { setBusy(""); }
  }
  async function saveFn() {
    if (!fn?.name.trim()) return;
    setBusy("fn");
    try { await fetch("/api/admin/ai/functions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fn) }); setFn(null); load(); }
    finally { setBusy(""); }
  }
  async function addPrompt() {
    if (!pName.trim() || !pText.trim()) return;
    await fetch("/api/admin/ai/prompts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: pName, prompt: pText }) });
    setPName(""); setPText(""); load();
  }

  return (
    <div className="flex gap-6 items-start">
    <div className="flex-1 min-w-0 max-w-3xl space-y-5">
      <div>
        <h2 className="text-xl font-extrabold text-brand-dark flex items-center gap-2"><Sparkles className="w-5 h-5" /> AI Hub</h2>
        <p className="text-sm text-slate-500">Three simple things live here: <b>AI agents</b> — who the AI is when it replies, <b>Lead capture</b> — the details it saves mid-chat, and <b>Writing tools</b> — one-tap rewrites for your team in Live Chat.</p>
      </div>

      <div className="flex gap-2">
        {([["agents", "AI agents"], ["functions", "Lead capture"], ["prompts", "Writing tools"]] as ["agents" | "functions" | "prompts", string][]).map(([k, label]) => (
          <button key={k} onClick={() => setSub(k)} className={`px-4 py-2 rounded-lg text-sm font-bold ${sub === k ? "bg-brand-700 text-white" : "bg-white border border-line text-slate-500 hover:bg-slate-50"}`}>{label}</button>
        ))}
      </div>

      {sub === "agents" && <>
      <div className="bg-brand-50 border border-brand-100 rounded-card px-4 py-3 text-[13px] text-brand-900">
        An <b>agent</b> is a personality + job for the AI — e.g. <i>Maya, the admissions counsellor</i>. Create one per role; with auto-routing on, the best-matching agent answers each customer automatically.
      </div>

      <section className="bg-white rounded-card border border-line p-5">
        <div className="grid grid-cols-2 gap-2">
          <button onClick={async () => { const d = await fetch("/api/admin/ai/routing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ auto: !autoRoute }) }).then(r => r.json()); setAutoRoute(d.auto === true); }}
            className={`text-left rounded-control border p-3 transition-colors ${autoRoute ? "border-brand-500 bg-brand-50" : "border-line hover:border-slate-300"}`}>
            <p className="text-xs font-bold text-ink-900">⚡ Auto-routing <span className={autoRoute ? "text-brand-700" : "text-slate-400"}>{autoRoute === null ? "…" : autoRoute ? "ON" : "OFF"}</span></p>
            <p className="text-[11px] text-slate-500 mt-0.5">Switch to the right agent automatically based on what the customer asks.</p>
          </button>
          <button onClick={async () => { const d = await fetch("/api/admin/ai/routing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tone: !tone }) }).then(r => r.json()); setTone(d.tone !== false); }}
            className={`text-left rounded-control border p-3 transition-colors ${tone ? "border-brand-500 bg-brand-50" : "border-line hover:border-slate-300"}`}>
            <p className="text-xs font-bold text-ink-900">🎭 Persona tone <span className={tone ? "text-brand-700" : "text-slate-400"}>{tone === null ? "…" : tone ? "ON" : "OFF"}</span></p>
            <p className="text-[11px] text-slate-500 mt-0.5">Instant FAQ &amp; cached answers are rewritten in the agent&apos;s voice before sending.</p>
          </button>
        </div>
      </section>

      {/* Agents */}
      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-xs font-bold text-slate-400 uppercase">Your agents</p>
          <button onClick={() => { setAgent(EMPTY_AGENT); setAgentFormOpen(true); }} className="px-3 py-1.5 rounded-lg bg-brand-700 text-white text-xs font-bold"><Plus className="w-3.5 h-3.5 inline" /> New agent</button>
        </div>
        {agents.map(a => (
          <div key={a.id} className="flex items-center justify-between gap-2 border border-slate-100 rounded-lg px-3 py-2">
            <div className="min-w-0">
              <p className="text-sm font-bold text-brand-dark">{a.name} {a.active && <span className="text-[10px] font-bold text-brand-600">● ACTIVE</span>}</p>
              <p className="text-[11px] text-slate-400 truncate">{a.description || "—"}</p>
            </div>
            <div className="flex gap-2 shrink-0">
              {!a.active && <button onClick={async () => { await fetch("/api/admin/ai/agents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...a, active: true }) }); load(); }} className="text-[11px] font-bold text-brand-600 border border-brand-100 rounded-lg px-2 py-1">Activate</button>}
              <button onClick={() => { setAgent(a); setAgentFormOpen(true); }} className="text-[11px] font-bold text-slate-600 border border-line rounded-lg px-2 py-1">Edit</button>
              <button onClick={async () => { await fetch("/api/admin/ai/agents", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: a.id }) }); load(); }} className="p-1 text-red-400"><Trash2 className="w-3.5 h-3.5" /></button>
            </div>
          </div>
        ))}
        {agents.length === 0 && !agentFormOpen && <p className="text-center text-slate-400 text-sm py-4">No agents yet — hit <b>New agent</b>, describe the job in one line, and ✨ Generate writes the personality for you.</p>}
        {agentFormOpen && (
        <div className="border-t border-slate-100 pt-3 space-y-3">
          <div className="space-y-1.5">
            <p className="text-[11px] font-bold text-ink-700">1 · Who is this agent?</p>
            <input className={`${inp} w-full`} placeholder="Name — e.g. Maya" value={agent.name} onChange={e => setAgent({ ...agent, name: e.target.value })} />
            <div className="flex gap-2">
              <textarea className={`${inp} flex-1 resize-none`} rows={2} placeholder="Their job in one line — e.g. Admissions counsellor who helps visitors pick the right data-science course" value={agent.description} onChange={e => setAgent({ ...agent, description: e.target.value })} />
              <button onClick={generatePersona} disabled={busy === "gen" || !agent.description.trim()} className="self-end px-3 py-2 rounded-lg bg-brand-700 text-white text-xs font-bold disabled:opacity-50 shrink-0">
                {busy === "gen" ? <Loader2 className="w-4 h-4 animate-spin" /> : "✨ Generate"}
              </button>
            </div>
          </div>
          <div className="space-y-1.5">
            <p className="text-[11px] font-bold text-ink-700">2 · When should this agent take over? <span className="font-normal text-slate-400">(used by auto-routing)</span></p>
            <input className={`${inp} w-full`} placeholder="Topic keywords — e.g. courses, fees, admission, syllabus, demo class" value={agent.routingKeywords ?? ""} onChange={e => setAgent({ ...agent, routingKeywords: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <p className="text-[11px] font-bold text-ink-700">3 · Personality &amp; instructions <span className="font-normal text-slate-400">(✨ Generate fills this — edit freely)</span></p>
            <textarea className={`${inp} w-full resize-none font-mono text-xs`} rows={7} placeholder="Persona & role prompt…" value={agent.persona} onChange={e => setAgent({ ...agent, persona: e.target.value })} />
          </div>
          <details className="rounded-control border border-line px-3 py-2">
            <summary className="text-xs font-bold text-slate-500 cursor-pointer select-none">Advanced — hard rules, extra product info, model override</summary>
            <div className="pt-2 space-y-2">
              <textarea className={`${inp} w-full resize-none`} rows={3} placeholder={"Hard rules — e.g.\nNever discuss pricing unless asked. Keep replies under 30 words."} value={agent.constraintsText} onChange={e => setAgent({ ...agent, constraintsText: e.target.value })} />
              <textarea className={`${inp} w-full resize-none`} rows={2} placeholder="Product & service info this agent always knows (on top of the knowledge base)" value={agent.productInfo} onChange={e => setAgent({ ...agent, productInfo: e.target.value })} />
              <input className={`${inp} w-full`} placeholder="Model override (optional — leave blank for the default)" value={agent.model ?? ""} onChange={e => setAgent({ ...agent, model: e.target.value || null })} />
            </div>
          </details>
          <div className="flex items-center gap-3">
            <button onClick={saveAgent} disabled={busy === "agent" || !agent.name.trim()} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold disabled:opacity-50">{agent.id ? "Update agent" : "Create agent"}</button>
            <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><input type="checkbox" checked={agent.active} onChange={e => setAgent({ ...agent, active: e.target.checked })} /> make this the default agent</label>
            <button onClick={() => { setAgent(EMPTY_AGENT); setAgentFormOpen(false); }} className="text-xs text-slate-400 font-bold">cancel</button>
          </div>
        </div>
        )}
      </section>
      </>}

      {sub === "functions" && <>
      <div className="bg-brand-50 border border-brand-100 rounded-card px-4 py-3 text-[13px] text-brand-900">
        Lead capture teaches the AI to <b>save details during a normal chat</b> — no form needed. Example: <b>capture_lead</b> stores name, course interest, and city as contact attributes the moment the customer mentions them.
      </div>

      {/* Functions */}
      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs font-bold text-slate-400 uppercase">AI Functions — structured data capture</p>
            <p className="text-[11px] text-slate-400 mt-0.5">The AI calls these mid-chat once it has the details: saves to contact attributes, optionally fires a webhook, optionally hands off.</p>
          </div>
          <button onClick={() => setFn(EMPTY_FN)} className="px-3 py-1.5 rounded-lg bg-brand-700 text-white text-xs font-bold shrink-0"><Plus className="w-3.5 h-3.5 inline" /> Function</button>
        </div>
        {fns.map(f => (
          <div key={f.id} className="flex items-center justify-between gap-2 border border-slate-100 rounded-lg px-3 py-2">
            <div className="min-w-0">
              <p className="text-sm font-bold text-brand-dark font-mono">{f.name} {!f.active && <span className="text-[10px] text-slate-400">(off)</span>} {f.escalate && <span className="text-[10px] font-bold text-red-500">→ handoff</span>}</p>
              <p className="text-[11px] text-slate-400 truncate">{f.parameters.map(pm => pm.name).join(", ")}{f.webhookUrl ? " · webhook" : ""}</p>
            </div>
            <div className="flex gap-2 shrink-0">
              <button onClick={() => setFn(f)} className="text-[11px] font-bold text-slate-600 border border-line rounded-lg px-2 py-1">Edit</button>
              <button onClick={async () => { await fetch("/api/admin/ai/functions", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: f.id }) }); load(); }} className="p-1 text-red-400"><Trash2 className="w-3.5 h-3.5" /></button>
            </div>
          </div>
        ))}
        {fn && (
          <div className="border-t border-slate-100 pt-3 space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <input className={inp} placeholder="function_name (e.g. capture_lead)" value={fn.name} onChange={e => setFn({ ...fn, name: e.target.value })} />
              <input className={inp} placeholder="Webhook URL (optional)" value={fn.webhookUrl ?? ""} onChange={e => setFn({ ...fn, webhookUrl: e.target.value || null })} />
            </div>
            <textarea className={`${inp} w-full resize-none`} rows={2} placeholder="When should the AI call this? (e.g. once the visitor has shared name, phone and their problem and confirmed the summary)" value={fn.description} onChange={e => setFn({ ...fn, description: e.target.value })} />
            <p className="text-[10px] font-bold text-slate-400 uppercase">Parameters</p>
            {fn.parameters.map((pm, i) => (
              <div key={i} className="grid grid-cols-[1fr_1.4fr_1fr_auto_auto] gap-2 items-center">
                <input className={inp} placeholder="param name" value={pm.name} onChange={e => setFn({ ...fn, parameters: fn.parameters.map((x, j) => j === i ? { ...x, name: e.target.value } : x) })} />
                <input className={inp} placeholder="description for the AI" value={pm.description} onChange={e => setFn({ ...fn, parameters: fn.parameters.map((x, j) => j === i ? { ...x, description: e.target.value } : x) })} />
                <input className={inp} placeholder="save to attribute" value={pm.saveToAttribute} onChange={e => setFn({ ...fn, parameters: fn.parameters.map((x, j) => j === i ? { ...x, saveToAttribute: e.target.value } : x) })} />
                <label className="text-[10px] font-bold text-slate-500 flex items-center gap-1"><input type="checkbox" checked={pm.required} onChange={e => setFn({ ...fn, parameters: fn.parameters.map((x, j) => j === i ? { ...x, required: e.target.checked } : x) })} />req</label>
                <button onClick={() => setFn({ ...fn, parameters: fn.parameters.filter((_, j) => j !== i) })} className="text-red-400"><Trash2 className="w-3.5 h-3.5" /></button>
              </div>
            ))}
            <button onClick={() => setFn({ ...fn, parameters: [...fn.parameters, { name: "", description: "", required: false, saveToAttribute: "" }] })} className="text-[11px] font-bold text-brand-dark">+ parameter</button>
            <div className="flex items-center gap-3">
              <button onClick={saveFn} disabled={busy === "fn" || !fn.name.trim()} className="px-4 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold disabled:opacity-50">{fn.id ? "Update function" : "Create function"}</button>
              <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><input type="checkbox" checked={fn.escalate} onChange={e => setFn({ ...fn, escalate: e.target.checked })} /> hand off to human after call</label>
              <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><input type="checkbox" checked={fn.active} onChange={e => setFn({ ...fn, active: e.target.checked })} /> active</label>
              <button onClick={() => setFn(null)} className="text-xs text-slate-400 font-bold">cancel</button>
            </div>
          </div>
        )}
      </section>

      </>}

      {sub === "prompts" && <>
      <div className="bg-brand-50 border border-brand-100 rounded-card px-4 py-3 text-[13px] text-brand-900">
        Writing tools are <b>one-tap rewrites</b> your team uses on drafts in the Live Chat composer (the ✨ button) — change tone, translate, shorten. Click a sample below to add it.
      </div>

      {/* Prompts */}
      <section className="bg-white rounded-card border border-line p-5 space-y-3">
        <div>
          <p className="text-xs font-bold text-slate-400 uppercase">Your writing tools</p>
          <p className="text-[11px] text-slate-400 mt-0.5">Available to everyone in the Live Chat composer (✨ button).</p>
        </div>
        <div className="flex gap-1.5 flex-wrap">
          {[["Friendly tone", "Rewrite the text in a warm, approachable, friendly tone, as if speaking to a friend."], ["Formal tone", "Rewrite the text in a polite, professional, formal tone."], ["Fix spelling & grammar", "Fix all spelling and grammar mistakes in the text without changing its meaning."], ["Translate to Hindi", "Translate the text to conversational Hindi written in Devanagari."], ["Translate to English", "Translate the text to natural English."], ["Shorten", "Rewrite the text to be as short as possible while keeping all key information."]].map(([n, p]) => (
            <button key={n} onClick={() => { setPName(n); setPText(p); }} className="px-2.5 py-1 rounded-full border border-line text-[11px] font-bold text-slate-600 hover:border-brand-dark">{n}</button>
          ))}
        </div>
        <div className="flex gap-2">
          <input className={`${inp} w-44`} placeholder="Name" value={pName} onChange={e => setPName(e.target.value)} />
          <input className={`${inp} flex-1`} placeholder="Instruction (e.g. Rewrite the text in a friendly tone…)" value={pText} onChange={e => setPText(e.target.value)} onKeyDown={e => { if (e.key === "Enter") addPrompt(); }} />
          <button onClick={addPrompt} disabled={!pName.trim() || !pText.trim()} className="px-3 py-2 rounded-lg bg-brand-700 text-white text-sm font-bold disabled:opacity-50"><Plus className="w-4 h-4" /></button>
        </div>
        <div className="divide-y divide-slate-100">
          {prompts.map(p => (
            <div key={p.id} className="flex items-center justify-between py-2 gap-3">
              <div className="min-w-0"><span className="text-xs font-bold text-brand-dark">{p.name}</span><p className="text-xs text-slate-500 truncate">{p.prompt}</p></div>
              <button onClick={async () => { await fetch("/api/admin/ai/prompts", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: p.id }) }); load(); }} className="p-1.5 text-red-400 shrink-0"><Trash2 className="w-4 h-4" /></button>
            </div>
          ))}
          {prompts.length === 0 && <p className="text-center text-slate-400 text-sm py-4">No prompts yet — click a sample above to prefill.</p>}
        </div>
      </section>
      </>}
    </div>
    <AiHubRail goTo={goTo} agents={agents} fns={fns} prompts={prompts} autoRoute={autoRoute} tone={tone} />
    </div>
  );
}
