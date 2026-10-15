import type { McpTool } from "../registry";
import { listContacts, getContactByPhone } from "../../store";

/** One page is 100. An agent that wants everything can page for it. */
const MAX_LIMIT = 100;

const num = (v: unknown, fallback: number): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), MAX_LIMIT) : fallback;
};
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

export const CONTACT_TOOLS: McpTool[] = [
  {
    name: "contacts_list",
    scope: "contacts",
    description: "List contacts in this account, newest first. Supports search by name or phone, and filtering by tag or lead source.",
    inputSchema: {
      type: "object",
      properties: {
        search: { type: "string", description: "Match against name or phone" },
        tag: { type: "string" },
        source: { type: "string", description: "Lead source, e.g. ppc-whatsapp" },
        limit: { type: "number", description: `Page size, max ${MAX_LIMIT}` },
        offset: { type: "number" },
      },
    },
    async run(args) {
      const { data, total } = await listContacts({
        search: str(args.search), tag: str(args.tag), source: str(args.source),
        limit: num(args.limit, 25), offset: num(args.offset, 0),
      });
      return {
        total,
        contacts: data.map(c => ({
          phone: c.phone, name: c.name, tags: c.tags,
          status: c.status, source: c.source, attributes: c.attributes,
        })),
      };
    },
  },
  {
    name: "contacts_get",
    scope: "contacts",
    description: "Fetch one contact by phone number, with their tags and stored attributes.",
    inputSchema: {
      type: "object",
      properties: { phone: { type: "string", description: "In international form, e.g. 919876543210" } },
      required: ["phone"],
    },
    async run(args) {
      const phone = str(args.phone);
      if (!phone) throw new Error("phone is required");
      const c = await getContactByPhone(phone);
      if (!c) return { found: false, phone };
      return {
        found: true,
        contact: { phone: c.phone, name: c.name, email: c.email, tags: c.tags, status: c.status, source: c.source, attributes: c.attributes },
      };
    },
  },
];
