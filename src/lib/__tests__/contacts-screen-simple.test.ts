// The contacts screen, as a customer meets it.
//
// Reported repeatedly: "confusing, I don't know what to do". The toolbar held
// eight equal-looking controls, two of them greyed out until something was
// ticked; the common questions ("who is new today", "who opted out") needed
// the filter form; and "Opted out" only hid rows on the page being viewed.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
const tab = page.slice(page.indexOf("function ContactsTab({ goTo }"), page.indexOf("function failTone(pct: number)"));
const store = readFileSync(`${process.cwd()}/src/lib/store.ts`, "utf8");

describe("contacts screen", () => {
  it("answers the common questions in one tap", () => {
    for (const label of ["Everyone", "Added today", "Added this week", "Messaged us this week", "Opted out"]) {
      expect(tab, label).toContain(`label: "${label}"`);
    }
  });

  it("shows Broadcast and Add-to-batch only once somebody is ticked, never greyed out", () => {
    const bar = tab.slice(tab.indexOf("{/* The selection bar"), tab.indexOf("{/* Not when a one-tap view"));
    expect(bar).toContain("selected.size > 0 ?");
    expect(bar).toContain("Send them a broadcast");
    expect(bar).toContain("Add to a batch…");
    const toolbar = tab.slice(tab.indexOf("{/* The toolbar holds only"), tab.indexOf('aria-label="Quick views"'));
    expect(toolbar).not.toMatch(/disabled=\{selected\.size === 0\}/);
    expect(toolbar).not.toContain("broadcastSelected");
  });

  it("filters by status on the server, so 'Opted out' is everyone who opted out", () => {
    expect(tab).toContain('if (statusFilter !== "all") params.set("status", statusFilter);');
    expect(tab).not.toContain("contacts.filter(c => c.status === statusFilter)");
    expect(store).toMatch(/if \(opts\.status === "active" \|\| opts\.status === "optedout"\) q = q\.eq\("status", opts\.status\);/);
  });

  it("speaks plainly: no Static/Dynamic, no Via, no raw source codes", () => {
    expect(tab).not.toMatch(/>Static|Static —|Dynamic —|"Static"|>Via</);
    expect(tab).not.toContain("BROADCAST");
    expect(tab).toContain("sourceWords(c.source)");
  });

  it("says who is missing and offers the way back when nothing matches", () => {
    expect(tab).toContain("Show everyone");
  });
});

describe("contacts data", () => {
  it("narrows by batch with a join, not a list of ids capped at 1,000", () => {
    expect(store).toContain('select("*, wa_batch_members!inner(batch_id)", { count: "exact" }).eq("wa_batch_members.batch_id", opts.batchId)');
    expect(store).not.toMatch(/q = q\.in\("id", contactIds\)/);
  });

  it("never rewrites where a lead first came from", () => {
    const up = store.slice(store.indexOf("export async function upsertContacts"), store.indexOf("export async function listContacts"));
    expect(up).not.toMatch(/\.\.\.\(source \? \{ source \} : \{\}\)/);
  });

  it("moves a whole batch, not its first thousand people", () => {
    const aud = readFileSync(`${process.cwd()}/src/lib/audience.ts`, "utf8");
    const t = aud.slice(aud.indexOf("export async function transferBatchMembers"), aud.indexOf("// ── Membership (static batches)"));
    expect(t).toMatch(/\.range\(from, from \+ 999\)/);
  });
});
