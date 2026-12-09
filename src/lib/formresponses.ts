// WhatsApp form lifecycle tracking — sent → submitted / abandoned.
// Lets the Responses view list every submission and the chat show whether a
// form was completed or dropped.

import { db } from "./supabase";

export type FormStatus = "sent" | "submitted" | "abandoned";
export interface FormResponse {
  id: string;
  conversationId: string | null;
  phone: string;
  formId: string | null;
  status: FormStatus;
  data: Record<string, string> | null;
  sentAt: string;
  submittedAt: string | null;
}

function mapResp(r: Record<string, unknown>): FormResponse {
  return {
    id: r.id as string,
    conversationId: (r.conversation_id as string | null) ?? null,
    phone: (r.phone as string) ?? "",
    formId: (r.form_id as string | null) ?? null,
    status: (r.status as FormStatus) ?? "sent",
    data: (r.data as Record<string, string> | null) ?? null,
    sentAt: r.sent_at as string,
    submittedAt: (r.submitted_at as string | null) ?? null,
  };
}

// A form was just sent to the user. Any earlier still-open form for this
// conversation is considered abandoned (a new one superseded it).
export async function recordFormSent(conversationId: string, phone: string, formId: string | null): Promise<void> {
  await db().from("wa_form_responses").update({ status: "abandoned" }).eq("conversation_id", conversationId).eq("status", "sent").then(() => {}, () => {});
  await db().from("wa_form_responses").insert({ conversation_id: conversationId, phone, form_id: formId || null }).then(() => {}, () => {});
}

// The user submitted a form. Resolve the latest open 'sent' row → 'submitted'
// with the answers; if none is open (form sent outside a tracked flow), insert one.
export async function recordFormSubmitted(conversationId: string, phone: string, data: Record<string, string>): Promise<void> {
  const now = new Date().toISOString();
  const { data: rows } = await db().from("wa_form_responses").select("id, form_id")
    .eq("conversation_id", conversationId).eq("status", "sent").order("sent_at", { ascending: false }).limit(1);
  if (rows && rows.length) {
    await db().from("wa_form_responses").update({ status: "submitted", data, submitted_at: now }).eq("id", (rows[0] as Record<string, unknown>).id as string).then(() => {}, () => {});
  } else {
    await db().from("wa_form_responses").insert({ conversation_id: conversationId, phone, status: "submitted", data, submitted_at: now }).then(() => {}, () => {});
  }
}

// Mark the conversation's open form as abandoned. Returns true if one was open
// (so the caller can post a one-time "not completed" note in the chat).
export async function markFormAbandoned(conversationId: string): Promise<boolean> {
  const { data: rows } = await db().from("wa_form_responses").select("id").eq("conversation_id", conversationId).eq("status", "sent").limit(1);
  if (!rows || !rows.length) return false;
  await db().from("wa_form_responses").update({ status: "abandoned" }).eq("conversation_id", conversationId).eq("status", "sent").then(() => {}, () => {});
  return true;
}

// `channelIds`: the numbers the viewer may see (teams.ts visibleChannelIds);
// null = every number. Members used to see every response whatever number the
// chat was on (audit WABA-015). The table has no channel column, so a
// response is kept when its chat is on one of the viewer's numbers.
export async function listFormResponses(limit = 100, channelIds: string[] | null = null): Promise<FormResponse[]> {
  if (channelIds !== null && channelIds.length === 0) return [];
  const { data } = await db().from("wa_form_responses").select("*").order("sent_at", { ascending: false }).limit(Math.min(500, limit));
  const rows = (data ?? []) as Record<string, unknown>[];
  if (channelIds === null) return rows.map(mapResp);
  const convIds = [...new Set(rows.map(r => r.conversation_id as string | null).filter((x): x is string => !!x))];
  const allowed = new Set(channelIds);
  const mine = new Set<string>();
  for (let i = 0; i < convIds.length; i += 100) {
    const { data: cs } = await db().from("wa_conversations").select("id, channel_id").in("id", convIds.slice(i, i + 100));
    for (const c of (cs ?? []) as Record<string, unknown>[]) if (allowed.has(c.channel_id as string)) mine.add(c.id as string);
  }
  return rows.filter(r => mine.has(r.conversation_id as string)).map(mapResp);
}
