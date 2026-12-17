// Downloading everything one business holds about one person — the other half
// of personerase.ts.
//
// A person may ask a business what data it holds about them: DPDP s.11 (a
// summary of the personal data and the processing), and the access rights in
// the Saudi, UAE, Oman, Bahrain and Qatar laws. The business answers; as its
// processor Mindbird has to make that possible. Until now there was only
// "Erase", and "Download" meant copying screens by hand.
//
// What it contains is exactly what Erase removes (ERASE_STEPS, read instead of
// deleted), plus what Erase keeps on purpose but is still about them: the
// do-not-contact entry and the team's notes on their chats. The tool list at
// the end says where their data may also sit (connected tools, Meta).
//
// What it leaves out, because it is not the person's to receive: the business
// id, and any secret-shaped column (hashes, tokens, one-time codes). The team's
// audit log stays out too, like it stays on erase.
//
// Every read runs on a client confined to the business (scopeToBusiness), so a
// number known to two businesses only ever returns this business's rows.

import { serviceDb } from "./supabase";
import { scopeToBusiness } from "./scopedclient";
import { archivedMessages } from "./messagearchive";
import { listConversationNotes } from "./store";
import { ERASE_STEPS, phoneVariants } from "./personerase";
import { lsqConfigured } from "./leadsquared";

type Db = ReturnType<typeof serviceDb>;
type Row = Record<string, unknown>;

export interface ExportDeps {
  db: Db;
  readArchive(conversationId: string): Promise<Row[]>;
  readNotes(conversationId: string): Promise<unknown[]>;
}

export interface PersonExport {
  about: { number: string; madeAt: string; note: string };
  summary: Record<string, number>;
  data: Record<string, Row[]>;
  archivedMessages: Row[];
  teamNotes: unknown[];
  doNotContact: Row[];
  alsoSharedWith: string[];
  /** Tables that could not be read; the download says so instead of looking complete. */
  unreadable: string[];
}

/** Columns never handed out: the business id and anything secret-shaped. */
const HIDDEN = /^(tenant_id|.*(hash|secret|token|password|_enc)|code)$/i;

export function cleanRow(row: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) if (!HIDDEN.test(k)) out[k] = v;
  return out;
}

const CHUNK = 200;
async function readIn(db: Db, table: string, column: string, values: string[]): Promise<Row[]> {
  const out: Row[] = [];
  for (let i = 0; i < values.length; i += CHUNK) {
    const { data, error } = await db.from(table).select("*").in(column, values.slice(i, i + CHUNK));
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...((data ?? []) as Row[]));
  }
  return out;
}

function defaultDeps(tenantId: string): ExportDeps {
  return {
    db: scopeToBusiness(serviceDb(), tenantId),
    readArchive: (id) => archivedMessages(id, 1_000_000, { tenantId }),
    readNotes: (id) => listConversationNotes(id),
  };
}

/** Plain names of where this business sends people's data besides Mindbird. */
async function sharedWith(db: Db): Promise<string[]> {
  const out = ["Meta (WhatsApp, Instagram, Messenger): the messages themselves travel through Meta"];
  try {
    const { data } = await db.from("wa_integrations").select("kind, status");
    const kinds = [...new Set(((data ?? []) as { kind: string; status: string }[]).filter(r => r.status === "connected").map(r => r.kind))];
    for (const k of kinds) out.push(`${k}: a tool this business connected`);
  } catch { /* the list is a courtesy; the data above is what matters */ }
  if (await lsqConfigured().catch(() => false)) out.push("LeadSquared: this business's CRM, where chats and lead details are copied");
  return out;
}

/**
 * Everything one business holds about one person. Throws, having returned
 * nothing, when the person can't be looked up; a table that fails later is
 * listed in `unreadable` rather than silently left out.
 */
export async function exportPerson(input: { tenantId: string; phone: string }, deps: ExportDeps = defaultDeps(input.tenantId)): Promise<PersonExport> {
  if (!input.tenantId) throw new Error("No business to read from.");
  const v = phoneVariants(input.phone);
  if (!v) throw new Error("That is not a number we can look up.");
  const { db } = deps;

  const convRows = [...await readIn(db, "wa_conversations", "phone", v.exact), ...await readIn(db, "wa_conversations", "lead_phone", v.exact)];
  const convs = new Map(convRows.map(c => [String(c.id), c]));
  const convIds = [...convs.keys()];
  const phones = [...new Set([...v.exact, ...convRows.map(c => String(c.phone ?? "")).filter(Boolean)])];
  const contactRows = await readIn(db, "contacts", "phone", v.exact);
  const contactIds = contactRows.map(c => String(c.id));

  const data: Record<string, Row[]> = { contacts: contactRows.map(cleanRow), wa_conversations: [...convs.values()].map(cleanRow) };
  const unreadable: string[] = [];
  const keysFor = { conversation: convIds, phone: phones, last10: [v.last10], contact: contactIds } as const;

  for (const step of ERASE_STEPS) {
    if (step.table === "wa_conversations" || step.table === "contacts") continue;
    const keys = keysFor[step.key];
    if (!keys.length) continue;
    try {
      const rows = await readIn(db, step.table, step.column, [...keys]);
      // The same table can be reached by two keys (by chat and by number): keep each row once.
      const seen = new Set((data[step.table] ?? []).map(r => JSON.stringify(r)));
      const add = rows.map(cleanRow).filter(r => { const k = JSON.stringify(r); if (seen.has(k)) return false; seen.add(k); return true; });
      data[step.table] = [...(data[step.table] ?? []), ...add];
    } catch {
      if (!unreadable.includes(step.table)) unreadable.push(step.table);
    }
  }

  const archived: Row[] = [];
  const teamNotes: unknown[] = [];
  for (const id of convIds) {
    try { archived.push(...(await deps.readArchive(id)).map(cleanRow)); } catch { if (!unreadable.includes("archived messages")) unreadable.push("archived messages"); }
    try { teamNotes.push(...await deps.readNotes(id)); } catch { if (!unreadable.includes("team notes")) unreadable.push("team notes"); }
  }

  let doNotContact: Row[] = [];
  try { doNotContact = (await readIn(db, "wa_optouts", "phone", phones)).map(cleanRow); } catch { unreadable.push("wa_optouts"); }

  const summary: Record<string, number> = {};
  for (const [t, rows] of Object.entries(data)) if (rows.length) summary[t] = rows.length;
  if (archived.length) summary["archived messages"] = archived.length;
  if (teamNotes.length) summary["team notes"] = teamNotes.length;
  if (doNotContact.length) summary["do-not-contact entries"] = doNotContact.length;

  return {
    about: {
      number: `…${v.last10.slice(-4)}`,
      madeAt: new Date().toISOString(),
      note: "Everything this business holds about this person in Mindbird. Copies in tools the business connected, and Meta's own copies, are not included: ask those directly.",
    },
    summary, data, archivedMessages: archived, teamNotes, doNotContact,
    alsoSharedWith: await sharedWith(db),
    unreadable,
  };
}
