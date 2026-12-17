// Security incidents: who must be told, by when — the platform owner's tool.
//
// The breach response plan (drafted for the lawyer, Dec 2026) only works if
// somebody can see the clocks. Each law starts its own when the incident is
// noticed, and the shortest is six hours:
//   · CERT-In (India)                    6 hours, any cyber incident
//   · the businesses affected            as soon as possible (we are their processor)
//   · Data Protection Board of India     72 hours, personal data (DPDP Rule 7)
//   · Saudi Arabia (SDAIA)               72 hours, Saudi residents' data
//   · Oman, Bahrain, Qatar regulators    72 hours, their residents' data
//   · UAE Data Office                    no fixed hours yet (regulations not issued): "promptly"
// The hours come from the 17 Dec 2026 compliance report; the lawyer is to
// confirm them. Each line can be marked reported (with the time) or not
// needed (e.g. no Saudi data involved), and the incident keeps a dated log.
//
// Stored as a platform setting (not per business), capped, never deleted:
// an incident record is evidence.

import { getPlatformSetting, setPlatformSetting } from "./platformsettings";
import { DUTIES, clip, parseIncidents, type DutyState, type Incident } from "./incidentrules";

export * from "./incidentrules";

export const INCIDENTS_SETTING = "security_incidents";
const MAX_INCIDENTS = 100;

export async function listIncidents(): Promise<Incident[]> {
  return parseIncidents(await getPlatformSetting<unknown>(INCIDENTS_SETTING, []));
}

/** Apply one change to one incident and save. Returns the list, or a plain error. */
export async function changeIncident(id: string, by: string, change:
  | { kind: "duty"; key: string; state: DutyState }
  | { kind: "note"; text: string }
  | { kind: "close" }): Promise<Incident[] | string> {
  const list = await listIncidents();
  const inc = list.find(i => i.id === id);
  if (!inc) return "That incident doesn't exist.";
  const at = new Date().toISOString();
  if (change.kind === "duty") {
    const d = inc.duties.find(x => x.key === change.key);
    if (!d) return "That step isn't part of this incident.";
    d.state = change.state; d.at = change.state === "pending" ? null : at;
    const who = DUTIES.find(x => x.key === change.key)?.who ?? change.key;
    inc.log.push({ at, by, text: change.state === "reported" ? `${who}: reported.` : change.state === "not_needed" ? `${who}: marked not needed.` : `${who}: back to pending.` });
  } else if (change.kind === "note") {
    const text = clip(change.text, 1000);
    if (!text) return "Write the note first.";
    inc.log.push({ at, by, text });
  } else {
    inc.closedAt = at;
    inc.log.push({ at, by, text: "Incident closed." });
  }
  await setPlatformSetting(INCIDENTS_SETTING, list);
  return list;
}

export async function startIncident(inc: Incident): Promise<Incident[]> {
  const list = [inc, ...(await listIncidents())].slice(0, MAX_INCIDENTS);
  await setPlatformSetting(INCIDENTS_SETTING, list);
  return list;
}

