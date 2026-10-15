// Changing a contact from an agent.
//
// All of this is Ring 2: it affects one person and it is reversible. The
// thing that must not slip in is a tool that reaches more than one person,
// or one that writes a field the lead themselves should own.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  attrs: [] as { phone: string; a: Record<string, string> }[],
  tags: [] as { phone: string; tag: string }[],
  profiles: [] as { phone: string; patch: Record<string, unknown> }[],
  optouts: [] as string[],
  contact: { phone: "919876543210", name: "Asha", tags: ["lead"], attributes: {} } as Record<string, unknown> | null,
}));

vi.mock("../store", () => ({
  setContactAttributes: async (phone: string, a: Record<string, string>) => { h.attrs.push({ phone, a }); },
  addContactTag: async (phone: string, tag: string) => { h.tags.push({ phone, tag }); },
  updateContactProfile: async (phone: string, patch: Record<string, unknown>) => { h.profiles.push({ phone, patch }); },
  addOptout: async (phone: string) => { h.optouts.push(phone); },
  getContactByPhone: async () => h.contact,
}));

const { CONTACT_WRITE_TOOLS } = await import("../mcp/tools/contactwrites");
const tool = (n: string) => CONTACT_WRITE_TOOLS.find(t => t.name === n)!;

beforeEach(() => {
  h.attrs = []; h.tags = []; h.profiles = []; h.optouts = [];
  h.contact = { phone: "919876543210", name: "Asha", tags: ["lead"], attributes: {} };
});

describe("every write tool", () => {
  it("names a single phone and nothing broader", () => {
    // The blast radius IS the schema. A tool taking a tag or a filter would
    // be a bulk write wearing a single-contact name.
    for (const t of CONTACT_WRITE_TOOLS) {
      const props = Object.keys((t.inputSchema as { properties: Record<string, unknown> }).properties);
      expect(props, t.name).toContain("phone");
      for (const forbidden of ["filter", "all", "segment", "tenant", "query"]) {
        expect(props.some(p => p.toLowerCase().includes(forbidden)), `${t.name} exposes ${forbidden}`).toBe(false);
      }
    }
  });

  it("refuses a missing phone rather than acting on nobody", async () => {
    for (const t of CONTACT_WRITE_TOOLS) {
      await expect(t.run({}), t.name).rejects.toThrow(/phone/i);
    }
  });

  it("refuses a contact that does not exist", async () => {
    h.contact = null;
    for (const t of CONTACT_WRITE_TOOLS) {
      const out = await t.run({ phone: "910000000000", tag: "x", attributes: { a: "b" }, name: "n" }) as { found?: boolean };
      expect(out.found, t.name).toBe(false);
    }
    expect(h.attrs.length + h.tags.length + h.profiles.length + h.optouts.length).toBe(0);
  });
});

describe("contacts_update", () => {
  it("sets attributes", async () => {
    await tool("contacts_update").run({ phone: "919876543210", attributes: { city: "Noida" } });
    expect(h.attrs[0].a).toEqual({ city: "Noida" });
  });

  it("sets a name", async () => {
    await tool("contacts_update").run({ phone: "919876543210", name: "Asha Verma" });
    expect(h.profiles[0].patch.name).toBe("Asha Verma");
  });

  it("does nothing, and says so, when given nothing to change", async () => {
    const out = await tool("contacts_update").run({ phone: "919876543210" }) as { changed: boolean };
    expect(out.changed).toBe(false);
    expect(h.attrs.length + h.profiles.length).toBe(0);
  });
});

describe("contacts_tag", () => {
  it("adds a tag", async () => {
    await tool("contacts_tag").run({ phone: "919876543210", tag: "hot" });
    expect(h.tags[0]).toEqual({ phone: "919876543210", tag: "hot" });
  });

  it("requires a tag", async () => {
    await expect(tool("contacts_tag").run({ phone: "919876543210" })).rejects.toThrow(/tag/i);
  });
});

describe("contacts_untag", () => {
  it("removes only that tag, leaving the others", async () => {
    h.contact = { phone: "919876543210", name: "Asha", tags: ["lead", "hot", "ncr"], attributes: {} };
    await tool("contacts_untag").run({ phone: "919876543210", tag: "hot" });
    expect(h.profiles[0].patch.tags).toEqual(["lead", "ncr"]);
  });
});

describe("contacts_opt_out", () => {
  it("opts the contact out", async () => {
    await tool("contacts_opt_out").run({ phone: "919876543210" });
    expect(h.optouts).toEqual(["919876543210"]);
  });

  it("is the one write with no undo, and says so in its description", async () => {
    // An agent reading the tool list should know this is not like the others.
    expect(tool("contacts_opt_out").description.toLowerCase()).toMatch(/stop|no further|cannot/);
  });
});
