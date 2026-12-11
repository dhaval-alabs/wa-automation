// The public side of the "Personal chat" button: /r/<code> and the lookup of
// whose link was tapped. No session exists here, so the code alone says whose
// lead it is and which business it belongs to.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  afterFns: [] as (() => unknown)[],
  tap: { url: null as string | null, followUp: null as null | (() => Promise<void>) },
  taps: [] as { code: string; target: string }[],
  linkRows: [] as Record<string, unknown>[],
  serviceReads: 0,
  scopedReads: 0,
}));

vi.mock("next/server", async (orig) => {
  const real = await orig<typeof import("next/server")>();
  return { ...real, after: (fn: () => unknown) => { h.afterFns.push(fn); } };
});

beforeEach(() => {
  vi.resetModules();
  h.afterFns = []; h.taps = []; h.serviceReads = 0; h.scopedReads = 0;
  h.tap = { url: null, followUp: null };
  process.env.NEXT_PUBLIC_SITE_URL = "https://portal.example";
});

const loadRoute = async (target: string | null) => {
  vi.doMock("@/lib/links", async (orig) => ({
    ...(await orig<typeof import("../links")>()),
    registerClick: async () => target,
  }));
  vi.doMock("@/lib/personalchattap", () => ({
    personalChatTap: async (code: string, t: string) => { h.taps.push({ code, target: t }); return h.tap; },
  }));
  return (await import("../../app/r/[code]/route")).GET;
};
const tapOn = async (GET: Awaited<ReturnType<typeof loadRoute>>) =>
  GET(new Request("https://x.test/r/abc12345"), { params: Promise.resolve({ code: "abc12345" }) });

describe("/r/<code> for a Personal chat button", () => {
  it("opens the chosen WhatsApp, uncached, and does the owner change after the redirect", async () => {
    const { personalTarget } = await import("../personalchat");
    const followUp = vi.fn(async () => undefined);
    h.tap = { url: "https://wa.me/919800000002?text=Hi", followUp };
    const GET = await loadRoute(personalTarget("Hi"));
    const res = await tapOn(GET);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://wa.me/919800000002?text=Hi");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(h.taps).toEqual([{ code: "abc12345", target: personalTarget("Hi") }]);
    expect(followUp).not.toHaveBeenCalled();
    expect(h.afterFns).toHaveLength(1);
    await h.afterFns[0]();
    expect(followUp).toHaveBeenCalledOnce();
  });

  it("with nobody to open, lands on the site, never somewhere made up", async () => {
    const { personalTarget } = await import("../personalchat");
    const GET = await loadRoute(personalTarget("Hi"));
    const res = await tapOn(GET);
    expect(res.headers.get("location")).toContain("portal.example");
    expect(h.afterFns).toHaveLength(0);
  });

  it("an ordinary tracked link is untouched", async () => {
    const GET = await loadRoute("https://customer.example/offer");
    const res = await tapOn(GET);
    expect(res.headers.get("location")).toBe("https://customer.example/offer");
    expect(h.taps).toEqual([]);
  });
});

describe("linkRecipient", () => {
  // The route tests above stand in for the links module; these test the real one.
  beforeEach(() => { vi.doUnmock("@/lib/links"); vi.doUnmock("@/lib/personalchattap"); });
  const mockDb = () => {
    const client = (count: () => void) => ({
      from: () => ({
        select: () => ({
          eq: (_k: string, v: string) => ({
            maybeSingle: async () => { count(); const r = h.linkRows.find(x => x.code === v); return { data: r ?? null, error: null }; },
          }),
        }),
      }),
    });
    vi.doMock("../supabase", () => ({
      serviceDb: () => client(() => { h.serviceReads++; }),
      db: () => client(() => { h.scopedReads++; }),
    }));
  };

  it("finds the business and phone a code was minted for, on the service client", async () => {
    h.linkRows = [{ code: "abc12345", tenant_id: "t-1", phone: "919811112222" }];
    mockDb();
    const { linkRecipient } = await import("../links");
    expect(await linkRecipient("abc12345")).toEqual({ tenantId: "t-1", phone: "919811112222" });
    expect(h.serviceReads).toBe(1);
    expect(h.scopedReads).toBe(0);
  });

  it("nothing for an unknown or malformed code", async () => {
    h.linkRows = [];
    mockDb();
    const { linkRecipient } = await import("../links");
    expect(await linkRecipient("zzzzzzzz")).toBeNull();
    expect(await linkRecipient("../../etc")).toBeNull();
    expect(await linkRecipient("")).toBeNull();
  });
});
