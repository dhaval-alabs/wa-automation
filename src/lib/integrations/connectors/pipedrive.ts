// Pipedrive: every new lead as a person, and a note when a chat needs the team.
//
// Uses API v2 for persons: Pipedrive took the v1 persons endpoints out of
// support on 1 Aug 2026 (developers.pipedrive.com/changelog — "Deprecation of
// selected API v1 endpoints"). Notes and users/me were not on that list and
// have no v2 yet, so they stay on v1. Facts relied on:
//   - base https://api.pipedrive.com, token in the x-api-token header (the
//     official client's base path; the token stays out of URLs and logs)
//   - GET /api/v2/persons/search?term=&fields=phone → data.items[].item
//   - POST /api/v2/persons {name, phones:[{value, primary, label}]} → data.id
//   - POST /api/v1/notes {content (HTML), person_id}
//   - GET /api/v1/users/me → data.name, data.company_name
//
// A person is found by phone before one is created, so a lead who is already
// in Pipedrive is never added twice. An opt-out is noted only on someone who
// is already there: it is not a reason to create a person.

import { DeliveryError, failed, unreachable, escapeHtml, type OutboundEvent, type OutboundProvider } from "../delivery";
import { channelLabel } from "../../channel-label";

const API = "https://api.pipedrive.com";

type Json = Record<string, unknown>;

async function call(token: string, method: "GET" | "POST", path: string, body?: Json): Promise<Json> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { "x-api-token": token, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error", signal: AbortSignal.timeout(10_000),
  }).catch(err => unreachable("Pipedrive", err));
  if (res.status === 401) throw new DeliveryError("Pipedrive rejected the API token. Copy it again from Personal preferences → API.");
  if (!res.ok) failed("Pipedrive", res.status, await res.text().catch(() => ""));
  return ((await res.json().catch(() => ({}))) ?? {}) as Json;
}

const last10 = (s: string) => s.replace(/\D/g, "").slice(-10);

/** The person with this phone, or null. Searches the last ten digits, so "+91 98765 00001" and "919876500001" both match. */
export async function findPerson(token: string, phone: string): Promise<number | null> {
  const d = await call(token, "GET", `/api/v2/persons/search?term=${encodeURIComponent(last10(phone))}&fields=phone&limit=10`);
  const items = ((d.data as Json | undefined)?.items ?? []) as Json[];
  for (const it of items) {
    const item = ((it.item as Json | undefined) ?? it) as Json;
    const phones = ((item.phones as unknown[]) ?? []).map(p => (typeof p === "string" ? p : String((p as Json)?.value ?? "")));
    // The search matched on phone; confirm it is THIS number rather than one
    // that merely contains the same digits.
    if (!phones.length || phones.some(p => last10(p) === last10(phone))) {
      const id = Number(item.id);
      if (id) return id;
    }
  }
  return null;
}

/** The body of a new person. */
export function personBody(e: OutboundEvent): Json {
  return {
    name: e.name.trim() || `+${e.phone}`,
    phones: [{ value: `+${e.phone}`, primary: true, label: "mobile" }],
    ...(e.email ? { emails: [{ value: e.email, primary: true, label: "work" }] } : {}),
  };
}

async function createPerson(token: string, e: OutboundEvent): Promise<number> {
  const d = await call(token, "POST", "/api/v2/persons", personBody(e));
  const id = Number((d.data as Json | undefined)?.id);
  if (!id) throw new DeliveryError("Pipedrive accepted the person but did not say which id it got.");
  return id;
}

const where = (e: OutboundEvent) => (e.leadForm ? "a Facebook / Instagram lead form" : channelLabel(e.platform));

/** The note for a hand-off or an opt-out, as HTML. */
export function noteHtml(e: OutboundEvent): string {
  const said = e.text?.trim() ? `<br>Their last message: “${escapeHtml(e.text.trim().slice(0, 500))}”` : "";
  return e.key === "contact.opted_out"
    ? `<b>Opted out</b> of messages on ${escapeHtml(where(e))}${e.reason ? ` (${escapeHtml(e.reason)})` : ""}. Mindbird leaves them out of broadcasts.`
    : `<b>Needs a person</b>: the Mindbird assistant handed this chat on ${escapeHtml(where(e))} to your team.${said}`;
}

export const pipedriveProvider: OutboundProvider = {
  async connect({ secrets }) {
    const token = (secrets.apiToken ?? "").trim();
    if (!token) return { ok: false, detail: "Paste your Pipedrive API token." };
    try {
      const me = (await call(token, "GET", "/api/v1/users/me")).data as Json | undefined;
      const who = [me?.name, me?.company_name ? `(${me.company_name})` : ""].filter(Boolean).join(" ");
      return { ok: true, detail: `Connected${who ? ` as ${who}` : ""}. New leads will appear as persons in Pipedrive.` };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  },

  async send({ event, secrets }) {
    const token = (secrets.apiToken ?? "").trim();
    if (!token) throw new DeliveryError("No Pipedrive API token is saved. Paste it again in the settings.");
    if (!event.phone) return { sent: false, detail: "No phone number yet, so nothing went to Pipedrive: it finds people by phone." };

    const found = await findPerson(token, event.phone);
    if (event.key === "lead.created") {
      if (found) return { sent: true, detail: `Already in Pipedrive (person ${found}), left as it is.` };
      return { sent: true, detail: `Added to Pipedrive as person ${await createPerson(token, event)}.` };
    }
    if (event.key === "contact.opted_out" && !found) {
      return { sent: false, detail: "Not in Pipedrive, so there was no person to note the opt-out on." };
    }
    const personId = found ?? (await createPerson(token, event));
    await call(token, "POST", "/api/v1/notes", { content: noteHtml(event), person_id: personId });
    return { sent: true, detail: `Note added to person ${personId}${found ? "" : " (added to Pipedrive first)"}.` };
  },
};
