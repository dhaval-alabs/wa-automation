// Templates, journeys, flows, analytics and settings.
//
// The split is the same one the whole design turns on: reversible or
// single-person actions are direct, and anything that reaches a crowd goes
// through a proposal. So deleting a template is direct — it can be
// resubmitted — and enrolling ONE lead is direct, while enrolling a segment
// is not and lives in gated.ts.
//
// Settings are readable but not writable here, and credentials are not even
// readable. See SETTINGS_TOOLS below for why.
import type { McpTool, ToolContext } from "../registry";
import { fetchTemplates, createTemplate, deleteTemplate } from "../../whatsapp";
import { listChannels } from "../../channels";
import { resolveToolChannel } from "../channel";
import { listSequences, getSequenceSteps, enroll, stopEnrollment, updateSequence } from "../../sequences";
import { listFlows } from "../../flowengine";
import { getLeadSources } from "../../leadsources";
import { runHealthChecks } from "../../health";
import type { RangeKey } from "../../analytics-range";

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * A phone, checked before it is written anywhere.
 *
 * The journey tools took whatever string arrived: "not-a-phone; DROP" was
 * enrolled verbatim, and so was a 100,000-character one. Everything else
 * that takes a phone at least looks the contact up first.
 */
function phoneArg(v: unknown): string {
  if (typeof v !== "string") {
    if (v === undefined || v === null || v === "") throw new Error("phone is required");
    throw new Error(`phone must be a string, not ${Array.isArray(v) ? "an array" : typeof v}`);
  }
  const digits = v.replace(/\D/g, "");
  if (!digits) throw new Error("phone is required");
  if (digits.length < 8 || digits.length > 15) {
    throw new Error("phone must be 8–15 digits including the country code, e.g. 919876543210");
  }
  return digits;
}
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);

const RANGES: RangeKey[] = ["7d", "14d", "30d", "90d", "all"];

/** Meta accepts exactly these. The schema's enum is advisory — this is not. */
const CATEGORIES = ["MARKETING", "UTILITY", "AUTHENTICATION"] as const;
type Category = (typeof CATEGORIES)[number];

/**
 * One sample per variable, as text.
 *
 * `.map(String)` turned `[{a:1}, null, [1,2]]` into
 * `["[object Object]","null","1,2"]` and reported the template as created —
 * the same mangling contactwrites.ts already refuses for attributes.
 */
function exampleValuesOf(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new Error("example_values must be an array of strings");
  return v.map((x, i) => {
    if (x === null || x === undefined || typeof x === "object") {
      throw new Error(`example_values[${i}] must be text, not ${Array.isArray(x) ? "an array" : x === null ? "null" : typeof x}`);
    }
    return String(x);
  });
}

export const TEMPLATE_TOOLS: McpTool[] = [
  {
    name: "templates_list",
    scope: "templates",
    description: "List WhatsApp message templates on a number, with their approval status. Templates are approved per WhatsApp business account, so the same name can be APPROVED on one number and absent on another.",
    inputSchema: {
      type: "object",
      properties: { channel_id: { type: "string", description: "Which number. Omitted means the default." } },
    },
    async run(args) {
      const ch = await resolveToolChannel(str(args.channel_id));
      if (ch.error) return { error: ch.error };
      const live = await fetchTemplates(ch.creds);
      return {
        number: ch.name,
        templates: live.map(t => ({ name: t.name, status: t.status, language: t.language, category: t.category })),
      };
    },
  },
  {
    name: "templates_create",
    scope: "templates",
    description: "Submit a new template to Meta for approval. It cannot be used until Meta approves it, which usually takes minutes to hours.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Lowercase, underscores only" },
        body: { type: "string", description: "The message. Use {{1}}, {{2}} for variables." },
        category: { type: "string", enum: ["MARKETING", "UTILITY", "AUTHENTICATION"] },
        language: { type: "string", description: "Default en_US" },
        example_values: { type: "array", items: { type: "string" }, description: "One sample per variable. Meta rejects a template whose variables have no examples." },
        channel_id: { type: "string" },
        idempotency_key: { type: "string", description: "Pass the same value to retry safely; one template is submitted, not two." },
      },
      required: ["name", "body", "category"],
    },
    async run(args) {
      const name = str(args.name);
      const body = str(args.body);
      const category = str(args.category);
      if (!name) throw new Error("name is required");
      if (!body) throw new Error("body is required");
      if (!category) throw new Error("category is required");
      if (!(CATEGORIES as readonly string[]).includes(category)) {
        throw new Error(`category must be one of ${CATEGORIES.join(", ")} — "${category}" is not a category Meta accepts`);
      }
      const ch = await resolveToolChannel(str(args.channel_id));
      if (ch.error) return { created: false, error: ch.error };
      const res = await createTemplate({
        name, bodyText: body,
        category: category as Category,
        language: str(args.language) ?? "en_US",
        exampleValues: exampleValuesOf(args.example_values),
      }, ch.creds);
      if (res.error) return { created: false, error: res.error };
      return { created: true, name, status: res.status ?? "PENDING", detail: "Submitted. It cannot be sent until Meta approves it." };
    },
  },
  {
    name: "templates_delete",
    scope: "templates",
    description: "Remove a template from a number. Reversible in the sense that it can be submitted again, but any journey step using it will start failing immediately.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, channel_id: { type: "string" }, idempotency_key: { type: "string" } },
      required: ["name"],
    },
    async run(args) {
      const name = str(args.name);
      if (!name) throw new Error("name is required");
      const ch = await resolveToolChannel(str(args.channel_id));
      if (ch.error) return { deleted: false, error: ch.error };
      const res = await deleteTemplate(name, ch.creds);
      return res.success
        ? { deleted: true, name, detail: "Removed. Any journey step using it will now be skipped." }
        : { deleted: false, error: res.error ?? "Meta refused the deletion." };
    },
  },
];

export const SEQUENCE_TOOLS: McpTool[] = [
  {
    name: "sequences_list",
    scope: "sequences",
    description: "List drip journeys in this account, with whether each is active.",
    inputSchema: { type: "object", properties: {} },
    async run() {
      const seqs = await listSequences();
      return {
        sequences: seqs.map(s => ({
          id: s.id, name: s.name, active: s.active, platform: s.platform,
          team: s.team, stage: s.aidaStage, channel_id: s.channelId,
        })),
      };
    },
  },
  {
    name: "sequences_get",
    scope: "sequences",
    description: "One journey's steps: what is sent, how long after enrolling, and which leads each step is restricted to.",
    inputSchema: {
      type: "object",
      properties: { sequence_id: { type: "string" } },
      required: ["sequence_id"],
    },
    async run(args) {
      const id = str(args.sequence_id);
      if (!id) throw new Error("sequence_id is required");
      const seq = (await listSequences()).find(s => s.id === id);
      if (!seq) return { found: false };
      const steps = await getSequenceSteps(id);
      let day = 0;
      return {
        found: true,
        sequence: { id: seq.id, name: seq.name, active: seq.active },
        steps: steps.map(s => {
          day += (s.delayMinutes ?? 0) / 1440;
          return {
            day: Math.round(day * 10) / 10,
            action: s.action,
            // Stated rather than omitted: a step with an audience reaches
            // fewer people than the enrolment count, and somebody comparing
            // the two needs to know why.
            restricted_to: s.audience ?? null,
          };
        }),
      };
    },
  },
  {
    name: "sequences_enroll_one",
    scope: "sequences",
    description: "Put ONE lead into a journey. For a group, use sequences_enroll_segment, which prepares a proposal for a person to confirm.",
    inputSchema: {
      type: "object",
      properties: { sequence_id: { type: "string" }, phone: { type: "string" }, idempotency_key: { type: "string" } },
      required: ["sequence_id", "phone"],
    },
    async run(args) {
      const id = str(args.sequence_id);
      const phone = phoneArg(args.phone);
      if (!id) throw new Error("sequence_id is required");
      const seq = (await listSequences()).find(s => s.id === id);
      if (!seq) return { enrolled: false, error: "No such journey." };
      if (!seq.active) return { enrolled: false, error: `"${seq.name}" is inactive — an enrolled lead would never be sent anything.` };
      await enroll(id, { phone });
      return { enrolled: true, sequence: seq.name, phone };
    },
  },
  {
    name: "sequences_stop_one",
    scope: "sequences",
    description: "Take ONE lead out of a journey. They stop receiving its messages immediately.",
    inputSchema: {
      type: "object",
      properties: { sequence_id: { type: "string" }, phone: { type: "string" }, idempotency_key: { type: "string" } },
      required: ["sequence_id", "phone"],
    },
    async run(args) {
      const id = str(args.sequence_id);
      const phone = phoneArg(args.phone);
      if (!id) throw new Error("sequence_id is required");
      // Looked up, like enroll_one and set_active. Without this a typo'd or
      // cross-tenant id returned {stopped: true} and the agent believed it.
      const seq = (await listSequences()).find(s => s.id === id);
      if (!seq) return { stopped: false, error: "No such journey." };
      await stopEnrollment(id, phone);
      return { stopped: true, sequence: seq.name, phone };
    },
  },
  {
    name: "sequences_set_active",
    scope: "sequences",
    description:
      "Turn a journey on or off. Switching it OFF is not a pause and cannot be undone: every lead " +
      "part-way through is marked stopped as their next step comes due, and switching the journey " +
      "back on does not resume them — they would have to be re-enrolled, which restarts them at step 1 " +
      "and re-sends what they already received.",
    inputSchema: {
      type: "object",
      properties: { sequence_id: { type: "string" }, active: { type: "boolean" }, idempotency_key: { type: "string" } },
      required: ["sequence_id", "active"],
    },
    async run(args) {
      const id = str(args.sequence_id);
      const active = bool(args.active);
      if (!id) throw new Error("sequence_id is required");
      if (active === null) throw new Error("active must be true or false");
      const seq = (await listSequences()).find(s => s.id === id);
      if (!seq) return { changed: false, error: "No such journey." };
      const before = seq.active;
      await updateSequence(id, { active });
      return {
        changed: true, sequence: seq.name, active,
        // Said in the RESULT as well as the description, because an agent
        // reads what comes back more reliably than what it was offered.
        ...(before && !active
          ? { warning: "Leads part-way through this journey will be stopped permanently as their next step comes due. Turning it back on does not resume them." }
          : {}),
      };
    },
  },
];

export const FLOW_TOOLS: McpTool[] = [
  {
    name: "flows_list",
    scope: "flows",
    description: "List chatbot flows, with the keywords that start each one.",
    inputSchema: { type: "object", properties: {} },
    async run() {
      const flows = await listFlows();
      return {
        flows: flows.map(f => ({
          id: f.id, name: f.name, active: f.active,
          keywords: f.triggerKeywords, platform: f.platform,
          steps: Object.keys(f.graph?.nodes ?? {}).length,
        })),
      };
    },
  },
];

export const ANALYTICS_TOOLS: McpTool[] = [
  {
    name: "analytics_lead_sources",
    scope: "analytics",
    description: "Where leads came from — channel, UTM source and medium, campaign — and how many of them went on to a WhatsApp conversation.",
    inputSchema: {
      type: "object",
      properties: { range: { type: "string", enum: ["7d", "14d", "30d", "90d", "all"], description: "Default 30d" } },
    },
    async run(args) {
      const asked = str(args.range) as RangeKey | null;
      const range: RangeKey = asked && RANGES.includes(asked) ? asked : "30d";
      const data = await getLeadSources(range);
      return { ...data, range };
    },
  },
];

// Settings are READABLE and not writable from here, and credentials are not
// even readable.
//
// A token in an agent's context is a burnt token: contexts get logged,
// pasted into issues and shared in screenshots. So there is no tool that
// returns one, and health_check reports whether a thing WORKS rather than
// what it is set to — which is the question anybody actually has.
//
// Writing settings is deliberately absent rather than forgotten. The keys
// that matter are credential-adjacent (tokens, webhook secrets, the LSQ
// keys), and a tool that can set them is a tool that can point this account
// at somebody else's CRM. That needs its own design, not an afternoon.
export const SETTINGS_TOOLS: McpTool[] = [
  {
    name: "settings_health",
    scope: "settings",
    description: "Run the platform's own health checks for this account: numbers, webhooks, cron, CRM sync, drip journeys. Reports what works, never what a credential is set to.",
    inputSchema: { type: "object", properties: {} },
    async run(_args, ctx?: ToolContext) {
      // Scoped, and refusing if it cannot be.
      //
      // runHealthChecks reads an ABSENT tenant as "the platform operator is
      // asking" and adds every platform-level check — the legal pages, the
      // LeadSquared queue, the RLS posture, and "Row ownership", which in
      // production reads "…and 2 businesses are live". That is a count of
      // the other customers, which the design forbids by name. Database
      // confinement does not cover it: the channel list is confined, the
      // platform checks are not.
      const tenantId = ctx?.tenantId;
      if (!tenantId) {
        return { error: "Could not tell which account is asking, so no checks were run." };
      }
      const checks = await runHealthChecks(tenantId);
      return {
        checks: checks.map(c => ({ area: c.label, ok: c.ok, warning: c.warn ?? false, detail: c.detail })),
        failing: checks.filter(c => !c.ok).length,
      };
    },
  },
  {
    name: "channels_list",
    scope: "settings",
    description: "The WhatsApp numbers connected to this account. Tokens are never returned.",
    inputSchema: { type: "object", properties: {} },
    async run() {
      const channels = await listChannels();
      return {
        channels: channels.map(c => ({
          id: c.id, name: c.name, active: c.active, is_default: c.isDefault,
          mode: c.mode ?? "full",
          // Deliberately not c.token. An agent's context is not a vault.
          token: c.token ? "(set)" : null,
        })),
      };
    },
  },
];
