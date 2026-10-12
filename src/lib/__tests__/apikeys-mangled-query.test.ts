// LeadSquared's Custom Lead Action does not send "?token=<value>" as written.
//
// Measured on the live connector on 12 October: a button configured exactly
// right answered 401, and the credential was sitting in the request the whole
// time — the "=" is encoded somewhere between the connector's config box and
// the browser, so the whole "token=<value>" string arrives as a PARAMETER
// NAME with an empty value, where searchParams.get("token") cannot see it.
//
// Reading it anyway is a compatibility shim, not a loosening: the value still
// has to match. These tests pin that it is a shim and not a hole.
import { describe, it, expect } from "vitest";
import { candidateCredentials } from "../apikeys";

const req = (url: string, headers: Record<string, string> = {}) =>
  new Request(url, { method: "POST", headers });

const BASE = "https://waba.test/api/crm/rnr-nudge";

describe("the credential LeadSquared actually sends", () => {
  it("reads a normal ?token= first", () => {
    expect(candidateCredentials(req(`${BASE}?token=abc123`))).toContain("abc123");
  });

  it("recovers the value when the '=' was encoded into the key", () => {
    // "?token%3Dabc123" → one key "token=abc123" with an empty value.
    expect(candidateCredentials(req(`${BASE}?token%3Dabc123`))).toContain("abc123");
  });

  it("recovers a value pasted with no parameter name at all", () => {
    // The other real mistake: the token dropped straight after the "?".
    expect(candidateCredentials(req(`${BASE}?abc123`))).toContain("abc123");
  });

  it("is case-insensitive about the swallowed name", () => {
    expect(candidateCredentials(req(`${BASE}?Token%3Dabc123`))).toContain("abc123");
  });
});

describe("what the shim must NOT do", () => {
  it("does not treat an ordinary name=value pair as a credential", () => {
    // ?leadId=805c… is data, not a secret. Offering it as a candidate would
    // mean every query parameter got hashed and looked up on every request.
    const c = candidateCredentials(req(`${BASE}?leadId=805c64a2&source=grid`));
    expect(c).not.toContain("805c64a2");
    expect(c).not.toContain("leadId");
    expect(c).toHaveLength(0);
  });

  it("prefers a real ?token= over anything swallowed", () => {
    const c = candidateCredentials(req(`${BASE}?token=real&junk`));
    expect(c[0]).toBe("real");
  });

  it("still requires the value to match — it only changes WHERE we look", () => {
    // Nothing here grants access; resolveApiKey compares a hash afterwards.
    // The shim's whole job is to hand that comparison the right string.
    expect(candidateCredentials(req(`${BASE}?token%3Dwrong`))).toEqual(["wrong"]);
  });

  it("ignores an absurdly long value rather than hashing it", () => {
    expect(candidateCredentials(req(`${BASE}?${"a".repeat(500)}`))).toHaveLength(0);
  });

  it("leaves the header routes working", () => {
    expect(candidateCredentials(req(BASE, { authorization: "Bearer hdr" }))).toContain("hdr");
    expect(candidateCredentials(req(BASE, { "x-crm-token": "hdr2" }))).toContain("hdr2");
  });

  it("offers nothing for a request with no credential anywhere", () => {
    expect(candidateCredentials(req(BASE))).toHaveLength(0);
  });
});
