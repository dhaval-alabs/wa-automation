// Changing one contact.
//
// Everything here is Ring 2 in the design: it affects a single person and it
// is reversible, so an agent may do it directly. The property that keeps it
// that way is the SCHEMA — every tool takes a phone and nothing that could
// select more than one person. A `filter` or `tag` argument here would be a
// bulk write wearing a single-contact name, and no amount of care in the
// body would make it one again.
import type { McpTool } from "../registry";
import {
  setContactAttributes, addContactTag, updateContactProfile, addOptout, getContactByPhone,
} from "../../store";

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** A supplied-but-wrong type is reported as such, not as "required". */
const phoneOf = (args: Record<string, unknown>): string => {
  const v = args.phone;
  if (typeof v === "string" && v.trim()) return v.trim();
  if (v === undefined || v === null || v === "") throw new Error("phone is required");
  throw new Error(`phone must be a string, not ${Array.isArray(v) ? "an array" : typeof v}`);
};

/** Writing to a contact that is not there would create nothing and report success. */
async function existing(phone: string) {
  return getContactByPhone(phone);
}

/** More than this in one call is a mistake, not a use case. */
const MAX_ATTRS = 50;
const MAX_ATTR_LEN = 1000;

/**
 * Attributes are a flat map of strings.
 *
 * A nested object used to be written as the literal "[object Object]" and
 * an array as "1,2", both reported as a successful change — so the agent
 * believed it had stored something it had destroyed. Rejecting says what
 * actually happened.
 */
const attrsOf = (v: unknown): Record<string, string> | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "object" || Array.isArray(v)) throw new Error("attributes must be an object of string values");
  const entries = Object.entries(v as Record<string, unknown>).filter(([, val]) => val !== null && val !== undefined);
  if (entries.length > MAX_ATTRS) throw new Error(`attributes may hold at most ${MAX_ATTRS} keys in one call, not ${entries.length}`);
  const out: Record<string, string> = {};
  for (const [k, val] of entries) {
    if (typeof val === "object") throw new Error(`attributes.${k} must be text or a number, not an object or array`);
    const str = String(val);
    if (str.length > MAX_ATTR_LEN) throw new Error(`attributes.${k} is longer than ${MAX_ATTR_LEN} characters`);
    out[k] = str;
  }
  return Object.keys(out).length ? out : null;
};

export const CONTACT_WRITE_TOOLS: McpTool[] = [
  {
    name: "contacts_update",
    scope: "contacts",
    description: "Change one contact's name, email or stored attributes. Only the fields you pass are touched.",
    inputSchema: {
      type: "object",
      properties: {
        phone: { type: "string", description: "International form, e.g. 919876543210" },
        name: { type: "string" },
        email: { type: "string" },
        attributes: { type: "object", description: "Key/value pairs to set. Existing keys you do not mention are left alone." },
        idempotency_key: { type: "string", description: "Pass the same value to retry safely; the change is applied once." },
      },
      required: ["phone"],
    },
    async run(args) {
      const phone = phoneOf(args);
      if (!(await existing(phone))) return { found: false, phone };

      const name = str(args.name);
      const email = str(args.email);
      const attributes = attrsOf(args.attributes);
      if (!name && !email && !attributes) {
        // Reporting "done" for a call that changed nothing teaches an agent
        // its no-op worked.
        return { found: true, changed: false, detail: "Nothing to change — pass name, email or attributes." };
      }

      if (name || email) await updateContactProfile(phone, { ...(name ? { name } : {}), ...(email ? { email } : {}) });
      if (attributes) await setContactAttributes(phone, attributes);
      return { found: true, changed: true, phone };
    },
  },
  {
    name: "contacts_tag",
    scope: "contacts",
    description: "Add one tag to one contact.",
    inputSchema: {
      type: "object",
      properties: {
        phone: { type: "string" },
        tag: { type: "string" },
        idempotency_key: { type: "string" },
      },
      required: ["phone", "tag"],
    },
    async run(args) {
      const phone = phoneOf(args);
      const tag = str(args.tag);
      if (!tag) throw new Error("tag is required");
      if (!(await existing(phone))) return { found: false, phone };
      await addContactTag(phone, tag);
      return { found: true, changed: true, phone, tag };
    },
  },
  {
    name: "contacts_untag",
    scope: "contacts",
    description: "Remove one tag from one contact. The contact's other tags are kept.",
    inputSchema: {
      type: "object",
      properties: {
        phone: { type: "string" },
        tag: { type: "string" },
        idempotency_key: { type: "string" },
      },
      required: ["phone", "tag"],
    },
    async run(args) {
      const phone = phoneOf(args);
      const tag = str(args.tag);
      if (!tag) throw new Error("tag is required");
      const c = await existing(phone);
      if (!c) return { found: false, phone };
      // Read-modify-write on purpose: there is no remove-one-tag in store,
      // and the alternative is rewriting the whole list from the caller's
      // idea of it, which would silently drop tags added since.
      const kept = (c.tags ?? []).filter(t => t.toLowerCase() !== tag.toLowerCase());
      await updateContactProfile(phone, { tags: kept });
      return { found: true, changed: true, phone, tags: kept };
    },
  },
  {
    name: "contacts_opt_out",
    scope: "contacts",
    description: "Stop all WhatsApp messages to one contact. This cannot be undone from here — the contact must message in again themselves.",
    inputSchema: {
      type: "object",
      properties: {
        phone: { type: "string" },
        idempotency_key: { type: "string" },
      },
      required: ["phone"],
    },
    async run(args) {
      const phone = phoneOf(args);
      if (!(await existing(phone))) return { found: false, phone };
      await addOptout(phone);
      return { found: true, changed: true, phone, detail: "Opted out. No further messages will be sent." };
    },
  },
];
