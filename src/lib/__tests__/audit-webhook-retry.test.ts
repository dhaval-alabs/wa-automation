// Backend audit, 9 Dec 2026 (WABA-008, WABA-009).
//
// The WhatsApp webhook claimed each message's dedup key BEFORE handling it and
// always answered 200. A message whose handling threw before it was saved was
// therefore lost: Meta was told it had arrived, and a redelivery would have
// been dropped as a duplicate anyway. A dedup table error let the message
// through with no dedup at all.
//
// Now: a message that failed before it was saved gives its claim back and the
// webhook answers 500, so Meta redelivers it. One that was saved is not
// retried (the reply backstop covers a missing reply), so nothing is answered
// twice. A dedup error is "try later", not "go ahead".
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const route = readFileSync(`${process.cwd()}/src/app/api/webhooks/whatsapp/route.ts`, "utf8");
const store = readFileSync(`${process.cwd()}/src/lib/store.ts`, "utf8");
const post = route.slice(route.indexOf("export async function POST"));

describe("a message that failed before it was saved is redelivered (WABA-008)", () => {
  it("the inbound catch gives the claim back when the message was not saved", () => {
    const inbound = post.slice(post.indexOf("// Inbound messages."), post.indexOf("// Coexistence echoes"));
    expect(inbound).toMatch(/giveBack\("wa", m/);
    const helper = post.slice(post.indexOf("const giveBack"), post.indexOf("try {"));
    expect(helper).toMatch(/messageLogged\(id\)/);
    expect(helper).toMatch(/if \(saved\) return;/);
    expect(helper).toMatch(/releaseWebhookEvent\(`\$\{prefix\}:\$\{id\}`\)/);
  });

  it("the webhook answers 500 when anything needs redelivering", () => {
    expect(post).toMatch(/status: 500/);
  });

  it("releaseWebhookEvent deletes the claim", () => {
    const fn = store.slice(store.indexOf("export async function releaseWebhookEvent"));
    expect(fn.slice(0, 400)).toMatch(/\.from\("wa_webhook_dedup"\)\.delete\(\)\.eq\("key", key\)/);
  });
});

describe("a dedup error is not a free pass (WABA-009)", () => {
  it("strict claims throw on an error that is not a duplicate", () => {
    const fn = store.slice(store.indexOf("export async function claimWebhookEvent"), store.indexOf("export async function releaseWebhookEvent"));
    expect(fn).toMatch(/strict/);
    expect(fn).toMatch(/throw new Error/);
  });

  it("the WhatsApp inbound path claims strictly", () => {
    expect(route).toMatch(/claimWebhookEvent\(`wa:\$\{id\}`, \{ strict: true \}\)/);
  });
});
