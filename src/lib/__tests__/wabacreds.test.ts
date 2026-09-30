// Which WhatsApp Business Account a template operation lands on.
//
// This exists because nine approved templates went to the wrong one.
//
// A caller built a channel object by hand with `phoneNumberId` where the
// type says `phoneId`. getCreds requires token AND phoneId, and when either
// is missing it falls back to the environment account — all of it, not the
// missing field. So the call had a perfectly good token and WABA, used
// neither, and created nine templates on a different business account.
//
// Nothing threw. The templates were approved. They were simply somewhere
// else, and the sequence that needed them reported them as unapproved on the
// number it had to send from — which was true, and the only reason anybody
// found out.
//
// TypeScript would have refused that object: ChannelCreds requires phoneId.
// The caller silenced it with `as never`. The type was right; the cast was
// the bug. What is guarded here is the runtime shape that arrives anyway —
// a channel row whose phone_number_id is null.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { getCreds, wabaCreds } from "@/lib/whatsapp";
import { readFileSync } from "fs";
import { join } from "path";

const ENV = {
  META_WA_ACCESS_TOKEN: "env-token",
  META_WA_PHONE_NUMBER_ID: "env-phone",
  META_WA_WABA_ID: "env-waba",
  META_WA_APP_ID: "env-app",
};
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) { saved[k] = process.env[k]; process.env[k] = v; }
});
afterEach(() => {
  for (const k of Object.keys(ENV)) {
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});

describe("wabaCreds — a named channel is never silently swapped", () => {
  it("uses the channel's own WABA when it has one", () => {
    const c = { token: "ch-token", wabaId: "ch-waba", phoneId: "ch-phone" };
    expect(wabaCreds(c)).toMatchObject({ token: "ch-token", wabaId: "ch-waba" });
  });

  it("STILL uses it when phoneId is missing — a template call does not need one", () => {
    // The exact shape that caused the incident: token and wabaId present,
    // phoneId absent. getCreds throws all three away; this must not.
    const c = { token: "ch-token", wabaId: "ch-waba" };
    expect(wabaCreds(c)).toMatchObject({ token: "ch-token", wabaId: "ch-waba" });
  });

  it("does not fall back to the env WABA for a channel that has one", () => {
    const got = wabaCreds({ token: "ch-token", wabaId: "ch-waba" });
    expect(got.wabaId).not.toBe("env-waba");
    expect(got.token).not.toBe("env-token");
  });

  it("reports a missing field as missing rather than substituting one", () => {
    // An incomplete channel is a configuration error. Answering it with
    // another account's credentials is how the wrong WABA gets written to.
    expect(wabaCreds({ token: "ch-token" }).wabaId).toBeUndefined();
    expect(wabaCreds({ wabaId: "ch-waba" }).token).toBeUndefined();
  });

  it("treats an empty string as missing, not as a value", () => {
    expect(wabaCreds({ token: "", wabaId: "" })).toMatchObject({ token: undefined, wabaId: undefined });
  });

  it("uses the environment only when no channel was named at all", () => {
    expect(wabaCreds(undefined)).toMatchObject({ token: "env-token", wabaId: "env-waba" });
  });

  it("borrows the app id from the environment, which is not account-scoped", () => {
    expect(wabaCreds({ token: "t", wabaId: "w" }).appId).toBe("env-app");
    expect(wabaCreds({ token: "t", wabaId: "w", appId: "ch-app" }).appId).toBe("ch-app");
  });
});

describe("getCreds keeps its old behaviour for SEND paths", () => {
  // Sending genuinely needs a phone number id, and every send path has
  // relied on the env fallback since before channels existed. This pins
  // that the fix above did not quietly change it.
  it("uses the channel when it has both token and phoneId", () => {
    expect(getCreds({ token: "t", phoneId: "p", wabaId: "w" })).toMatchObject({ token: "t", phoneId: "p" });
  });

  it("falls back to the env account when phoneId is missing", () => {
    expect(getCreds({ token: "t", wabaId: "w" } as never)).toMatchObject({ token: "env-token", phoneId: "env-phone" });
  });

  it("falls back when nothing is given", () => {
    expect(getCreds(undefined)).toMatchObject({ token: "env-token", phoneId: "env-phone" });
  });
});

describe("the two differ exactly where it matters", () => {
  it("same channel, incomplete: getCreds swaps the account, wabaCreds does not", () => {
    const c = { token: "ch-token", wabaId: "ch-waba" };      // no phoneId
    expect(getCreds(c as never).wabaId).toBe("env-waba");             // the old trap
    expect(wabaCreds(c).wabaId).toBe("ch-waba");             // what templates now use
  });
});

describe("the template calls actually use it", () => {
  // The wiring, not the function. wabaCreds being correct changes nothing if
  // fetchTemplates still asks getCreds — which is precisely the state that
  // put nine templates on the wrong account. Read as source because these
  // are four one-line call sites with no seam to mock.
  const src = readFileSync(join(process.cwd(), "src/lib/whatsapp.ts"), "utf8");

  it("no WABA-scoped call destructures wabaId out of getCreds", () => {
    expect(src).not.toMatch(/const \{ token, wabaId \} = getCreds\(/);
  });

  it("every one of them goes through wabaCreds", () => {
    const uses = src.match(/const \{ token, wabaId \} = wabaCreds\(channel\);/g) ?? [];
    expect(uses.length).toBe(4);      // list, create, delete, and the auth-template creator
  });

  it("send paths still use getCreds, which needs the phone number id", () => {
    expect(src).toMatch(/const \{ token, phoneId \} = getCreds\(channel\);/);
  });
});
