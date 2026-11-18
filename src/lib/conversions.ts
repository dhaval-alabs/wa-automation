// A lead moved to a new stage: tell the connected ad platform, if the lead came
// from one of its ads.
//
// Called from every place a stage changes: the portal pipeline and the
// LeadSquared sync (webhook and poll). It only SPEAKS when Mindbird holds an ad
// platform's identifier for the lead: a Meta click id (WhatsApp ad or website),
// a Meta lead-form id, or a Google click id. Without one there is nothing to
// credit. That keeps a business's organic leads, and every
// tenant without the Meta connection, entirely untouched.
//
// Never throws and never waits on Meta: it hands the event to the outbound
// layer, which runs after the response, keeps a log row per send, and sends each
// (lead, stage) once.

import { announce } from "./integrations/delivery";
import { getContactByPhoneLoose } from "./store";

const onlyDigits = (s: string) => s.replace(/\D/g, "");

export async function announceStage(phone: string, stage: string): Promise<void> {
  try {
    const name = stage.trim();
    if (!name || !phone) return;
    const c = await getContactByPhoneLoose(phone).catch(() => null);
    if (!c) return;
    const a = c.attributes ?? {};
    const pick = (k: string) => (a[k] ?? "").trim();
    const ctwaClid = pick("ctwa_clid"), metaLeadId = pick("meta_lead_id"), fbclid = pick("fbclid"), gclid = pick("gclid");
    if (!ctwaClid && !metaLeadId && !fbclid && !gclid) return;   // from no ad: nothing to credit
    // When the click was first seen. Stamped with the click id where we know it;
    // otherwise the contact's creation is the closest honest bound.
    const seen = Number(pick("fbclid_at")) || Date.parse(c.createdAt) || undefined;
    announce({
      key: "lead.stage_changed", channelId: c.channelId ?? null, platform: "whatsapp",
      phone: onlyDigits(c.phone), name: c.name || "", email: c.email ?? undefined, stage: name,
      ids: {
        ...(ctwaClid ? { ctwaClid } : {}), ...(metaLeadId ? { metaLeadId } : {}),
        ...(fbclid ? { fbclid, fbclidAt: seen } : {}), ...(gclid ? { gclid } : {}),
      },
      dedupeKey: `${onlyDigits(c.phone)}:${name.toLowerCase()}`,
    });
  } catch { /* an announcement must never break the stage change */ }
}
