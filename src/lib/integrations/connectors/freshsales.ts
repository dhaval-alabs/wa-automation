// Freshsales: every new lead as a contact, and a note when a chat needs the team.
//
// Facts relied on (developers.freshworks.com/crm/api):
//   - base "<bundle alias>/api": https://<x>.myfreshworks.com/crm/sales/api, or
//     https://<x>.freshsales.io/api on older accounts
//   - header "Authorization: Token token=<API key>"
//   - POST /contacts/upsert {unique_identifier:{…}, contact:{…}} — only id and
//     fields marked unique may be the identifier; mobile_number is one of the
//     fields that can be unique, depending on the account's settings
//   - POST /contacts {contact:{…}}: one of email / mobile / Twitter, and
//     last_name, are required
//   - POST /notes {note:{description, targetable_type:"Contact", targetable_id}}
//   - GET /selector/owners: a cheap authenticated read, to check the key
//
// Freshsales has no lookup by phone (lookup takes name, email or custom
// fields), so a person is matched by UPSERTING on mobile number. Where the
// account has not made mobile unique, a new lead is created plainly — once,
// since a lead is new only once — but a note is not: creating a fresh contact
// for every hand-off would fill the CRM with duplicates, so the business is
// told what to change instead. The same upsert means an opt-out from someone
// not yet in Freshsales adds them, with the note — unlike Pipedrive, there is
// no way to look first.

import { DeliveryError, failed, unreachable, type OutboundEvent, type OutboundProvider } from "../delivery";
import { channelLabel } from "../../channel-label";

type Json = Record<string, unknown>;

/**
 * The API base for a pasted bundle alias, or null when it is not a Freshsales
 * address — the server sends the API key there, so nothing else is accepted.
 */
export function freshsalesBase(input: string | undefined): string | null {
  let raw = (input ?? "").trim().toLowerCase();
  if (!raw) return null;
  if (!/^https?:\/\//.test(raw)) raw = `https://${raw}`;
  let host: string;
  try { host = new URL(raw).hostname; } catch { return null; }
  if (/^[a-z0-9][a-z0-9-]*\.myfreshworks\.com$/.test(host)) return `https://${host}/crm/sales/api`;
  if (/^[a-z0-9][a-z0-9-]*\.freshsales\.io$/.test(host)) return `https://${host}/api`;
  return null;
}

async function call(base: string, key: string, method: "GET" | "POST", path: string, body?: Json): Promise<Response> {
  return fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Token token=${key}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error", signal: AbortSignal.timeout(10_000),
  }).catch(err => unreachable("Freshsales", err));
}

/** Contact fields for a lead. Freshsales requires last_name, so a one-word name goes there. */
export function contactFields(e: OutboundEvent): Json {
  const parts = e.name.trim().split(/\s+/).filter(Boolean);
  const names = parts.length > 1
    ? { first_name: parts[0], last_name: parts.slice(1).join(" ") }
    : { last_name: parts[0] || `+${e.phone}` };
  return { ...names, mobile_number: `+${e.phone}`, ...(e.email ? { emails: [{ value: e.email, is_primary: true }] } : {}) };
}

const contactId = async (res: Response): Promise<number> => {
  const d = (await res.json().catch(() => ({}))) as Json;
  const id = Number((d.contact as Json | undefined)?.id);
  if (!id) throw new DeliveryError("Freshsales accepted the contact but did not say which id it got.");
  return id;
};

/** Find-or-create by mobile number. null when the account cannot match on mobile. */
async function upsertByMobile(base: string, key: string, e: OutboundEvent): Promise<number | null> {
  const res = await call(base, key, "POST", "/contacts/upsert", { unique_identifier: { mobile_number: `+${e.phone}` }, contact: contactFields(e) });
  if (res.ok) return contactId(res);
  if (res.status === 400 || res.status === 422) return null;   // mobile is not a unique field here
  if (res.status === 401) throw new DeliveryError("Freshsales rejected the API key. Copy it again from Settings → API Settings.");
  failed("Freshsales", res.status, await res.text().catch(() => ""));
}

const where = (e: OutboundEvent) => (e.leadForm ? "a Facebook / Instagram lead form" : channelLabel(e.platform));

/** The note for a hand-off or an opt-out. Plain text: Freshsales shows it as written. */
export function noteText(e: OutboundEvent): string {
  return e.key === "contact.opted_out"
    ? `Opted out of messages on ${where(e)}${e.reason ? ` (${e.reason})` : ""}. Mindbird leaves them out of broadcasts.`
    : `Needs a person: the Mindbird assistant handed this chat on ${where(e)} to your team.${e.text?.trim() ? `\nTheir last message: "${e.text.trim().slice(0, 500)}"` : ""}`;
}

const NOT_UNIQUE = "Freshsales can't match contacts by mobile number in this account, so the note was not added. Make Mobile a unique field (Admin settings → Contact fields) and it will.";

export const freshsalesProvider: OutboundProvider = {
  async connect({ config, secrets }) {
    const base = freshsalesBase(config.domain);
    if (!base) return { ok: false, detail: "That is not a Freshsales address. The bundle alias ends in .myfreshworks.com (or .freshsales.io on older accounts)." };
    const key = (secrets.apiKey ?? "").trim();
    if (!key) return { ok: false, detail: "Paste your Freshsales API key." };
    try {
      const res = await call(base, key, "GET", "/selector/owners");
      const host = new URL(base).hostname;
      if (res.ok) return { ok: true, detail: `Connected to ${host}. New leads will appear as contacts in Freshsales.`, config: { domain: host } };
      if (res.status === 401) return { ok: false, detail: "Freshsales rejected the API key. Copy it again from Settings → API Settings." };
      if (res.status === 403) return { ok: false, detail: "This API key's user may not read the account. Use the key of an admin." };
      if (res.status === 404) return { ok: false, detail: "No Freshsales account answers at that bundle alias. Copy it from Settings → API Settings." };
      return { ok: false, detail: `Freshsales answered HTTP ${res.status}. Check the bundle alias and key.` };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  },

  async send({ event, config, secrets }) {
    const base = freshsalesBase(config.domain);
    const key = (secrets.apiKey ?? "").trim();
    if (!base || !key) throw new DeliveryError("The Freshsales bundle alias or API key is missing. Connect it again in the settings.");
    if (!event.phone) return { sent: false, detail: "No phone number yet, so nothing went to Freshsales: contacts are matched by mobile number." };

    const id = await upsertByMobile(base, key, event);
    if (event.key === "lead.created") {
      if (id) return { sent: true, detail: `Saved to Freshsales as contact ${id}.` };
      const res = await call(base, key, "POST", "/contacts", { contact: contactFields(event) });
      if (!res.ok) failed("Freshsales", res.status, await res.text().catch(() => ""));
      return { sent: true, detail: `Added to Freshsales as contact ${await contactId(res)}.` };
    }
    if (!id) return { sent: false, detail: NOT_UNIQUE };
    const res = await call(base, key, "POST", "/notes", { note: { description: noteText(event), targetable_type: "Contact", targetable_id: id } });
    if (!res.ok) failed("Freshsales", res.status, await res.text().catch(() => ""));
    return { sent: true, detail: `Note added to contact ${id}.` };
  },
};
