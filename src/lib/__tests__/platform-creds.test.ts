// The company's Meta accounts belong to the company workspace.
//
// getCreds, wabaCreds and the Ads token fall back to the env accounts when a
// call names no channel. Nothing asked who was calling, so a trial tenant's
// admin who left channelId off listed, renamed and deleted the company's
// WhatsApp forms and templates, and could pause or re-budget its ad campaigns —
// and with isolation switched off a tenant's request carried no tenant at all,
// so there was nothing to ask. scoped() now records the caller either way.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getCreds, wabaCreds } from "@/lib/whatsapp";
import { callerStore, tenantStore } from "@/lib/tenantstore";
import { COMPANY_TENANT_ID } from "@/lib/tenant";
import { platformCredsAllowed, isGraphId } from "@/lib/platformcreds";
import { setCampaignStatus, renameNode, duplicateCampaign, setCampaignDailyBudget } from "@/lib/ads";
import { deleteWaForm, renameWaForm, getWaFormDef } from "@/lib/waforms";
import type { SupabaseClient } from "@supabase/supabase-js";

const TRIAL = "1d569406-0000-0000-0000-000000000000";
const ENV = { META_WA_ACCESS_TOKEN: "env-token", META_WA_PHONE_NUMBER_ID: "env-phone", META_WA_WABA_ID: "env-waba", META_ADS_ACCESS_TOKEN: "env-ads" };
const saved: Record<string, string | undefined> = {};
const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) { saved[k] = process.env[k]; process.env[k] = v; }
  fetchSpy.mockClear();
  vi.stubGlobal("fetch", fetchSpy);
});
afterEach(() => {
  for (const k of Object.keys(ENV)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  vi.unstubAllGlobals();
});

const asCaller = <T,>(tenant: string, fn: () => T) => callerStore.run(tenant, fn);

describe("who may use the company's Meta accounts", () => {
  it("the company workspace, and work with no signed-in caller (cron, webhooks, owner console)", () => {
    expect(platformCredsAllowed()).toBe(true);
    expect(getCreds().token).toBe("env-token");
    asCaller(COMPANY_TENANT_ID, () => {
      expect(getCreds().token).toBe("env-token");
      expect(wabaCreds().wabaId).toBe("env-waba");
    });
  });

  it("not another workspace — it gets no credentials, as if none were configured", () => {
    asCaller(TRIAL, () => {
      expect(platformCredsAllowed()).toBe(false);
      expect(getCreds()).toMatchObject({ token: undefined, phoneId: undefined, wabaId: undefined });
      expect(wabaCreds()).toMatchObject({ token: undefined, wabaId: undefined });
    });
  });

  it("not another workspace when isolation is switched on either", () => {
    tenantStore.run({ tenantId: TRIAL, client: {} as SupabaseClient }, () => {
      expect(getCreds().token).toBeUndefined();
    });
  });

  it("a tenant's own channel is still used — only the env fallback is refused", () => {
    asCaller(TRIAL, () => {
      expect(getCreds({ token: "own", phoneId: "p", wabaId: "w" }).token).toBe("own");
    });
  });

  it("refuses the company's ad account to another workspace before any call is made", async () => {
    await asCaller(TRIAL, async () => {
      expect((await setCampaignStatus("120200000000001", "PAUSED")).ok).toBe(false);
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses a form delete on the company WABA from another workspace", async () => {
    await asCaller(TRIAL, async () => {
      expect((await deleteWaForm("123456")).success).toBe(false);
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("Graph ids taken from a request", () => {
  it("are digits only", () => {
    expect(isGraphId("120200000000001")).toBe(true);
    for (const bad of ["", "123/subscribed_apps", "123?fields=access_token", "../me", "act_123", "1 2", 123]) {
      expect(isGraphId(bad), String(bad)).toBe(false);
    }
  });

  it("cannot steer a form or campaign write at another Graph path", async () => {
    const steer = "987654/subscribed_apps";
    expect((await deleteWaForm(steer)).success).toBe(false);
    expect((await renameWaForm(steer, "x")).success).toBe(false);
    expect((await getWaFormDef(steer)).error).toBe("Invalid form id");
    for (const r of await Promise.all([setCampaignStatus(steer, "PAUSED"), setCampaignDailyBudget(steer, 10), renameNode(steer, "x"), duplicateCampaign(steer)])) {
      expect(r.ok).toBe(false);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
