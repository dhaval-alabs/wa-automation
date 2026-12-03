export const maxDuration = 300;
import { trialRecipientsLeft } from "@/lib/featuregate";
import { callerTenantId } from "@/lib/tenantstore";
import { NextResponse } from "next/server";
import { runBroadcast, BroadcastError, type BroadcastInput } from "@/lib/broadcast";
import { recipientsForAudience } from "@/lib/store";
import { consentMissing } from "@/lib/audience";
import { currentUser, requireAdmin } from "@/lib/auth";
import { logActivity } from "@/lib/team";
import { scoped } from "@/lib/routescope";
import { getChannel } from "@/lib/channels";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// GET ?mode=all|tag|attribute|batch&tag=…&key=…&value=…&batchIds=a,b,c → audience preview
// (batchId=… for one batch still works). Several batches count each person once.
// Also reports how many of those recipients have NO opt-in on record, so the
// composer can show the real reach BEFORE sending instead of surprising the
// sender with skips afterwards.
export const GET = scoped(async (req: Request) => {
  const url = new URL(req.url);
  const mode = url.searchParams.get("mode");
  const tag = url.searchParams.get("tag");
  const key = url.searchParams.get("key");
  const value = url.searchParams.get("value");
  const batchIds = [
    ...(url.searchParams.get("batchIds") ?? "").split(","),
    url.searchParams.get("batchId") ?? "",
  ].map(s => s.trim()).filter(Boolean);
  if (mode !== "all" && mode !== "tag" && mode !== "attribute" && mode !== "batch") return NextResponse.json({ count: 0 });
  try {
    const r = await recipientsForAudience({
      mode, tag: tag ?? undefined, key: key ?? undefined, value: value ?? undefined, batchIds,
    });
    // Degrade to "unknown" rather than taking the whole preview down with it:
    // before migration 0071 the optin columns don't exist, and a broken consent
    // lookup must not make a working audience read as 0 recipients.
    const noConsent = await consentMissing(r.map(x => x.phone)).then(s => s.size).catch(() => null);
    return NextResponse.json({
      count: r.length,
      noConsent,
      marketingReach: noConsent === null ? null : Math.max(0, r.length - noConsent),
    });
  } catch {
    return NextResponse.json({ count: 0 });
  }
});

export const POST = scoped(async (req: Request) => {
  // Broadcast is a BASE_MEMBER_TAB — every team role uses this composer — so the
  // bar here is "signed in", same as broadcast/test. It had NO check at all:
  // runBroadcast() used to fire before currentUser() was ever consulted.
  if (!(await requireAdmin())) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  let body: BroadcastInput;
  try { body = (await req.json()) as BroadcastInput; } catch { return NextResponse.json({ success: false, error: "Invalid JSON" }, { status: 400 }); }
  try {
    const result = await runBroadcast(body, { recipientsLeft: await trialRecipientsLeft(callerTenantId()) });
    logActivity(await currentUser(), "broadcast.send", `${body.templateName ?? "campaign"} → ${result.totalRecipients ?? 0} recipients (${result.status ?? ""})`);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof BroadcastError) {
      // A refusal used to leave no trace, so nobody could tell why a colleague's
      // broadcast never went out. Who, which number, which template, why.
      const number = body.channelId ? (await getChannel(body.channelId).catch(() => null))?.name ?? "an unknown number" : "the default number";
      logActivity(await currentUser(), "broadcast.refused", `${body.templateName ?? "campaign"} from ${number}: ${err.message}`.slice(0, 400));
      return NextResponse.json({ success: false, ...errorBody(err.message) }, { status: err.status });
    }
    return NextResponse.json({ success: false, error: "Internal error" }, { status: 500 });
  }
});
