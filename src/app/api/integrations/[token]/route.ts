export const maxDuration = 30;
import { NextResponse } from "next/server";
import { findByToken, noteActivity } from "@/lib/integrations/store";
import { PROVIDERS } from "@/lib/integrations/providers";
import { ingestEvents } from "@/lib/integrations/ingest";
import { parseBody } from "@/lib/integrations/normalize";
import { withTenantIfEnabled, enforcementEnabled } from "@/lib/tenantcontext";
import { COMPANY_TENANT_ID } from "@/lib/tenant";
import { rateLimit, clientIp } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";

// POST /api/integrations/<token> — where a business's connected tool (Shopify,
// Razorpay, Calendly, a Zapier step…) delivers its events.
//
// The token picks the connection and so the business; the tool's own signature
// proves the delivery came from that tool. Then each event is acted on once,
// as that business (src/lib/integrations/ingest.ts).
//
// Status codes are chosen for the sender's retry logic, not for us: an
// unknown URL or a bad signature is a 4xx the tool will surface to whoever set
// it up; a paused connection or an event we do not act on is a 200, because
// retrying those for two days helps nobody.

// No real tool sends anything near this; a body this size is abuse or a mistake.
const MAX_BODY_BYTES = 1_000_000;

// Connectors whose only credential is the token in the URL (no signature):
// a leaked URL could be used to message strangers, so they get a tighter limit.
const TOKEN_ONLY = new Set(["webhook", "indiamart"]);

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  // Per sender address, BEFORE any lookup: guessing URLs costs a database read
  // each, and nobody legitimate sends hundreds of deliveries a minute to
  // addresses that do not exist.
  const ipGate = await rateLimit(`integration-ip:${clientIp(req)}`, { limit: 600, windowSec: 60 });
  if (!ipGate.allowed) return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429, headers: { "Retry-After": String(ipGate.retryAfterSec) } });

  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return NextResponse.json({ error: "Body too large" }, { status: 413 });
  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return NextResponse.json({ error: "Body too large" }, { status: 413 });

  const { token } = await params;
  const found = await findByToken(token);
  if (!found) return NextResponse.json({ error: "Unknown integration URL" }, { status: 404 });
  const { row, secrets } = found;

  const provider = PROVIDERS[row.kind];
  if (!provider) return NextResponse.json({ error: "This integration is not available" }, { status: 404 });

  // Per connection, so one business's runaway loop cannot slow another's.
  const gate = await rateLimit(`integration:${row.id}`, { limit: TOKEN_ONLY.has(row.kind) ? 60 : 300, windowSec: 60 });
  if (!gate.allowed) {
    return NextResponse.json({ error: "Rate limit exceeded" }, { status: 429, headers: { "Retry-After": String(gate.retryAfterSec) } });
  }

  if (row.status === "paused") return NextResponse.json({ ok: true, paused: true });

  const body = parseBody(raw, req.headers.get("content-type"));
  if (!body) return NextResponse.json({ error: "Body is not JSON or form data" }, { status: 400 });

  const ctx = { headers: req.headers, raw, body, config: row.config, secrets };
  const refused = provider.verify(ctx);
  if (refused) {
    // Recorded on the connection, so the business sees "signature did not
    // match" in the portal instead of silence.
    await noteActivity(row, { error: refused }).catch(() => undefined);
    return NextResponse.json({ error: refused }, { status: 401 });
  }

  let events;
  try {
    events = provider.parse(ctx);
  } catch (err) {
    const why = `Could not read this ${row.kind} event: ${err instanceof Error ? err.message : String(err)}`;
    await noteActivity(row, { error: why }).catch(() => undefined);
    return NextResponse.json({ error: why }, { status: 400 });
  }
  if (!events.length) return NextResponse.json({ ok: true, ignored: true });

  // Ingest writes contacts and runs automations through the shared, tenant-
  // scoped database path. Without database isolation that path is the service
  // client, and a customer's order could match ANOTHER business's contacts and
  // automations. So a customer's events wait, loudly, until isolation is on;
  // the company's own run as they always have.
  if (row.tenantId !== COMPANY_TENANT_ID && !enforcementEnabled()) {
    const why = "Mindbird is not accepting events for this workspace yet (tenant isolation is off on the platform). Nothing was sent.";
    await noteActivity(row, { error: why }).catch(() => undefined);
    return NextResponse.json({ error: "Temporarily unavailable" }, { status: 503 });
  }

  const results = await withTenantIfEnabled(row.tenantId, () => ingestEvents(row, events));
  // A failure that a retry could fix (database briefly away) asks for one;
  // everything else, including "nobody to message", is settled. Counts only:
  // the details name the business's automations, and are shown to it in the
  // portal, not to whoever holds this URL.
  const failed = results.some(r => r.outcome === "failed");
  const processed = results.filter(r => r.outcome === "processed").length;
  return NextResponse.json({ ok: !failed, received: results.length, processed }, { status: failed ? 500 : 200 });
}
