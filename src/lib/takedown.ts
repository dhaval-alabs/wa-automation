// Removing specific content on a legal order — the platform owner's tool.
//
// India's IT Rules (as amended, in force 20 Feb 2026) expect content to come
// down within 3 hours of a government or court order. Before this, the owner
// could suspend a whole business but could not remove ONE message or ONE file
// without a database console, which is neither fast nor recorded.
//
// Two ways in, because orders name content in two ways:
//   · a file link (media.mindbird.ai/..., or an older storage link): the file
//     is deleted wherever it is stored, and every message in any business that
//     showed it has the attachment cleared;
//   · a message, found by business + number: its text is replaced by a note
//     and its attachment (if any) taken down as above.
//
// Every action needs the order's reference and is written to the owner audit
// trail (tenant_audit) with who, when, what and how many. Looking messages up
// is recorded too: reading a business's chats is only for answering an order.
//
// Not reached: messages already moved to the cold archive keep their text (the
// file they point at is still deleted), and copies outside Mindbird (Meta, a
// business's CRM) are the owner's to raise with them.

import { serviceDb } from "./supabase";
import { scopeToBusiness } from "./scopedclient";
import { bucketPathOf, r2PathOf, type BackendName } from "./mediastore";
import { removeStoredFile, phoneVariants } from "./personerase";

type Db = ReturnType<typeof serviceDb>;
export const REMOVED_NOTE = "[Removed on a legal order]";

export interface TakedownDeps {
  /** Unscoped: a file link can be shown in any business. Owner-only callers. */
  platformDb: Db;
  /** Confined to one business. */
  businessDb(tenantId: string): Db;
  removeFile(row: { backend: BackendName; path: string }): Promise<void>;
  pathOf(url: string): string | null;
}

// Built on first use, not at import: the database client needs the server's environment.
let built: TakedownDeps | null = null;
function live(): TakedownDeps {
  return built ??= {
    platformDb: serviceDb(),
    businessDb: (t) => scopeToBusiness(serviceDb(), t),
    removeFile: removeStoredFile,
    pathOf: (url) => bucketPathOf(url) ?? r2PathOf(url),
  };
}

/** An order reference is required: what was removed must be traceable to why. */
export function orderProblem(order: unknown): string | null {
  const o = typeof order === "string" ? order.trim() : "";
  if (o.length < 4) return "Enter the order's reference (court or authority, number and date).";
  if (o.length > 300) return "Keep the order reference under 300 characters.";
  return null;
}

export interface FileTakedown { path: string; files: number; messages: number; tenants: string[] }

/** Take a stored file down everywhere, and clear it from every message that showed it. */
export async function takedownFile(url: string, deps: TakedownDeps = live()): Promise<FileTakedown> {
  const path = deps.pathOf(url.trim());
  if (!path) throw new Error("That link isn't a file stored by Mindbird.");
  const db = deps.platformDb;
  const { data: files, error } = await db.from("wa_media_files").select("sha256, path, backend, tenant_id").eq("path", path);
  if (error) throw new Error(`wa_media_files: ${error.message}`);
  const rows = (files ?? []) as { sha256: string; path: string; backend: BackendName; tenant_id: string }[];
  // Remove the bytes first: if that fails, nothing else changes and it can be retried.
  if (rows.length) {
    for (const f of rows) await deps.removeFile(f);
  } else {
    // Not catalogued (older uploads): still remove it from the store the link names.
    await deps.removeFile({ backend: r2PathOf(url) ? "r2" : "supabase", path });
  }
  if (rows.length) await db.from("wa_media_files").delete().eq("path", path);

  // Messages that showed it. `like` narrows the search; the exact path check decides.
  const { data: msgs, error: mErr } = await db.from("wa_conv_messages").select("id, media_url, tenant_id").like("media_url", `%${path}`);
  if (mErr) throw new Error(`wa_conv_messages: ${mErr.message}`);
  const hit = ((msgs ?? []) as { id: string; media_url: string | null; tenant_id: string }[]).filter(m => deps.pathOf(m.media_url ?? "") === path);
  for (const m of hit) {
    const { error: u } = await db.from("wa_conv_messages").update({ media_url: null, media_type: null }).eq("id", m.id);
    if (u) throw new Error(`wa_conv_messages: ${u.message}`);
  }
  return { path, files: rows.length || 1, messages: hit.length, tenants: [...new Set([...rows.map(r => r.tenant_id), ...hit.map(m => m.tenant_id)])] };
}

export interface FoundMessage { id: string; at: string; from: "customer" | "business"; body: string; mediaUrl: string | null }

/** One business's messages with one number, newest first, to pick what an order names. */
export async function findMessages(tenantId: string, phone: string, deps: TakedownDeps = live()): Promise<FoundMessage[]> {
  const v = phoneVariants(phone);
  if (!tenantId || !v) throw new Error("Pick a business and type the full number.");
  const db = deps.businessDb(tenantId);
  const { data: convs, error } = await db.from("wa_conversations").select("id").in("phone", v.exact);
  if (error) throw new Error(`wa_conversations: ${error.message}`);
  const ids = ((convs ?? []) as { id: string }[]).map(c => c.id);
  if (!ids.length) return [];
  const { data, error: mErr } = await db.from("wa_conv_messages").select("id, created_at, role, body, media_url")
    .in("conversation_id", ids).order("created_at", { ascending: false }).limit(200);
  if (mErr) throw new Error(`wa_conv_messages: ${mErr.message}`);
  return ((data ?? []) as { id: string; created_at: string; role: string; body: string | null; media_url: string | null }[]).map(m => ({
    id: m.id, at: m.created_at, from: m.role === "user" ? "customer" : "business",
    body: (m.body ?? "").slice(0, 500), mediaUrl: m.media_url,
  }));
}

/** Replace one message's text with a note and take its attachment down. */
export async function takedownMessage(tenantId: string, messageId: string, deps: TakedownDeps = live()): Promise<{ file: FileTakedown | null }> {
  const db = deps.businessDb(tenantId);
  const { data, error } = await db.from("wa_conv_messages").select("id, media_url").eq("id", messageId).maybeSingle();
  if (error) throw new Error(`wa_conv_messages: ${error.message}`);
  if (!data) throw new Error("That message isn't in this business (it may have moved to the archive).");
  const media = (data as { media_url: string | null }).media_url;
  const file = media && deps.pathOf(media) ? await takedownFile(media, deps) : null;
  const { error: u } = await db.from("wa_conv_messages").update({ body: REMOVED_NOTE, media_url: null, media_type: null }).eq("id", messageId);
  if (u) throw new Error(`wa_conv_messages: ${u.message}`);
  return { file };
}
