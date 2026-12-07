// The LeadSquared "create a task" request, as LeadSquared documents it.
//
// Pure, so the shape is pinned by a test. The old request sent
// {Task:{Category, Name, StatusCode, DueDate, RelatedEntityId, Notes}}: a
// wrapper LeadSquared does not read, no TaskType, no RelatedEntity, no owner,
// and an ISO due date. No task it was asked for ever appeared (checked on the
// leads who tapped "call me" on 7 Dec 2026), and because only the HTTP status
// was read, the portal logged taskCreated:true regardless.
//
// The documented body (POST /v2/Task.svc/Create) is flat:
//   Name, Description, RelatedEntity "1" (a lead) + RelatedEntityId (its id),
//   DueDate in UTC as "YYYY-MM-DD HH:MM:SS", NotifyBy "1100" (email the owner),
//   OwnerEmailAddress (or OwnerId) — without it the task goes to the API user,
//   TaskType { Name } — a type that exists in the account ("Follow-Up" does;
//   LSQ_TASK_TYPE overrides it).
// Success is HTTP 200 with Status "Success"; LeadSquared also answers some
// failures with 200, so the Status is what decides.

/** A date as LeadSquared wants it: UTC, "YYYY-MM-DD HH:MM:SS". Null if unreadable. */
export function lsqDateTime(input: string | Date): string | null {
  if (typeof input === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(input.trim())) return input.trim();
  const d = typeof input === "string" ? new Date(input) : input;
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 19).replace("T", " ");
}

export interface TaskInput { name: string; notes?: string; dueDate?: string; ownerEmail?: string | null }

export function taskBody(leadId: string, p: TaskInput, now: Date = new Date()): Record<string, unknown> {
  // No date: tomorrow. An unreadable one: now, so it is due rather than lost.
  const due = p.dueDate
    ? lsqDateTime(p.dueDate) ?? lsqDateTime(now)!
    : lsqDateTime(new Date(now.getTime() + 24 * 3600_000))!;
  const owner = (p.ownerEmail ?? "").trim().toLowerCase();
  return {
    Name: p.name.trim(),
    Description: p.notes ?? "",
    RelatedEntity: "1",
    RelatedEntityId: leadId,
    DueDate: due,
    NotifyBy: "1100",
    TaskType: { Name: (process.env.LSQ_TASK_TYPE ?? "").trim() || "Follow-Up" },
    ...(owner ? { OwnerEmailAddress: owner } : {}),
  };
}

/** Did LeadSquared actually create it? Only a 2xx with Status "Success" says yes. */
export function taskAccepted(status: number, json: unknown): boolean {
  if (status < 200 || status >= 300) return false;
  return !!json && typeof json === "object" && (json as Record<string, unknown>).Status === "Success";
}
