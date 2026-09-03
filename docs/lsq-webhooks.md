# LeadSquared → Portal Webhooks (inbound)

The portal already pushes every WhatsApp message **to** LeadSquared. This is the
other direction: LeadSquared tells the portal when something happens to a lead —
a new lead arrives, a counselor (owner) is assigned, or the stage changes — so
the portal can keep the contact in sync and **hand the lead's WhatsApp
conversation to the right counselor** in Live Chat.

- Endpoint: `POST https://waba.analytixlabs.co.in/api/webhooks/leadsquared`
- Auth: shared secret in the `x-lsq-secret` header, or `?secret=<value>` in the
  URL if the LSQ webhook screen can't add headers.
- Portal env: set `LSQ_WEBHOOK_SECRET` (generate one: `openssl rand -hex 24`).
  The endpoint answers 503 until it's set, 401 on a wrong secret.

## What one webhook call does

Driven by whichever fields are present in the payload (all optional except a
phone):

1. **Contact upsert** — the lead exists in the portal before their first
   message (name/email filled if provided; source `leadsquared`).
2. **Attributes stamped** on the contact: `lsq_lead_id`, `lsq_stage`,
   `lsq_owner`, `lsq_owner_email`, `lsq_source` (later values overwrite earlier
   ones).
3. **Counselor auto-assignment, and the hand-over that goes with it** — if the
   payload's owner email matches a portal team member (Settings → Team, matched
   by email, active only), the lead's WhatsApp conversation is labelled with
   their name (`@Name` in Live Chat and the "assigned" filter) **and moved onto
   their number**, which is what puts the chat inside their team's inbox. The
   number comes from the member's own line (Settings → Team → the number set
   against them); failing that, from their team, but only when that team works
   exactly one number. Ambiguous cases label the chat and leave it where it is —
   the response says which, and why.

   If the lead hasn't messaged yet there is no conversation — the owner is
   stored as an attribute and the response says so.

   The same rules run without this webhook: **Settings → Follow LeadSquared
   ownership** turns on a sweep that re-checks recently active chats every 10
   minutes, and **Sync owner from LeadSquared** in Live Chat does one on demand.

No message is ever sent to the lead from this endpoint.

## Configure in LeadSquared (per event)

Create three Automations (Automation → Create): trigger + a **Webhook** action.

| Automation trigger | `event` value to send |
|---|---|
| Lead Created | `lead_created` |
| Lead Owner Changed | `owner_changed` |
| Lead Stage Changed (Prospect Stage update) | `stage_changed` |

Webhook action settings:
- **URL**: `https://waba.analytixlabs.co.in/api/webhooks/leadsquared`
  (add `?secret=<LSQ_WEBHOOK_SECRET>` if the header field below isn't available)
- **Method**: POST · **Content-Type**: application/json
- **Custom header** (if supported): `x-lsq-secret: <LSQ_WEBHOOK_SECRET>`
- **Body** — paste this mail-merge JSON (change only the `event` line per
  automation):

```json
{
  "event": "owner_changed",
  "Phone": "@{Lead:Phone,}",
  "Mobile": "@{Lead:Mobile,}",
  "FirstName": "@{Lead:FirstName,}",
  "LastName": "@{Lead:LastName,}",
  "EmailAddress": "@{Lead:EmailAddress,}",
  "OwnerEmail": "@{Lead:OwnerIdEmailAddress,}",
  "OwnerName": "@{Lead:OwnerIdName,}",
  "ProspectStage": "@{Lead:ProspectStage,}",
  "ProspectID": "@{Lead:ProspectID,}",
  "Source": "@{Lead:Source,}"
}
```

> The exact mail-merge syntax (`@{Lead:FieldSchemaName,}`) can differ by LSQ
> version — use the field picker in the webhook body editor if one is offered.
> The parser is tolerant: it also understands LSQ's standard flat lead JSON
> (`OwnerIdEmailAddress`, `Mobile`, …) and Before/After update shapes, and it
> ignores unresolved merge tokens and `"null"` strings. The explicit body above
> is just the most deterministic.

## Field rules (what the parser accepts)

- **Phone** (required to act): first field named like phone/mobile/whatsapp
  (owner fields excluded) that yields 10–15 digits after stripping symbols.
  Send it with the country code (`919…`).
- **Owner**: `OwnerEmail` / `OwnerIdEmailAddress` / `Owner` — an email-shaped
  value drives assignment; a bare name is stored as `lsq_owner` only.
- **Counselor matching**: the owner email must equal a portal team member's
  login email. Keep LSQ owner emails and portal team emails identical.

## Responses

| Status | Meaning |
|---|---|
| `200 {handled:true, …}` | Acted — body lists stamped attributes + assignment result |
| `200 {handled:false, reason:"no usable phone…"}` | Ignored (e.g. a lead with no phone) — 200 so LSQ doesn't retry-spam |
| `401` | Wrong/missing secret |
| `503` | `LSQ_WEBHOOK_SECRET` not set on the portal |

## Test it

```bash
curl -sS -X POST "https://waba.analytixlabs.co.in/api/webhooks/leadsquared" \
  -H "Content-Type: application/json" -H "x-lsq-secret: $LSQ_WEBHOOK_SECRET" \
  -d '{"event":"owner_changed","Phone":"91XXXXXXXXXX","OwnerEmail":"counselor@analytixlabs.co.in","ProspectStage":"Future Interest"}'
```

Then check the contact's attributes in the portal and the conversation's
assignee in Live Chat.

## Landing-page form → WhatsApp flow (auto-welcome)

Turn a landing-page signup into a WhatsApp Q&A automatically. **The rule:** a
lead who filled a web form (never messaged us) can't be sent free-form messages
— Meta only allows a business-initiated **template**. So on the LSQ event we send
an approved template *and arm your question flow*; the lead's first reply opens
the 24h window and the flow runs the questions.

**Set up (Sequences tab → "Landing-page form → WhatsApp flow"):**

1. **Build the flow** in Chatbot Flows (welcome Message → Buttons for each
   question → a Handoff node on the "WhatsApp" answer → closing Message → End).
2. **Approve a template** in Templates — a short opener with a "Get Started"
   quick-reply button. If it uses `{{1}}` for the first name, tick *"template uses
   {{1}} = lead's first name"*.
3. In the panel: turn it **On**, enter the template name + language, pick the
   flow, choose the trigger (**new lead created** or **enters a stage**), and
   optionally scope it to leads whose **Source contains** a value.
4. Point your signup form's **LeadSquared automation** at this webhook (same
   payload as above; include `"event":"lead_created"` or the stage). Scope the
   LSQ automation to the signup form so only those leads are welcomed.

Guards: each lead is welcomed at most once per 30 days (a `wa_welcome_at` stamp),
opted-out numbers are skipped, and the whole thing is dormant until you turn it
on with a template + flow chosen.
