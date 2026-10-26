# Fee reminders with Razorpay links and Google Sheet sync (Mindbird)

Date: 2026-10-26 · Repo: wa-broadcaster (Mindbird) · Status: approved 2026-10-26 (Priyesh: "go with your call", generic for every workspace)

## Why

AnalytixLabs has students with overdue fee installments. Today a team member
keeps a Google Sheet of defaulters ("Default Details for WA", owned by
Dinkar on the team) and chases them by hand. The goal is for Mindbird to:

1. send each defaulter a WhatsApp reminder carrying **their own** Razorpay
   payment link for **their own** installment amount;
2. know, from Razorpay itself, exactly how much each student has paid and
   what remains — including part-payments;
3. send the right follow-up automatically (partly paid → balance reminder;
   fully paid → thank-you);
4. write that status back into the same Google Sheet, so the team works from
   one place.

It is built for any Mindbird workspace, not only AnalytixLabs: each tenant
connects its own Razorpay account and its own sheet.

## What the data is (read 2026-10-26, not assumed)

One tab, 26 rows, columns exactly:

| Column | Example | Notes |
|---|---|---|
| Student Name | `Asha Verma` | some have stray spaces (` Rohit`, `Yash Yadav `) or all caps |
| Mobile Number | `9876500001` | 10 digits, **no country code** |
| Email Address | `asha.verma@example.com` | |
| Installment Due Date | `12 Oct, 2026` | text, format `D Mon, YYYY` |
| Installment Amount | `19080` | whole rupees |
| Installment ID | `29843` | 5-digit id from the institute's own fee system, not Razorpay |

There is **no** amount-paid, remaining, status or link column. Paid/remaining
therefore comes from Razorpay (below), not from the sheet.

## Facts this design rests on (verified, with sources)

- **Razorpay Payment Links** (docs: create-standard, entity): created with
  `amount` in paise, `currency`, `accept_partial` + `first_min_partial_amount`,
  `reference_id` (unique per link, max 40 chars), `customer {name, email,
  contact}`, `notify {sms, email}`, `reminder_enable`, `notes`, `expire_by`
  (default validity six months). The link has `amount_paid`, `status`
  (`created | partially_paid | paid | expired | cancelled`) and a `payments`
  array (amount, method, created_at, payment_id) of captured payments.
- **Updating a link** (docs: update-standard): only `accept_partial`,
  `reference_id`, `expire_by` and `notes` are listed as updatable; **amount is
  not**, and updates are refused once a link is `paid`. A changed amount
  therefore means a new link.
- **Razorpay webhooks**: `payment_link.partially_paid` and `payment_link.paid`.
  Each request is signed: HMAC-SHA256 of the **raw body** with the webhook
  secret, sent as `X-Razorpay-Signature`; `x-razorpay-event-id` is unique per
  event (use for de-duplication).
- **Razorpay general payments list** can only be filtered by date; tying such a
  payment to a student would mean matching phone/email. Payments not made
  through our link are therefore **not** reliably attributable.
- **Google**: an API key only reads sheets public to anyone with the link and
  cannot write. A **service account** can read and write a private sheet once
  the sheet is shared with the service account's email as Editor.
- **Mindbird today**:
  - no Razorpay and no Google Sheets code;
  - broadcasts substitute only `{name}` per recipient — every other variable
    is campaign-wide, so per-student amount/link needs a new sender;
  - dynamic URL buttons already work through tracked `/r/{{1}}` links
    (`links.ts`, `mintLinks`);
  - the consent gate blocks only **MARKETING** templates; UTILITY templates
    still respect the STOP/opt-out list (`optoutSet`);
  - per-tenant secrets are stored encrypted (`tenantsecrets.ts`, like the
    LeadSquared keys);
  - background work runs per tenant in `cron/process-queue` `runPass`.

## Decisions made with Priyesh

- Google Sheets access: **option B** — Mindbird's own Google service account.
  A tenant shares their sheet with Mindbird's service-account email as Editor
  and pastes the sheet link. (Option C, a "Connect Google" button, may come
  later once Google verifies the app.)
- Build Razorpay link creation into Mindbird ("if we can build the capability,
  we build it").
- Start with what can be tested before the live Razorpay key and the
  WhatsApp templates are ready.

## Goals

1. **Sheet connection (per tenant).** Paste a sheet URL; Mindbird proves the
   tenant owns it (see Ownership check), reads the rows, and later writes
   status back.
2. **Installment ledger.** Every row becomes an installment in Mindbird,
   keyed by Installment ID: student, phone (normalised to `91XXXXXXXXXX`),
   email, due date, amount due.
3. **A Razorpay link per installment** (a short history, since a changed
   amount needs a new link), `reference_id` =
   (`mb-<Installment ID>-<n>`, so it cannot collide with references another
   system already uses on the same Razorpay account), part-payments allowed,
   customer details filled, Razorpay's own SMS/email
   off (WhatsApp is the channel).
4. **Live payment status** from Razorpay webhooks: amount paid, remaining,
   status, last paid on — with a manual "re-check from Razorpay" that fetches
   the link, for missed webhooks.
5. **Three WhatsApp messages**, each a UTILITY template:
   - *Reminder* (unpaid): name, amount due, due date, pay button.
   - *Balance* (sent automatically on a partial payment): amount received,
     amount remaining, same pay button.
   - *Thank-you* (sent automatically on full payment): amount, confirmation.
6. **Fee reminders screen**: list of installments with status, days overdue,
   link, last reminder; send the reminder to a selection (all unpaid, all
   overdue, chosen rows); see results per student.
7. **Payments recorded by hand.** On any installment a member with access
   can record a payment received outside the link (amount, method — bank
   transfer / cash / other — date, note). It adds to Amount Paid exactly like
   a Razorpay payment, triggers the same Balance / Thank-you logic, and is
   marked "recorded by <person>" in the history.
8. **Sheet write-back**: Mindbird adds and fills columns — Amount Paid,
   Remaining, Status, Payment Link, Last Paid On, Last Reminder Sent — keyed
   by Installment ID. It never edits the team's six columns.

## Non-goals (this build)

- Automatically finding payments made outside our links (bank transfer, cash,
  other checkouts) in Razorpay's general payments list — they are recorded by
  hand instead (goal 7).
- Automatic reminder schedules (e.g. every 3 days). Reminders are sent by a
  person from the screen; automatic follow-ups are only the two webhook-driven
  ones.
- A "Connect Google" OAuth button (option C).
- Refunds, invoices, GST receipts.

## Anti-goals (would be a failure even if it "works")

- A student who has paid in full gets another reminder.
- A payment is credited to the wrong student.
- A forged or replayed webhook marks someone as paid.
- One tenant reads or writes another tenant's sheet, or sends with another
  tenant's Razorpay account.
- The team's own sheet columns are overwritten or reordered.
- A message is sent to a number that replied STOP.

## How it fits together

```
Google Sheet ──read (service account)──▶ installments (Mindbird DB)
                                              │
                         create link ◀────────┤ (Razorpay API, tenant's key)
                                              │
  Fee reminders screen ── send reminder ──▶ WhatsApp UTILITY template
                                              │   button → {SITE}/pay/<code>
  student pays on Razorpay ─────────────▶ webhook (signed) → update paid/remaining
                                              ├─▶ partial → Balance message
                                              ├─▶ full    → Thank-you message
                                              └─▶ write status back to the sheet
```

### Pay button goes through Mindbird (my call)

The template's URL button points to `{SITE}/pay/{{1}}`; `/pay/<code>`
redirects to the installment's current Razorpay link. Reasons: the Razorpay
short-URL shape is not documented as fixed (the docs' example is
`https://rzp.io/i/nxrHnLJ`), a link can expire or be replaced while the
message stays the same, and clicks are counted. The code is unguessable and
maps to exactly one installment.

### Ownership check for option B (my call)

All tenants share the sheet with the same Mindbird email, so a link alone
does not prove ownership. On connect, Mindbird shows a short code; the
connection completes only when that code appears in the sheet (a cell named
in the instructions). Removed after verification is fine.

### Per-tenant credentials

- Razorpay key id, key secret, webhook secret: tenant secrets, no platform
  fallback (another tenant must never use AnalytixLabs's Razorpay).
- Google service-account JSON: platform environment variable (it is
  Mindbird's identity, shown to tenants only as its email).

### Webhook endpoint

`/api/webhooks/razorpay/<tenant-scoped id>`: verifies the signature with
that tenant's webhook secret over the raw body, de-duplicates on
`x-razorpay-event-id`, finds the installment by link id / `reference_id`
within that tenant, updates amounts from the event, then triggers the
message and sheet write-back.

## Constraints

- Phones in the sheet have no country code; normalise to India (`91`) for
  10-digit numbers, and flag anything else rather than guess.
- Meta templates must be approved before step 3 can be tested live; the
  wording may be re-categorised to MARKETING by Meta if it reads as a
  promotion — keep it transactional.
- Razorpay test mode keys exist and allow end-to-end testing without real
  money; live keys are pending from the team.
- New tables need a migration applied in Supabase before deploy (the usual
  Mindbird step).
- Sheet write-back must respect Google API limits; batch writes per sync.

## Build order (each step testable on its own)

1. **Installments + sheet import** — needs nothing external beyond read
   access (CSV upload works before the service account exists). Test: the 26
   rows arrive with correct phones, amounts, dates; bad rows are listed.
2. **Razorpay links + webhooks in test mode** — needs Razorpay test keys.
   Test: create links, pay partially then fully with test methods, watch
   status and amounts change; replayed/forged webhooks are rejected.
3. **WhatsApp messages** — needs the three templates approved. Test on our own
   numbers first.
4. **Sheet connection + write-back** — needs the service account and Dinkar
   sharing the sheet. Test: columns appear and update after a test payment.

## Builder's calls (settled during review — check these)

- **Link history, not one link.** Because a link's amount cannot change, each
  installment keeps its links; `reference_id` is `mb-<Installment ID>-<n>` so a
  replacement never collides. An unpaid link is cancelled and reissued when
  the amount changes; a part-paid link is **not** replaced automatically —
  it is flagged for the team.
- **Minimum first part-payment**: a per-workspace setting, default Razorpay's
  ₹1 (100 paise).
- **Reminder cooldown**: the same installment is not reminded twice within
  24 hours, whatever the selection on screen.
- **Several installments for one student**: one message per installment, each
  with its own amount and link.
- **Templates**: each workspace picks its own three approved templates in
  settings (with the variables mapped), rather than Mindbird shipping fixed
  ones.

## Left to the builder

Table and column names; screen layout; how the sync is triggered (button plus
a light cron stage); retry/back-off details; the exact cell used for the
ownership code; code length; logging.

## Decided on review (Priyesh: "go with your call")

**What decides what a student owes**
- Razorpay link payments plus payments recorded by hand (goal 7) make up
  Amount Paid. Remaining = amount due − amount paid.
- The sheet decides **who is being chased and for how much**:
  - a new row → a new installment;
  - a row's amount changed → treated as a corrected amount due (an unpaid
    link is replaced; a part-paid link is flagged, not replaced);
  - a row removed → the installment is marked "Removed from sheet" and gets
    no further reminders (kept for history, not deleted).
- An installment that is Paid is never reminded, whatever the sheet says.
- Every reference we create is prefixed `mb-`, so if the workspace's own fee
  system already issues Razorpay links on the same account, references never
  clash. We cannot see links another system sent; that stays a known limit.

**Which number sends, and who answers**
- A workspace setting **"Fee messages send from"** picks one WhatsApp number
  (default: the workspace's default number). The three chosen templates must
  exist on that number's business account; saving checks this.
- A reply to a fee message is a **money conversation**: the conversation is
  tagged `fees` and the AI bot does not answer it — it goes to a person,
  like a handover. Conversation ownership rules are unchanged.
- A student reached only through fee messages is **not created as a new lead**
  in LeadSquared when they reply (an existing lead still gets the activity).
- The **Fee reminders screen** is visible to workspace admins only in this
  build (it lists names, phones and amounts owed).
