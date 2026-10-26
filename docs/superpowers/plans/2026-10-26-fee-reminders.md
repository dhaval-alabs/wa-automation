# Fee Reminders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Mindbird workspace can import its fee defaulters (CSV or a connected Google Sheet), send each one a WhatsApp reminder carrying their own Razorpay payment link, track paid / remaining from Razorpay and hand-recorded payments, send Balance and Thank-you messages automatically, and see status written back to the sheet.

**Architecture:** A self-contained `src/lib/fees/` module over six new tables. Every fee function takes `tenantId` as an explicit argument and every query filters `.eq("tenant_id", tenantId)` — fee code never relies on the ambient tenant context (it is absent when `MINDBIRD_TENANT_DB` is off). Razorpay and Google are called over plain `fetch` (no new dependencies; Google's service-account token is signed with `jose`, already installed).

**Tech Stack:** Next.js 15 App Router, Supabase/PostgREST, Vitest, `jose`.

**Spec:** `docs/superpowers/specs/2026-10-26-fee-reminders-design.md` (approved). Read it first; this plan argues from it.

## Global Constraints

- Money is stored and computed as **integer paise**; the sheet gives whole rupees (`19080` → `1908000`). Currency `INR`.
- Phones are stored as WhatsApp digits via `toWaNumber()` (`src/lib/leadwelcome.ts`): 10-digit `9876500001` → `919876500001`. Anything that is not 12 digits starting `91` after that is a row problem, never sent.
- Razorpay `reference_id` = `mb-<Installment ID>-<n>` (n = 1, 2, …), max 40 chars.
- Razorpay link options: `accept_partial: true`, `first_min_partial_amount` = workspace setting (default `100` paise), `notify: { sms: false, email: false }`, `reminder_enable: false`.
- Razorpay credentials are per workspace (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`), fallback `company-only` — no other workspace ever uses AnalytixLabs's keys.
- Webhook signature: HMAC-SHA256 of the **raw body** with the workspace's webhook secret, compared in constant time to `X-Razorpay-Signature`; missing secret = reject. De-duplicate on `x-razorpay-event-id`.
- Fee templates are UTILITY; sends respect the opt-out list (`isOptedOut`); a Paid or Removed installment is never reminded; the same installment is not reminded twice within 24 h.
- The sheet's team columns (`Student Name, Mobile Number, Email Address, Installment Due Date, Installment Amount, Installment ID`) are never written. Mindbird writes only its own columns: `Amount Paid, Remaining, Status, Payment Link, Last Paid On, Last Reminder Sent`.
- Fee screen and fee routes are **admin-only** (`requireRoleAdmin`).
- Before every push: `npx vitest run`, `npx tsc --noEmit -p .`, eslint on changed files, `npm run build:check` (never `npm run build` — see memory `dev-build-corruption`).

## Review Focus

1. **Webhook delivered twice, or `paid` before `partially_paid`** → totals come from recorded payments keyed by Razorpay payment id; replays change nothing; status never moves backwards. (Task 5)
2. **Phone written oddly** (`+91 98765 00001`, `09876500001`, `98765-00001`, 9 digits, a UK number) → normalised to `919876500001` or listed as a problem; never sent to a guessed number. (Task 1)
3. **Amount written oddly** (`19,080`, `₹19080`, `19080.50`, blank, `0`) → parsed to paise or listed as a problem; a zero or negative amount never creates a link. (Task 1)
4. **Overpayment** (hand-recorded ₹5,000 plus a full link payment) → Remaining floors at 0, status Paid, no further reminders, Thank-you sent once. (Task 5)
5. **Sheet edited while syncing** (rows inserted above, a column moved, a blank row) → write-back finds each row by Installment ID in a fresh read immediately before writing; an ID it cannot find is skipped, never written to a neighbouring row. (Task 10)

---

### Task 1: Tables and sheet-row parsing

**Files:**
- Create: `supabase/migrations/0112_fee_reminders.sql`
- Create: `src/lib/fees/rows.ts`
- Test: `src/lib/__tests__/fees-rows.test.ts`

**Interfaces:**
- Produces:
  - `type FeeRowInput = { externalId: string; studentName: string; phone: string; email: string | null; dueDate: string /* YYYY-MM-DD */; amountDuePaise: number; sheetRow: number /* 1-based, header = 1 */ }`
  - `type RowProblem = { sheetRow: number; externalId: string | null; reason: string }`
  - `parseFeeRows(rows: string[][]): { installments: FeeRowInput[]; problems: RowProblem[] }` — `rows[0]` is the header row.
  - `FEE_COLUMNS = ["Student Name","Mobile Number","Email Address","Installment Due Date","Installment Amount","Installment ID"] as const`
  - `MINDBIRD_COLUMNS = ["Amount Paid","Remaining","Status","Payment Link","Last Paid On","Last Reminder Sent"] as const`

- [ ] **Step 1: Write the migration** `0112_fee_reminders.sql` creating, each with `tenant_id uuid not null` (no default — fee code always writes it explicitly; see 0110's header for why), RLS enabled and the `tenant_isolation` policy exactly as in `0110_mcp_writes.sql`:
  - `fee_settings` — `tenant_id` PK; `send_channel_id text`; `reminder_template text`, `balance_template text`, `thanks_template text`, `template_language text default 'en'`; `min_first_partial_paise int not null default 100`; `webhook_key text unique not null default encode(gen_random_bytes(18),'hex')`; `sheet_id text`, `sheet_tab text`, `sheet_verify_code text`, `sheet_verified_at timestamptz`, `last_synced_at timestamptz`; `updated_at`.
  - `fee_installments` — `id uuid pk`; `external_id text not null`; `student_name`, `phone`, `email`; `due_date date`; `amount_due_paise int not null check (amount_due_paise > 0)`; `amount_paid_paise int not null default 0`; `status text not null default 'unpaid' check (status in ('unpaid','partially_paid','paid','removed'))`; `pay_code text unique not null`; `flag text` (null = fine; e.g. `amount changed after part-payment`); `last_paid_at`, `last_reminder_at`, `created_at`, `updated_at`; `unique (tenant_id, external_id)`; index `(tenant_id, status)`.
  - `fee_payment_links` — `id uuid pk`; `installment_id uuid references fee_installments on delete cascade`; `razorpay_link_id text unique not null`; `reference_id text not null`; `short_url text not null`; `amount_paise int not null`; `status text not null`; `created_at`.
  - `fee_payments` — `id uuid pk`; `installment_id uuid references fee_installments on delete cascade`; `source text check (source in ('razorpay','manual'))`; `razorpay_payment_id text unique` (null for manual); `amount_paise int not null check (amount_paise > 0)`; `method text`; `paid_at timestamptz not null`; `note text`; `recorded_by text`.
  - `fee_messages` — `id uuid pk`; `installment_id uuid references fee_installments on delete cascade`; `kind text check (kind in ('reminder','balance','thanks'))`; `phone text not null`; `wa_message_id text`; `error text`; `sent_at timestamptz not null default now()`; index `(tenant_id, phone, sent_at desc)`.

- [ ] **Step 2: Write the failing tests** in `fees-rows.test.ts`, using the real sheet's header and first rows:
  - `parses the sheet as the team keeps it` — header + `["Asha Verma","9876500001","asha.verma@example.com","12 Oct, 2026","19080","29843"]` → `{ externalId: "29843", studentName: "Asha Verma", phone: "919876500001", email: "asha.verma@example.com", dueDate: "2026-10-12", amountDuePaise: 1908000, sheetRow: 2 }`.
  - `tidies names` — `" Rohit"` → `"Rohit"`, `"Yash Yadav "` → `"Yash Yadav"`, `"PREET  RAJPUT"` → `"PREET RAJPUT"` (case kept).
  - `normalises phones or refuses them` — `"+91 98765 00001"`, `"09876500001"`, `"98765-00001"` → `"919876500001"`; `"987650000"` (9 digits) and `"447700900123"` → a `RowProblem` with reason containing `phone`, and no installment.
  - `parses amounts or refuses them` — `"19,080"`, `"₹19080"` → `1908000`; `"19080.50"` → `1908050`; `""`, `"0"`, `"-5"`, `"abc"` → problem with reason containing `amount`.
  - `refuses a bad date` — `"31 Feb, 2026"`, `"tomorrow"` → problem with reason containing `date`.
  - `finds columns by header, in any order, ignoring extra columns` — shuffled header plus `"Notes"` and the six Mindbird columns still parse.
  - `reports a missing required column once` — header without `Installment ID` → `installments: []`, one problem with `sheetRow: 1` naming the column.
  - `skips blank rows silently and flags a repeated Installment ID` — a fully blank row yields nothing; the second row with id `29843` is a problem `duplicate Installment ID`.

- [ ] **Step 3: Run** `npx vitest run src/lib/__tests__/fees-rows.test.ts` — expect FAIL (module missing).

- [ ] **Step 4: Implement `parseFeeRows`** in `src/lib/fees/rows.ts`. Headers matched case-insensitively after trimming. Dates: `D Mon, YYYY` (month names Jan–Dec, comma optional), rejected unless the date round-trips (no Feb 31). Phones through `toWaNumber`, accepted only when the result matches `/^91\d{10}$/`.

- [ ] **Step 5: Run the test** — PASS.

- [ ] **Step 6: Commit** — `feat(fees): fee tables and sheet-row parsing`.

---

### Task 2: Installment ledger and CSV import

**Files:**
- Create: `src/lib/fees/ledger.ts`
- Create: `src/lib/fees/settings.ts`
- Create: `src/app/api/admin/fees/route.ts` (GET list, POST import)
- Test: `src/lib/__tests__/fees-ledger.test.ts`

**Interfaces:**
- Consumes: `FeeRowInput`, `parseFeeRows` (Task 1).
- Produces:
  - `type Installment = { id: string; tenantId: string; externalId: string; studentName: string; phone: string; email: string | null; dueDate: string; amountDuePaise: number; amountPaidPaise: number; status: "unpaid"|"partially_paid"|"paid"|"removed"; payCode: string; flag: string | null; lastPaidAt: string | null; lastReminderAt: string | null }`
  - `type ImportAction = { kind: "insert"; row: FeeRowInput } | { kind: "update"; id: string; row: FeeRowInput; amountChanged: boolean } | { kind: "remove"; id: string } | { kind: "keep"; id: string }`
  - `planImport(existing: Installment[], incoming: FeeRowInput[]): ImportAction[]` — pure.
  - `statusFor(amountDuePaise: number, amountPaidPaise: number, removed: boolean): Installment["status"]` — pure.
  - `applyImport(tenantId: string, incoming: FeeRowInput[]): Promise<{ inserted: number; updated: number; removed: number; amountChanged: string[] /* installment ids */ }>`
  - `listInstallments(tenantId: string): Promise<Installment[]>` (uses `pageAll` — PostgREST caps responses at 1000 rows)
  - `getInstallment(tenantId: string, id: string): Promise<Installment | null>`
  - `type FeeSettings = { tenantId: string; sendChannelId: string | null; reminderTemplate: string | null; balanceTemplate: string | null; thanksTemplate: string | null; templateLanguage: string; minFirstPartialPaise: number; webhookKey: string; sheetId: string | null; sheetTab: string | null; sheetVerifiedAt: string | null; lastSyncedAt: string | null }`
  - `getFeeSettings(tenantId: string): Promise<FeeSettings>` (creates the row with defaults on first read) · `saveFeeSettings(tenantId: string, patch: Partial<FeeSettings>): Promise<FeeSettings>`

- [ ] **Step 1: Write the failing tests**:
  - `statusFor` — `(1908000, 0) → "unpaid"`, `(1908000, 500000) → "partially_paid"`, `(1908000, 1908000) → "paid"`, `(1908000, 2408000) → "paid"` (overpaid), `(…, true) → "removed"` unless paid in full (a paid installment stays `"paid"` even when its row disappears).
  - `planImport` — new id → `insert`; same id, same values → `keep`; changed amount → `update` with `amountChanged: true`; changed name only → `update` with `amountChanged: false`; existing id absent from the sheet and not paid → `remove`; absent and paid → `keep`; a `removed` installment whose row comes back → `update`.
  - `settings are created with defaults on first read` — `getFeeSettings(t)` for a new workspace → `minFirstPartialPaise: 100`, `templateLanguage: "en"`, a 36-hex `webhookKey`; two workspaces never share a `webhookKey`.
  - `pay codes are unguessable and unique` — every inserted row gets a `pay_code` of 16+ url-safe characters from `crypto.randomBytes`; two inserts never share one.

- [ ] **Step 2: Run** — FAIL.

- [ ] **Step 3: Implement** `ledger.ts`. `applyImport` writes `tenant_id` explicitly on every insert and filters every update by `.eq("tenant_id", tenantId)`. An update with `amountChanged` sets `amount_due_paise`, recomputes `status`, and — when `amount_paid_paise > 0` — sets `flag = 'amount changed after part-payment'` (Task 4 reads it).

- [ ] **Step 4: Implement the route.** `GET` → `{ installments }` for the caller's workspace (`(await currentUser())!.tenantId`). `POST` body `{ csv: string }` → parse CSV (quoted fields, commas inside quotes — `"12 Oct, 2026"` must stay one field) → `parseFeeRows` → `applyImport` → `{ ...result, problems }`. Both wrapped in `scoped`, both `requireRoleAdmin` (403 otherwise).

- [ ] **Step 5: Add a route test** in the same file — POST with the 26-row CSV exported from the real sheet (fixture `src/lib/__tests__/fixtures/fees-sheet.csv`, copy the sheet's rows exactly) → `inserted: 26`, `problems: []`; a member (non-admin) gets 403.

- [ ] **Step 6: Run** — PASS. **Step 7: Commit** — `feat(fees): installment ledger and CSV import`.

---

### Task 3: Razorpay client and per-workspace credentials

**Files:**
- Modify: `src/lib/tenantsecrets.ts` (registry + `tenantSecretFor`)
- Create: `src/lib/fees/razorpay.ts`
- Test: `src/lib/__tests__/fees-razorpay.test.ts`

**Interfaces:**
- Produces:
  - `tenantSecretFor(tenantId: string, key: string): Promise<string>` — same fallback policy as `tenantSecret`, but for an **explicit** tenant; reads `tenant_secrets` with `serviceDb()` and `.eq("tenant_id", tenantId).eq("key", key)`.
  - `type RazorpayCreds = { keyId: string; keySecret: string; webhookSecret: string }`
  - `razorpayCreds(tenantId: string): Promise<RazorpayCreds | null>` — null when key id or secret is missing.
  - `type CreateLinkInput = { amountPaise: number; referenceId: string; description: string; customer: { name: string; contact: string; email: string | null }; minFirstPartialPaise: number; notes: Record<string, string> }`
  - `type RazorpayLink = { id: string; shortUrl: string; status: "created"|"partially_paid"|"paid"|"expired"|"cancelled"; amountPaise: number; amountPaidPaise: number; referenceId: string; payments: { paymentId: string; amountPaise: number; method: string; createdAt: number }[] }`
  - `createPaymentLink(c: RazorpayCreds, input: CreateLinkInput): Promise<RazorpayLink>`
  - `fetchPaymentLink(c: RazorpayCreds, linkId: string): Promise<RazorpayLink>`
  - `cancelPaymentLink(c: RazorpayCreds, linkId: string): Promise<void>`
  - `verifyRazorpaySignature(rawBody: string, signature: string | null, secret: string): boolean`

- [ ] **Step 1: Write the failing tests** (mock `fetch`):
  - `registers the three Razorpay secrets as company-only` — `SECRET_BY_KEY.get("RAZORPAY_KEY_ID")?.fallback === "company-only"` (same for `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`).
  - `tenantSecretFor never hands the company's env key to another workspace` — env set, no stored row, tenant ≠ company → `""`; tenant = company → env value.
  - `createPaymentLink sends what the spec pins` — request is `POST https://api.razorpay.com/v1/payment_links` with Basic auth `keyId:keySecret`, JSON containing `amount: 1908000, currency: "INR", accept_partial: true, first_min_partial_amount: 100, reference_id: "mb-29843-1", notify: { sms: false, email: false }, reminder_enable: false`, and `customer.contact: "+919876500001"`.
  - `maps the link entity` — a fixture response → `RazorpayLink` with paise amounts and `payments` mapped (empty array when Razorpay returns `null`).
  - `throws with Razorpay's own error text` — 400 `{ error: { description: "…" } }` → error message contains the description.
  - `verifyRazorpaySignature` — correct HMAC over the raw string → true; same JSON re-serialised with different spacing → false; missing header → false; empty secret → false.

- [ ] **Step 2: Run** — FAIL.

- [ ] **Step 3: Implement.** Before coding, open Razorpay's docs for create / fetch / cancel standard links and check the field names used here; the spec's Facts section quotes them. Timeouts via `extFetch`. Signature with `crypto.createHmac` + `timingSafeEqual` (pattern: `verifyMetaSignature` in `src/lib/apiauth.ts`, minus the `sha256=` prefix).

- [ ] **Step 4: Run** — PASS. **Step 5: Commit** — `feat(fees): Razorpay client and per-workspace keys`.

---

### Task 4: One live link per installment, and `/pay/<code>`

**Files:**
- Create: `src/lib/fees/links.ts`
- Create: `src/app/pay/[code]/route.ts`
- Test: `src/lib/__tests__/fees-links.test.ts`

**Interfaces:**
- Consumes: `Installment`, `getInstallment`, `getFeeSettings` (Task 2); `razorpayCreds`, `createPaymentLink`, `cancelPaymentLink` (Task 3).
- Produces:
  - `ensurePaymentLink(tenantId: string, installmentId: string): Promise<{ shortUrl: string } | { error: string }>`
  - `payTarget(code: string): Promise<string | null>` — the installment's current link URL, or null.

- [ ] **Step 1: Write the failing tests**:
  - `creates the first link as mb-<id>-1 for the amount still due` — unpaid ₹19,080 → `createPaymentLink` called with `referenceId: "mb-29843-1"`, `amountPaise: 1908000`; row saved to `fee_payment_links`.
  - `reuses a live link with the right amount` — second call creates nothing.
  - `replaces an unpaid link whose amount is wrong` — existing `created` link for ₹19,080, due now ₹18,000 → cancel old, create `mb-29843-2` for `1800000`.
  - `never replaces a part-paid link` — existing `partially_paid` link, amount changed → no cancel, no create, returns the existing URL; installment `flag` stays set.
  - `refuses paid and removed installments` → `{ error }`, no Razorpay call.
  - `refuses without keys` — `razorpayCreds` null → `{ error: "Razorpay is not connected for this workspace" }`.
  - `/pay/<code> redirects only to Razorpay` — known code → 302 to the stored `https://rzp.io/...` URL; unknown code → 302 to `siteUrl()`; a stored URL on another host → `siteUrl()`.

- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** — `payTarget` accepts only `https:` URLs whose host is `rzp.io` or ends with `.razorpay.com`. The route mirrors `src/app/r/[code]/route.ts`. `/pay` is outside the middleware matcher, so it is public by design.

- [ ] **Step 4: Run** — PASS. **Step 5: Commit** — `feat(fees): payment links and the /pay redirect`.

---

### Task 5: Payments — Razorpay webhook, hand-recorded payments, re-check

**Files:**
- Create: `src/lib/fees/payments.ts`
- Create: `src/app/api/webhooks/razorpay/[key]/route.ts`
- Create: `src/app/api/admin/fees/[id]/payment/route.ts` (POST record by hand)
- Create: `src/app/api/admin/fees/[id]/recheck/route.ts` (POST fetch link from Razorpay)
- Test: `src/lib/__tests__/fees-payments.test.ts`

**Interfaces:**
- Consumes: Tasks 2–4; `claimWebhookEvent` (`src/lib/store.ts`).
- Produces:
  - `recordPayment(tenantId: string, installmentId: string, p: { source: "razorpay" | "manual"; razorpayPaymentId?: string; amountPaise: number; method: string; paidAt: string; note?: string; recordedBy?: string }): Promise<{ before: Installment["status"]; after: Installment["status"]; changed: boolean }>` — idempotent on `razorpayPaymentId`; recomputes `amount_paid_paise` as the **sum of `fee_payments`** for the installment (never `+=`), then `status` via `statusFor`.
  - `onPaymentRecorded(tenantId: string, installmentId: string, before: string, after: string): Promise<void>` — the single after-payment hook; Task 6 adds messages, Task 10 adds write-back. In this task it only stamps `last_paid_at`.

- [ ] **Step 1: Write the failing tests**:
  - `rejects a forged or unsigned webhook` — wrong signature → 401, no DB write; workspace with no webhook secret → 401 (fail closed).
  - `unknown webhook key` → 404.
  - `a part-payment then the rest` — `payment_link.partially_paid` with a ₹5,000 payment → status `partially_paid`, paid `500000`; then `payment_link.paid` with a ₹14,080 payment → `paid`, `1908000`.
  - `the same event twice changes nothing` — same `x-razorpay-event-id` → second call 200 and `changed: false`.
  - `out of order is still right` — `paid` (with both payments in the link's `payments`) arriving before `partially_paid` → final `paid`, total `1908000`, never back to `partially_paid`.
  - `overpayment floors remaining at zero` — manual ₹5,000 + link ₹19,080 → `paid`; Remaining reported as `0`.
  - `hand-recorded payment` — POST `{ amountRupees: 5000, method: "bank_transfer", paidOn: "2026-10-25", note: "NEFT" }` as admin → recorded with `source: "manual"`, `recordedBy` = admin email; member → 403; amount ≤ 0 → 400.
  - `re-check pulls Razorpay's view` — `fetchPaymentLink` returns two captured payments → both recorded once.

- [ ] **Step 2: Run** — FAIL.

- [ ] **Step 3: Implement.** Before coding the webhook, open Razorpay's "Payment Links webhook payloads" page and take the payload paths for the link id, the payment id and the payment amount from its samples — do not assume them. The route: read `await req.text()` first; look up `fee_settings.webhook_key = [key]` → `tenant_id`; `verifyRazorpaySignature(raw, header, (await razorpayCreds(t))?.webhookSecret ?? "")`; `claimWebhookEvent("rzp:" + eventId)`; find the link in `fee_payment_links` by Razorpay link id **and** `tenant_id`; for the event's payment and every captured payment on the link, `recordPayment`; call `onPaymentRecorded` when `changed`. Return 200 for events it ignores, so Razorpay does not retry them.

- [ ] **Step 4: Run** — PASS. **Step 5: Commit** — `feat(fees): payments from Razorpay and by hand`.

---

### Task 6: Fee messages — reminder, balance, thank-you

**Files:**
- Modify: `src/lib/whatsapp.ts` — `sendTemplateSingle` gains a 7th optional parameter `buttons?: { index: number; text: string }[]` appended as `{ type: "button", sub_type: "url", index, parameters: [{ type: "text", text }] }` components.
- Create: `src/lib/fees/messages.ts`
- Create: `src/app/api/admin/fees/remind/route.ts`
- Modify: `src/lib/fees/payments.ts` — `onPaymentRecorded` sends Balance / Thank-you.
- Test: `src/lib/__tests__/fees-messages.test.ts`

**Interfaces:**
- Produces:
  - `sendFeeMessage(tenantId: string, installmentId: string, kind: "reminder" | "balance" | "thanks"): Promise<{ sent: true } | { skipped: string } | { error: string }>`
  - `rupees(paise: number): string` — `1908000 → "₹19,080"`, `1908050 → "₹19,080.50"` (en-IN grouping).
- Template variables (the spec fixes the order; the settings screen states it): Reminder `{{1}}` first name, `{{2}}` amount due, `{{3}}` due date (`12 Oct 2026`), URL button `{SITE}/pay/{{1}}` = pay code. Balance `{{1}}` first name, `{{2}}` amount received, `{{3}}` amount remaining, URL button = pay code. Thank-you `{{1}}` first name, `{{2}}` total paid.

- [ ] **Step 1: Write the failing tests**:
  - `sends the reminder with the student's own amount and pay button` — body params `["Asha", "₹19,080", "12 Oct 2026"]`, button `{ index: 0, text: <payCode> }`, from the channel in `sendChannelId`; `fee_messages` row written; `last_reminder_at` stamped.
  - `skips` — paid → `skipped` containing `paid`; removed → `removed`; opted out → `opted out`; reminded 23 h ago → `24 hours`; template not set → `skipped` naming the setting.
  - `the send channel must belong to the workspace` — `sendChannelId` of another tenant's channel → `{ error }`, nothing sent.
  - `a part-payment sends the balance` and `full payment sends the thank-you once` — via `onPaymentRecorded`; a second `paid` event sends nothing more.
  - `sendTemplateSingle with no buttons sends exactly what it did before` — existing callers unchanged (assert payload equality for a body-only send).
  - `remind route` — admin POST `{ filter: "overdue" }` sends to unpaid/part-paid installments with `due_date < today (IST)` and returns per-student outcomes; member → 403.

- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** Before sending a reminder, call `ensurePaymentLink` (Task 4). Record the sent message in the student's conversation the way `src/lib/flowengine.ts` logs its template sends (`getOrCreateConversation` + `appendConvMessage`), on the send channel. "Today" uses `businessclock.ts` (production runs on UTC).

- [ ] **Step 4: Run** — PASS. **Step 5: Commit** — `feat(fees): reminder, balance and thank-you messages`.

---

### Task 7: Replies to fee messages go to a person, not the bot or the CRM

**Files:**
- Create: `src/lib/fees/thread.ts`
- Modify: `src/lib/assistant.ts` (`respondToConversation`, after the existing bot gate at the `!conv.botEnabled` check)
- Modify: `src/lib/leadsquared.ts` (`tryWaActivity`, the `autoCreateLeads()` branch)
- Test: `src/lib/__tests__/fees-thread.test.ts`

**Interfaces:**
- Produces:
  - `FEE_THREAD_DAYS = 7`
  - `feeThreadOpen(tenantId: string, phone: string): Promise<boolean>` — a fee message went to this number (last-10 match) within 7 days.
  - `isFeeContact(tenantId: string, phone: string): Promise<boolean>` — the number belongs to any installment of the workspace.

- [ ] **Step 1: Write the failing tests**:
  - `the bot steps aside on an open fee thread` — `respondToConversation` for a phone with a fee message 2 days ago → outcome `skipped`, detail contains `fee`, and `escalateConversation` called; 8 days ago → bot proceeds as before.
  - `a fee student's reply does not create a sales lead` — `tryWaActivity` inbound, no existing lead, `isFeeContact` true → no `createOrUpdateLead` call, result `{ ok: true }`; an existing lead still gets the activity.
  - `other workspaces are unaffected` — same phone is a fee contact only in tenant A → tenant B's paths behave as before.

- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** In `assistant.ts` the tenant is the conversation's channel's `tenantId` (`getChannel(conv.channelId)`), else `COMPANY_TENANT_ID`. In `tryWaActivity` use `currentTenantId() ?? COMPANY_TENANT_ID`, matching how that path already resolves LeadSquared keys.

- [ ] **Step 4: Run** — PASS. **Step 5: Commit** — `feat(fees): fee replies reach a person, not the bot or the CRM`.

---

### Task 8: Fee reminders screen and settings

**Files:**
- Modify: `src/lib/portal-tabs.ts` — add `"fees"` to `Tab` (not to any member/team list → admins only).
- Modify: `src/app/admin/page.tsx` — `NAV_GROUPS` "Features" gets `{ key: "fees", label: "Fee Reminders", icon: <IndianRupee …/> }`; render `{tab === "fees" && <FeesTab />}`.
- Create: `src/app/admin/_fees-tab.tsx`
- Create: `src/app/api/admin/fees/settings/route.ts` (GET / PUT)
- Test: `src/lib/__tests__/fees-settings.test.ts`, and extend `src/lib/__tests__/portal-tabs.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 4–6.
- Produces: `GET /api/admin/fees/settings` → `{ settings: FeeSettings; webhookUrl: string /* {SITE}/api/webhooks/razorpay/<webhookKey> */; razorpayConnected: boolean; serviceAccountEmail: string | null }`; `PUT` accepts `sendChannelId`, the three template names, `templateLanguage`, `minFirstPartialRupees`.

- [ ] **Step 1: Write the failing tests**:
  - `fees is admin-only` — `canOpenTab({ role: "admin" }, "fees")` true; lead and member of every team false.
  - `settings refuse a channel from another workspace` (400) and `a template whose placeholders don't match its kind` — reminder template with 2 body placeholders → 400 naming the expected `3`, using `templatePlaceholders` (`src/lib/template-params.ts`).
  - `min first part-payment` — `minFirstPartialRupees: 500` saves `50000` paise; `0` → 400.

- [ ] **Step 2: Run** — FAIL. **Step 3: Implement the route** (admin-only, explicit tenant). **Step 4: Implement `_fees-tab.tsx`**: a table (student, phone, due date, days overdue, amount due, paid, remaining, status, flag, last reminder), filters (All / Overdue / Part-paid / Paid / Removed), select rows → "Send reminder", per-row "Record payment" and "Re-check", a CSV import box with the problems list, and a Settings panel (Razorpay keys live in Settings → Integrations via the secrets registry — link to it; show the webhook URL to paste into Razorpay; send-from number; three templates with their variable order spelled out; minimum first part-payment). Use `getJson` / `postJson` and `apiErrorText` from `src/lib/apicall.ts`, and `confirm-dialog.tsx` for "Send to N students?".

- [ ] **Step 5: Run** — PASS; `npm run build:check` passes. **Step 6: Commit** — `feat(fees): fee reminders screen and settings`.

---

### Task 9: Google service-account client

**Files:**
- Create: `src/lib/fees/gsheets.ts`
- Test: `src/lib/__tests__/fees-gsheets.test.ts`

**Interfaces:**
- Produces:
  - `serviceAccountEmail(): string | null` — from env `GOOGLE_SERVICE_ACCOUNT_JSON` (`client_email`).
  - `googleAccessToken(): Promise<string>` — RS256 JWT `{ iss: client_email, scope: "https://www.googleapis.com/auth/spreadsheets", aud: "https://oauth2.googleapis.com/token", iat, exp: iat + 3600 }` exchanged at `https://oauth2.googleapis.com/token` with `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`; cached until 60 s before expiry.
  - `sheetIdFromUrl(url: string): string | null` — `/spreadsheets/d/<id>/`.
  - `readValues(sheetId: string, range: string): Promise<string[][]>` — `GET https://sheets.googleapis.com/v4/spreadsheets/{id}/values/{range}`.
  - `writeValues(sheetId: string, data: { range: string; values: string[][] }[]): Promise<void>` — `POST …/values:batchUpdate` with `valueInputOption: "RAW"`.
  - `firstTabTitle(sheetId: string): Promise<string>` — `GET …/spreadsheets/{id}?fields=sheets.properties.title`.

- [ ] **Step 1: Write the failing tests** (mock `fetch`; generate a throwaway RSA key in the test with `jose.generateKeyPair("RS256")`):
  - `signs the token Google expects` — decode the posted assertion: header `alg: "RS256"`, claims as above, `exp - iat === 3600`.
  - `caches the token` — two calls, one token request.
  - `sheetIdFromUrl` — the real sheet URL → `1FIhipP0WmEMSazN5WCvbvBi3kkrft47v9VivS0ppcbI`; `https://evil.com/spreadsheets/d/x` → null (host must be `docs.google.com`).
  - `a sheet not shared with Mindbird reads as a plain sentence` — 403 → error message contains the service-account email and "share".
  - `not configured` — env missing → `serviceAccountEmail()` null and `googleAccessToken()` rejects with a clear message.

- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** with `jose` (`importPKCS8`, `SignJWT`) and `extFetch`. **Step 4: Run** — PASS. **Step 5: Commit** — `feat(fees): Google service-account client`.

---

### Task 10: Connect the sheet, sync it, write status back

**Files:**
- Create: `src/lib/fees/sheetsync.ts`
- Create: `src/app/api/admin/fees/sheet/route.ts` (POST connect → code; POST `?verify=1` → verify; POST `?sync=1` → sync now)
- Modify: `src/lib/fees/payments.ts` (`onPaymentRecorded` → write that row back)
- Modify: `src/app/api/cron/process-queue/route.ts` — call `drainFeeSheetSync()` once per tick in the unscoped housekeeping section (after the per-tenant loop).
- Test: `src/lib/__tests__/fees-sheetsync.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 2, 9.
- Produces:
  - `VERIFY_CELL = "Z1"` (on the first tab)
  - `startSheetConnection(tenantId: string, url: string): Promise<{ code: string; serviceAccountEmail: string }>`
  - `verifySheetConnection(tenantId: string): Promise<{ ok: true } | { ok: false; reason: string }>`
  - `syncSheet(tenantId: string): Promise<{ imported: Awaited<ReturnType<typeof applyImport>>; problems: RowProblem[]; written: number }>`
  - `writeBackRows(tenantId: string, installmentIds?: string[]): Promise<number>`
  - `drainFeeSheetSync(): Promise<{ synced: number }>` — at most 5 verified workspaces per tick whose `last_synced_at` is older than 10 minutes.

- [ ] **Step 1: Write the failing tests**:
  - `a sheet is connected only when the code is in it` — `Z1` empty or a different code → `{ ok: false }` and `sheet_verified_at` stays null; matching code → ok, verified.
  - `another workspace's verified sheet cannot be connected` — same `sheet_id` already verified by tenant A → tenant B's `startSheetConnection` rejects.
  - `adds Mindbird's columns after the team's, once` — header `A:F` → writes `MINDBIRD_COLUMNS` into `G1:L1`; a second run writes no headers; if the team already has those headers elsewhere, they are reused in place.
  - `writes each row by Installment ID, from a fresh read` — rows reordered between import and write-back (a row inserted at row 3) → each installment's values land on the row whose Installment ID matches; an ID no longer in the sheet is skipped.
  - `values written` — `["₹5,000", "₹14,080", "Part-paid", "<SITE>/pay/<code>", "25 Oct 2026", "26 Oct 2026"]`; paid → Remaining `₹0`, Status `Paid`.
  - `never touches the team's columns` — every `writeValues` range starts at or after the first Mindbird column.
  - `the cron syncs at most 5 due workspaces` and skips unverified ones.

- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** `syncSheet` reads `<tab>!A:Z`, runs `parseFeeRows` → `applyImport`, then `writeBackRows`. `writeBackRows` re-reads column positions and the Installment ID column immediately before writing, and batches all cells in one `writeValues`. The Payment Link column holds the `/pay/<code>` URL (stable even when a link is replaced).

- [ ] **Step 4: Run** — PASS; then the full suite, `tsc`, eslint on changed files, `npm run build:check`. **Step 5: Commit** — `feat(fees): connect, sync and update the Google Sheet`.

---

## After the last task (not code)

- Apply `0112_fee_reminders.sql` in Supabase (the user does this).
- Set `GOOGLE_SERVICE_ACCOUNT_JSON` in Vercel; Dinkar shares "Default Details for WA" with the service-account email as Editor.
- In Razorpay **Test Mode**: create test keys, add them in Settings, add the webhook URL from the Fee Reminders settings with events `payment_link.partially_paid` and `payment_link.paid`, and the webhook secret.
- End-to-end on the team's own numbers: import → send reminder → pay ₹1 then the rest with Razorpay test methods → see Balance, Thank-you, and the sheet columns update.
- Switch to live keys once the team provides them and the three UTILITY templates are approved.
