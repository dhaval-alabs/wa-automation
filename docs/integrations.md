# Integrations — business audit, research and build status

_Last updated 29 Oct 2026._

## Who connects what, and why

Mindbird's businesses are Indian SMBs that sell, book or enrol over WhatsApp: D2C stores, coaching and edtech, clinics and services, B2B manufacturers. Each already runs on a few tools. Their customer events (an order, a payment, a booking, a new enquiry) happen in those tools, and the customer expects to hear about it on WhatsApp. An integration closes that gap.

Every connector follows the same shape:

1. The tool sends its event to `/api/integrations/<token>`, which is unique per business and per tool.
2. The connector checks the tool's signature and turns the event into one event shape (who, what happened, the details).
3. The person lands in Contacts, tagged, with the details as attributes.
4. The business's **messages** for that event run. Each message is an ordinary API rule: template, variables, delay, send window, frequency cap.

A connector never sends a message by itself. The business decides what an order or a payment should say.

## Priority, by value to a business and effort to connect

| Tool | Category | Value | How a business connects | Status |
|---|---|---|---|---|
| Webhooks (Zapier, Make, Pabbly, n8n, forms) | Automation | Covers the long tail of any tool | Paste our URL | **Built** |
| Shopify | Store | Order, shipping and abandoned-cart messages | Admin webhooks plus the store signing key | **Built** |
| WooCommerce | Store | Order and status messages | Admin webhooks plus a secret we generate | **Built** |
| Razorpay | Payments | Receipts, failed-payment nudges, payment links (fees) | Dashboard webhook plus a secret we generate | **Built** |
| Calendly | Booking | Confirmations and cancellations | Paste a personal access token; Mindbird creates the webhook | **Built** (paid Calendly plans only) |
| Cal.com | Booking | Confirmations and cancellations | Settings webhook plus a secret we generate | **Built** |
| IndiaMART | Leads | Instant WhatsApp reply to B2B enquiries | Lead Manager Push API → our URL | **Built** |
| Typeform | Leads | Instant follow-up to form submissions | Form webhook plus a secret we generate | **Built** |
| LeadSquared | CRM | Conversation timeline in the CRM | Per-business keys (existing) | **Built in** |
| Shiprocket | Shipping | Delivery updates across couriers | Webhook (`x-api-key`) plus an API user to look up the phone | Next |
| Cashfree | Payments | Receipts and nudges | Dashboard webhook | Next — signature format to be confirmed in sandbox |
| HubSpot | CRM | Leads and notes in HubSpot | Service Key (beta) | Next |
| Pipedrive / Freshsales | CRM | Leads and notes | Paste an API token or key | **Built** (events going out) |
| Zoho CRM | CRM | Leads and notes | Needs our registered OAuth client | Next |
| Slack | Team | New-lead, hand-off and opt-out alerts | Paste an incoming-webhook URL | **Built** (events going out) |
| Google Sheets / Calendar | Leads / booking | Rows to messages; reminders | Needs a verified Google OAuth app | Blocked on the app |
| Facebook & Instagram Lead Ads | Leads | First message to ad leads | Page grants lead access | Blocked on Meta app review |
| JustDial / TradeIndia | Leads | Enquiry replies | No public API (account manager / undocumented) | Use Webhooks meanwhile |

## Verified facts each connector relies on

All checked against official docs on 29 Oct 2026. Anything not confirmed in a primary source is marked UNVERIFIED in the connector's own header comment.

- **Shopify** — Settings → Notifications → Webhooks still works without an app ([help](https://help.shopify.com/en/manual/fulfillment/setup/notifications/webhooks)).
  - Signature: `X-Shopify-Hmac-Sha256` is the base64 HMAC-SHA256 of the raw body.
  - Delivery headers: `X-Shopify-Topic`, `X-Shopify-Webhook-Id` (used for dedupe), `X-Shopify-Shop-Domain`.
  - New custom apps can no longer be created in the admin since 1 Jan 2026 ([help](https://help.shopify.com/en/manual/apps/app-types/custom-apps)), so admin webhooks are the route.
  - Order phone numbers are often only on the billing or shipping address.
- **WooCommerce** — `X-WC-Webhook-Signature` is the base64 HMAC-SHA256 of the raw body, keyed with the webhook's secret ([docs](https://woocommerce.com/document/webhooks/)).
  - Saving a webhook sends an unsigned `webhook_id=<id>` ping that must get a 2xx.
  - `order.updated` fires on every edit, so we send one message per status.
  - The webhook is disabled after 5 failures in a row.
- **Razorpay** — `X-Razorpay-Signature` is the hex HMAC of the raw body; `x-razorpay-event-id` dedupes ([docs](https://razorpay.com/docs/webhooks/validate-test/)).
  - Must answer 2xx within 5 s, or it retries for 24 h and then disables the webhook.
  - Amounts are in paise.
- **Calendly** — webhooks only on paid plans; subscriptions are created through the API (`POST /webhook_subscriptions`) with our signing key ([docs](https://developer.calendly.com/api-docs)).
  - Signature: `Calendly-Webhook-Signature: t=…,v1=<hex HMAC of "t.body">`. We reject signatures older than 180 s.
  - A reschedule arrives as a cancel (`rescheduled: true`) followed by a create (`old_invitee`).
- **Cal.com** — `X-Cal-Signature-256` is the hex HMAC of the raw body ([docs](https://cal.com/docs/developing/guides/automation/webhooks); hex confirmed in the source).
  - The phone is in `responses.attendeePhoneNumber.value`.
- **IndiaMART** — Push API, configured in Lead Manager → Import/Export → Push API ([help](https://help.indiamart.com/knowledge-base/integration-of-indiamarts-lead-manager-crm-push-api-with-third-party-crms-real-time-push-of-leads/)).
  - No signature is documented, so the token in the URL is the credential.
  - `UNIQUE_QUERY_ID` dedupes. `SENDER_NAME` defaults to "IndiaMART Buyer".
- **Typeform** — `Typeform-Signature: sha256=<base64 HMAC>` ([docs](https://www.typeform.com/developers/webhooks/secure-your-webhooks/)).
  - A 404 or 410 reply disables the webhook immediately.

Checked on 30 Oct 2026, for the tools Mindbird sends to:

- **Slack** — Incoming Webhooks take `POST {text}` in mrkdwn; 403/404 mean the webhook is gone, 410 that the channel is archived ([docs](https://api.slack.com/messaging/webhooks)).
- **Pipedrive** — the v1 persons endpoints went out of support on 1 Aug 2026 ([changelog](https://developers.pipedrive.com/changelog/post/deprecation-of-selected-api-v1-endpoints)), so persons use API v2: `GET /api/v2/persons/search?fields=phone`, `POST /api/v2/persons` with `phones[]`.
  - Notes (`POST /api/v1/notes`) and `GET /api/v1/users/me` were not deprecated and have no v2 yet.
  - Base `https://api.pipedrive.com` with the token in the `x-api-token` header, as the official client does; never in a URL.
- **Freshsales** — `Authorization: Token token=<key>` against the bundle alias (`<x>.myfreshworks.com/crm/sales/api`, or `<x>.freshsales.io/api`) ([docs](https://developers.freshworks.com/crm/api/)).
  - There is no lookup by phone, so contacts are matched by upserting on `mobile_number`, which works only where the account has made mobile a unique field. Otherwise a new lead is created plainly, and a note is skipped with the reason shown, so a hand-off never creates a duplicate contact.

## Safety built into the framework

- **Credentials:** the tool's credentials and the connection's token are stored AES-256-GCM encrypted (`tenantsecrets.ts` key). The token is looked up by its sha256. Credentials the business typed are never sent back to a browser.
- **Duplicates:** every delivery is claimed by the tool's own id (`wa_integration_events`, unique per connection). A retry is not acted on twice. A delivery that *failed* is reclaimed atomically, so the tool's retry still works.
- **Phone-less events:** an event with no phone (a checkout before the number is typed) is logged but not claimed, so the later update that carries the phone still runs.
- **Cancellations:**
  - An order cancels the abandoned-checkout reminder still waiting for that shopper.
  - A cancelled booking cancels its pending confirmation.
- **Status codes are chosen for the sender's retry logic:**
  - A paused connection still gets a 200, so the tool doesn't disable its webhook.
  - A bad signature gets a 401 and is recorded on the connection, where the business can see it.
- **Rate limits:**
  - 300 deliveries a minute per connection, or 60 for connectors whose only credential is the URL token (webhooks, IndiaMART).
  - 600 a minute per sender IP, checked before any lookup, so guessing URLs is expensive.
  - Bodies over 1 MB are refused.
- **Business isolation:**
  - Every admin read and write is filtered by the signed-in business.
  - If platform tenant isolation is off, a customer business's events are refused (503, shown on the connection) rather than run on the unscoped database path, where they could match another business's contacts and automations.
- **De-duplication is keyed on what happened** (order, payment, booking, enquiry id), which the signature covers, not on delivery-id headers, which it doesn't. A webhook added twice still sends one message.
- **Contact attributes can't be overwritten from outside:** generic webhook fields are stored as `webhook_<field>`, so a payload can't change `lsq_lead_id`, `utm_*` or `fee_*`.
- **The reply to the sender carries counts only,** never the business's automation names.
- **Calendly token:** it is only ever sent to `https://api.calendly.com/`.

## Events going out (Slack and CRMs)

`src/lib/integrations/outbound.ts`. The same table, panel and event log as the tools that send us events, but Mindbird is the caller.

- **Events:**
  - `lead.created`: the first message from someone new on WhatsApp, Instagram, Messenger or the website chat, or a Facebook / Instagram lead form.
  - `chat.escalated`: the assistant hands a chat to the team.
  - `contact.opted_out`: someone opts out.
  - The business ticks which of these each tool receives.
- **Where they come from:**
  - Each inbound handler announces a lead only when that message created the conversation.
  - `getOrCreateConversation` marks a new conversation but never announces it, because it also runs when Mindbird writes first (a CRM send, a sequence, a nudge).
  - `escalateConversation` and `addOptout` announce on the change only, not on a repeat.
- **Whose:** the business is fixed when the event happens, from the tenant context, the signed-in caller, or the number it arrived on. A number that can't be placed tells nobody.
- **Never in the way:** delivery runs in `after()`, each connection is isolated, and nothing throws to the conversation. One retry is made after a 429, a 5xx or a dropped connection, but not after a timeout, because the first attempt may have landed.
- **Visible:** every delivery is a row in the connection's "Recently sent" list, with what the tool said.
- **Credentials:**
  - Slack accepts only `https://hooks.slack.com/services/…` and Freshsales only its own domains, because the server sends credentials to those addresses.
  - Lead text is escaped, so it can't ping `@channel` in Slack or inject HTML into a Pipedrive note.

## Google Sheets and Google Calendar

Connected by **sharing**, not by "Sign in with Google". Mindbird has one Google service account (`GOOGLE_SERVICE_ACCOUNT_JSON`). A business shares one sheet (as Editor) or one calendar ("Make changes to events") with that account's address, which the panel shows. Two reasons for this choice:
- "Sign in with Google" for these scopes needs Google to review and verify Mindbird as an OAuth app first.
- Sharing gives Mindbird exactly the one sheet or calendar, and the business can take it back from Google's own Share dialog.

Code: `src/lib/integrations/google/` (`auth.ts`, `api.ts`, `sheets.ts`, `sheetwatch.ts`, `calendar.ts`), `src/lib/booking.ts`, `src/lib/integrations/linked.ts`.

**Sheets**, both directions on one connection:
- **Out:** the ticked events (`lead.created`, `chat.escalated`, `contact.opted_out`) are appended to a tab ("Mindbird leads" unless named), created with headings if missing. Values are written `RAW`, so a lead who types `=IMPORTXML(…)` puts text in the cell, not a formula.
- **In:** the per-minute job (`drainSheetRows`, inside each business's pass) reads the tab named under "Message new rows from this tab".
  - Each row with a phone and an empty "Mindbird status" cell becomes `google_sheets.row_added` and goes through `ingest.ts` like any connected tool's event. So the business's Messages (API rules) decide what is sent, with columns as `{{payload.<column>}}` (header slugged: "Fee Amount" → `fee_amount`). Columns are also copied to the contact as `sheet_<column>` attributes.
  - The outcome is written into the row's status cell: Done / Skipped / Failed, with why.
  - **Rows already in the tab when it is first connected are marked and never messaged.** Connecting a sheet of 2,000 old leads must not message 2,000 people.
  - Clearing a Failed row's status retries it. A row that was sent is not sent twice: the event log id is the row's position plus content, and the log is unique per connection.
  - Up to 25 rows per tab per minute. One read and at most one write per tab per run.
- **Quota:** Google allows about 60 reads and 60 writes a minute per account, and every business shares Mindbird's one account. That suits tens of watched sheets, not thousands. If it becomes the limit, give large businesses their own service account or move to the Apps Script push (Webhooks integration).

**Calendar** is a "linked" tool. Mindbird uses it; there are no events either way.
- **Connect checks:** Mindbird can read the calendar; it can add to it (an event in the year 2000, with no guests, deleted at once); and it finds the next free time.
- **Settings:** appointment length, working hours, working days, minimum notice, days ahead, event title.
- **Times:** offered in `BUSINESS_TZ` (India by default) through `businessclock.ts`, so a UTC server offers the right times.
- **The flow step "Book a slot"** (Collect group):
  1. It shows free days (a list, at most ten), then that day's free times (pages of up to ten rows with "Later times" and "Another day").
  2. It books the one the customer taps, after checking the time again with free/busy, so a time taken meanwhile is re-offered and never double-booked.
  3. It saves `booking_time`, `booking_date`, `booking_start` and `booking_event_id` to the contact.
  4. It follows the `booked` path, or the `none` path when nothing is free or the calendar can't be read. With no `none` path, the chat is escalated to the team.
- **Reply matching:** a reply is matched only against the options this session was shown, held server-side. A typed time that wasn't offered books nothing.
- **The customer is not a guest on the event.** Google lets a service account add attendees only with Workspace domain-wide delegation. Their name and WhatsApp number are in the description, and in `extendedProperties.private` (`mindbird=booking`, `phone`).
- **Whose calendar:** the tenant context of the webhook or simulator (`bookingTenant()`). With isolation on and no context, nobody's.

**Setup (Mindbird, once):**
1. In Google Cloud, create a project.
2. Enable the Google Sheets API and the Google Calendar API.
3. Create a service account (no roles needed) and a JSON key.
4. Paste the key into `GOOGLE_SERVICE_ACCOUNT_JSON` (as-is or base64) and redeploy.

## Go-live

1. Apply `supabase/migrations/0115_integrations.sql`.
2. Deploy. Integrations appears under General in the portal (admins only).
3. For each connected tool, add a **Utility** template for order, payment and booking updates. Marketing templates are skipped for contacts without an opt-in on record.

## Next wave

- **More outbound:** HubSpot (once Service Keys settle) and Zoho CRM (after the OAuth app is registered).
- **Instagram, Messenger and website-chat leads in CRMs:** they sync only when the person's first message has a phone number. Announcing them again when a number is shared later would close that gap.
- **Shiprocket:** look up the buyer's phone with an API user.
- **Cashfree:** after a sandbox test of the signature format.
- **Booking reminders relative to the meeting time** ("1 hour before"): API rules currently delay from when the event arrives, so an "N before start" option is needed.
- **OAuth apps:** register Zoho, and get Meta Lead Ads access through app review. Google is connected by sharing (above); "Sign in with Google" could be added later without changing the connectors.
- **Google Calendar:** reminders before a booked time (needs the "N before start" API-rule option above), one calendar per counsellor, cancel and reschedule from the chat.
