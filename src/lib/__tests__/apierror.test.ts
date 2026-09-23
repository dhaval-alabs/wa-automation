// What a customer's integration is told when something breaks on our side.
//
// Five routes on the integration API answered a 500 with String(err) or
// errorMessage(err) — whatever the Supabase client, the Graph client or a
// thrown object happened to contain. That hands a third party our table names,
// constraint names and internal error codes, and tells them nothing they can
// act on: "duplicate key value violates unique constraint
// wa_contacts_tenant_phone_key" is useless to an integration author and
// informative to everyone else.
//
// The envelope is deliberately unchanged. The audit that found this wanted
// every response reshaped to { success:false, error:{code,message,details} },
// which is nicer and is a breaking change to a live API — the CRM panel, the
// LeadSquared automations and any customer script all read `error` as a string
// today, and reshaping it turns their handling into "[object Object]" at the
// exact moment something has already gone wrong.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiError, apiFailure } from "../apierror";

let logged: unknown[][] = [];
beforeEach(() => {
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { logged.push(a); });
});
afterEach(() => { vi.restoreAllMocks(); });

const read = async (r: Response) => ({ status: r.status, body: await r.json() });

describe("a failure the caller caused", () => {
  it("passes its own message through, because it was written for them", async () => {
    const r = await read(apiFailure("events", new ApiError("templateName required")));
    expect(r).toEqual({ status: 400, body: { error: "templateName required" } });
  });

  it("keeps its own status", async () => {
    expect((await read(apiFailure("otp", new ApiError("That number is opted out", 409)))).status).toBe(409);
  });

  it("is not logged as an unhandled fault", async () => {
    await apiFailure("events", new ApiError("bad input"));
    expect(logged).toEqual([]);
  });
});

describe("a failure on our side", () => {
  it("never reaches the caller", async () => {
    const pg = new Error('duplicate key value violates unique constraint "wa_contacts_tenant_phone_key"');
    const r = await read(apiFailure("contacts", pg));
    expect(r.body).toEqual({ error: "Internal error" });
    expect(JSON.stringify(r.body)).not.toMatch(/wa_contacts|constraint|duplicate/);
  });

  it("stays a 500, so the caller's retry logic still works", async () => {
    // Dressing our fault up as a 400 would stop a client retrying something
    // that might well succeed next time.
    expect((await read(apiFailure("contacts", new Error("socket hang up")))).status).toBe(500);
  });

  it("is logged in full, with the route named", async () => {
    await apiFailure("crm/send", new Error("relation wa_send_log does not exist"));
    expect(logged).toHaveLength(1);
    expect(String(logged[0][0])).toContain("[crm/send]");
    expect(String(logged[0][1])).toMatch(/wa_send_log/);   // the detail we kept, server-side
  });

  it("handles anything thrown, not just Errors", async () => {
    for (const thrown of ["a string", 42, null, undefined, { code: "PGRST116", details: "secret" }]) {
      const r = await read(apiFailure("events", thrown));
      expect(r.body, String(thrown)).toEqual({ error: "Internal error" });
    }
  });

  it("does not leak through an object that merely looks like an ApiError", async () => {
    // A thrown Supabase object carrying a `message` field must not be mistaken
    // for something written for the caller. Only the real class passes.
    const r = await read(apiFailure("contacts", { name: "ApiError", message: "relation does not exist", status: 400 }));
    expect(r.body).toEqual({ error: "Internal error" });
    expect(r.status).toBe(500);
  });
});

describe("the envelope", () => {
  it("is still { error: string } on both paths", async () => {
    // The shape existing integrations parse. Changing it is a breaking change
    // disguised as a tidy-up.
    for (const e of [new ApiError("nope"), new Error("boom")]) {
      const body = (await read(apiFailure("x", e))).body as Record<string, unknown>;
      expect(Object.keys(body)).toEqual(["error"]);
      expect(typeof body.error).toBe("string");
    }
  });
});
