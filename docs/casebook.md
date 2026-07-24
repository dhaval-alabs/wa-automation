# Alabs Connect — Issues Casebook (for learning)

A chronological record of every problem we hit while building the WhatsApp
platform, written to *teach*: for each one — **what we saw**, the **real root
cause** (often not what it looked like), the **fix**, and the **lesson**.

Two mirrored codebases throughout:
- **Internal** — `wa-broadcaster` ("Alabs Connect", `waba.analytixlabs.co.in`), used by AnalytixLabs.
- **SaaS** — `alabs-connect-saas` ("Talko AI"), multi-tenant. Same fixes, tenant-scoped.

Stack: Next.js (App Router) · Supabase (Postgres) · WhatsApp Cloud API · Meta Graph/Marketing API · LeadSquared (CRM) · Gemini (AI).

> **The single biggest theme:** most of these were **silent failures** or
> **misdiagnoses** — the symptom pointed one way, the cause was elsewhere. The
> habit that solved them: *stop guessing, query the source of truth.*

---

## Part 1 — Web-chat widget polish

### 1.1 Messages showed literal `*asterisks*` and raw links
- **Saw:** the website chat printed `*bold*` literally and long URLs wrapped ugly; no sign a link was even shared.
- **Cause:** the widget rendered raw text — it never translated WhatsApp-style markup (`*bold*`, `_italic_`) or detected URLs.
- **Fix:** a formatter that escapes HTML → splits on a URL regex (odd segments = links → labeled anchors) → applies bold/italic/strike; plus file-cards for PDF/Drive links. `8d2614f`
- **Lesson:** the channel you copy *from* (WhatsApp) has its own markup dialect; rendering surfaces must translate, not echo.

### 1.2 Widget unusable on mobile
- **Saw:** on phones the chat overflowed, the keyboard covered the input, content hid under the notch.
- **Cause:** fixed pixel sizing + no viewport/keyboard handling.
- **Fix:** `100dvh` + `visualViewport` resize listener, 16px inputs (stops iOS auto-zoom), `env(safe-area-inset-*)`, scroll-lock, no autofocus on mobile. `92b8751`
- **Lesson:** mobile web isn't "desktop but smaller" — the *visual viewport* moves when the keyboard opens; you must react to it.

### 1.3 Logo zoom past 100% did nothing
- **Saw:** the widget-studio slider went to 200% but the logo never grew.
- **Cause:** CSS `flex-shrink:1` (the default) silently collapsed an oversized image back to fit; a host page's `img{max-width:100%}` would too.
- **Fix:** `flex:none; max-width:none; max-height:none` on the scaled image — **verified by actually rendering it headless**, after "it should work" reasoning failed twice. `5635b0c`, `1ddae5f`, `095c650`
- **Lesson:** for layout/rendering bugs, *render it and look* — don't reason about CSS in your head. Flexbox defaults fight you.

---

## Part 2 — Web-chat behaviour

### 2.1 "No response after this" — dead air
- **Saw:** a visitor's chat just stopped; the bot went silent mid-conversation.
- **Cause:** with the global **AI-replies switch OFF**, a flow that bailed out "to the AI" handed off to nothing → silence. Also, an inquiry like *"Want to know about courses"* was being accepted as the lead's **name**.
- **Fix:** when AI is off, escalate to a human **once** (closing line + escalated banner) instead of going quiet; tightened `looksLikeName` (rejects >5 words, digit-runs, inquiry vocabulary). `e994ea1`
- **Lesson:** every branch must have a terminal that *says something*. "Fall through to the AI" is a bug when the AI is disabled.

### 2.2 A web-chat lead never reached the CRM
- **Saw:** a test lead filled the site chat; nothing in LeadSquared.
- **Cause:** web-chat visitors are anonymous (no phone) — the lead can only be matched to a CRM record by a phone shared in chat, and short/garbage numbers were accepted then dropped.
- **Fix:** capture a phone typed in chat, land it as a contact, and enforce a landable number (10–15 digits). `69caaf6`
- **Lesson:** anonymous channels need an explicit identity-capture step before any CRM sync can work.

---

## Part 3 — Messenger token (Meta error #210)

- **Saw:** saving a Facebook Page returned *"(#210) A page access token is required."* Messages wouldn't arrive.
- **Cause:** the pasted token was a **user / system-user** token, not a **Page** token. Meta's Messaging API needs the Page-scoped token.
- **Fix:** `derivePageToken(pageId, token)` → `GET /{pageId}?fields=access_token` to upgrade whatever token was pasted into the Page token automatically. `c6c469e`
- **Lesson:** Meta has *many* token types; a working call with one can fail with another. When you can, exchange for the exact token the endpoint wants.

---

## Part 4 — The CRM incident: WhatsApp leads lost 18–20 Jul (the big one)

- **Saw:** "WhatsApp leads from the last two days aren't in the CRM."
- **Root cause — a chain of three silent failures:**
  1. Migration **0062 was never applied in prod** → the retry-queue table didn't exist → every parked CRM push was **lost**.
  2. `tryWaActivity` treated a **null** `createOrUpdateLead` (a *rejected* Lead.Capture) as *"phone not in CRM → OK"* → brand-new leads silently discarded.
  3. `crmSyncStats` swallowed "table missing" into `pending:0, dead:0` → the **health card showed GREEN** the whole time.
- **Fix:** null-create on inbound is now **retriable → queue**; stats carry a `broken` marker; the health card **fails loudly** and names the exact migration; plus a new **"LeadSquared API" connectivity pill** that pings LSQ hourly and WhatsApp-alerts on dead keys. `f298b79`, `50f4b22`
- **Recovery:** ran a read-only sweep of 113 conversations against LSQ — 104 already existed, 3 created, 6 were foreign/garbage numbers LSQ itself rejects.
- **Lessons:**
  - **"Migrations applied" must be *verified*** by probing the table (a REST `select`), never assumed.
  - A health check must **never map "can't read" to zero** — that's how green lies.
  - "Returned null" and "genuinely absent" are different outcomes; conflating them loses data.

---

## Part 5 — Duplicate "Welcome" + message-burst race

- **Saw:** the "Welcome to AnalytixLabs" message sometimes appeared **twice**; and firing two messages quickly triggered two bot turns "without my response."
- **Cause:**
  1. On the first inbound, the **generic welcome-setting greeting** *and* the **flow's own start-node greeting** both fired — two different messages that happen to both open with "Welcome to…".
  2. A rapid burst of inbounds raced concurrent bot turns (greeting stacked on an escalation).
- **Fix:** run the flow **first** — the generic welcome is now *claimed* (so it never resurfaces) but only *sent* if no flow handled the message; plus **burst coalescing** (`hasNewerInbound`) so only the latest message in a burst drives a reply. `ccdc58d`
- **Lesson:** two correct features can collide. And serverless webhooks process bursts concurrently — you need explicit ordering + coalescing, not luck.

---

## Part 6 — "WhatsApp leads STILL not in CRM" → it was a *label* mismatch

- **Saw:** dashboard showed `ppc-whatsapp = 0` leads for 3 days; team insisted leads were missing again.
- **Investigation:** probed LSQ directly — **40/40 sampled leads existed**, 34 created *in-window*, queue empty. Leads were **never missing.**
- **Real cause:** our auto-create stamped `Source = "WhatsApp"`; the dashboard filters `Source = "ppc-whatsapp"`. A **source-label mismatch**, not lost data.
- **Fix:** attribute by origin — a tracked-link `[ref:CODE]` source and a **per-number CRM source** now flow to the LeadSquared `Source` on create; built the **Tracked Links** tab; per-number source field on each channel. `d5e9857`, `ebac76f`
- **Lesson:** **"missing data" is often mislabeled data.** Verify the record *exists* and check its *fields* before assuming a pipeline break. (Same reflex saved the Meta-ads case in Part 8.)

---

## Part 7 — "No Name" + duplicate-`91` phone + an invisible character

All three surfaced on one CRM lead card and were confirmed by reading the live LSQ record.

### 7.1 Leads created as "No Name"
- **Cause:** the WhatsApp profile name / flow-captured name never reached LSQ — `pushWaActivity` passed no name, and `syncLeadProfile` deliberately never wrote the name.
- **Fix:** name seeded from the WhatsApp profile on create + **backfilled** onto an unnamed lead when the flow captures it (never overwrites a curated name). `cb32d7a`

### 7.2 Phone stored as `+91-919999730196` (duplicate 91)
- **Cause:** LeadSquared's phone field **prepends the account country code** without noticing the `91` we already sent — so `+919999730196` became `+91-919999730196`, uncallable.
- **Fix:** send the **10-digit national number**; LSQ's own `+91` then yields the correct `+91-9999730196`. Dedup still matches because lookups try all formats. `cb32d7a`

### 7.3 CRM source carried an invisible character
- **Cause:** the channel's source was pasted as `⁠PPC-Whatsapp` with a leading **U+2060 word-joiner** — `.trim()` doesn't remove it, so no `ppc-whatsapp` filter matched.
- **Fix:** `cleanSource()` strips zero-width chars (U+200B–200D/2060/FEFF) at the single write point. Verified against the live value. `cb32d7a`
- **Lesson:** the phone-format dance is real — **strip** the country code for CRM storage, **add** it back for WhatsApp sending, **match on last-10** for dedup. And invisible Unicode from copy-paste is a genuine, silent bug class.

---

## Part 8 — "Meta ads data is not updating"

- **Saw:** portal ad numbers looked frozen; chats/leads stuck at 1/0.
- **Investigation:** queried Meta's Marketing API directly — portal spend/impressions/clicks **matched live within accumulation** (they *were* updating). Token healthy (non-expiring system-user, `ads_read`).
- **Real cause:** the portal read only one action — `messaging_conversation_started` (WhatsApp chats). But their campaigns optimize for **leads/registrations**, so it showed "0 chats" while Meta reported **424 registrations, 139 leads, 2,090 landing views**.
- **Fix:** `pickResult(objective, actions)` maps each campaign's intent to the one action Meta counts as its **Result**, mirroring Ads Manager. Per-campaign + headline + drill-down now show real results. `24132e9`
- **Lesson:** again — **verify against the source**. "Not updating" was "measuring the wrong thing." Meta returns *every* action flat; you must pick the one that matches the objective.

---

## Part 9 — Landing-page form → WhatsApp flow (feature + the platform rules)

- **Goal:** recreate "form submitted → automated WhatsApp Q&A."
- **The rule that shaped everything:** a cold web-form lead (never messaged you) **cannot be sent free-form messages** — Meta only allows a business to open the chat with an **approved template**. Interactive questions (buttons) only work **after** the lead replies (the 24-hour window opens).
- **Design:** on the LeadSquared event → send the **template** + **arm** the question flow → the lead's first reply runs the Q&A. (Stage-drips/sequences can send a template but can't *arm a flow* — that gap is what this closes.) `8514faa`
- **Follow-up bug:** LSQ stores numbers 10-digit; the template send would **silently fail** (WhatsApp needs the country code) — exactly for the new leads this targets. Fixed with `toWaNumber()` (prepend `91`). `f548972`
- **Guards baked in:** dormant until enabled + template + flow chosen; idempotent (once per 30 days); opt-out-safe; optional Source scope.
- **Lessons:**
  - **Platform constraints are design inputs, not afterthoughts** — the 24h window, templates, opt-in, and button limits (max 3 buttons, ≤20 chars) all shape the flow *before* you build it.
  - Anything that **auto-sends** should be **dormant-by-default, idempotent, and opt-out-safe.**

---

## Cross-cutting lessons (the real takeaways)

1. **Fail loudly.** Silent success is worse than a loud error. Never map "can't read / null / missing table" to a zero that reads as healthy.
2. **Verify against the source of truth.** Two "data missing/not updating" alarms were misdiagnoses — solved only by querying LeadSquared and Meta directly. Probe before you theorize.
3. **"Missing" is often "mislabeled."** Check the record exists and inspect its fields before blaming the pipeline.
4. **Migrations aren't done until proven.** A `select` against the new table is the proof.
5. **Know your external platform's rules.** WhatsApp's 24h window / templates / opt-in / button limits; Meta's token types and flat action arrays; LeadSquared's country-code prepend and 10-digit storage. Each caused a distinct bug.
6. **Phone numbers need a normalization strategy** per boundary: national for CRM storage, country-coded for WhatsApp sends, last-10 for dedup/arming.
7. **Serverless is concurrent.** Dedup webhook events, coalesce bursts, key arming on last-10.
8. **Render, don't reason, for UI bugs.** Flexbox defaults and host-page CSS will surprise you.
9. **Read-only first.** Dry-run every risky data operation (the lead backfill scan) before any write to production.
10. **Automation that sends messages is money + trust.** Dormant-by-default, idempotent, opt-out-aware — always.

---

*All fixes above are committed and pushed to both repos. Pending user actions
(applying migrations, approving templates, wiring the LeadSquared automations)
are configuration, not code.*
