import { NextResponse } from "next/server";
import { requireAdmin, requireRoleAdmin, currentUser } from "@/lib/auth";
import { getCreds } from "@/lib/whatsapp";
import { viewNumber, NO_NUMBER } from "@/lib/numberview";
import { dailySentCount } from "@/lib/store";
import { TIER_TO_DAILY, safeCapFromTier, SAFETY_PCT, ENV_FALLBACK, resolveDailyCap, setDailyCapOverride } from "@/lib/quota";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";
import { errorBody, plainError } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET ?channelId= — today's send count vs the platform cap, plus the number's
// Meta messaging tier and quality rating. The platform cap is derived from the
// Meta tier (a safe fraction of it), so it tracks Meta automatically and stays
// conservatively below the ceiling. Meta fields degrade to an error string when
// the Graph API is unreachable (e.g. a Meta outage) — the cap then falls back.
export const GET = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const channelId = new URL(req.url).searchParams.get("channelId");
  // This business's own number (numberview.ts): the one named, if it is theirs,
  // else their primary / first active. Another business's id resolves to
  // nothing, and only the company falls back to the deployment's number.
  const { token, phoneId, wabaId } = getCreds(await viewNumber(channelId));

  const sentToday = await dailySentCount().catch(() => 0);

  let quality: string | null = null, tier: string | null = null, displayPhone: string | null = null, metaError: string | null = null;
  let throughput: string | null = null;
  // Meta's health_status is the signal that actually answers "can this number
  // start a conversation right now?" — it caught all four coexistence WABAs
  // BLOCKED on a payment-method error (141006) while every other check,
  // including quality rating, read green. Worth far more than the daily tier.
  let sendBlocked: { blocked: boolean; reasons: { code: number; description: string; fix: string }[] } | null = null;
  if (token && phoneId) {
    try {
      const r = await fetch(`https://graph.facebook.com/v22.0/${phoneId}?fields=display_phone_number,quality_rating,messaging_limit_tier,whatsapp_business_manager_messaging_limit,throughput`, {
        headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) {
        quality = (d.quality_rating as string) ?? null;
        // The portfolio-level limit since late 2025; the old field for accounts that still report it.
        tier = (d.whatsapp_business_manager_messaging_limit as string) || (d.messaging_limit_tier as string) || null;
        displayPhone = (d.display_phone_number as string) ?? null;
        throughput = ((d.throughput as { level?: string } | undefined)?.level) ?? null;
      } else {
        metaError = d?.error?.message || `HTTP ${r.status}`;
      }
    } catch (err) {
      metaError = err instanceof Error ? err.message : String(err);
    }
  } else {
    metaError = NO_NUMBER;
  }
  // Meta's own text names codes and fields; the panel shows a sentence.
  if (metaError && metaError !== NO_NUMBER) metaError = plainError(metaError);

  // Send health is per-WABA, so it needs its own call against the WABA node.
  if (token && wabaId) {
    try {
      const r = await fetch(`https://graph.facebook.com/v22.0/${wabaId}?fields=health_status`, {
        headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
      });
      const d = await r.json().catch(() => ({}));
      const hs = d?.health_status as { can_send_message?: string; entities?: { errors?: { error_code?: number; error_description?: string; possible_solution?: string }[] }[] } | undefined;
      if (hs?.can_send_message) {
        const reasons = (hs.entities ?? []).flatMap(e => (e.errors ?? []).map(x => ({
          code: x.error_code ?? 0,
          description: x.error_description ?? "",
          fix: x.possible_solution ?? "",
        })));
        sendBlocked = { blocked: hs.can_send_message !== "AVAILABLE", reasons };
      }
    } catch { /* health is diagnostic — never break the limits read for it */ }
  }

  // The applied cap: a safe % of the Meta tier, else the env fallback. We also
  // surface the raw Meta ceiling + the safety % so the UI can explain the gap.
  // resolveDailyCap is the same value every send path enforces, so the UI can
  // never disagree with what the sender actually does.
  const resolved = await resolveDailyCap().catch(() => null);
  const dailyCap = resolved?.cap ?? (safeCapFromTier(tier) ?? ENV_FALLBACK);
  const metaTierCap = tier ? (TIER_TO_DAILY[tier] ?? null) : null;
  const capSource = resolved?.source === "portal" ? "portal"
    : safeCapFromTier(tier) !== null ? "meta" : "fallback";

  // WHY the cap is what it is. Worth being explicit: Meta has stopped returning
  // messaging_limit_tier for accounts that are business-verified and approved —
  // it accepts the field name and simply omits it, on both v22 and v23, on the
  // phone node and in the WABA's phone_numbers list. So "no tier" is the normal
  // steady state now, not an outage, and the cap is our own WA_DAILY_LIMIT.
  // Saying so stops the number reading as if Meta had set it.
  const capReason = capSource === "portal" ? "portal_override"
    : capSource === "meta" ? "meta_tier"
    : metaError ? "meta_unreachable"
    : "no_tier_published";

  return NextResponse.json({
    dailyCap, sentToday, quality, tier, metaTierCap, safetyPct: SAFETY_PCT,
    capSource, capReason, throughput, envFallback: ENV_FALLBACK, displayPhone, metaError, sendBlocked,
    capClamped: resolved?.clamped ?? false,
  });
});

// POST { dailyCap: number | null } — set the portal cap, or null to fall back to
// Meta/env. Kept next to the GET so the number is read and written in one place.
export const POST = scoped(async (req: Request) => {
  if (!(await requireAdmin())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Raising the send ceiling is an admin's call, not any member's (audit WABA-014).
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only an admin can change the daily send limit." }, { status: 403 });
  let body: { dailyCap?: number | null };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const raw = body.dailyCap;
  if (raw !== null && (typeof raw !== "number" || !Number.isFinite(raw) || raw < 1)) {
    return NextResponse.json({ error: "dailyCap must be a positive number, or null to clear it" }, { status: 400 });
  }
  try {
    await setDailyCapOverride(raw === null ? null : Math.floor(raw));
    // Raising a send ceiling is a deliberate, auditable act — log who did it.
    logActivity(await currentUser(), "limits.dailyCap", raw === null ? "cleared (back to Meta/env)" : `set to ${Math.floor(raw)}`);
    const resolved = await resolveDailyCap();
    return NextResponse.json({ success: true, ...resolved });
  } catch (err) {
    return NextResponse.json({ ...errorBody(err) }, { status: 500 });
  }
});
