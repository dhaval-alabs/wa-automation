import { NextResponse } from "next/server";
import { requireRoleAdmin } from "@/lib/auth";
import { listChannels } from "@/lib/channels";
import { scoped } from "@/lib/routescope";
import { numberStatus } from "@/lib/numberstatus";
import { recentInbound } from "@/lib/numberinbound";

export const dynamic = "force-dynamic";

// GET — is each of this business's WhatsApp numbers connected, and when did it
// last receive a message? For the Numbers list (lib/numberstatus.ts).
//
// Admins only, checked before anything is asked of Meta: every status is a
// Graph call, and the app's call limit is shared by every business on
// Mindbird. Answers are keyed by number id and never carry a token.
export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Only admins can see number status." }, { status: 403 });

  const numbers = (await listChannels()).filter(c => (c.kind ?? "whatsapp") === "whatsapp");
  const [statuses, last] = await Promise.all([
    Promise.all(numbers.map(c => numberStatus({ phoneId: c.phoneId, token: c.token, coex: c.coex }))),
    recentInbound(numbers.map(c => c.id)),
  ]);
  return NextResponse.json({
    numbers: Object.fromEntries(numbers.map((c, i) => [c.id, { ...statuses[i], lastInboundAt: c.id in last ? last[c.id] : undefined }])),
  });
});
