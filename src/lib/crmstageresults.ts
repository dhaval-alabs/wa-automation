// Broadcast results from the CRM: "of the people this broadcast reached, how many
// moved to <stage> within a week" (contactevents.ts counts them).
//
// ── Why this is not just "leads on the stage, modified lately" ──────────────
//
// LeadSquared does not record WHEN a lead changed stage. It records when the
// lead was last modified, for any reason. "On Paid and modified since the
// broadcast" is not "moved to Paid since the broadcast": somebody fixing a
// field, a bulk re-assignment, an import — each touches leads that have been on
// the stage for years, and every one of them would read as a result.
//
// So when a business picks a stage to count, Mindbird first learns who is
// ALREADY on it (wa_crm_stage_seen, 0139) and counts nobody while it does.
// After that, a person counts the first time they are seen on the stage, at the
// time LeadSquared says the lead changed. Someone who leaves and comes back is
// not counted twice. A bulk edit of everyone on the stage counts no one.
//
// ── What it costs and what it does not do ───────────────────────────────────
//
// Learning a stage reads it 1,000 leads a page, a few pages a pass. After that
// each pass reads only leads changed since the last one. It sends nothing,
// changes nothing in the CRM and touches no conversation. Moves before a stage
// was picked cannot be known, so results count from the day it was picked.
//
// Which stages are watched is not a separate setting: it is every CRM stage any
// template or broadcast counts as a result (syncWatchedStages, on saving them).

import { db } from "./supabase";
import { ownRows } from "./tenantfilter";
import { aiTenantId } from "./ai-tenant";
import { getSetting, setSetting } from "./store";
import { leadPhonesOnStage, leadsOnStageSince, lsqConfigured, lsqPaused, type ChangedLead } from "./leadsquared";
import type { ResultMap } from "./contactevents";

export const CRM_STAGE_RESULTS_SETTING = "crm_stage_results";
export const CRM_STAGE_EVENT_PREFIX = "crm_stage:";
export const MAX_WATCHED_STAGES = 5;
const SEED_PAGE_SIZE = 1000;
const SEED_PAGES_PER_PASS = 4;
const SEED_MAX_PAGES = 200;            // 200,000 leads on one stage: past this, give up rather than read forever
const READ_LIMIT = 4000;               // leads read per incremental pass (leadsOnStageSince)
const COUNT_LIMIT = 1000;              // new arrivals recorded per pass; the rest wait for the next
const OVERLAP_MS = 2 * 60_000;         // re-read before the watermark: LeadSquared's clock is not ours
const CHUNK = 200;

export interface WatchedStage {
  stage: string;
  addedAt: string;
  /** Learning who is already on the stage: the next page to read, and when learning began. */
  seed: { page: number; startedAt: string } | null;
  /** When learning finished. Arrivals count only after this. null = still learning. */
  readyAt: string | null;
  /** Newest lead change already looked at. */
  watermark: string | null;
  lastRunAt?: string;
  lastCounted?: number;
  lastError?: string;
}
export interface CrmStageResults { stages: WatchedStage[] }

/** The result event for a stage: "crm_stage:" + the stage, with anything an event name can't hold as "_". */
export function stageEventKey(stage: string): string {
  return CRM_STAGE_EVENT_PREFIX + stage.trim().replace(/[^A-Za-z0-9_.-]+/g, "_").slice(0, 80);
}
export const isStageEvent = (event: string) => event.startsWith(CRM_STAGE_EVENT_PREFIX);
export const stageResultLabel = (stage: string) => `Moved to ${stage.trim()}`.slice(0, 40);

export function parseCrmStageResults(raw: unknown): CrmStageResults {
  const list = raw && typeof raw === "object" && Array.isArray((raw as { stages?: unknown }).stages) ? (raw as { stages: unknown[] }).stages : [];
  const stages: WatchedStage[] = [];
  for (const x of list) {
    if (!x || typeof x !== "object") continue;
    const s = x as Record<string, unknown>;
    const stage = String(s.stage ?? "").trim();
    if (!stage || stage.length > 200 || stages.some(w => w.stage === stage)) continue;
    const seedRaw = s.seed as { page?: unknown; startedAt?: unknown } | null | undefined;
    const iso = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);
    stages.push({
      stage,
      addedAt: iso(s.addedAt) ?? new Date(0).toISOString(),
      seed: seedRaw && Number(seedRaw.page) >= 1 && iso(seedRaw.startedAt) ? { page: Math.floor(Number(seedRaw.page)), startedAt: iso(seedRaw.startedAt)! } : null,
      readyAt: iso(s.readyAt),
      watermark: iso(s.watermark),
      ...(iso(s.lastRunAt) ? { lastRunAt: iso(s.lastRunAt)! } : {}),
      ...(Number.isFinite(Number(s.lastCounted)) && s.lastCounted !== undefined ? { lastCounted: Number(s.lastCounted) } : {}),
      ...(typeof s.lastError === "string" && s.lastError ? { lastError: s.lastError.slice(0, 300) } : {}),
    });
    if (stages.length >= MAX_WATCHED_STAGES) break;
  }
  return { stages };
}

/** Every stage event any template or broadcast counts, mapped back to the CRM's own stage name. */
export function stagesInUse(templates: ResultMap, broadcasts: ResultMap, stageOptions: string[]): string[] {
  const byKey = new Map(stageOptions.map(s => [stageEventKey(s), s] as const));
  const out: string[] = [];
  for (const list of [...Object.values(templates), ...Object.values(broadcasts)]) {
    for (const e of list) {
      const stage = isStageEvent(e.event) ? byKey.get(e.event) : undefined;
      if (stage && !out.includes(stage)) out.push(stage);
    }
  }
  return out;
}

/**
 * The watched list for the stages now in use: kept stages keep their progress,
 * new ones start learning, unused ones go. Pure.
 */
export function nextWatched(cur: CrmStageResults, inUse: string[], now: string): { next: CrmStageResults; added: string[]; removed: string[] } {
  const keep = cur.stages.filter(w => inUse.includes(w.stage));
  const added = inUse.filter(s => !cur.stages.some(w => w.stage === s));
  const removed = cur.stages.filter(w => !inUse.includes(w.stage)).map(w => w.stage);
  const fresh: WatchedStage[] = added.map(stage => ({ stage, addedAt: now, seed: { page: 1, startedAt: now }, readyAt: null, watermark: null }));
  return { next: { stages: [...keep, ...fresh] }, added, removed };
}

export async function getCrmStageResults(): Promise<CrmStageResults> {
  return parseCrmStageResults(await getSetting<unknown>(CRM_STAGE_RESULTS_SETTING, {}).catch(() => ({})));
}

/** True once 0139 is applied (the table exists). Before that, stage results can't be chosen. */
export async function crmStageResultsReady(): Promise<boolean> {
  try {
    const { error } = await db().from("wa_crm_stage_seen").select("phone10").limit(1);
    return !error;
  } catch { return false; }
}

/**
 * After results are saved: watch exactly the stages now counted. A stage nobody
 * counts any more is forgotten (its "already on it" list deleted), so picking it
 * again later starts fresh rather than from a stale list.
 */
export async function syncWatchedStages(templates: ResultMap, broadcasts: ResultMap, stageOptions: string[]): Promise<CrmStageResults> {
  const cur = await getCrmStageResults();
  const { next, added, removed } = nextWatched(cur, stagesInUse(templates, broadcasts, stageOptions), new Date().toISOString());
  if (!added.length && !removed.length) return cur;
  await setSetting(CRM_STAGE_RESULTS_SETTING, next);
  const tenantId = aiTenantId();
  if (tenantId) {
    for (const stage of removed) {
      try { await db().from("wa_crm_stage_seen").delete().eq("tenant_id", tenantId).eq("stage", stage); } catch { /* re-learned on next pick */ }
    }
  }
  return next;
}

/** Which of these numbers are already known on the stage. */
async function alreadySeen(stage: string, phones: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < phones.length; i += CHUNK) {
    const part = phones.slice(i, i + CHUNK);
    const { data, error } = await ownRows(db().from("wa_crm_stage_seen").select("phone10")).eq("stage", stage).in("phone10", part);
    if (error) throw error;
    for (const r of (data ?? []) as { phone10: string }[]) out.add(r.phone10);
  }
  return out;
}

async function remember(tenantId: string, stage: string, phones: string[]): Promise<void> {
  for (let i = 0; i < phones.length; i += 500) {
    const rows = phones.slice(i, i + 500).map(phone10 => ({ tenant_id: tenantId, stage, phone10 }));
    const { error } = await db().from("wa_crm_stage_seen").upsert(rows, { onConflict: "tenant_id,stage,phone10", ignoreDuplicates: true });
    if (error) throw error;
  }
}

const last10 = (c: ChangedLead) => String(c.ev.phone ?? "").replace(/\D/g, "").slice(-10);

/**
 * Pure: of the leads read this pass, which are arrivals, and how far the
 * watermark may move. Leads already known are dropped BEFORE the cap, so a pass
 * can never spend its whole allowance re-reading people it has seen.
 */
export function planArrivals(changed: ChangedLead[], seen: Set<string>, wm: number, nowMs: number, cap = COUNT_LIMIT): { arrivals: { phone10: string; at: number }[]; watermark: number } {
  const fresh: { phone10: string; at: number }[] = [];
  const picked = new Set<string>();
  for (const c of changed) {                        // oldest first
    const k = last10(c);
    if (k.length !== 10 || seen.has(k) || picked.has(k)) continue;
    picked.add(k);
    fresh.push({ phone10: k, at: c.modifiedAt });
  }
  if (fresh.length > cap) {
    const arrivals = fresh.slice(0, cap);
    return { arrivals, watermark: Math.max(wm, arrivals[arrivals.length - 1].at) };
  }
  const newest = changed.reduce((m, c) => Math.max(m, c.modifiedAt), wm);
  return { arrivals: fresh, watermark: changed.length ? newest : Math.max(wm, nowMs) };
}

export interface StageRun { stage: string; step: "learning" | "learned" | "counted" | "skipped"; counted?: number; pages?: number; error?: string }

async function runOne(w: WatchedStage, tenantId: string, now: Date): Promise<{ w: WatchedStage; run: StageRun }> {
  const nowIso = now.toISOString();

  // ── Learning who is already on the stage: counts nobody ───────────────────
  if (!w.readyAt) {
    const seed = w.seed ?? { page: 1, startedAt: nowIso };
    let page = seed.page, done = false, pages = 0;
    for (; pages < SEED_PAGES_PER_PASS; pages++, page++) {
      if (page > SEED_MAX_PAGES) { done = true; break; }
      const r = await leadPhonesOnStage(w.stage, page, SEED_PAGE_SIZE);
      if (r.error) return { w: { ...w, seed: { ...seed, page }, lastRunAt: nowIso, lastError: r.error }, run: { stage: w.stage, step: "skipped", error: r.error } };
      if (r.phones.length) await remember(tenantId, w.stage, r.phones);
      if (r.rows < SEED_PAGE_SIZE) { done = true; page++; break; }
    }
    if (!done) return { w: { ...w, seed: { ...seed, page }, lastRunAt: nowIso, lastError: undefined }, run: { stage: w.stage, step: "learning", pages } };
    // Leads changed while the pages were being read may have moved between
    // pages. Read them once more as "already on it", then start counting.
    const since = Date.parse(seed.startedAt) - OVERLAP_MS;
    const late = await leadsOnStageSince(w.stage, since, READ_LIMIT);
    if (late.error) return { w: { ...w, seed: { ...seed, page }, lastRunAt: nowIso, lastError: late.error }, run: { stage: w.stage, step: "skipped", error: late.error } };
    const phones = [...new Set(late.changed.map(last10).filter(k => k.length === 10))];
    if (phones.length) await remember(tenantId, w.stage, phones);
    const wm = late.changed.reduce((m, c) => Math.max(m, c.modifiedAt), now.getTime());
    console.log(JSON.stringify({ tag: "crm_stage_results", learned: true, stage: w.stage, pages: page - 1 }));
    return { w: { ...w, seed: null, readyAt: nowIso, watermark: new Date(wm).toISOString(), lastRunAt: nowIso, lastCounted: 0, lastError: undefined }, run: { stage: w.stage, step: "learned", pages } };
  }

  // ── Counting arrivals since the last pass ─────────────────────────────────
  const wm = Date.parse(w.watermark ?? w.readyAt);
  const res = await leadsOnStageSince(w.stage, wm - OVERLAP_MS, READ_LIMIT);
  if (res.error) return { w: { ...w, lastRunAt: nowIso, lastError: res.error }, run: { stage: w.stage, step: "skipped", error: res.error } };
  if (res.truncated) {
    console.error(JSON.stringify({ tag: "crm_stage_results", stage: w.stage, note: `More than ${READ_LIMIT} leads changed on this stage in one pass; the oldest of them were not read.` }));
  }
  const keys = [...new Set(res.changed.map(last10).filter(k => k.length === 10))];
  const seen = await alreadySeen(w.stage, keys);
  const { arrivals, watermark } = planArrivals(res.changed, seen, wm, now.getTime());
  if (arrivals.length) {
    await remember(tenantId, w.stage, arrivals.map(a => a.phone10));
    const event = stageEventKey(w.stage);
    const rows = arrivals.map(a => ({ tenant_id: tenantId, phone10: a.phone10, event, occurred_at: new Date(a.at).toISOString(), source: null, origin: "crm" }));
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await db().from("wa_contact_events").upsert(rows.slice(i, i + 500), { onConflict: "tenant_id,phone10,event,occurred_at", ignoreDuplicates: true });
      if (error) throw error;
    }
    console.log(JSON.stringify({ tag: "crm_stage_results", stage: w.stage, counted: arrivals.length }));
  }
  return { w: { ...w, watermark: new Date(watermark).toISOString(), lastRunAt: nowIso, lastCounted: arrivals.length, lastError: undefined }, run: { stage: w.stage, step: "counted", counted: arrivals.length } };
}

/** One pass over every watched stage. Never throws: the cron has other queues after it. */
export async function runCrmStageResults(opts: { now?: Date } = {}): Promise<{ ran: boolean; reason?: string; stages?: StageRun[] }> {
  const now = opts.now ?? new Date();
  try {
    const cfg = await getCrmStageResults();
    if (!cfg.stages.length) return { ran: false, reason: "no stages counted" };
    const tenantId = aiTenantId();
    if (!tenantId) return { ran: false, reason: "no business in context" };
    if (!await lsqConfigured()) return { ran: false, reason: "LeadSquared isn't configured" };
    if (await lsqPaused()) return { ran: false, reason: "LeadSquared sync is paused" };
    const runs: StageRun[] = [];
    const next: WatchedStage[] = [];
    for (const w of cfg.stages) {
      try {
        const r = await runOne(w, tenantId, now);
        next.push(r.w); runs.push(r.run);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        next.push({ ...w, lastRunAt: now.toISOString(), lastError: msg.slice(0, 300) });
        runs.push({ stage: w.stage, step: "skipped", error: msg });
      }
    }
    // Re-read before writing: results saved during this pass may have added or
    // dropped a stage, and that choice wins over this pass's progress.
    const latest = await getCrmStageResults();
    const merged = latest.stages.map(l => next.find(n => n.stage === l.stage && n.addedAt === l.addedAt) ?? l);
    await setSetting(CRM_STAGE_RESULTS_SETTING, { stages: merged });
    return { ran: true, stages: runs };
  } catch (e) {
    console.error("[crm_stage_results]", e instanceof Error ? e.message : e);
    return { ran: false, reason: "failed" };
  }
}
