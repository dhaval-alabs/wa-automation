// Multi-number / multi-WABA channels. Every sender accepts an optional
// ChannelCreds; when omitted (or when wa_channels is empty / migration 0013
// not applied) the META_WA_* env credentials are used — so single-number
// setups keep working with zero configuration.

import { db } from "./supabase";

export interface ChannelCreds {
  token: string;
  phoneId: string;
  wabaId: string;
  appId?: string | null;
}

export type ChannelKind = "whatsapp" | "instagram";

export interface Channel extends ChannelCreds {
  id: string;
  kind: ChannelKind;
  name: string;
  igUserId: string | null;    // IG professional account id (Messaging API), null for WA
  pageId: string | null;      // connected Facebook Page id (IG)
  agentId: string | null;     // default AI persona for conversations on this number
  active: boolean;
  isDefault: boolean;
  createdAt: string;
}

function mapChannel(r: Record<string, unknown>): Channel {
  return {
    id: r.id as string,
    kind: ((r.kind as ChannelKind) ?? "whatsapp"),
    name: r.name as string,
    token: r.access_token as string,
    phoneId: (r.phone_number_id as string) ?? "",
    wabaId: (r.waba_id as string) ?? "",
    igUserId: (r.ig_user_id as string | null) ?? null,
    pageId: (r.page_id as string | null) ?? null,
    appId: (r.app_id as string | null) ?? null,
    agentId: (r.agent_id as string | null) ?? null,
    active: (r.active as boolean) ?? true,
    isDefault: (r.is_default as boolean) ?? false,
    createdAt: r.created_at as string,
  };
}

export async function listChannels(): Promise<Channel[]> {
  try {
    const { data, error } = await db().from("wa_channels").select("*").order("created_at", { ascending: true });
    if (error) throw error;
    return (data ?? []).map(mapChannel);
  } catch { return []; }     // table missing → env single-number mode
}

export async function getChannel(id: string): Promise<Channel | null> {
  try {
    const { data } = await db().from("wa_channels").select("*").eq("id", id).maybeSingle();
    return data ? mapChannel(data as Record<string, unknown>) : null;
  } catch { return null; }
}

// Inbound routing: Meta puts the receiving number's phone_number_id in every webhook.
export async function getChannelByPhoneNumberId(phoneNumberId: string): Promise<Channel | null> {
  if (!phoneNumberId) return null;
  try {
    const { data } = await db().from("wa_channels").select("*").eq("phone_number_id", phoneNumberId).maybeSingle();
    return data ? mapChannel(data as Record<string, unknown>) : null;
  } catch { return null; }
}

// Inbound IG routing: the webhook entry id is the IG professional account id.
export async function getChannelByIgId(igUserId: string): Promise<Channel | null> {
  if (!igUserId) return null;
  try {
    const { data } = await db().from("wa_channels").select("*").eq("ig_user_id", igUserId).maybeSingle();
    return data ? mapChannel(data as Record<string, unknown>) : null;
  } catch { return null; }
}

// The channel used when a send doesn't specify one: the explicit default, else
// the first active channel, else null (= env credentials).
export async function getDefaultChannel(): Promise<Channel | null> {
  const all = (await listChannels()).filter(c => c.active);
  return all.find(c => c.isDefault) ?? all[0] ?? null;
}

// Resolve a channel reference (id | Channel | null/undefined) to creds-or-undefined.
// `undefined` tells the senders to use env credentials.
export async function credsFor(ref?: string | Channel | null): Promise<ChannelCreds | undefined> {
  if (!ref) return undefined;
  const c = typeof ref === "string" ? await getChannel(ref) : ref;
  return c ?? undefined;
}

export async function saveChannel(input: Partial<Channel> & { name: string; phoneId: string; wabaId: string; token: string }): Promise<Channel> {
  const row = {
    name: input.name.trim(),
    phone_number_id: input.phoneId.trim(),
    waba_id: input.wabaId.trim(),
    access_token: input.token.trim(),
    app_id: input.appId?.trim() || null,
    agent_id: input.agentId || null,
    active: input.active ?? true,
    is_default: input.isDefault ?? false,
  };
  // Only one default at a time.
  if (row.is_default) await db().from("wa_channels").update({ is_default: false }).eq("is_default", true);
  const q = input.id
    ? db().from("wa_channels").update(row).eq("id", input.id).select().single()
    : db().from("wa_channels").insert(row).select().single();
  const { data, error } = await q;
  if (error) throw error;
  return mapChannel(data as Record<string, unknown>);
}

// Save an Instagram channel (no phone/WABA; IG account id + page instead).
export async function saveInstagramChannel(input: {
  id?: string; name: string; igUserId: string; pageId?: string | null;
  token: string; agentId?: string | null; active?: boolean; isDefault?: boolean;
}): Promise<Channel> {
  const row = {
    kind: "instagram",
    name: input.name.trim(),
    ig_user_id: input.igUserId.trim(),
    page_id: input.pageId?.trim() || null,
    access_token: input.token.trim(),
    agent_id: input.agentId || null,
    active: input.active ?? true,
    is_default: input.isDefault ?? false,
  };
  if (row.is_default) await db().from("wa_channels").update({ is_default: false }).eq("is_default", true);
  const q = input.id
    ? db().from("wa_channels").update(row).eq("id", input.id).select().single()
    : db().from("wa_channels").insert(row).select().single();
  const { data, error } = await q;
  if (error) throw error;
  return mapChannel(data as Record<string, unknown>);
}

export async function deleteChannel(id: string): Promise<void> {
  const { error } = await db().from("wa_channels").delete().eq("id", id);
  if (error) throw error;
}
