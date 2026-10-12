// What this has to get right is the diagnosis, because that is the whole
// reason it exists: three different failures all looked like silence, and
// somebody was going to go and change a setting based on what this says.
//
// The second thing it has to get right is discretion. It sits on the path of
// an authenticated integration, so a bug here is a data leak rather than a
// wrong answer.
import { describe, it, expect, vi, beforeEach } from "vitest";

const settings = new Map<string, unknown>();
vi.mock("../store", () => ({
  getSetting: async (k: string, fallback: unknown) => (settings.has(k) ? settings.get(k) : fallback),
  setSetting: async (k: string, v: unknown) => { settings.set(k, v); },
}));

const { recordInbound, readInbound, bodyShape, bodySkeleton, diagnose, probed, INBOUND_PROBES } = await import("../inboundprobe");
const KEY = INBOUND_PROBES.lsqWebhook;

beforeEach(() => settings.clear());

describe("what it records about a body", () => {
  it("keeps the field names and whether each resolved — never the values", () => {
    const shape = bodyShape({ Phone: "9886098754", FirstName: "Sabrish", EmailAddress: "" });
    expect(shape).toEqual({ Phone: true, FirstName: true, EmailAddress: false });
    // The values must not be recoverable from the output.
    expect(JSON.stringify(shape)).not.toContain("9886098754");
    expect(JSON.stringify(shape)).not.toContain("Sabrish");
  });

  it("counts an unresolved mail-merge token as EMPTY, which is the bug it is for", () => {
    // ProspectID is not mail-mergeable in this account, so LeadSquared sends
    // the literal token. Counting it as present would hide exactly the
    // failure this probe was built to surface.
    expect(bodyShape({ ProspectID: "@{Lead:ProspectID,}", Phone: "919886098754" }))
      .toEqual({ ProspectID: false, Phone: true });
  });

  it("treats LeadSquared's textual nulls as empty", () => {
    expect(bodyShape({ a: "null", b: "undefined", c: "  " })).toEqual({ a: false, b: false, c: false });
  });

  it("survives a body that is not an object", () => {
    for (const v of [null, undefined, "x", 5, [1, 2]]) expect(bodyShape(v)).toEqual({});
  });

  it("refuses to store a runaway payload", () => {
    const big = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`f${i}`, "v"]));
    expect(Object.keys(bodyShape(big)).length).toBeLessThanOrEqual(40);
  });
});

describe("accumulating attempts", () => {
  it("counts by status and keeps the newest sample first", async () => {
    await recordInbound(KEY, { status: 401, reason: "no credential sent" });
    await recordInbound(KEY, { status: 401, reason: "no credential sent" });
    await recordInbound(KEY, { status: 200, reason: "ok" });
    const r = await readInbound(KEY);
    expect(r!.seen).toBe(3);
    expect(r!.statuses).toEqual({ "401": 2, "200": 1 });
    expect(r!.samples[0].reason).toBe("ok");
  });

  it("keeps firstAt while moving lastAt", async () => {
    await recordInbound(KEY, { status: 200, reason: "ok" });
    const first = (await readInbound(KEY))!.firstAt;
    await recordInbound(KEY, { status: 200, reason: "ok" });
    const r = await readInbound(KEY);
    expect(r!.firstAt).toBe(first);
    expect(Date.parse(r!.lastAt)).toBeGreaterThanOrEqual(Date.parse(first));
  });

  it("caps the samples so the settings row cannot grow without limit", async () => {
    for (let i = 0; i < 60; i++) await recordInbound(KEY, { status: 200, reason: `r${i}` });
    const r = await readInbound(KEY);
    expect(r!.samples.length).toBe(25);
    expect(r!.seen).toBe(60);
  });

  it("never throws, because a measurement must not break the thing it measures", async () => {
    await expect(recordInbound(KEY, { status: 200, reason: "x".repeat(10_000) })).resolves.toBeUndefined();
    expect((await readInbound(KEY))!.samples[0].reason.length).toBeLessThanOrEqual(120);
  });
});

describe("the diagnosis, which is what someone will act on", () => {
  it("says nobody is calling when nothing has arrived", async () => {
    expect(diagnose(null)).toMatch(/not calling this URL/i);
  });

  it("names the credential when every attempt was rejected", async () => {
    await recordInbound(KEY, { status: 401, reason: "no credential sent" });
    const d = diagnose(await readInbound(KEY));
    // The important half: it tells them the automation is RIGHT, so they stop
    // re-checking the URL and go and look at the secret.
    expect(d).toMatch(/wired correctly/i);
    expect(d).toMatch(/secret is wrong/i);
  });

  it("names unresolved mail merge when calls arrive with no phone", async () => {
    await recordInbound(KEY, {
      status: 200, reason: "no usable phone in payload",
      shape: { Phone: false, Mobile: false, ProspectStage: true },
    });
    expect(diagnose(await readInbound(KEY))).toMatch(/not resolving/i);
  });

  it("confirms plainly when it is working", async () => {
    await recordInbound(KEY, { status: 200, reason: "ok · stage=Not Reachable", shape: { Phone: true } });
    expect(diagnose(await readInbound(KEY))).toMatch(/arrived and been accepted/i);
  });
});

describe("the wrapper that sees a 401 the handler never reaches", () => {
  const req = (body?: unknown, method = "POST") =>
    new Request("https://x.test/api/crm/rnr-nudge", {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
    });

  it("records the rejection keyScoped returns before the handler runs", async () => {
    const h = probed(INBOUND_PROBES.rnrNudge, async () => Response.json({ error: "Unauthorized" }, { status: 401 }));
    await h(req({ phone: "919886098754" }));
    const r = await readInbound(INBOUND_PROBES.rnrNudge);
    expect(r!.statuses["401"]).toBe(1);
    // The credential route is appended to every refusal — see the
    // "a 401 must say WHICH credential route" block below.
    expect(r!.samples[0].reason).toMatch(/^Unauthorized/);
    expect(r!.samples[0].shape).toEqual({ phone: true });
  });

  it("leaves the body readable by the handler", async () => {
    let seen: unknown = null;
    const h = probed(INBOUND_PROBES.rnrNudge, async (rq: Request) => { seen = await rq.json(); return Response.json({ sent: true }); });
    await h(req({ phone: "919886098754" }));
    expect(seen).toEqual({ phone: "919886098754" });
  });

  it("carries the route's own sentence through, so a refusal reads as the caller saw it", async () => {
    const h = probed(INBOUND_PROBES.rnrNudge, async () => Response.json({ sent: false, reason: "The lead wrote to you in the last 24 hours." }));
    await h(req({ phone: "9" }));
    expect((await readInbound(INBOUND_PROBES.rnrNudge))!.samples[0].reason).toMatch(/last 24 hours/);
  });

  it("records a throw and still rethrows it", async () => {
    const h = probed(INBOUND_PROBES.rnrNudge, async () => { throw new Error("kaboom"); });
    await expect(h(req({}))).rejects.toThrow("kaboom");
    expect((await readInbound(INBOUND_PROBES.rnrNudge))!.statuses["500"]).toBe(1);
  });

  it("notes the method, because a GET where a POST was configured is the bug", async () => {
    const h = probed(INBOUND_PROBES.rnrNudge, async () => Response.json({ ok: true }));
    await h(req(undefined, "GET"));
    expect((await readInbound(INBOUND_PROBES.rnrNudge))!.samples[0].method).toBe("GET");
  });
});

describe("a 401 must say WHICH credential route was used", () => {
  // "LeadSquared sent no token" and "LeadSquared sent the wrong token" are
  // different problems with different fixes, and both read as one word.
  const call = async (url: string, headers: Record<string, string> = {}) => {
    const h = probed(INBOUND_PROBES.rnrNudge, async () => Response.json({ error: "Unauthorized" }, { status: 401 }));
    await h(new Request(url, { method: "POST", headers }));
    return (await readInbound(INBOUND_PROBES.rnrNudge))!.samples[0].reason;
  };

  it("names a missing credential", async () => {
    expect(await call("https://x.test/api/crm/rnr-nudge")).toMatch(/credential: none/);
  });

  it("names the query parameter when one is used", async () => {
    expect(await call("https://x.test/api/crm/rnr-nudge?token=abc")).toMatch(/credential: \?token=/);
  });

  it("catches a value pasted with no parameter name — a real mistake made here", async () => {
    expect(await call("https://x.test/api/crm/rnr-nudge?b60491dc41a1438977")).toMatch(/nameless value/);
  });

  it("names a wrong parameter name rather than calling it missing", async () => {
    expect(await call("https://x.test/api/crm/rnr-nudge?secret=abc")).toMatch(/\?secret/);
  });

  it("names the headers", async () => {
    expect(await call("https://x.test/a", { authorization: "Bearer x" })).toMatch(/Authorization header/);
    expect(await call("https://x.test/a", { "x-crm-token": "x" })).toMatch(/x-crm-token header/);
  });

  it("never records the value itself", async () => {
    const reason = await call("https://x.test/a?token=SUPERSECRETVALUE", { authorization: "Bearer ALSOSECRET" });
    expect(reason).not.toContain("SUPERSECRET");
    expect(reason).not.toContain("ALSOSECRET");
  });

  it("leaves a successful response's reason alone", async () => {
    const h = probed(INBOUND_PROBES.rnrNudge, async () => Response.json({ sent: true }));
    await h(new Request("https://x.test/a?token=abc", { method: "POST" }));
    expect((await readInbound(INBOUND_PROBES.rnrNudge))!.samples[0].reason).toBe("sent");
  });
});

describe("seeing why a body would not parse, without reading it", () => {
  it("leaves only punctuation and structure", () => {
    const real = JSON.stringify({ phone: "+91-8368872108", name: "Priyesh", counsellor: "Jahnabi" });
    const sk = bodySkeleton(real);
    expect(sk).toBe('{"·":"·","·":"·","·":"·"}');
    for (const secret of ["8368872108", "Priyesh", "Jahnabi", "91"]) {
      expect(sk, secret).not.toContain(secret);
    }
  });

  it("tells JSON apart from form-encoding", () => {
    expect(bodySkeleton("phone=8368872108&name=Priyesh")).toBe("·=·&·=·");
  });

  it("shows a body that was JSON-encoded twice", () => {
    expect(bodySkeleton(JSON.stringify(JSON.stringify({ a: "b" })))).toContain('\\"');
  });

  it("shows a merge field that vanished and took its value with it", () => {
    // The shape we most expect from a token LeadSquared cannot resolve.
    expect(bodySkeleton('{"phone":"+91-8368872108","leadId":,"name":"Priyesh"}'))
      .toBe('{"·":"·","·":,"·":"·"}');
  });

  it("caps what it keeps", () => {
    expect(bodySkeleton("x".repeat(5000)).length).toBeLessThanOrEqual(300);
  });

  it("is recorded on an unparseable body and not on a good one", async () => {
    const bad = probed(INBOUND_PROBES.rnrNudge, async () => Response.json({ error: "Invalid JSON" }, { status: 400 }));
    await bad(new Request("https://x.test/a", { method: "POST", body: "phone=1&name=2", headers: { "content-type": "application/json" } }));
    expect((await readInbound(INBOUND_PROBES.rnrNudge))!.samples[0].reason).toContain("·=·&·=·");

    const good = probed(INBOUND_PROBES.rnrNudge, async () => Response.json({ sent: true }));
    await good(new Request("https://x.test/a", { method: "POST", body: '{"phone":"1"}', headers: { "content-type": "application/json" } }));
    expect((await readInbound(INBOUND_PROBES.rnrNudge))!.samples[0].reason).toBe("sent");
  });
});
