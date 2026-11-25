// A number's display name, from the portal: see the current name and any
// change under review, request a new one, and apply it once Meta approves it
// (re-registering the number with its two-step PIN).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const calls: { url: string; method: string; body: string | null }[] = [];
let reply: (url: string, method: string) => { status: number; json: unknown } = () => ({ status: 200, json: {} });
beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url: String(url), method, body: (init?.body as string) ?? null });
    const r = reply(String(url), method);
    return new Response(JSON.stringify(r.json), { status: r.status });
  });
});

const ch = { token: "t", phoneId: "1175502708973488", wabaId: "w" };
const load = () => import("../displayname");

describe("reading it", () => {
  it("current name, its status, and a change under review", async () => {
    reply = () => ({ status: 200, json: { verified_name: "Acme LLP", name_status: "APPROVED", new_display_name: "Acme Events", new_name_status: "PENDING_REVIEW" } });
    const { getDisplayName } = await load();
    expect(await getDisplayName(ch)).toEqual({ name: "Acme LLP", status: "APPROVED", requested: "Acme Events", requestedStatus: "PENDING_REVIEW", canApply: false });
    expect(calls[0].url).toContain("fields=verified_name,name_status,new_display_name,new_name_status");
  });
  it("an approved change that has not been applied yet can be applied", async () => {
    reply = () => ({ status: 200, json: { verified_name: "Acme LLP", name_status: "APPROVED", new_display_name: "Acme Events", new_name_status: "APPROVED" } });
    const { getDisplayName } = await load();
    expect(((await getDisplayName(ch)) as { canApply: boolean }).canApply).toBe(true);
  });
});

describe("requesting a change", () => {
  it("sends the name for Meta's review", async () => {
    reply = () => ({ status: 200, json: { success: true } });
    const { requestDisplayName } = await load();
    expect(await requestDisplayName("  Acme Events ", ch)).toEqual({ ok: true });
    expect(calls[0]).toMatchObject({ method: "POST" });
    expect(calls[0].url).toContain("/1175502708973488?new_display_name=Acme%20Events");
  });
  it("refuses an empty, too short or too long name before calling Meta", async () => {
    const { requestDisplayName } = await load();
    for (const bad of ["", "  ", "AB", "x".repeat(101)]) expect((await requestDisplayName(bad, ch)).ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
  it("passes Meta's own reason back when it refuses", async () => {
    reply = () => ({ status: 400, json: { error: { message: "x", error_user_msg: "Display name doesn't follow guidelines" } } });
    const { requestDisplayName } = await load();
    expect(await requestDisplayName("Acme Events", ch)).toEqual({ ok: false, error: "Display name doesn't follow guidelines" });
  });
});

describe("applying an approved name", () => {
  it("re-registers with the six-digit PIN, and never sends a malformed PIN", async () => {
    reply = () => ({ status: 200, json: { success: true } });
    const { applyDisplayName } = await load();
    expect((await applyDisplayName("12345", ch)).ok).toBe(false);
    expect((await applyDisplayName("abcdef", ch)).ok).toBe(false);
    expect(calls).toHaveLength(0);
    expect(await applyDisplayName("123456", ch)).toEqual({ ok: true });
    expect(calls[0].url).toContain("/1175502708973488/register");
    expect(JSON.parse(calls[0].body!)).toEqual({ messaging_product: "whatsapp", pin: "123456" });
  });
});

describe("the portal", () => {
  const route = readFileSync(`${process.cwd()}/src/app/api/admin/channels/profile/route.ts`, "utf8");
  const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
  it("admins only; the PIN is never logged or stored", () => {
    expect(route.match(/if \(!\(await requireRoleAdmin\(\)\)\)/g)?.length).toBe(2);
    expect(route).toContain('logActivity(await currentUser(), "channel.displayname", `requested "${name}"`)');
    expect(route).toContain('logActivity(await currentUser(), "channel.displayname", "applied the approved name")');
    expect(route).not.toMatch(/logActivity\([^)]*pin/i);
    expect(route).not.toMatch(/setSetting\([^)]*pin/i);
  });
  it("a number also on the phone app is not re-registered (that would disconnect it)", () => {
    expect(route).toContain("if (full?.coex) return NextResponse.json({ error:");
  });
  it("the profile editor shows the name, its review, and asks before sending", () => {
    expect(page).toContain("Display name");
    expect(page).toContain('confirmLabel: "Send for review"');
    expect(page).toContain('confirmLabel: "Apply name"');
  });
});
