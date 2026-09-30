// Verifying the Resend (Svix) webhook signature.
//
// This is the only thing between our email log and anybody who can POST. The
// vectors are built here from the published scheme — HMAC-SHA256 over
// `{id}.{timestamp}.{body}` with the base64 secret — rather than copied from
// the implementation, so a mistake in the implementation cannot make its own
// test agree with it.
import { describe, it, expect } from "vitest";
import { createHmac } from "crypto";
import { verifySvix, SVIX_TOLERANCE_SEC } from "@/lib/svix";

const SECRET_B64 = Buffer.from("a-test-signing-key-32-bytes-long").toString("base64");
const SECRET = `whsec_${SECRET_B64}`;
const ID = "msg_2abc";
const BODY = JSON.stringify({ type: "email.delivered", data: { email_id: "re_1" } });
const NOW = 1_759_000_000_000;               // fixed ms
const TS = String(Math.floor(NOW / 1000));

/** The signature a correct sender would produce. Derived from the spec. */
function sign(body = BODY, id = ID, ts = TS, secretB64 = SECRET_B64): string {
  const mac = createHmac("sha256", Buffer.from(secretB64, "base64"))
    .update(`${id}.${ts}.${body}`).digest("base64");
  return `v1,${mac}`;
}

const H = (over: Partial<{ id: string; timestamp: string; signature: string }> = {}) => ({
  id: ID, timestamp: TS, signature: sign(), ...over,
});

describe("a genuine request passes", () => {
  it("accepts a correctly signed body", () => {
    expect(verifySvix(BODY, H(), SECRET, NOW)).toEqual({ ok: true });
  });

  it("accepts the secret without its whsec_ label", () => {
    // The prefix is a label, not key material. Treating it as part of the key
    // is the usual reason a correct implementation still rejects everything.
    expect(verifySvix(BODY, H(), SECRET_B64, NOW).ok).toBe(true);
  });

  it("accepts when SEVERAL signatures are sent, as during a rotation", () => {
    const sig = `v1,AAAAinvalidAAAA ${sign()}`;
    expect(verifySvix(BODY, H({ signature: sig }), SECRET, NOW).ok).toBe(true);
  });

  it("ignores a version it does not know and still finds the v1", () => {
    const sig = `v2,somethingelse ${sign()}`;
    expect(verifySvix(BODY, H({ signature: sig }), SECRET, NOW).ok).toBe(true);
  });
});

describe("a forged or altered request fails", () => {
  it("rejects a tampered body", () => {
    const evil = JSON.stringify({ type: "email.delivered", data: { email_id: "re_OTHER" } });
    expect(verifySvix(evil, H(), SECRET, NOW).ok).toBe(false);
  });

  it("rejects a signature made with a different secret", () => {
    const other = Buffer.from("a-different-key-also-32-bytes!!!").toString("base64");
    expect(verifySvix(BODY, H({ signature: sign(BODY, ID, TS, other) }), SECRET, NOW).ok).toBe(false);
  });

  it("rejects when the id is swapped — the id is inside the signed string", () => {
    expect(verifySvix(BODY, H({ id: "msg_other" }), SECRET, NOW).ok).toBe(false);
  });

  it("rejects a signature with no version prefix", () => {
    const bare = sign().slice(3);   // drop "v1,"
    expect(verifySvix(BODY, H({ signature: bare }), SECRET, NOW).ok).toBe(false);
  });

  it("rejects an empty signature header", () => {
    expect(verifySvix(BODY, H({ signature: "" }), SECRET, NOW).ok).toBe(false);
  });

  it("rejects a signature that shares a PREFIX with the valid one", () => {
    // Found by mutation testing: comparing only the first few characters
    // passed every other test here, because each forgery above differs from
    // the very first byte. An attacker who can brute-force a short prefix
    // would then be waved through. The whole digest must match.
    const good = sign().slice(3);                       // drop "v1,"
    const near = good.slice(0, 8) + "A".repeat(good.length - 8);
    expect(near).not.toBe(good);
    expect(near.slice(0, 8)).toBe(good.slice(0, 8));     // the prefix DOES match
    expect(verifySvix(BODY, H({ signature: `v1,${near}` }), SECRET, NOW).ok).toBe(false);
  });

  it("rejects a signature that is a truncation of the valid one", () => {
    // Length must count too: a prefix-only comparison would accept this.
    const good = sign().slice(3);
    expect(verifySvix(BODY, H({ signature: `v1,${good.slice(0, 16)}` }), SECRET, NOW).ok).toBe(false);
  });

  it("rejects a signature with the valid one as its prefix plus extra", () => {
    const good = sign().slice(3);
    expect(verifySvix(BODY, H({ signature: `v1,${good}EXTRA` }), SECRET, NOW).ok).toBe(false);
  });
});

describe("replay protection", () => {
  it("rejects a signature older than the tolerance", () => {
    const old = String(Math.floor(NOW / 1000) - SVIX_TOLERANCE_SEC - 1);
    const r = verifySvix(BODY, { id: ID, timestamp: old, signature: sign(BODY, ID, old) }, SECRET, NOW);
    expect(r).toEqual({ ok: false, reason: "timestamp outside tolerance" });
  });

  it("accepts one just inside the tolerance", () => {
    const edge = String(Math.floor(NOW / 1000) - SVIX_TOLERANCE_SEC + 1);
    expect(verifySvix(BODY, { id: ID, timestamp: edge, signature: sign(BODY, ID, edge) }, SECRET, NOW).ok).toBe(true);
  });

  it("rejects a FUTURE timestamp too — a far-future one is forged", () => {
    const future = String(Math.floor(NOW / 1000) + SVIX_TOLERANCE_SEC + 60);
    const r = verifySvix(BODY, { id: ID, timestamp: future, signature: sign(BODY, ID, future) }, SECRET, NOW);
    expect(r.ok).toBe(false);
  });

  it("rejects a non-numeric timestamp", () => {
    expect(verifySvix(BODY, H({ timestamp: "yesterday" }), SECRET, NOW)).toEqual({ ok: false, reason: "bad timestamp" });
  });
});

describe("misconfiguration fails closed", () => {
  it("no secret → refuse, never pass", () => {
    expect(verifySvix(BODY, H(), "", NOW)).toEqual({ ok: false, reason: "no signing secret configured" });
  });

  it("whitespace-only secret → refuse", () => {
    expect(verifySvix(BODY, H(), "   ", NOW).ok).toBe(false);
  });

  it("a secret that decodes to nothing → refuse", () => {
    expect(verifySvix(BODY, H(), "whsec_", NOW).ok).toBe(false);
  });

  it("missing headers → refuse", () => {
    for (const miss of [{ id: null }, { timestamp: null }, { signature: null }]) {
      const r = verifySvix(BODY, { ...H(), ...miss } as never, SECRET, NOW);
      expect(r).toEqual({ ok: false, reason: "missing svix headers" });
    }
  });
});
