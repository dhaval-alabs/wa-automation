import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ listArgs: null as unknown, contact: null as unknown }));

vi.mock("../store", () => ({
  listContacts: async (opts: unknown) => { h.listArgs = opts; return { data: [{ id: "c1", phone: "919876543210", name: "Asha", email: null, tags: ["lead"], attributes: { "Product Name": "Data Analytics" }, status: "active", source: "ppc" }], total: 1 }; },
  getContactByPhone: async () => h.contact,
}));

const { CONTACT_TOOLS } = await import("../mcp/tools/contacts");
const tool = (n: string) => CONTACT_TOOLS.find(t => t.name === n)!;

beforeEach(() => { h.listArgs = null; h.contact = null; });

describe("contacts_list", () => {
  it("returns the tenant's contacts", async () => {
    const out = await tool("contacts_list").run({}) as { contacts: { phone: string }[]; total: number };
    expect(out.total).toBe(1);
    expect(out.contacts[0].phone).toBe("919876543210");
  });

  it("caps the page size, so one call cannot drain the table", async () => {
    await tool("contacts_list").run({ limit: 99999 });
    expect((h.listArgs as { limit: number }).limit).toBeLessThanOrEqual(100);
  });

  it("passes a search term through", async () => {
    await tool("contacts_list").run({ search: "asha" });
    expect((h.listArgs as { search: string }).search).toBe("asha");
  });

  it("takes no tenant argument", () => {
    const props = Object.keys((tool("contacts_list").inputSchema as { properties: object }).properties);
    expect(props.some(p => /tenant/i.test(p))).toBe(false);
  });
});

describe("contacts_get", () => {
  it("says so plainly when there is no such contact", async () => {
    const out = await tool("contacts_get").run({ phone: "910000000000" }) as { found: boolean };
    expect(out.found).toBe(false);
  });

  it("requires a phone", async () => {
    await expect(tool("contacts_get").run({})).rejects.toThrow(/phone/i);
  });
});
