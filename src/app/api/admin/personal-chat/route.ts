import { NextResponse } from "next/server";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { scoped } from "@/lib/routescope";
import { logActivity } from "@/lib/team";
import { getSetting, setSetting } from "@/lib/store";
import { listChannels, displayNumberFor, type Channel } from "@/lib/channels";
import { lsqConfigured, lsqUsers, lsqUserMobile, type LsqUser } from "@/lib/leadsquared";
import { isPersonalLine, parseLines, suggestEmail, type LinkedLine } from "@/lib/personalchat";
import { LINES_SETTING } from "@/lib/personallines";

export const dynamic = "force-dynamic";

// Settings → Numbers → Personal chat. Which LeadSquared user each personal line
// belongs to, so a "Personal chat" tap can open the right person's WhatsApp
// (personalchattap.ts).
//
// Admins only: this decides whose phone a lead's tap rings. Only this
// business's own personal lines are offered or accepted (listChannels is
// confined to the caller's business), and the number saved is the one WhatsApp
// reports for the line, so nobody can point a tap at a number they typed.
//
// When WhatsApp can't say a line's number (11 Dec 2026: two lines had dropped
// off the account and Meta no longer knew them), the chosen person's mobile
// from their LeadSquared profile is used instead, and marked as such. A line
// with neither is left as it was, and the other lines are still saved: one
// dead line used to stop all fifteen from saving.

const lastFour = (n: string) => n.replace(/\D/g, "").slice(-4);
const personName = (u: LsqUser) => `${u.firstName} ${u.lastName}`.trim() || u.email;

async function view() {
  const [channels, linked, configured, users] = await Promise.all([
    listChannels(),
    getSetting<unknown>(LINES_SETTING, {}).then(parseLines),
    lsqConfigured(),
    lsqUsers(),
  ]);
  const active = (users ?? []).filter(u => u.active);
  return {
    lsq: configured,
    usersRead: users !== null,
    lines: channels.filter(isPersonalLine).map(c => ({
      channelId: c.id,
      name: c.name,
      team: c.team,
      email: linked[c.id]?.email ?? null,
      last4: linked[c.id] ? lastFour(linked[c.id].number) : "",
      numberFrom: linked[c.id]?.source ?? null,
      suggestion: linked[c.id] ? null : suggestEmail(c.name, active),
    })),
    people: active.map(u => ({ email: u.email, name: personName(u) })),
  };
}

export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  return NextResponse.json(await view());
});

// POST { links: { [channelId]: email | "" } } — "" unlinks. Lines not named are kept.
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { links?: Record<string, unknown> };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const changes = body.links && typeof body.links === "object" && !Array.isArray(body.links) ? body.links : null;
  if (!changes || !Object.keys(changes).length) return NextResponse.json({ error: "Nothing to save." }, { status: 400 });
  if (Object.keys(changes).length > 200) return NextResponse.json({ error: "Too many lines at once." }, { status: 400 });

  if (!(await lsqConfigured())) {
    return NextResponse.json({ error: "Connect LeadSquared first, in Integrations → LeadSquared. A Personal chat button finds each lead's owner there." }, { status: 400 });
  }
  const channels = new Map((await listChannels()).filter(isPersonalLine).map(c => [c.id, c] as [string, Channel]));
  const users = await lsqUsers();
  // Fail closed: without the user list nobody can be checked, so nothing is saved.
  if (!users) return NextResponse.json({ error: "Couldn't read your LeadSquared users just now, so nothing was saved. Try again in a minute." }, { status: 502 });
  const active = new Map(users.filter(u => u.active).map(u => [u.email, u]));

  const next: Record<string, LinkedLine> = parseLines(await getSetting<unknown>(LINES_SETTING, {}));
  const done: string[] = [];
  const fromLeadSquared: string[] = [];
  const notLinked: string[] = [];
  for (const [channelId, raw] of Object.entries(changes)) {
    const channel = channels.get(channelId);
    if (!channel) return NextResponse.json({ error: "Only a team member's own WhatsApp line can be linked. API, campaign and automatic numbers can't." }, { status: 400 });
    const email = String(raw ?? "").trim().toLowerCase();
    if (!email) {
      if (next[channelId]) done.push(`${channel.name} → nobody`);
      delete next[channelId];
      continue;
    }
    if (!active.has(email)) return NextResponse.json({ error: `${email} isn't an active LeadSquared user. Pick someone from the list.` }, { status: 400 });
    const display = ((await displayNumberFor(channel).catch(() => null)) ?? "").replace(/\D/g, "");
    if (display.length >= 10) {
      next[channelId] = { email, number: display };
    } else {
      const mobile = await lsqUserMobile(active.get(email)!.id).catch(() => null);
      if (!mobile) { notLinked.push(channel.name); continue; }
      next[channelId] = { email, number: mobile, source: "leadsquared" };
      fromLeadSquared.push(channel.name);
    }
    done.push(`${channel.name} → ${email}`);
  }
  await setSetting(LINES_SETTING, next);
  const me = await currentUser();
  for (const d of done) logActivity(me, "personal_chat.link", d);
  return NextResponse.json({ success: true, fromLeadSquared, notLinked, ...(await view()) });
});
