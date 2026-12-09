// Backend audit, 9 Dec 2026 (WABA-015).
//
// Form responses (what a lead typed into a WhatsApp form) were listed to any
// member, whatever number the chat was on. A member now sees only responses
// from chats on their own team's numbers; an admin sees all.
import { describe, it, expect, vi } from "vitest";

function chain(rows: unknown[]) {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "order", "limit", "in", "eq"]) q[m] = () => q;
  q.then = (ok: (v: unknown) => void) => ok({ data: rows, error: null });
  return q;
}
vi.mock("../supabase", () => ({
  db: () => ({
    from: (t: string) => t === "wa_form_responses"
      ? chain([
          { id: "r1", conversation_id: "conv-mine", phone: "1", form_id: "f", status: "submitted", data: {}, sent_at: "2026-12-09" },
          { id: "r2", conversation_id: "conv-other", phone: "2", form_id: "f", status: "submitted", data: {}, sent_at: "2026-12-09" },
          { id: "r3", conversation_id: null, phone: "3", form_id: "f", status: "sent", data: {}, sent_at: "2026-12-09" },
        ])
      : chain([{ id: "conv-mine", channel_id: "ch-1" }, { id: "conv-other", channel_id: "ch-2" }]),
  }),
}));

const { listFormResponses } = await import("../formresponses");

describe("form responses follow team scope", () => {
  it("a member sees only responses from chats on their numbers", async () => {
    const r = await listFormResponses(100, ["ch-1"]);
    expect(r.map(x => x.id)).toEqual(["r1"]);
  });
  it("a member with no numbers sees none", async () => {
    expect(await listFormResponses(100, [])).toEqual([]);
  });
  it("an admin sees all", async () => {
    expect((await listFormResponses(100, null)).map(x => x.id)).toEqual(["r1", "r2", "r3"]);
  });
});
