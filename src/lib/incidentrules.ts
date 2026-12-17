// Pure rules for security incidents (deadlines, which duties apply, the notice
// text), with no imports, so the owner screen can use them in the browser.
// Storage lives in incidents.ts.

const HOUR = 3_600_000;

export type Region = "india" | "saudi" | "uae" | "oman" | "bahrain" | "qatar";
export type DutyState = "pending" | "reported" | "not_needed";

export interface DutyDef { key: string; who: string; hours: number | null; when: string; personalOnly: boolean; region: Region | null }

export const DUTIES: readonly DutyDef[] = [
  { key: "certin", who: "CERT-In (India)", hours: 6, when: "within 6 hours", personalOnly: false, region: null },
  { key: "businesses", who: "The businesses affected", hours: 24, when: "as soon as possible (aim: 24 hours)", personalOnly: true, region: null },
  { key: "dpb", who: "Data Protection Board of India", hours: 72, when: "within 72 hours", personalOnly: true, region: "india" },
  { key: "sdaia", who: "Saudi Arabia: SDAIA", hours: 72, when: "within 72 hours", personalOnly: true, region: "saudi" },
  // The UAE's regulations are still not issued (Dec 2026); the Data Office's
  // interim guidance treats 72 hours as the standard, so the clock uses it.
  { key: "uae", who: "UAE Data Office", hours: 72, when: "within 72 hours (Data Office guidance; regulations not yet issued)", personalOnly: true, region: "uae" },
  { key: "oman", who: "Oman: Ministry of Transport, Communications and IT", hours: 72, when: "within 72 hours", personalOnly: true, region: "oman" },
  { key: "bahrain", who: "Bahrain: Personal Data Protection Authority", hours: 72, when: "within 72 hours", personalOnly: true, region: "bahrain" },
  { key: "qatar", who: "Qatar: National Cyber Governance and Assurance Affairs", hours: 72, when: "within 72 hours", personalOnly: true, region: "qatar" },
];

export interface Duty { key: string; state: DutyState; at: string | null }
export interface Incident {
  id: string;
  title: string;
  what: string;
  noticedAt: string;
  personalData: boolean;
  regions: Region[];
  businesses: string;
  duties: Duty[];
  log: { at: string; by: string; text: string }[];
  closedAt: string | null;
}

const REGIONS: Region[] = ["india", "saudi", "uae", "oman", "bahrain", "qatar"];
export const clip = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");

/** Which duties apply: CERT-In always; the rest only with personal data, and per region. */
export function dutiesFor(personalData: boolean, regions: Region[]): Duty[] {
  return DUTIES.filter(d => !d.personalOnly || (personalData && (!d.region || regions.includes(d.region))))
    .map(d => ({ key: d.key, state: "pending" as const, at: null }));
}

/** When a duty is due (null = no fixed time), and how it stands at `now`. */
export function dutyClock(inc: Pick<Incident, "noticedAt">, duty: Duty, now = Date.now()): { dueAt: string | null; status: "done" | "not_needed" | "overdue" | "due" | "open"; msLeft: number | null } {
  const def = DUTIES.find(d => d.key === duty.key);
  const due = def?.hours != null ? Date.parse(inc.noticedAt) + def.hours * HOUR : null;
  if (duty.state === "reported") return { dueAt: due ? new Date(due).toISOString() : null, status: "done", msLeft: null };
  if (duty.state === "not_needed") return { dueAt: due ? new Date(due).toISOString() : null, status: "not_needed", msLeft: null };
  if (due === null || Number.isNaN(due)) return { dueAt: null, status: "open", msLeft: null };
  return { dueAt: new Date(due).toISOString(), status: now > due ? "overdue" : "due", msLeft: due - now };
}

/** A new incident from what the owner typed, or a plain error. */
export function newIncident(raw: Record<string, unknown>, by: string, now = new Date()): { ok: true; value: Incident } | { ok: false; error: string } {
  const title = clip(raw.title, 120);
  if (!title) return { ok: false, error: "Give the incident a short title." };
  const noticed = typeof raw.noticedAt === "string" && !Number.isNaN(Date.parse(raw.noticedAt)) ? new Date(raw.noticedAt) : now;
  if (noticed.getTime() > now.getTime() + 60_000) return { ok: false, error: "When it was noticed can't be in the future." };
  const regions = Array.isArray(raw.regions) ? REGIONS.filter(r => (raw.regions as unknown[]).includes(r)) : [];
  const personalData = raw.personalData === true;
  return { ok: true, value: {
    id: `inc_${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    title, what: clip(raw.what, 2000), noticedAt: noticed.toISOString(), personalData, regions,
    businesses: clip(raw.businesses, 1000),
    duties: dutiesFor(personalData, regions),
    log: [{ at: now.toISOString(), by, text: "Incident started." }],
    closedAt: null,
  } };
}

export function parseIncidents(raw: unknown): Incident[] {
  return Array.isArray(raw) ? (raw as Incident[]).filter(i => i && typeof i.id === "string" && Array.isArray(i.duties)) : [];
}

/** A plain notice for the businesses affected, to copy into an email. */
export function businessNotice(inc: Incident): string {
  return [
    `Subject: Security incident notice: ${inc.title}`,
    "",
    `On ${new Date(inc.noticedAt).toUTCString()} we became aware of a security incident affecting Mindbird.`,
    inc.what ? `What happened: ${inc.what}` : "What happened: [describe it]",
    "What data may be involved: [describe it]",
    "What we have done: [describe it]",
    "What you may need to do: as the business in charge of this data, you may need to tell the Data Protection Board of India and the people affected. We will help with whatever you need from us.",
    "Contact: [name, email, phone]",
  ].join("\n");
}
