export const maxDuration = 300;
import { NextResponse, after } from "next/server";
import { createDocument, listDocuments, deleteDocument, setDocStatus, setDocTag, type KbSourceType } from "@/lib/store";
import { ingestDocument, jsonToText, syncUrlDocument, reingestDocument, knowledgeChanged, KB_MAX_UPLOAD_BYTES, KB_MAX_TEXT_CHARS } from "@/lib/kb";
import { isAiEnabled } from "@/lib/messaging-settings";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";
import { requireRoleAdmin } from "@/lib/auth";
import { errorBody } from "@/lib/plainerror";

export const dynamic = "force-dynamic";

// The tab's live/paused badge: env kill switch AND the Settings AI toggle.
async function botEnabled(): Promise<boolean> {
  return process.env.LLM_BOT_ENABLED !== "false" && (await isAiEnabled());
}

// GET — list KB documents + bot status (drives the AI Assistant tab).
export const GET = scoped(async () => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  try {
    const documents = await listDocuments();
    return NextResponse.json({ documents, botEnabled: await botEnabled() });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});

function extToSourceType(name: string): KbSourceType | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "pdf") return "pdf";
  if (ext === "doc" || ext === "docx") return "docx";
  if (ext === "txt" || ext === "md" || ext === "markdown" || ext === "json") return "text";
  return null;
}

// POST — add a document. Either multipart/form-data (file) or JSON (text/url).
// Ingestion runs after the response via after().
export const POST = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const ctype = req.headers.get("content-type") ?? "";
  try {
    if (ctype.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) return NextResponse.json({ error: "file required" }, { status: 400 });
      if (file.size > KB_MAX_UPLOAD_BYTES) return NextResponse.json({ error: `File too large — the limit is ${KB_MAX_UPLOAD_BYTES / 1024 / 1024} MB` }, { status: 413 });
      const sourceType = extToSourceType(file.name);
      if (!sourceType) return NextResponse.json({ error: "Unsupported file type (use PDF, DOC/DOCX, TXT, MD, JSON)" }, { status: 400 });
      const title = (form.get("title") as string)?.trim() || file.name;
      const tag = (form.get("tag") as string)?.trim() || null;
      const buffer = Buffer.from(await file.arrayBuffer());
      const doc = await createDocument({ title, sourceType, sourceRef: file.name, tag });
      // .json files are flattened to readable key/value text; .md/.txt pass through as-is.
      const isJson = file.name.toLowerCase().endsWith(".json");
      const payload = sourceType === "text"
        ? { text: isJson ? jsonToText(buffer.toString("utf8")) : buffer.toString("utf8") }
        : { buffer };
      after(() => ingestDocument(doc.id, sourceType, payload));
      return NextResponse.json({ document: doc });
    }

    const body = await req.json();
    // Re-tag a document (assign/clear its topic tag) without re-uploading.
    if (body.retag) {
      await setDocTag(body.retag as string, (body.tag as string)?.trim() || null);
      return NextResponse.json({ success: true });
    }
    // Reprocess — re-chunk + re-embed with the current chunker (no re-upload).
    // { reprocess: "<id>" } for one document, or { reprocess: "all" } for the KB.
    if (body.reprocess) {
      const docs = await listDocuments();
      const targets = body.reprocess === "all" ? docs : docs.filter(d => d.id === body.reprocess);
      if (targets.length === 0) return NextResponse.json({ error: "Document not found" }, { status: 404 });
      for (const d of targets) await setDocStatus(d.id, "processing");
      after(async () => { for (const d of targets) await reingestDocument(d); });
      return NextResponse.json({ success: true, count: targets.length });
    }
    // Manual "Sync now" — re-crawl a URL document on demand (re-embeds only if changed).
    if (body.resync) {
      const doc = (await listDocuments()).find(d => d.id === body.resync);
      if (!doc) return NextResponse.json({ error: "Document not found" }, { status: 404 });
      if (doc.sourceType !== "url") return NextResponse.json({ error: "Only URL documents can be re-synced" }, { status: 400 });
      await setDocStatus(doc.id, "processing");
      after(() => syncUrlDocument(doc));
      return NextResponse.json({ success: true });
    }
    const sourceType = body.sourceType as KbSourceType;
    if (sourceType === "text") {
      const content = (body.content as string)?.trim();
      if (!content) return NextResponse.json({ error: "content required" }, { status: 400 });
      if (content.length > KB_MAX_TEXT_CHARS) return NextResponse.json({ error: "Text too long — split it into smaller documents" }, { status: 413 });
      const doc = await createDocument({ title: (body.title as string)?.trim() || "Pasted text", sourceType: "text", tag: (body.tag as string)?.trim() || null });
      after(() => ingestDocument(doc.id, "text", { text: content }));
      return NextResponse.json({ document: doc });
    }
    if (sourceType === "url") {
      const url = (body.sourceRef as string)?.trim();
      if (!url || !/^https?:\/\//i.test(url)) return NextResponse.json({ error: "valid sourceRef URL required" }, { status: 400 });
      const doc = await createDocument({ title: (body.title as string)?.trim() || url, sourceType: "url", sourceRef: url, tag: (body.tag as string)?.trim() || null });
      after(() => ingestDocument(doc.id, "url", { url }));
      return NextResponse.json({ document: doc });
    }
    return NextResponse.json({ error: "sourceType must be 'text' or 'url' (or upload a file)" }, { status: 400 });
  } catch (err) {
    const m = errorMessage(err);
    const hint = /fetch failed|ENOTFOUND|ECONNREFUSED/i.test(m)
      ? " — database unreachable. Put your real Supabase URL + service key in .env.local and run the migrations (SETUP.md §1)."
      : "";
    return NextResponse.json({ ...errorBody(m + hint) }, { status: 500 });
  }
});

// DELETE — remove a document (chunks cascade). Body: { id }
export const DELETE = scoped(async (req: Request) => {
  if (!(await requireRoleAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  let body: { id?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!body.id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try {
    await deleteDocument(body.id);
    await knowledgeChanged();
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json(errorBody(err), { status: 500 });
  }
});
