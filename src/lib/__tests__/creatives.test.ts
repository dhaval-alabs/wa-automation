// Campaign creatives (0130): every risk in section 5 of
// docs/superpowers/specs/2026-11-25-campaign-creatives-design.md that code can catch.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const T = "00000000-0000-0000-0000-000000000001";
const OTHER = "22222222-2222-2222-2222-222222222222";

// ── A small in-memory stand-in for the two tables ───────────────────────────
type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ tables: {} as Record<string, Row[]> }));
function query(table: string) {
  const filters: ((r: Row) => boolean)[] = [];
  let op: { kind: "select" } | { kind: "update"; patch: Row } | { kind: "delete" } = { kind: "select" };
  const rows = () => (h.tables[table] ??= []);
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.eq = (c: string, v: unknown) => { filters.push(r => r[c] === v); return q; };
  q.neq = (c: string, v: unknown) => { filters.push(r => r[c] !== v); return q; };
  q.in = (c: string, vs: unknown[]) => { filters.push(r => vs.includes(r[c])); return q; };
  q.update = (patch: Row) => { op = { kind: "update", patch }; return q; };
  q.delete = () => { op = { kind: "delete" }; return q; };
  q.upsert = async (row: Row, o: { onConflict: string }) => {
    const keys = o.onConflict.split(",");
    const i = rows().findIndex(r => keys.every(k => r[k] === row[k]));
    if (i >= 0) rows()[i] = { ...rows()[i], ...row }; else rows().push({ ...row });
    return { error: null };
  };
  const run = () => {
    const hit = rows().filter(r => filters.every(f => f(r)));
    if (op.kind === "update") { const p = op.patch; hit.forEach(r => Object.assign(r, p)); return { data: hit, error: null }; }
    if (op.kind === "delete") { h.tables[table] = rows().filter(r => !hit.includes(r)); return { data: hit, error: null }; }
    return { data: hit.map(r => ({ ...r })), error: null };
  };
  q.maybeSingle = async () => { const r = run(); return { data: r.data[0] ?? null, error: null }; };
  q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad);
  return q;
}
vi.mock("../supabase", () => ({ db: () => ({ from: (t: string) => query(t) }), serviceDb: () => ({ from: (t: string) => query(t) }) }));
vi.mock("../mediastore", () => ({ uploadPublic: async () => "https://media.example.test/x.jpg" }));

// Real image headers: a 1200×628 PNG and a 1080×1080 JPEG, plus a WebP.
function png(w: number, h2: number): Uint8Array {
  const b = new Uint8Array(64);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  b.set([(w >>> 24) & 255, (w >>> 16) & 255, (w >>> 8) & 255, w & 255, (h2 >>> 24) & 255, (h2 >>> 16) & 255, (h2 >>> 8) & 255, h2 & 255], 16);
  return b;
}
function jpeg(w: number, h2: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, (h2 >> 8) & 255, h2 & 255, (w >> 8) & 255, w & 255, 0x03, 0, 0, 0, 0, 0, 0, 0, 0]);
}
const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0, 0]);

beforeEach(() => { h.tables = {}; });

describe("only images WhatsApp accepts as a template header", () => {
  it("JPEG and PNG pass, with their size read from the file", async () => {
    const { checkHeaderImage } = await import("../imagecheck");
    expect(checkHeaderImage(png(1200, 628))).toMatchObject({ ok: true, facts: { mime: "image/png", width: 1200, height: 628 } });
    expect(checkHeaderImage(jpeg(1200, 628))).toMatchObject({ ok: true, facts: { mime: "image/jpeg", width: 1200, height: 628 } });
  });
  it("WebP and anything that is not an image are refused with a reason a person can act on", async () => {
    const { checkHeaderImage } = await import("../imagecheck");
    expect(checkHeaderImage(webp)).toMatchObject({ ok: false, reason: expect.stringMatching(/WEBP.*JPEG or PNG/) });
    expect(checkHeaderImage(new TextEncoder().encode("%PDF-1.7"))).toMatchObject({ ok: false });
    expect(checkHeaderImage(new Uint8Array())).toMatchObject({ ok: false });
  });
  it("over 5 MB is refused", async () => {
    const { checkHeaderImage } = await import("../imagecheck");
    const big = new Uint8Array(5 * 1024 * 1024 + 1); big.set(png(1200, 628));
    expect(checkHeaderImage(big)).toMatchObject({ ok: false, reason: expect.stringMatching(/at most 5 MB/) });
  });
  it("a square creative passes with a crop warning; 1.91:1 has none", async () => {
    const { checkHeaderImage } = await import("../imagecheck");
    expect(checkHeaderImage(jpeg(1080, 1080))).toMatchObject({ ok: true, warning: expect.stringMatching(/1080×1080.*top and bottom will be cropped/) });
    expect(checkHeaderImage(png(1200, 628))).not.toHaveProperty("warning");
  });
});

describe("the request is checked before anything is fetched", () => {
  const good = { set: "masterclass", ref: "s-1", version: 1700000000000, items: [{ template: null, imageUrl: "https://cdn.example.test/a.jpg" }] };
  it("accepts a well-formed round", async () => {
    const { parseCreativeSet } = await import("../creatives");
    expect(parseCreativeSet(good)).toMatchObject({ ok: true, value: { set: "masterclass", ref: "s-1", items: [{ template: null }] } });
  });
  it.each([
    [{ ...good, set: "Master Class" }, /set must be/],
    [{ ...good, ref: "" }, /ref is required/],
    [{ ...good, version: 0 }, /version/],
    [{ ...good, items: [{ template: "promo", imageUrl: "http://plain.example.test/a.jpg" }] }, /https/],
    [{ ...good, items: [{ template: "Promo Banner!", imageUrl: "https://x.test/a.jpg" }] }, /not a template name/],
    [{ ...good, items: [{ template: null, imageUrl: "https://x.test/a.jpg" }, { template: null, imageUrl: "https://x.test/b.jpg" }] }, /listed twice/],
  ])("refuses %#", async (body, msg) => {
    const { parseCreativeSet } = await import("../creatives");
    expect(parseCreativeSet(body)).toMatchObject({ ok: false, error: expect.stringMatching(msg) });
  });
  it("never reads a business from the body", async () => {
    const { parseCreativeSet } = await import("../creatives");
    const r = parseCreativeSet({ ...good, tenantId: OTHER }) as unknown as { ok: true; value: Record<string, unknown> };
    expect(r.value).not.toHaveProperty("tenantId");
  });
});

describe("saving a round", () => {
  const input = (over: Record<string, unknown> = {}) => ({
    set: "masterclass", ref: "s-22", label: "22 Nov", startsAt: null, batchName: "Masterclass · 22 Nov", setBatchName: "Masterclass",
    current: true, version: 100, items: [{ template: null, imageUrl: "https://src.test/default.jpg" }, { template: "promo_banner", imageUrl: "https://src.test/promo.png" }],
    ...over,
  });
  const deps = (bytes: Record<string, Uint8Array>, stored: string[] = []) => ({
    fetchBytes: async (u: string) => { if (!bytes[u]) throw new Error("Could not download the image (HTTP 404)."); return bytes[u]; },
    store: async (_b: Uint8Array, _m: string, name: string) => { stored.push(name); return `https://media.example.test/${stored.length}-${name}`; },
  });

  it("stores Mindbird's own copy of every image, under a new link each time", async () => {
    const { saveCreativeSet } = await import("../creatives");
    const stored: string[] = [];
    const r = await saveCreativeSet(T, input(), deps({ "https://src.test/default.jpg": jpeg(1200, 628), "https://src.test/promo.png": png(1200, 628) }, stored));
    expect(r.items.map(i => i.status)).toEqual(["stored", "stored"]);
    expect(r.items.every(i => i.imageUrl?.startsWith("https://media.example.test/"))).toBe(true);
    expect(h.tables.wa_creatives.map(x => [x.template_key, x.source_url])).toEqual([["", "https://src.test/default.jpg"], ["promo_banner", "https://src.test/promo.png"]]);
    expect(h.tables.wa_creative_refs[0]).toMatchObject({ tenant_id: T, is_current: true, version: 100, batch_name: "Masterclass · 22 Nov" });
  });

  it("an unchanged link is not downloaded again", async () => {
    const { saveCreativeSet } = await import("../creatives");
    const files = { "https://src.test/default.jpg": jpeg(1200, 628), "https://src.test/promo.png": png(1200, 628) };
    await saveCreativeSet(T, input(), deps(files));
    const fetched: string[] = [];
    const r = await saveCreativeSet(T, input({ version: 101 }), { ...deps(files), fetchBytes: async (u: string) => { fetched.push(u); return files[u as keyof typeof files]; } });
    expect(r.items.map(i => i.status)).toEqual(["unchanged", "unchanged"]);
    expect(fetched).toEqual([]);
  });

  it("a refused replacement keeps the previous image and says why", async () => {
    const { saveCreativeSet } = await import("../creatives");
    await saveCreativeSet(T, input(), deps({ "https://src.test/default.jpg": jpeg(1200, 628), "https://src.test/promo.png": png(1200, 628) }));
    const r = await saveCreativeSet(T, input({ version: 101, items: [{ template: null, imageUrl: "https://src.test/default.jpg" }, { template: "promo_banner", imageUrl: "https://src.test/new.webp" }] }),
      deps({ "https://src.test/default.jpg": jpeg(1200, 628), "https://src.test/new.webp": webp }));
    expect(r.items[1]).toMatchObject({ status: "refused", keptPrevious: true, reason: expect.stringMatching(/WEBP/) });
    expect(h.tables.wa_creatives.find(x => x.template_key === "promo_banner")?.source_url).toBe("https://src.test/promo.png");
  });

  it("an OLDER save arriving late is ignored, so it cannot put old images back", async () => {
    const { saveCreativeSet } = await import("../creatives");
    await saveCreativeSet(T, input({ version: 200 }), deps({ "https://src.test/default.jpg": jpeg(1200, 628), "https://src.test/promo.png": png(1200, 628) }));
    const r = await saveCreativeSet(T, input({ version: 150, items: [] }), deps({}));
    expect(r).toMatchObject({ ignored: true });
    expect(h.tables.wa_creatives).toHaveLength(2);
  });

  it("a template dropped from the round loses its image", async () => {
    const { saveCreativeSet } = await import("../creatives");
    const files = { "https://src.test/default.jpg": jpeg(1200, 628), "https://src.test/promo.png": png(1200, 628) };
    await saveCreativeSet(T, input(), deps(files));
    await saveCreativeSet(T, input({ version: 101, items: [{ template: null, imageUrl: "https://src.test/default.jpg" }] }), deps(files));
    expect(h.tables.wa_creatives.map(x => x.template_key)).toEqual([""]);
  });

  it("making a round current makes the previous one not current", async () => {
    const { saveCreativeSet } = await import("../creatives");
    await saveCreativeSet(T, input({ ref: "s-22", items: [] }), deps({}));
    await saveCreativeSet(T, input({ ref: "s-29", items: [] }), deps({}));
    expect(h.tables.wa_creative_refs.map(r => [r.ref, r.is_current])).toEqual([["s-22", false], ["s-29", true]]);
  });
});

describe("choosing the image when the message is sent", () => {
  beforeEach(() => {
    h.tables.wa_creative_refs = [
      { tenant_id: T, set_key: "masterclass", ref: "s-22", label: "22 Nov", batch_name: "Masterclass · 22 Nov", set_batch_name: "Masterclass", is_current: false },
      { tenant_id: T, set_key: "masterclass", ref: "s-29", label: "29 Nov", batch_name: "Masterclass · 29 Nov", set_batch_name: "Masterclass", is_current: true },
      { tenant_id: OTHER, set_key: "masterclass", ref: "s-22", label: "theirs", batch_name: "Masterclass · 22 Nov", set_batch_name: "Masterclass", is_current: true },
    ];
    h.tables.wa_creatives = [
      { tenant_id: T, set_key: "masterclass", ref: "s-22", template_key: "", image_url: "u22-default" },
      { tenant_id: T, set_key: "masterclass", ref: "s-22", template_key: "promo_banner", image_url: "u22-promo" },
      { tenant_id: T, set_key: "masterclass", ref: "s-29", template_key: "", image_url: "u29-default" },
      { tenant_id: OTHER, set_key: "masterclass", ref: "s-22", template_key: "promo_banner", image_url: "theirs" },
    ];
  });

  it("the template's own image, else the round's default", async () => {
    const { creativeFor } = await import("../creatives");
    expect(await creativeFor(T, "masterclass", "s-22", "promo_banner")).toEqual({ imageUrl: "u22-promo", ref: "s-22", fromDefault: false });
    expect(await creativeFor(T, "masterclass", "s-22", "reminder_card")).toEqual({ imageUrl: "u22-default", ref: "s-22", fromDefault: true });
  });

  it("the person's OWN session, not the newest one", async () => {
    const { creativeFor } = await import("../creatives");
    expect((await creativeFor(T, "masterclass", "s-22", "x"))?.imageUrl).toBe("u22-default");
  });

  it("no round named → the current round", async () => {
    const { creativeFor } = await import("../creatives");
    expect((await creativeFor(T, "masterclass", null, "x"))?.imageUrl).toBe("u29-default");
  });

  it("never another business's images", async () => {
    const { creativeFor } = await import("../creatives");
    expect((await creativeFor(T, "masterclass", "s-22", "promo_banner"))?.imageUrl).not.toBe("theirs");
  });

  it("broadcast to a session's batch → that session; to the whole campaign's batch → the current one; to two sessions → nothing chosen", async () => {
    const { creativeForBatches } = await import("../creatives");
    expect(await creativeForBatches(T, ["Masterclass · 22 Nov"], "promo_banner")).toMatchObject({ imageUrl: "u22-promo", label: "22 Nov" });
    expect(await creativeForBatches(T, ["Masterclass"], "promo_banner")).toMatchObject({ imageUrl: "u29-default", label: "29 Nov" });
    expect(await creativeForBatches(T, ["Masterclass · 22 Nov", "Masterclass · 29 Nov"], "promo_banner")).toBeNull();
  });

  it("coverage: an image template is covered by its own image or the default", async () => {
    const { missingTemplates } = await import("../creatives");
    expect(missingTemplates(["a", "b"], [{ template: "a" }])).toEqual(["b"]);
    expect(missingTemplates(["a", "b"], [{ template: null }])).toEqual([]);
  });
});

describe("a rule's header image", () => {
  const base = { templateName: "promo_banner", languageCode: "en", headerImageUrl: null as string | null, headerImageMode: "creative" as const, creativeSet: "masterclass", creativeRefField: "mc_session_id", tenantId: T };
  const deps = (format: string | null, image: string | null) => ({
    headerFormat: async () => format as never,
    creativeFor: vi.fn(async () => (image ? { imageUrl: image } : null)),
  });

  it("a TEXT-header template never gets an image, even with one configured", async () => {
    const { ruleHeaderImage } = await import("../apirules");
    expect(await ruleHeaderImage({ ...base, headerImageMode: "fixed", headerImageUrl: "https://x/y.jpg" }, {}, undefined, deps("TEXT", null))).toEqual({ url: null });
  });

  it("an IMAGE template takes the round's image, read from the event", async () => {
    const { ruleHeaderImage } = await import("../apirules");
    const d = deps("IMAGE", "u22-promo");
    expect(await ruleHeaderImage(base, { mc_session_id: "s-22" }, undefined, d)).toEqual({ url: "u22-promo" });
    expect(d.creativeFor).toHaveBeenCalledWith(T, "masterclass", "s-22", "promo_banner");
  });

  it("an IMAGE template with no image is NOT sent: missing, with the reason", async () => {
    const { ruleHeaderImage } = await import("../apirules");
    expect(await ruleHeaderImage(base, { mc_session_id: "s-22" }, undefined, deps("IMAGE", null)))
      .toEqual({ missing: expect.stringMatching(/No image for promo_banner.*round s-22/), ref: "s-22" });
    expect(await ruleHeaderImage({ ...base, headerImageMode: "fixed" }, {}, undefined, deps("IMAGE", null))).toMatchObject({ missing: expect.any(String) });
  });

  it("when the template cannot be looked up, the rule's own setting is used as before", async () => {
    const { ruleHeaderImage } = await import("../apirules");
    expect(await ruleHeaderImage({ ...base, headerImageMode: "fixed", headerImageUrl: "https://x/y.jpg" }, {}, undefined, deps(null, null))).toEqual({ url: "https://x/y.jpg" });
  });
});

describe("which templates the campaign's automatic messages use", () => {
  it("lists each creative template of this business's rules for the set, with the rules that send it", async () => {
    h.tables.wa_api_rules = [
      { tenant_id: T, name: "48h reminder", active: true, template_name: "rem_48h", header_image_mode: "creative", creative_set: "masterclass" },
      { tenant_id: T, name: "48h reminder (copy)", active: false, template_name: "rem_48h", header_image_mode: "creative", creative_set: "masterclass" },
      { tenant_id: T, name: "Confirmed", active: false, template_name: "confirmed", header_image_mode: "creative", creative_set: "masterclass" },
      { tenant_id: T, name: "Other campaign", active: true, template_name: "other_tpl", header_image_mode: "creative", creative_set: "bootcamp" },
      { tenant_id: T, name: "Fixed image", active: true, template_name: "fixed_tpl", header_image_mode: "fixed", creative_set: null },
      { tenant_id: OTHER, name: "Not ours", active: true, template_name: "theirs", header_image_mode: "creative", creative_set: "masterclass" },
    ];
    const { ruleTemplatesForSet } = await import("../creatives");
    expect(await ruleTemplatesForSet(T, "masterclass")).toEqual([
      { template: "confirmed", rules: [{ name: "Confirmed", active: false }] },
      { template: "rem_48h", rules: [{ name: "48h reminder", active: true }, { name: "48h reminder (copy)", active: false }] },
    ]);
    expect(await ruleTemplatesForSet(OTHER, "masterclass")).toEqual([{ template: "theirs", rules: [{ name: "Not ours", active: true }] }]);
  });
  it("the API reports them, limited to real image templates, and what they are missing", () => {
    const route = read("src/app/api/creatives/route.ts");
    expect(route).toContain("ruleTemplatesForSet(tenantId, set)");
    expect(route).toContain("used.filter(u => image.has(u.template))");
    expect(route).toContain("ruleMissing: missingTemplates(");
  });
});

describe("wiring", () => {
  it("the API takes the business from the key, needs the creatives scope, and never a channel from the request", () => {
    const route = read("src/app/api/creatives/route.ts");
    expect(route).toContain('export const PUT = keyScoped("creatives"');
    expect(route).toContain('export const GET = keyScoped("creatives"');
    expect(route).toContain("const tenantId = aiTenantId();");
    expect(route).toContain("(c.tenantId ?? null) === tenantId");
    expect(route).not.toContain('get("channelId")');
  });
  it("images are fetched only through the SSRF guard", () => {
    const src = read("src/lib/creatives.ts");
    expect(src).toContain("fetcher: typeof safeFetch = safeFetch");
    expect(src).not.toMatch(/\bawait fetch\(/);
  });
  it("every creatives query names the business", () => {
    const src = read("src/lib/creatives.ts");
    const reads = src.match(/from\("wa_creative(s|_refs)"\)[^;]*;/g) ?? [];
    expect(reads.length).toBeGreaterThan(8);
    for (const q of reads) expect(q, q).toMatch(/tenant_id/);
  });
  it("the rule drain uses the chosen image and stops a send with none", () => {
    const src = read("src/lib/apirules.ts");
    expect(src).toContain('await finish("failed", `No image: ${header.missing}`);');
    expect(src).toContain("headerImageUrl: header.url,");
  });
  it("migration 0130: both tables per business with row-level security, one current round per campaign", () => {
    const sql = read("supabase/migrations/0130_campaign_creatives.sql");
    expect(sql).toContain("alter table wa_creatives enable row level security");
    expect(sql).toContain("alter table wa_creative_refs enable row level security");
    expect(sql).toContain("on wa_creative_refs (tenant_id, set_key) where is_current");
    expect(sql).toContain("check (mime in ('image/jpeg', 'image/png'))");
  });
});
