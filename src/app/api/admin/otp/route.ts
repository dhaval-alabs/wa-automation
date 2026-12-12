export const maxDuration = 30;
import { featureGate } from "@/lib/featuregate";
import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { setSetting } from "@/lib/store";
import { credsFor } from "@/lib/channels";
import { fetchTemplates, createAuthTemplate, wabaCreds } from "@/lib/whatsapp";
import { adoptTemplates } from "@/lib/templateguard";
import { otpStatus, setOtpRoutes, OTP_CHANNEL_KEY, OTP_TEMPLATE_LANG, type OtpRoute } from "@/lib/otp";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// The OTP template is WABA-scoped, so its approval state is per number. Fetch it
// for every distinct number in use (default + each area route). Keyed by channel
// id ("" = primary/env). Errors degrade to null (shown as "unknown") per number.
async function templateStatusByChannel(channelIds: string[], templateName: string) {
  const distinct = [...new Set(channelIds)];
  const status: Record<string, string | null> = {};
  const errors: Record<string, string> = {};
  await Promise.all(distinct.map(async cid => {
    try {
      const channel = cid ? await credsFor(cid) : undefined;
      status[cid] = (await fetchTemplates(channel)).find(t => t.name === templateName)?.status ?? null;
    } catch (err) {
      status[cid] = null;
      errors[cid] = err instanceof Error ? err.message : String(err);
    }
  }));
  return { status, errors };
}

async function fullStatus() {
  const st = await otpStatus();
  const channelIds = [st.channelId, ...st.routes.map(r => r.channelId)];
  const { status: templateStatus, errors: templateErrors } = await templateStatusByChannel(channelIds, st.template);
  return { ...st, defaultChannelId: st.channelId, templateStatus, templateErrors };
}

export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  return NextResponse.json(await fullStatus());
});

// POST — one of:
//   { defaultChannelId: string|null }        set the default OTP number
//   { routes: [{ area, channelId }] }         replace the area → number map
//   { createTemplate: true, channelId? }      create the auth template on a number's WABA
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  // Plan gate (entitlements.ts): creating and changing need the plan; reading and deleting do not.
  { const gate = await featureGate("api"); if (gate) return gate; }
  let body: { defaultChannelId?: string | null; routes?: OtpRoute[]; createTemplate?: boolean; channelId?: string | null };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  if (body.defaultChannelId !== undefined) {
    await setSetting(OTP_CHANNEL_KEY, body.defaultChannelId ?? "");
    logActivity(await currentUser(), "otp.default", body.defaultChannelId || "primary");
  }

  if (Array.isArray(body.routes)) {
    await setOtpRoutes(body.routes);
    logActivity(await currentUser(), "otp.routes", `${body.routes.length} area(s)`);
  }

  let createError: string | undefined;
  if (body.createTemplate) {
    const st = await otpStatus();
    const cid = (body.channelId ?? st.channelId) || "";
    const channel = cid ? await credsFor(cid) : undefined;
    const created = await createAuthTemplate(st.template, OTP_TEMPLATE_LANG, channel);
    if (created.error) createError = created.error;   // "already exists" surfaces here; status refresh reflects reality
    else {
      // Made here, so it is ours: without this the health check's template
      // guard reported it as "a template this portal did not create" (12 Dec).
      await adoptTemplates(wabaCreds(channel).wabaId ?? "", [st.template]).catch(() => undefined);
      logActivity(await currentUser(), "otp.template", `${st.template} on ${cid || "primary"} (${created.status ?? "PENDING"})`);
    }
  }

  return NextResponse.json({ ...(await fullStatus()), ...(createError ? { createError } : {}) });
});
