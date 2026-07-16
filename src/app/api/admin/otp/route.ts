export const maxDuration = 30;
import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { setSetting } from "@/lib/store";
import { credsFor } from "@/lib/channels";
import { fetchTemplates, createAuthTemplate } from "@/lib/whatsapp";
import { otpStatus, OTP_CHANNEL_KEY, OTP_TEMPLATE_LANG } from "@/lib/otp";
import { logActivity } from "@/lib/team";

export const dynamic = "force-dynamic";

// The OTP settings card. Status includes the template's live Meta approval
// state on the configured number's WABA (null = not created there yet).
async function fullStatus() {
  const st = await otpStatus();
  let templateStatus: string | null = null, templateError: string | null = null;
  try {
    const channel = st.channelId ? await credsFor(st.channelId) : undefined;
    templateStatus = (await fetchTemplates(channel)).find(t => t.name === st.template)?.status ?? null;
  } catch (err) {
    templateError = err instanceof Error ? err.message : String(err);
  }
  return { ...st, templateStatus, templateError };
}

export async function GET() {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  return NextResponse.json(await fullStatus());
}

// POST { channelId?: string|null, createTemplate?: boolean }
// - channelId given (may be "" for primary/env): save which number sends OTPs
// - createTemplate: submit the AUTHENTICATION template on that number's WABA
export async function POST(req: Request) {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { channelId?: string | null; createTemplate?: boolean };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  if (body.channelId !== undefined) {
    await setSetting(OTP_CHANNEL_KEY, body.channelId ?? "");
    logActivity(await currentUser(), "otp.channel", body.channelId || "primary");
  }

  let created: { id?: string; status?: string; error?: string } | null = null;
  if (body.createTemplate) {
    const st = await otpStatus();
    const channel = st.channelId ? await credsFor(st.channelId) : undefined;
    created = await createAuthTemplate(st.template, OTP_TEMPLATE_LANG, channel);
    // "already exists" from Meta is fine — the status refresh below reflects it.
    if (!created.error) logActivity(await currentUser(), "otp.template", `${st.template} (${created.status ?? "PENDING"})`);
  }

  const status = await fullStatus();
  return NextResponse.json({ ...status, ...(created?.error ? { createError: created.error } : {}) });
}
