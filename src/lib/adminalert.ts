// Tell a business's admins about something they must fix, once.
//
// "Once" is claimed by INSERTING a marker row into wa_settings: two servers
// hitting the same problem at the same moment cannot both send, because the
// second insert hits the (tenant_id, key) primary key and stops. An in-process
// memo saves the database round trip on repeats.

import { serviceDb } from "./supabase";

const claimed = new Set<string>();

export async function alertAdminsOnce(tenantId: string, claimKey: string, mail: { subject: string; text: string }): Promise<boolean> {
  const memo = `${tenantId}:${claimKey}`;
  if (claimed.has(memo)) return false;
  claimed.add(memo);
  try {
    const db = serviceDb();
    const now = new Date().toISOString();
    const { error } = await db.from("wa_settings").insert({ tenant_id: tenantId, key: claimKey.slice(0, 200), value: { at: now }, updated_at: now });
    if (error) return false;   // already claimed (or refused): never a duplicate email
    const { data: users } = await db.from("wa_users").select("email, role, active").eq("tenant_id", tenantId).eq("role", "admin").eq("active", true);
    const to = [...new Set(((users ?? []) as { email?: string }[]).map(u => (u.email ?? "").trim().toLowerCase()).filter(e => /@/.test(e)))];
    if (!to.length) return false;
    const { sendMail } = await import("./mail");
    for (const addr of to) await sendMail({ to: addr, subject: mail.subject, text: mail.text, kind: "alert", tenantId }).catch(() => null);
    return true;
  } catch (e) {
    console.error("[adminalert] failed", e);
    return false;
  }
}
