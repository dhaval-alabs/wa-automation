// The two tools that prepare rather than do.
//
// Everything else an agent can reach is either reversible or touches one
// person. These two reach thousands and cannot be undone, so they stop at a
// proposal — see ../proposals.ts for why that line and not read-vs-write.
//
// The invariant worth stating, because a future refactor is exactly how it
// would be lost: NOTHING IN THIS FILE SENDS. It must never import
// sendTemplateSingle or enroll. mcp-proposals.test.ts asserts the senders
// are never called, which is the only form of that promise a test can hold.
import type { McpTool, ToolContext } from "../registry";
import { propose } from "../proposals";
import { fetchTemplates } from "../../whatsapp";
import { resolveToolChannel } from "../channel";
import { listSequences } from "../../sequences";
import { listContacts, recipientsForAudience } from "../../store";

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Who proposed it. The key prefix — a uuid is unmappable for whoever reviews. */
const proposerOf = (ctx?: ToolContext): string => ctx?.keyPrefix || "an API key";

export const GATED_TOOLS: McpTool[] = [
  {
    name: "broadcasts_create",
    scope: "broadcast",
    description:
      "PREPARE a template broadcast. This does NOT send: it checks the template and works out how many " +
      "contacts match, then returns a link for a person to review and send. Nobody is messaged by this call.",
    inputSchema: {
      type: "object",
      properties: {
        template: { type: "string", description: "An approved template name" },
        channel_id: { type: "string", description: "Which WhatsApp number to send from" },
        tag: { type: "string", description: "Only contacts with this tag" },
        idempotency_key: { type: "string", description: "Pass the same value to retry safely; one proposal is created, not two." },
      },
      required: ["template"],
    },
    async run(args, ctx) {
      const template = str(args.template);
      if (!template) throw new Error("template is required");

      // Validate before asking a human. A confirmation screen for a send
      // that cannot work wastes their attention and teaches them to click
      // through the next one without reading it.
      // Resolved the same way the DISPATCH resolves it.
      //
      // credsFor(null) gave undefined here, which the senders read as the
      // environment's WABA — while runBroadcast falls back to the tenant's
      // own default channel. Templates are WABA-scoped, so the proposal
      // validated one number and the send used another: a template approved
      // on the tenant's default was reported "not found", and one that
      // happened to exist on the platform's WABA passed validation and then
      // died at send time, after the proposal was already marked dispatched.
      const ch = await resolveToolChannel(str(args.channel_id));
      if (ch.error) return { sent: false, error: ch.error };
      const channelId = str(args.channel_id);
      const live = await fetchTemplates(ch.creds).catch(() => []);
      const found = live.find(t => t.name === template);
      if (!found) {
        return { sent: false, error: `No template called "${template}" on ${ch.name}. Templates are approved per WhatsApp business account.` };
      }
      if (found.status !== "APPROVED") {
        return { sent: false, error: `"${template}" is ${found.status} on ${ch.name}, not APPROVED, so it cannot be sent.` };
      }

      // No `source` filter here, deliberately: runBroadcast's audience has
      // no source mode, so offering one meant previewing a number the
      // sender could never honour.
      const tag = str(args.tag);
      // Counted the way the DISPATCH counts.
      //
      // listContacts applies no status filter; recipientsForAudience — what
      // runBroadcast actually uses — filters status = "active". So opted-out
      // and blocked contacts were included in the number a human approved
      // and dropped at send time. The gate's contract is that what is
      // confirmed is what runs, so the preview has to ask the same question.
      const recipients = await recipientsForAudience(tag ? { mode: "tag", tag } : { mode: "all" });
      const total = recipients.length;
      if (!total) return { sent: false, error: "No contacts match that audience, so there is nothing to send." };

      // NORMALISED args are stored, not the raw ones. The preview counted
      // with str() applied; storing the raw value meant "  hot  " previewed
      // as 12 people and dispatched as a tag that matches nothing.
      return propose("broadcasts_create", { template, channel_id: channelId, ...(tag ? { tag } : {}) }, {
        template, audience: total,
        channel: ch.name,
        ...(tag ? { tag } : {}),
      }, proposerOf(ctx));
    },
  },
  {
    name: "sequences_enroll_segment",
    scope: "sequences",
    description:
      "PREPARE enrolling a group of contacts into a drip journey. This does NOT enrol anyone: it returns a " +
      "link for a person to review and confirm. Use sequences_enroll_one for a single lead, which is direct.",
    inputSchema: {
      type: "object",
      properties: {
        sequence_id: { type: "string" },
        tag: { type: "string", description: "Only contacts with this tag" },
        source: { type: "string", description: "Only contacts from this lead source" },
        idempotency_key: { type: "string", description: "Pass the same value to retry safely; one proposal is created, not two." },
      },
      required: ["sequence_id"],
    },
    async run(args, ctx) {
      const sequenceId = str(args.sequence_id);
      if (!sequenceId) throw new Error("sequence_id is required");

      const seq = (await listSequences()).find(s => s.id === sequenceId);
      if (!seq) return { sent: false, error: "No such journey." };
      if (!seq.active) return { sent: false, error: `"${seq.name}" is inactive — enrolled leads would never be sent anything.` };

      const tag = str(args.tag);
      const source = str(args.source);
      const { total } = await listContacts({ tag, source, limit: 1 });
      if (!total) return { sent: false, error: "No contacts match that audience, so there is nobody to enrol." };

      return propose("sequences_enroll_segment", {
        sequence_id: sequenceId, ...(tag ? { tag } : {}), ...(source ? { source } : {}),
      }, {
        sequence: seq.name, audience: total,
        ...(tag ? { tag } : {}), ...(source ? { source } : {}),
      }, proposerOf(ctx));
    },
  },
];
