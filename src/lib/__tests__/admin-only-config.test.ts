// Configuration is for admins. Members work their team's chats.
//
// The rule (team scoping, Sep 2026): "Settings, numbers, tokens and team
// management stay behind requireRoleAdmin." The 9 Dec 2026 audit found these
// write routes checking only that SOMEONE was signed in, so any member — an
// Ops member included — could switch the business's AI off, rewrite its API
// broadcasting rules, automations, flows and WhatsApp Forms, edit the shared
// quick replies, create batches, or remove a customer's opt-out. Their
// neighbours (sequences, flow triggers, canned replies, batch edits) were
// already admin-only.
//
// Kept open to members on purpose: replying, adding an opt-out when a customer
// asks, importing contacts, broadcasting, and the dry-run tools.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const ADMIN_ONLY: [route: string, methods: string[]][] = [
  ["settings", ["POST"]],
  ["api-rules", ["POST", "DELETE"]],
  ["automations", ["POST"]],
  ["flows", ["POST"]],
  ["flows/[id]", ["PUT", "DELETE"]],
  ["waforms", ["POST", "DELETE"]],
  ["quick-replies", ["POST", "DELETE"]],
  ["batches", ["POST"]],
  ["optouts", ["DELETE"]],
  // Who the AI answers, the hand-off task switch, and the number check (which
  // reads the CRM): all admin-only, reads included.
  ["ai-audience", ["GET", "POST"]],
  // A person's data: downloading it is as sensitive as erasing it.
  ["contacts/export", ["POST"]],
  ["contacts/erase", ["POST"]],
  // The business's time zone moves every send window and drip.
  ["locale", ["POST"]],
];

function handler(src: string, method: string): string {
  const start = src.search(new RegExp(`export const ${method}\\b`));
  if (start < 0) throw new Error(`no ${method} handler`);
  const next = src.slice(start + 1).search(/\nexport const [A-Z]+\b/);
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

describe("configuration writes are admin-only", () => {
  for (const [route, methods] of ADMIN_ONLY) {
    for (const m of methods) {
      it(`${m} /api/admin/${route}`, () => {
        const src = readFileSync(`src/app/api/admin/${route}/route.ts`, "utf8");
        const h = handler(src, m);
        // Checked first, before the body is even read.
        const check = h.indexOf("await requireRoleAdmin()");
        expect(check).toBeGreaterThan(-1);
        const json = h.indexOf("req.json()");
        if (json > -1) expect(check).toBeLessThan(json);
      });
    }
  }

  it("members can still add an opt-out when a customer asks", () => {
    const src = readFileSync("src/app/api/admin/optouts/route.ts", "utf8");
    expect(handler(src, "POST")).not.toMatch(/requireRoleAdmin/);
  });
});
