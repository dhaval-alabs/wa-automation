// A lead moved to a new stage: tell the connected ad platform, if the lead came
// from one of its ads.
//
// Called from every place a stage changes: the portal pipeline and the
// LeadSquared sync (webhook and poll). It only SPEAKS when Mindbird holds Meta's
// identifier for the lead's ad click or lead form, because without one there is
// nothing for Meta to credit. That keeps a business's organic leads, and every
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
    const ctwaClid = (c.attributes?.ctwa_clid ?? "").trim();
    const metaLeadId = (c.attributes?.meta_lead_id ?? "").trim();
    if (!ctwaClid && !metaLeadId) return;   // not from a Meta ad: nothing to tell Meta
    announce({
      key: "lead.stage_changed", channelId: c.channelId ?? null, platform: "whatsapp",
      phone: onlyDigits(c.phone), name: c.name || "", stage: name,
      ids: { ...(ctwaClid ? { ctwaClid } : {}), ...(metaLeadId ? { metaLeadId } : {}) },
      dedupeKey: `${onlyDigits(c.phone)}:${name.toLowerCase()}`,
    });
  } catch { /* an announcement must never break the stage change */ }
}
