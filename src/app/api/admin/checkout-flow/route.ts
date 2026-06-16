import { NextResponse } from "next/server";
import { requireRoleAdmin, currentUser } from "@/lib/auth";
import { buildCheckoutFlowJson, createWaForm, publishWaForm } from "@/lib/waforms";
import { credsFor, getDefaultChannel } from "@/lib/channels";
import { getSetting, setSetting } from "@/lib/store";
import { logActivity } from "@/lib/team";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// POST — generate, upload and publish a multi-screen in-chat checkout flow.
// Returns the WhatsApp Flow id, usable in a flow's "WhatsApp form" node or sent
// directly. The order is created from the open cart when the form is submitted.
export async function POST(req: Request) {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { name?: string; channelId?: string | null };
  try { body = await req.json().catch(() => ({})); } catch { body = {}; }

  const channel = (await credsFor(body.channelId)) ?? (await getDefaultChannel()) ?? undefined;
  // One checkout flow per number is enough, so reuse it: Meta rejects duplicate
  // flow NAMES within a WABA, so a fixed "Checkout" fails on the 2nd click.
  // Reuse the stored id when present; otherwise create with a unique name.
  // Key bumped (_pub) so any previously-cached unpublished/broken draft id is
  // ignored; we now only ever store a successfully-published flow under it.
  const key = `checkout_flow_pub:${body.channelId ?? "default"}`;
  try {
    const existing = await getSetting<string>(key, "");
    if (existing) return NextResponse.json({ success: true, id: existing, published: true, reused: true });
    // Unique per request (ms + random) so even rapid double-clicks never collide.
    const name = `${body.name?.trim() || "Checkout"} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const created = await createWaForm(name, buildCheckoutFlowJson(), channel ?? undefined);
    if (created.error) return NextResponse.json({ error: created.error }, { status: 502 });
    if (!created.id) return NextResponse.json({ error: "Flow not created" }, { status: 502 });
    const pub = await publishWaForm(created.id, channel ?? undefined);
    // Only remember a flow that actually PUBLISHED — caching an unpublished
    // draft would reuse a broken flow forever. A failed publish recreates next time.
    if (pub.success) await setSetting(key, created.id).catch(e => console.error("[checkout] persist id failed:", e));
    logActivity(await currentUser(), "checkout.create", created.id);
    return NextResponse.json({ success: true, id: created.id, published: pub.success, validationErrors: created.validationErrors ?? [], publishError: pub.error });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
}
