import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { syncLeadProfile } from "../leadsquared";

// syncLeadProfile is the fix for "flow captured the email but LSQ shows it blank".
// It must update the EXISTING lead by id (so PPC Source/Owner/stage survive) and
// only write the captured email/city.
describe("syncLeadProfile", () => {
  const calls: { url: string; body?: string }[] = [];

  beforeEach(() => {
    process.env.LSQ_ACCESS_KEY = "ak";
    process.env.LSQ_SECRET_KEY = "sk";
    process.env.LSQ_API_HOST = "https://api-test.leadsquared.com";
    process.env.LSQ_ACTIVITY_CODE = "100";
    calls.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, opts?: { body?: string }) => {
      calls.push({ url: String(url), body: opts?.body });
      if (String(url).includes("RetrieveLeadByPhoneNumber")) {
        return { ok: true, json: async () => [{ ProspectID: "LEAD123" }] } as unknown as Response;
      }
      return { ok: true, json: async () => ({ Status: "Success" }), text: async () => "" } as unknown as Response;
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("updates the existing lead's EmailAddress + mx_City by id, never sending Source", async () => {
    await syncLeadProfile({ phone: "+919876543210", email: "arman@gmail.com", city: "Baghpat" });
    const update = calls.find(c => c.url.includes("Lead.Update"));
    expect(update).toBeTruthy();
    expect(update!.url).toContain("leadId=LEAD123");
    const body = JSON.parse(update!.body!);
    expect(body).toContainEqual({ Attribute: "EmailAddress", Value: "arman@gmail.com" });
    expect(body).toContainEqual({ Attribute: "mx_City", Value: "Baghpat" });
    expect(JSON.stringify(body)).not.toContain("Source");   // PPC attribution preserved
  });

  it("skips an invalid email and writes nothing when there's no CRM field", async () => {
    await syncLeadProfile({ phone: "+919876543210", email: "not-an-email" });
    expect(calls.find(c => c.url.includes("Lead.Update"))).toBeFalsy();
  });

  it("creates a lead (with Source) only when none exists yet", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, opts?: { body?: string }) => {
      calls.push({ url: String(url), body: opts?.body });
      if (String(url).includes("RetrieveLeadByPhoneNumber")) return { ok: true, json: async () => [] } as unknown as Response;
      return { ok: true, json: async () => ({ Message: { Id: "NEW1" } }), text: async () => "" } as unknown as Response;
    }));
    await syncLeadProfile({ phone: "+919876543210", email: "x@y.com", name: "X Y" });
    const cap = calls.find(c => c.url.includes("Lead.Capture"));
    expect(cap).toBeTruthy();
    expect(cap!.body).toContain("EmailAddress");
  });

  it("no-ops when LSQ isn't configured", async () => {
    delete process.env.LSQ_ACCESS_KEY;
    await syncLeadProfile({ phone: "+919876543210", email: "x@y.com" });
    expect(calls.length).toBe(0);
  });
});
