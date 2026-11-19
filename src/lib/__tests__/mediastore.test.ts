import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  createMediaStore, fingerprint, ownerOf, contentPath, inboundName, isAlreadyExists, UNASSIGNED,
  type MediaBackend, type MediaLedger, type LedgerHit, type BackendName,
} from "../mediastore";
import { storageBaseName, safeStorageName } from "../uploadguard";

const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const bytes = (s: string) => new TextEncoder().encode(s);

function fakeBackend(name: BackendName = "supabase") {
  const objects = new Map<string, Uint8Array>();
  let puts = 0;
  const b: MediaBackend & { objects: Map<string, Uint8Array>; puts: () => number } = {
    name,
    async put(path, data) { puts++; if (objects.has(path)) return "exists"; objects.set(path, data); return "stored"; },
    publicUrl(path) { return `https://files.test/${path}`; },
    async remove(paths) { for (const p of paths) objects.delete(p); },
    objects, puts: () => puts,
  };
  return b;
}

function fakeLedger(opts: { unavailable?: boolean } = {}) {
  const rows = new Map<string, LedgerHit & { uses: number }>();
  const l: MediaLedger & { rows: typeof rows } = {
    async find(t, sha) { if (opts.unavailable) return "unavailable"; const r = rows.get(`${t}|${sha}`); return r ? { path: r.path, backend: r.backend } : null; },
    async record(t, sha, path, backend) {
      if (opts.unavailable) return null;
      const k = `${t}|${sha}`; const r = rows.get(k);
      if (r) { r.uses++; return { path: r.path, backend: r.backend }; }
      rows.set(k, { path, backend, uses: 1 }); return { path, backend };
    },
    rows,
  };
  return l;
}

const input = (data: Uint8Array, tenantId: string | null, name = "brochure.pdf") =>
  ({ data, contentType: "application/pdf", mime: "application/pdf", name, tenantId, source: "chat" as const });

describe("store each file once per business", () => {
  it("the same brochure sent 755 times is stored once", async () => {
    const backend = fakeBackend(); const ledger = fakeLedger();
    const store = createMediaStore({ backend, ledger });
    const pdf = bytes("%PDF brochure v1");
    const first = await store(input(pdf, T1));
    for (let i = 0; i < 754; i++) {
      const again = await store(input(pdf, T1));
      expect(again.url).toBe(first.url);
      expect(again.reused).toBe(true);
    }
    expect(backend.objects.size).toBe(1);
    expect(backend.puts()).toBe(1);                       // later sends write nothing
    expect([...ledger.rows.values()][0].uses).toBe(755);
    expect(first.reused).toBe(false);
  });

  it("a brochure with one changed byte is a new file", async () => {
    const backend = fakeBackend(); const store = createMediaStore({ backend, ledger: fakeLedger() });
    const a = await store(input(bytes("price 999"), T1));
    const b = await store(input(bytes("price 998"), T1));
    expect(a.path).not.toBe(b.path);
    expect(backend.objects.size).toBe(2);
  });

  it("two businesses never share a stored file, even for identical bytes", async () => {
    const backend = fakeBackend(); const store = createMediaStore({ backend, ledger: fakeLedger() });
    const pdf = bytes("same pdf");
    const a = await store(input(pdf, T1)); const b = await store(input(pdf, T2));
    expect(a.path.startsWith(`t/${T1}/`)).toBe(true);
    expect(b.path.startsWith(`t/${T2}/`)).toBe(true);
    expect(backend.objects.size).toBe(2);
  });

  it("first name wins: the same bytes under another name reuse the first copy", async () => {
    const backend = fakeBackend(); const store = createMediaStore({ backend, ledger: fakeLedger() });
    const a = await store(input(bytes("x"), T1, "Course_Brochure.pdf"));
    const b = await store(input(bytes("x"), T1, "copy_of_brochure.pdf"));
    expect(b.url).toBe(a.url);
    expect(a.path.endsWith("/Course_Brochure.pdf")).toBe(true);
  });

  it("without the ledger (migration not run) the content path still de-duplicates", async () => {
    const backend = fakeBackend(); const store = createMediaStore({ backend, ledger: fakeLedger({ unavailable: true }) });
    const a = await store(input(bytes("pdf"), T1)); const b = await store(input(bytes("pdf"), T1));
    expect(b.url).toBe(a.url);
    expect(b.reused).toBe(true);
    expect(backend.objects.size).toBe(1);
  });

  it("an unknown business is not guessed: files go under unassigned and no ledger row is written", async () => {
    const backend = fakeBackend(); const ledger = fakeLedger();
    const store = createMediaStore({ backend, ledger });
    const a = await store(input(bytes("pdf"), null));
    const b = await store(input(bytes("pdf"), "not-a-uuid"));
    expect(a.path.startsWith(`t/${UNASSIGNED}/`)).toBe(true);
    expect(b.path).toBe(a.path);
    expect(ledger.rows.size).toBe(0);
  });

  it("a concurrent winner in the ledger is the copy everyone uses", async () => {
    const backend = fakeBackend();
    const ledger = fakeLedger();
    const sha = fingerprint(bytes("race"));
    // Another request recorded these bytes under a different name between our find and our record.
    const realFind = ledger.find.bind(ledger);
    let first = true;
    ledger.find = async (t, s) => { if (first) { first = false; return null; } return realFind(t, s); };
    ledger.rows.set(`${T1}|${sha}`, { path: `t/${T1}/${sha}/winner.pdf`, backend: "supabase", uses: 1 });
    const store = createMediaStore({ backend, ledger });
    const r = await store(input(bytes("race"), T1, "loser.pdf"));
    expect(r.path).toBe(`t/${T1}/${sha}/winner.pdf`);
    expect(r.reused).toBe(true);
  });

  it("a stored copy on another backend is served from that backend (for the move to R2)", async () => {
    const supa = fakeBackend("supabase"); const r2 = fakeBackend("r2");
    const ledger = fakeLedger();
    const sha = fingerprint(bytes("moved"));
    ledger.rows.set(`${T1}|${sha}`, { path: `t/${T1}/${sha}/b.pdf`, backend: "supabase", uses: 1 });
    const store = createMediaStore({ backend: r2, ledger, others: [supa] });
    const r = await store(input(bytes("moved"), T1));
    expect(r.url).toBe(`https://files.test/t/${T1}/${sha}/b.pdf`);
    expect(r2.puts()).toBe(0);
  });

  it("storage failures other than 'already exists' are not swallowed by the store", async () => {
    const backend = fakeBackend(); backend.put = async () => { throw new Error("network"); };
    const store = createMediaStore({ backend, ledger: fakeLedger() });
    await expect(store(input(bytes("x"), T1))).rejects.toThrow("network");
  });
});

describe("names and paths", () => {
  it("fingerprint is SHA-256 hex", () => {
    expect(fingerprint(bytes("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("only a UUID becomes an owner folder", () => {
    expect(ownerOf(T1)).toBe(T1);
    expect(ownerOf("../../etc")).toBeNull();
    expect(ownerOf("")).toBeNull();
    expect(ownerOf(null)).toBeNull();
  });
  it("path is t/<business>/<sha>/<name>", () => {
    expect(contentPath(T1, "ab", "x.pdf")).toBe(`t/${T1}/ab/x.pdf`);
    expect(contentPath(null, "ab", "x.pdf")).toBe(`t/${UNASSIGNED}/ab/x.pdf`);
  });
  it("inbound names keep the sender's document name, cleaned, else the kind", () => {
    expect(inboundName("application/pdf", "Fee Structure 2026.pdf")).toBe("Fee_Structure_2026.pdf");
    expect(inboundName("application/pdf", "../../evil.pdf")).toBe("evil.pdf");
    expect(inboundName("image/jpeg")).toBe("image.jpg");
    expect(inboundName("audio/ogg; codecs=opus")).toBe("voice.ogg");
    expect(inboundName("video/mp4")).toBe("video.mp4");
    expect(inboundName("application/octet-stream")).toBe("file.bin");
  });
  it("portal uploads keep a readable name with no timestamp, since the customer sees it", () => {
    expect(storageBaseName("Course Brochure.PDF", "application/pdf")).toBe("Course_Brochure.pdf");
    expect(safeStorageName("Course Brochure.PDF", "application/pdf")).toMatch(/^\d+_Course_Brochure\.pdf$/);
  });
  it("recognises storage's 'already exists' answer", () => {
    expect(isAlreadyExists({ statusCode: "409", message: "x" })).toBe(true);
    expect(isAlreadyExists({ status: 409 })).toBe(true);
    expect(isAlreadyExists({ message: "The resource already exists" })).toBe(true);
    expect(isAlreadyExists({ status: 500, message: "boom" })).toBe(false);
    expect(isAlreadyExists(null)).toBe(false);
  });
});

describe("every route stores through mediastore with the right business", () => {
  const read = (p: string) => readFileSync(`${process.cwd()}/src/${p}`, "utf8");
  it("supabase.ts no longer stores files (it is reached from client bundles)", () => {
    const s = read("lib/supabase.ts");
    for (const f of ["uploadPublic", "uploadMedia", "uploadAudio", ".upload("]) expect(s).not.toContain(f);
  });
  it("webhooks pass the channel's business; WhatsApp falls back to the company like the rest of the webhook", () => {
    const wa = read("app/api/webhooks/whatsapp/route.ts");
    expect(wa).toContain('from "@/lib/mediastore"');
    expect(wa).toContain("const tenantId = channel?.tenantId ?? COMPANY_TENANT_ID;");
    expect(wa.match(/uploadAudio\([^)]*tenantId/g)?.length).toBe(3);
    for (const f of ["instagram", "messenger"]) {
      const r = read(`app/api/webhooks/${f}/route.ts`);
      expect(r).toContain('from "@/lib/mediastore"');
      expect(r).toContain("uploadMedia(media.data, media.mimeType, { tenantId: channel.tenantId })");
      expect(r).toContain("uploadAudio(media.data, media.mimeType, { tenantId: channel.tenantId })");
    }
  });
  it("portal uploads take the business from the session, never the request body", () => {
    const r = read("app/api/upload/route.ts");
    expect(r).toContain('from "@/lib/mediastore"');
    expect(r).toContain("uploadPublic(file as File, undefined,");
    expect(r).not.toMatch(/tenantId|tenant_id/);
    expect(r).toContain("scoped(");
  });
  it("the ledger function is not callable from a browser session", () => {
    const sql = readFileSync(`${process.cwd()}/supabase/migrations/0123_media_files.sql`, "utf8");
    expect(sql).toMatch(/revoke all on function media_record\([^)]*\) from public, anon, authenticated/);
    expect(sql).toContain("primary key (tenant_id, sha256)");
    expect(sql).toContain("enable row level security");
  });
});
