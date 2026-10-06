// The OKF library's portal surface: the review queue, and editing a concept.
//
// Mutations here are deliberately narrow. A concept is the thing the assistant
// answers from, so the two destructive edits — blanking a body, or inventing
// an area — are refused by the store rather than guarded here, and this route
// just reports the reason. Keeping the rule in one place means an import
// script, a future API client and this route cannot disagree about it.
import { NextResponse, after } from "next/server";
import {
  listReviewItems, listActiveConcepts, conceptAreaSummary,
  approveConcept, rejectConcept, updateConcept,
} from "@/lib/kbconcepts";
import { publishConcepts } from "@/lib/kbpublish";
import { areaChoices } from "@/lib/kblibrary";
import { libraryLive } from "@/lib/kb";
import { errorMessage } from "@/lib/errors";
import { scoped } from "@/lib/routescope";

export const dynamic = "force-dynamic";

// GET — the review queue, the library by area, and (optionally) one area's
// concepts. `?area=fees` loads a single shelf rather than all 1,500 rows.
export const GET = scoped(async (req: Request) => {
  try {
    const url = new URL(req.url);
    const area = url.searchParams.get("area");
    const [review, areas, concepts] = await Promise.all([
      listReviewItems(),
      conceptAreaSummary(),
      area ? listActiveConcepts(area) : Promise.resolve([]),
    ]);
    return NextResponse.json({
      review, areas, concepts,
      spine: areaChoices(),
      live: libraryLive(),
    });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 500 });
  }
});

// POST — resolve a review item, or save an edit.
//
// Every path that changes what the assistant can answer from re-embeds the
// affected concept afterwards, via after() so the reviewer is not left waiting
// on an embedding round trip. A re-embed touches ONE concept (kb_chunks.
// concept_id), not the 1,171 chunks of the document it arrived in.
export const POST = scoped(async (req: Request) => {
  try {
    const body = await req.json() as Record<string, unknown>;

    if (body.approve) {
      const id = String(body.approve);
      if (!await approveConcept(id)) return NextResponse.json({ error: "Concept not found" }, { status: 404 });
      // The retired concept's vectors go too, or the old answer stays
      // retrievable after the new one replaces it.
      after(() => publishConcepts({ conceptId: id }));
      return NextResponse.json({ success: true });
    }

    if (body.reject) {
      await rejectConcept(String(body.reject), (body.note as string)?.trim() || undefined);
      return NextResponse.json({ success: true });
    }

    if (body.save) {
      const id = String(body.save);
      const updated = await updateConcept(id, {
        ...(body.title !== undefined ? { title: String(body.title) } : {}),
        ...(body.description !== undefined ? { description: String(body.description) } : {}),
        ...(body.body !== undefined ? { body: String(body.body) } : {}),
        ...(body.tags !== undefined ? { tags: (body.tags as string[]) ?? [] } : {}),
        ...(body.type !== undefined ? { type: String(body.type) } : {}),
        ...(body.area !== undefined ? { area: String(body.area) } : {}),
      });
      if (!updated) return NextResponse.json({ error: "Concept not found" }, { status: 404 });
      after(() => publishConcepts({ conceptId: id }));
      return NextResponse.json({ concept: updated });
    }

    return NextResponse.json({ error: "Nothing to do — expected approve, reject or save" }, { status: 400 });
  } catch (err) {
    // updateConcept throws for the two edits that would quietly break the
    // library (empty body, unknown area). Those are the caller's fault, and
    // the message is written to be shown to them verbatim.
    return NextResponse.json({ error: errorMessage(err) }, { status: 400 });
  }
});
