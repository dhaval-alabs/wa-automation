import { NextResponse } from "next/server";
import { getChannel, listChannels } from "@/lib/channels";
import { fetchTemplates, createTemplate, uploadSampleMedia } from "@/lib/whatsapp";
import { numberState } from "@/lib/numberstate";
import { templateToInput, copyTemplatesTo } from "@/lib/templatecopy";
import { adoptTemplates } from "@/lib/templateguard";
import { extFetch } from "@/lib/extfetch";
import { currentUser, requireRoleAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Copy approved templates from one of this business's WhatsApp numbers to
// another (templatecopy.ts). Admins only, like creating a template: what is
// copied can be approved by Meta and sent to anyone.

// A sample image is fetched only from Meta's own file servers: the address comes
// from Meta's answer, but nothing else is ever fetched on its say-so.
const META_FILE_HOST = /(^|\.)(fbcdn\.net|fbsbx\.com|whatsapp\.net|facebook\.com)$/i;
const MAX_SAMPLE_BYTES = 16 * 1024 * 1024;

async function downloadSample(url: string): Promise<{ bytes: ArrayBuffer; mime: string }> {
  const u = new URL(url);
  if (u.protocol !== "https:" || !META_FILE_HOST.test(u.hostname)) throw new Error("The sample image isn't on Meta's servers, so it was not fetched.");
  const res = await extFetch(u, { cache: "no-store" });
  if (!res.ok) throw new Error(`Meta's sample image could not be downloaded (HTTP ${res.status}).`);
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength > MAX_SAMPLE_BYTES) throw new Error("The sample file is larger than 16 MB.");
  return { bytes, mime: (res.headers.get("content-type") ?? "image/jpeg").split(";")[0].trim() };
}

// GET ?from=<number id> — the approved templates on that number, whether each can
// be copied (and why not), and every WhatsApp number of this business with its
// state and how many approved templates it has.
export const GET = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const fromId = new URL(req.url).searchParams.get("from") ?? "";
  const numbers = (await listChannels()).filter(c => (c.kind ?? "whatsapp") === "whatsapp" && c.token && c.phoneId);
  const rows = await Promise.all(numbers.map(async c => {
    const [state, approved] = await Promise.all([
      numberState(c).catch(() => null),
      fetchTemplates(c).then(t => t.filter(x => x.status === "APPROVED").length).catch(() => null),
    ]);
    return { id: c.id, name: c.name, active: c.active, state: state?.state ?? "unknown", message: state?.message ?? "", approved };
  }));
  const from = fromId ? numbers.find(c => c.id === fromId) : null;
  const templates = from
    ? (await fetchTemplates(from).catch(() => [])).filter(t => t.status === "APPROVED").map(t => {
        const r = templateToInput(t);
        return { name: t.name, language: t.language, category: t.category, copyable: !!r.input, reason: r.problem ?? null };
      })
    : [];
  return NextResponse.json({ numbers: rows, templates });
});

// POST { from, to, names } — copy these templates to ONE number (the screen calls
// it once per number, so a long list never runs out of time).
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { from?: unknown; to?: unknown; names?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const fromId = typeof body.from === "string" ? body.from : "";
  const toId = typeof body.to === "string" ? body.to : "";
  const names = Array.isArray(body.names) ? body.names.filter((n): n is string => typeof n === "string" && /^[a-z0-9_]{1,512}$/.test(n)).slice(0, 50) : [];
  if (!fromId || !toId || fromId === toId) return NextResponse.json({ error: "Pick a number to copy from and a different number to copy to." }, { status: 400 });
  if (!names.length) return NextResponse.json({ error: "Pick at least one template." }, { status: 400 });
  // Both must be THIS business's numbers. An unknown id would otherwise fall
  // back to the default number's credentials (credsFor), so it is refused.
  const [from, to] = await Promise.all([getChannel(fromId), getChannel(toId)]);
  if (!from || !to) return NextResponse.json({ error: "Pick numbers from this business." }, { status: 404 });
  const target = await numberState(to);
  if (target.state !== "ok" && target.state !== "unknown") return NextResponse.json({ ...errorBody(target.message) }, { status: 409 });

  const results = await copyTemplatesTo(names, {
    sourceTemplates: () => fetchTemplates(from),
    targetTemplateNames: async () => new Set((await fetchTemplates(to)).map(t => t.name)),
    downloadSample,
    uploadSample: file => uploadSampleMedia(file, to),
    create: input => createTemplate(input, to),
  });
  const submitted = results.filter(r => r.outcome === "submitted").map(r => r.name);
  // Our own new templates join the tamper baseline, or the hourly health sweep
  // would report them as an intrusion.
  if (submitted.length) await adoptTemplates(to.wabaId ?? "", submitted).catch(() => undefined);
  logActivity(await currentUser(), "template.copy", `${submitted.length} of ${names.length} from ${from.name} to ${to.name}`);
  return NextResponse.json({ results });
});
