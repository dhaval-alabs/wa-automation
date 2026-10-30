// Runs once when a server instance starts (Next.js instrumentation hook).
//
// Installs two things.
//
// The Meta usage observer (metausage.ts): every Meta response's rate-limit
// header is read as it passes, so the app's application-level usage is known
// without spending a call on it. Meta calls are made from a dozen files with
// fetch and extFetch alike, so watching here is the only version that also
// covers the call site somebody adds next month.
//
// Outbound delivery (integrations/outbound.ts), for the hand-offs and opt-outs
// recorded deep in store.ts — which the portal's client bundle reaches, so it
// cannot import next/server's after() itself (see announce() in
// integrations/delivery.ts).
//
// The import sits INSIDE the runtime check on purpose: that is what lets the
// edge build drop it. An early return instead pulled the database client into
// the middleware bundle (39.8 kB → 92.5 kB) for code the edge never runs.

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { installMetaObserver } = await import("./lib/metausage");
    installMetaObserver();
    // Hand-offs and opt-outs recorded in store.ts reach the business's Slack /
    // CRM through this (see announce() in integrations/delivery.ts).
    const { installOutbound } = await import("./lib/integrations/outbound");
    installOutbound();
  }
}
