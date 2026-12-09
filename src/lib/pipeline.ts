// Sales pipeline — a lightweight, WhatsApp-native Kanban. Each contact sits in
// at most one stage. Stages are configurable + ordered; moving a contact can
// fire automation (tag + sequence) and, when LeadSquared is connected, push the
// matching ProspectStage (hybrid: built-in by default, syncs to the CRM if set).

import { db } from "./supabase";
import { addContactTag } from "./store";
import { enroll } from "./sequences";
import { getLeadIdByPhone, updateLeadStage, lsqConfigured } from "./leadsquared";
import { announceStage } from "./conversions";

export interface PipelineStage {
  id: string;
  name: string;
  position: number;
  color: string | null;
  lsqStage: string | null;
  onEnterTag: string | null;
  onEnterSequenceId: string | null;
  isWon: boolean;
  isLost: boolean;
}

function mapStage(r: Record<string, unknown>): PipelineStage {
  return {
    id: r.id as string,
    name: (r.name as string) ?? "",
    position: (r.position as number) ?? 0,
    color: (r.color as string | null) ?? null,
    lsqStage: (r.lsq_stage as string | null) ?? null,
    onEnterTag: (r.on_enter_tag as string | null) ?? null,
    onEnterSequenceId: (r.on_enter_sequence_id as string | null) ?? null,
    isWon: (r.is_won as boolean) ?? false,
    isLost: (r.is_lost as boolean) ?? false,
  };
}

export async function listStages(): Promise<PipelineStage[]> {
  const { data } = await db().from("wa_pipeline_stages").select("*").order("position", { ascending: true });
  return (data ?? []).map(r => mapStage(r as Record<string, unknown>));
}

// Sensible starter pipeline, created once when no stages exist yet.
const DEFAULT_STAGES: { name: string; color: string; isWon?: boolean; isLost?: boolean }[] = [
  { name: "New", color: "#64748b" },
  { name: "Contacted", color: "#0ea5e9" },
  { name: "Qualified", color: "#8b5cf6" },
  { name: "Proposal", color: "#f59e0b" },
  { name: "Won", color: "#10b981", isWon: true },
  { name: "Lost", color: "#ef4444", isLost: true },
];

export async function ensureSeeded(): Promise<PipelineStage[]> {
  const existing = await listStages();
  if (existing.length) return existing;
  const rows = DEFAULT_STAGES.map((d, i) => ({ name: d.name, position: i, color: d.color, is_won: !!d.isWon, is_lost: !!d.isLost }));
  await db().from("wa_pipeline_stages").insert(rows).then(() => {}, () => {});
  return listStages();
}

export interface StageInput {
  id?: string; name: string; color?: string | null; lsqStage?: string | null;
  onEnterTag?: string | null; onEnterSequenceId?: string | null; isWon?: boolean; isLost?: boolean;
}
export async function saveStage(input: StageInput): Promise<PipelineStage> {
  const row: Record<string, unknown> = {
    name: input.name.trim(),
    color: input.color?.trim() || null,
    lsq_stage: input.lsqStage?.trim() || null,
    on_enter_tag: input.onEnterTag?.trim() || null,
    on_enter_sequence_id: input.onEnterSequenceId || null,
    is_won: input.isWon ?? false,
    is_lost: input.isLost ?? false,
  };
  if (input.id) {
    const { data, error } = await db().from("wa_pipeline_stages").update(row).eq("id", input.id).select().single();
    if (error) throw error;
    return mapStage(data as Record<string, unknown>);
  }
  // New stage goes to the end.
  const stages = await listStages();
  row.position = stages.length;
  const { data, error } = await db().from("wa_pipeline_stages").insert(row).select().single();
  if (error) throw error;
  return mapStage(data as Record<string, unknown>);
}

export async function deleteStage(id: string): Promise<void> {
  // contacts.pipeline_stage_id FK is ON DELETE SET NULL → cards fall off the board.
  const { error } = await db().from("wa_pipeline_stages").delete().eq("id", id);
  if (error) throw error;
}

export async function reorderStages(orderedIds: string[]): Promise<void> {
  await Promise.all(orderedIds.map((id, i) =>
    db().from("wa_pipeline_stages").update({ position: i }).eq("id", id).then(() => {}, () => {}),
  ));
}

export interface BoardCard {
  contactId: string; name: string; phone: string; tags: string[];
  stageId: string; lastMessage: string | null; lastInboundAt: string | null;
}
export interface Board { stages: PipelineStage[]; cards: BoardCard[] }

// Stages + every contact currently on the board, each card carrying its latest
// WhatsApp message snippet (one bulk conversation lookup, no N+1).
// `channelIds`: the numbers the viewer may see (teams.ts visibleChannelIds).
// null = every number. A member on one team used to get the latest message of
// every chat on the board, whichever number it was on (audit WABA-015). The
// cards stay (a contact's stage is not a conversation); the snippet comes only
// from a chat on one of their own numbers.
export async function getBoard(max = 500, channelIds: string[] | null = null): Promise<Board> {
  const stages = await ensureSeeded();
  const { data } = await db().from("contacts")
    .select("id,phone,name,tags,pipeline_stage_id,pipeline_updated_at")
    .not("pipeline_stage_id", "is", null)
    .order("pipeline_updated_at", { ascending: false, nullsFirst: false })
    .limit(max);
  const rows = (data ?? []) as Record<string, unknown>[];
  const phones = [...new Set(rows.map(r => r.phone as string))].filter(Boolean);
  const convMap = new Map<string, { lastMessage: string | null; lastInboundAt: string | null }>();
  if (phones.length && (channelIds === null || channelIds.length)) {
    let q = db().from("wa_conversations").select("phone,last_message,last_inbound_at").in("phone", phones);
    if (channelIds !== null) q = q.in("channel_id", channelIds);
    const { data: cs } = await q;
    for (const c of (cs ?? []) as Record<string, unknown>[]) {
      convMap.set(c.phone as string, { lastMessage: (c.last_message as string | null) ?? null, lastInboundAt: (c.last_inbound_at as string | null) ?? null });
    }
  }
  const cards: BoardCard[] = rows.map(r => ({
    contactId: r.id as string,
    name: (r.name as string) || "",
    phone: r.phone as string,
    tags: (r.tags as string[]) ?? [],
    stageId: r.pipeline_stage_id as string,
    lastMessage: convMap.get(r.phone as string)?.lastMessage ?? null,
    lastInboundAt: convMap.get(r.phone as string)?.lastInboundAt ?? null,
  }));
  return { stages, cards };
}

// Fast path: just set the contact's stage (the drag itself). Effects (automation
// + CRM sync) run separately so the UI returns instantly.
export async function moveContact(contactId: string, stageId: string | null): Promise<void> {
  const { error } = await db().from("contacts")
    .update({ pipeline_stage_id: stageId, pipeline_updated_at: new Date().toISOString() })
    .eq("id", contactId);
  if (error) throw error;
}

// Side effects of landing in a stage: auto-tag, auto-enrol, and push the mapped
// LeadSquared ProspectStage. Best-effort — never blocks the move. Run in after().
export async function applyStageEffects(contactId: string, stageId: string): Promise<void> {
  const { data: c } = await db().from("contacts").select("phone").eq("id", contactId).maybeSingle();
  const phone = (c?.phone as string) || "";
  if (!phone) return;
  const stage = (await listStages()).find(s => s.id === stageId);
  if (!stage) return;
  if (stage.onEnterTag) await addContactTag(phone, stage.onEnterTag).catch(() => {});
  if (stage.onEnterSequenceId) await enroll(stage.onEnterSequenceId, { phone, platform: "whatsapp" }).catch(() => {});
  await announceStage(phone, stage.name);   // the connected ad platform, for leads that came from its ads
  if (stage.lsqStage && await lsqConfigured()) {
    const leadId = await getLeadIdByPhone(phone).catch(() => null);
    if (leadId) await updateLeadStage(leadId, stage.lsqStage).catch(() => {});
  }
}

// ── Stage lookup for the inbox ────────────────────────────────────────────────
// Live Chat shows a stage chip on every conversation row, so it needs the stage
// for up to 150 phones at once. Deliberately ONE batched query per call rather
// than a lookup per conversation: the inbox polls every 10 seconds, and 150
// round-trips on that cadence would dominate the page's database traffic.
//
// Returns a phone → {name, color} map. Phones with no contact row (every
// Instagram/Messenger thread, which is keyed by IGSID) or no stage are simply
// absent, and the caller renders no chip.
export async function stagesByPhone(phones: string[]): Promise<Record<string, { name: string; color: string | null; isWon: boolean; isLost: boolean }>> {
  const unique = [...new Set(phones.filter(Boolean))];
  if (unique.length === 0) return {};
  const out: Record<string, { name: string; color: string | null; isWon: boolean; isLost: boolean }> = {};
  try {
    const [{ data: rows }, stages] = await Promise.all([
      db().from("contacts").select("phone, pipeline_stage_id").in("phone", unique).not("pipeline_stage_id", "is", null),
      listStages(),
    ]);
    const byId = new Map(stages.map(s => [s.id, s]));
    for (const r of rows ?? []) {
      const s = byId.get((r as { pipeline_stage_id: string }).pipeline_stage_id);
      if (s) out[(r as { phone: string }).phone] = { name: s.name, color: s.color, isWon: s.isWon, isLost: s.isLost };
    }
  } catch {
    // Pipeline tables not migrated, or the column is missing — the inbox must
    // still render, just without stage chips.
    return {};
  }
  return out;
}
