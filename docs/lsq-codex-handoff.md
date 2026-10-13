# LeadSquared integration — complete handoff

**Written 12 October 2026.** For an engineer or coding agent picking this up
cold, with no access to the conversation that built it.

Everything in "Current live state" was measured against production on the date
above. Everything in "What LeadSquared actually does" was measured against the
live LeadSquared instance, not read in their documentation — several of these
facts contradict the documentation, which is why they are written down.

---

## 1. The system in one page

**Mindbird** is a multi-tenant WhatsApp platform. Production for this tenant is
`waba.analytixlabs.co.in` (Vercel, runs **UTC**; the business runs **IST** —
business-hour logic must go through `src/lib/businessclock.ts`, never `Date`
local accessors).

The LeadSquared (LSQ) integration runs in **both directions**, and the two
halves fail independently.

### Outbound — portal → LSQ (working)

Every WhatsApp message is posted onto the lead's LSQ activity timeline so the
sales team sees the conversation inside their CRM.

- `src/lib/leadsquared.ts` (1,941 lines) — the whole client.
- Pushes are **try-now-then-queue**. A retriable failure (network, 401/403/408/
  429/5xx) parks in `wa_crm_sync` and a per-minute cron replays it with
  exponential backoff. Buffered sessions in `wa_crm_session` are **never
  discarded**, even on a permanent rejection — a permanent rejection in practice
  means the CRM-side config needs a human, not that the message is worthless.
- Messages are **batched into sessions**: `flushCrmSessions` waits
  `SESSION_GAP_MS` (10 min, `LSQ_SESSION_GAP_MINUTES`) of silence before posting
  one timeline activity for the whole exchange, rather than one per message.
- Activity code `210` = "Whatsapp chat logs". `204` = "Missed call by
  counsellor". `232` = "Owner Change".

### Inbound — LSQ → portal (the problem area)

LSQ tells the portal that a lead changed, so the portal can sync the contact,
hand the chat to the right counsellor, and start a nurture drip.

Two paths reach the **same** function, deliberately:

```
LSQ Automation --webhook--> /api/webhooks/leadsquared --+
                                                        +--> applyLsqLead()
stagepoll.ts --polls LSQ API--------------------------- +     (src/lib/lsqapply.ts)
```

`applyLsqLead` was extracted out of the webhook route specifically so the poll
and the webhook cannot drift. The route kept auth, parsing and HTTP shape; the
module holds every decision. Running both at once is harmless.

### Why the poll exists at all

**LeadSquared has no API for creating an Automation.** It is UI-only. The 79
tools in the LSQ MCP server cover leads, activities, tasks, opportunities, users
and appointments — nothing that creates an Automation. So a feature that depends
on a webhook sits finished and unused until somebody with console access builds
one by hand. `src/lib/stagepoll.ts` asks LSQ directly instead:
*"which leads are on the hand-off stage and were modified since I last looked?"*

---

## 2. File map

### Core

| File | Lines | What it is |
|---|---|---|
| `src/lib/leadsquared.ts` | 1941 | The LSQ API client: leads, activities, fields, tasks, stages, attribution |
| `src/lib/lsqwebhook.ts` | 112 | Pure parser. Normalises LSQ's three payload shapes into one `LsqEvent` |
| `src/lib/lsqapply.ts` | 242 | What a lead change **does**. Single source of truth for both paths |
| `src/lib/stagepoll.ts` | 279 | Polls LSQ for stage changes, because there is no Automation API |
| `src/app/api/webhooks/leadsquared/route.ts` | 119 | Auth + HTTP shape only |

### The counsellor-facing button

| File | Lines | What it is |
|---|---|---|
| `src/app/api/crm/rnr-nudge/route.ts` | 221 | The "Send WhatsApp" button on the LSQ lead page |
| `src/lib/rnrnudge.ts` | 132 | Pure decision: Message A, Message B, or nothing |
| `src/lib/crm.ts` | 62 | Auth for `/api/crm/*` — two callers, two credentials |
| `src/lib/crmcors.ts` | 68 | CORS allowlist. **Not optional** — see §3 |
| `src/lib/querytoken.ts` | 55 | Recovers a credential from a query string LSQ mangled |
| `src/lib/loosejson.ts` | 76 | Recovers a JSON body LSQ mangled |
| `src/lib/inboundprobe.ts` | 252 | Records every inbound attempt, **including refusals** |

### The RNR campaign (Ring No Response)

| File | Lines | What it is |
|---|---|---|
| `src/lib/rnrseed.ts` | 336 | Nine templates + a four-week schedule, written down once |
| `src/lib/rnrtaps.ts` | 283 | What a tapped button means. The **label** is the routing key |
| `src/lib/rnrreplies.ts` | 281 | What the lead hears back the moment they tap |
| `src/lib/rnrhandoff.ts` | 242 | Carries out the plan a tap produces. All best-effort |
| `src/lib/leadtokens.ts` | 281 | Resolves `{first_name}`, `{course}`, `{min_ctc}` per lead |

### Drips

| File | Lines | What it is |
|---|---|---|
| `src/lib/crmdrips.ts` | 62 | Shared rules for stage drips and lead-score drips |
| `src/lib/stagedrips.ts` | 36 | The stage-shaped face of `crmdrips` |
| `src/lib/leadwelcome.ts` | 75 | Form lead → approved template + arm a flow |

**120 files** reference LSQ in total. Tests live in `src/lib/__tests__/` — about
30 of them are LSQ-specific (`lsqwebhook`, `lsq-attributes`, `lsq-lead-columns`,
`lsq-leads-on-stage`, `lsq-pause`, `lsq-set-field`, `leadsquared-*`, `crmcors`,
`crmauth`, `querytoken`, `loosejson`, `rnr-*`, `stagepoll`, …).

### Environment variables

Names only — never print a value, and never paste one into a ticket or a
screenshot that shows the address bar.

```
LSQ_ACCESS_KEY  LSQ_SECRET_KEY  LSQ_API_HOST  LSQ_ACTIVITY_CODE
LSQ_WEBHOOK_SECRET  LSQ_STAGES  LSQ_TASK_CATEGORY  LSQ_AUTOCREATE_LEADS
LSQ_SESSION_GAP_MINUTES  LSQ_CAPTURE_RESOLVE_MS  LSQ_DRIP_LOG_MAX
LSQ_WA_HANDLE_FIELD  LSQ_IG_HANDLE_FIELD  LSQ_RNR_RESPONSE_FIELD
CRM_API_KEY  CRM_PANEL_TOKEN  CRM_QUERY_TOKEN  CRM_CORS_ORIGINS
```

**`LSQ_ACCESS_KEY` contains a `$`.** Escape it as `\$` in `.env.local`
(dotenv-expand) but use a **plain `$`** in Vercel. A backslash in Vercel gives a
401 and a silently failing sync.

---

## 3. What LeadSquared actually does

These cost real time to discover. Each one made a correct configuration look
broken.

### Its "Call an API" lead action runs in the counsellor's **browser**

Not on their server. A perfectly configured button fails with `Failed to fetch`
and **nothing whatsoever reaches us** — the browser asks our endpoint whether
`app-in21.leadsquared.com` may call it, gets no answer, and refuses to send. No
request, so nothing in any log.

Fixed in `crmcors.ts`. The origin is an allowlist
(`/^https:\/\/[a-z0-9-]+\.leadsquared\.com$/i`), **never `*`** — this endpoint
sends WhatsApp messages.

### It mangles the query string

`?token=<value>` does not arrive as typed. The `=` is encoded somewhere between
the config box and the wire, so the whole `token=<value>` string arrives as a
parameter **name** with an empty value:

```js
new URL("https://x/a?token%3Dabc").searchParams.get("token")  // → null
new URL("https://x/a?token%3Dabc").searchParams.entries()     // → ["token=abc", ""]
```

Fixed in `querytoken.ts`. Shared by `crm.ts` and `apikeys.ts` — a test asserts
`crm.ts` calls the helper and no longer parses the query itself.

### It mangles the body the same way

The JSON body is escaped as though it were a string — every `"` becomes `\"`,
every newline a literal `\n` — and then sent **without the enclosing quotes**.
The result is neither valid JSON nor a valid JSON string:

```
{\n  \"phone\": \"+91-8368872108\",\n  \"course\": \"\"\n}
```

Fixed in `loosejson.ts`. Recovery is tried **only after** a normal parse fails,
so a well-formed body is never touched. Note the ordering subtlety: step 1 must
unwrap a `string` result, because a double-encoded body *succeeds* at
`JSON.parse` and would otherwise return the inner text as the payload.

There is nothing for an operator to fix here. The configuration is correct in
the box; the damage happens between the box and the wire.

### Field and schema facts

- **`ProspectStage`'s display name is "Contact Stage".** Searching the UI for
  "stage" does not find it under the name the API uses.
- **`ProspectID` and `mx_Lead_Score` are not mail-mergeable.** They cannot be
  used as `@{Lead:…}` tokens in an action body.
- **`mx_Course` does not exist.** The real fields are `mx_Course_Interested`
  and `mx_Course_Suggested`.
- **Field types:** a `Textbox` caps at **256** characters; a `TextArea` allows
  **1000**. Changing the cap requires changing the render type as well.
- **Reads lag writes.** Allow ~40 seconds before trusting a read-back.
- **A merged lead kills a buffered `lead_id`** — the push then fails in exactly
  the same way a bad event code does. See `crm-stale-lead-id.test.ts`.

### Destructive endpoints — be careful

`CustomActivity/Delete` is a **GET** and deactivates an activity *type* by code
alone. LSQ reports bad input as HTTP 500 or 200. Use read endpoints only unless
a human has explicitly approved the write.

### PostgREST (our own side)

**Every response is capped at 1,000 rows** and `.limit(50000)` does not raise
it. This has bitten six places. A bare `SELECT` claim once re-sent 1,739
duplicate templates — queue claims must be atomic.

---

## 4. Current live state (measured 12 October 2026)

### `wa_settings`

```
lsq_stage_poll = {"mode":"observe","stage":"","enabled":false,
                  "maxPerRun":50,"watermark":null,"burstAlarm":200}
stage_drips    = []
lsq_paused     = false
ai_replies     = {"enabled":false}
welcome        = {"enabled":true, …}
away           = {"enabled":true,"startHour":10,"endHour":19,"tzOffsetMinutes":330}
flow_nudge     = {"enabled":true, …}
lead_welcome   = {"enabled":true,"trigger":"created",
                  "templateName":"signup_followup",
                  "flowId":"6a109a23-ed92-4028-bbab-cafbac9156c8"}
```

### Counts

| Thing | Count |
|---|---|
| `contacts` | 3,102 |
| contacts carrying `lsq_stage` | **12** |
| contacts carrying `lsq_owner_email` | **12** |
| `wa_conversations` | 4,067 |
| conversations with `bot_enabled = false` | **1,583** |
| `wa_ad_flow_triggers` | **0** |
| `wa_sequence_enrollments` | 7 |
| `wa_crm_sync` backlog | 0 |
| `wa_crm_session` buffered | 8 |

### Channels — 10 of 17 are `manual`

```
full    Organic            manual  Abhishek      manual  Jahnabi
full    PPC SM             manual  Arup          manual  Kushal
full    AnalytixLabs       manual  Devaki G      manual  Pooja rawat
full    AnalytixLabs LLP   manual  Divesh        manual  Pooja Rawat 2
full    analytixlabs.co.in manual  Gaurav        manual  Pooja Singh
full    Gaurav pandey
full    @gaur_avpandey80
```

**`mode: "manual"` means a counsellor's line: no AI, no flow, no welcome, no
sequence and no follow-up ever fires on it.** That is by design.

### Flows — 3 on, none reachable

```
ON   AnalytixLabs — PPC Post-Form Qualifier   keyword=NULL
ON   AnalytixLabs — Main Chatbot              keyword=NULL
ON   Analytixlabs-Signup up Flow              keyword=NULL
off  AnalytixLabs — GenAI Masterclass Form    keyword=NULL
off  catalog testing                          keyword=NULL
```

### Sequences — all six are `trigger=manual`, all on one channel

```
RNR follow-up
RNR follow-up (TEST — minutes, not days)
RNR drip live test (one step)
RNR drip full test (hourly)
Drip engine proof (text, 4 steps)
RNR full library test — all 9 templates (Priyesh only)
```

### Inbound probe — proof of what is reaching us

```
inbound_probe:lsq_webhook  seen=6    last 2026-10-12T05:27Z
                           shape={After,Before,Current}  status=200
                           reason="ok · stage=Test"
inbound_probe:rnr_nudge    seen=211  last 2026-10-12T07:11Z
                           shape={name,phone,leadId,counsellor,course:false}
                           reason="A WhatsApp message already went to this lead today…"
```

**Both inbound paths work.** The webhook authenticates, parses the
`Before/After/Current` shape and returns 200. The button authenticates, parses
the mangled body and reaches the decision logic. Roughly 190 of the 211
`rnr_nudge` hits are junk 401s from debugging and should be reset.

---

## 5. The blockers

Ordered by what unblocks the most. Each says plainly whether code can solve it,
because three of these cannot be solved from a keyboard.

### B1 — The hand-off stage has no name *(human-gated — Dhaval)*

`lsq_stage_poll.stage = ""` and `stage_drips = []`. Nothing can enrol anybody,
because nobody has decided which LSQ stage means *"stop calling, start the
drip"*.

The recommendation on the table is **`Not Reachable`**, not `RNR` — `RNR` is
used loosely by the team and would catch leads still being called.

Everything downstream is finished and waiting on this one string. **No code
change will move it.** Until the stage is named:

- the poll cannot be pointed anywhere,
- the LSQ Automation still points at a stage literally called `Test`,
- `stage_drips` has no row to add.

### B2 — The poll is disabled and in observe mode *(blocked by B1)*

`{"mode":"observe","enabled":false}`.

Both rails are there deliberately. `mode` defaults to `observe`, and **anything
not literally `"apply"` observes** — a fail-safe added after an incident
described in §7. Seeding means the first pass enrols nobody. `maxPerRun: 50`
caps a run and the watermark advances only as far as it actually processed.
`burstAlarm: 200` trips on an implausible batch.

Sequence once B1 lands: set `stage`, run in **observe** and read `lastObserved`
and `lastCandidates`, confirm the candidates look right, *then* flip to `apply`.

### B3 — `mx_RNR_DRIP_LOGS` is still 256 chars / Textbox *(human-gated)*

Drip log writes get truncated. The field needs **TextArea / 1000**, which is
what every other long field in the instance uses (`mx_Chat_Transcript`,
`mx_Remarks`, `mx_conv_form`, `mx_Zoom_Join_URL` all hold 1000).

A save was attempted and **did not take** — the field still reads
`MaxLength=256, RenderType=Textbox`. Both properties have to change together.

Code-side mitigation already exists: `DRIP_LOG_MAX` in `src/lib/driplog.ts`
**defaults to 256**, so we truncate cleanly on our side rather than having LSQ
reject the write. Once the field is actually resized, raise it by setting
`LSQ_DRIP_LOG_MAX=1000` in Vercel — 256 is about six lines of log.

### B4 — `CRM_PANEL_TOKEN` needs rotating *(security, human-gated)*

It was fully visible in a screenshot, and it is **browser-readable by every
counsellor** by design — the Custom Lead Action calls from their browser, and an
iframe `src` cannot carry a header, so the panel is reachable as
`/crm/chat?phone=…&token=…`.

A secret in a query string ends up in Vercel and Cloudflare access logs, browser
history, and the `Referer` on the way out. `Referrer-Policy` covers the last of
those; **nothing covers the logs.**

The design question worth answering, and a real task for a coding agent: can the
panel exchange that long-lived query token for a short-lived, phone-scoped
session cookie on first load, so the thing in the URL stops being a standing
credential? `crm.ts` is 62 lines and the exchange point is obvious.

### B5 — WhatsApp flows never trigger *(code-solvable, and the live complaint)*

Reported 12 October: *"WhatsApp flow is not getting triggered."* A lead sent
three messages and received **no reply at all**.

Four independent causes, any one of which alone produces that:

1. **`ai_replies.enabled = false`** — no AI reply ever fires, so anything
   off-script gets silence. Off since at least 9 October. **Find out who turned
   it off before turning it back on.**
2. **`wa_ad_flow_triggers` has 0 rows** — `resolveFlowIdForAd`
   (`src/app/api/webhooks/whatsapp/route.ts:579`) returns null for every
   Click-to-WhatsApp click. No ad can ever start a flow.
3. **Every flow has `keyword = NULL`** — so the keyword path cannot start one
   either. Three flows are ON and **nothing routes anyone into them.**
4. **1,583 of 4,067 conversations have `bot_enabled = false`** — a counsellor
   replying from the WhatsApp Business app silences the bot on that chat
   permanently (`route.ts:139`).

Plus the structural factor: 10 of 17 channels are `manual`, where nothing fires
by design, and 30 of the last 41 inbound conversations landed on one.

The gating chain, in order, is in `src/app/api/webhooks/whatsapp/route.ts`:
`manual` is computed at 168 and returns at 534; `!conv.botEnabled ||
conv.status === "paused"` returns at 538; then burst coalescing; flow (579);
welcome; away; AI. The takeover that sets `bot_enabled = false` is at 139.

**The open question for a coding agent:** `bot_enabled = false` is currently a
one-way door — a human reply disables automation forever with no path back and
no visibility. Should it expire? Should the portal surface how many chats are in
that state? 39% of all conversations is not a takeover pattern, it is a leak.

Two related complaints in the same report are **not ours**: *"Call CTA lead
answered but not in the CRM"* and *"calls to the Call Asset number not
answered"* are a Google Ads call asset feeding their telephony integration
(there is an `mx_MCUBE_Display_No_type` field, so MCUBE). Nothing in that path
touches WhatsApp. *"Form CTAs are working fine"* is consistent — those post to
LSQ directly and bypass all of the above.

### B6 — Course data quality *(carried, needs a decision)*

`mx_Course_Interested` is **967 of 1,211 = `"66"`** — about 80% junk. Values
like `"66"` and `"Select"` are live in the field.

This is handled defensively rather than fixed: in the nudge route the course is
injected as an **attribute**, not passed straight through as a token, so it
still goes through `programmeFor`. Junk resolves to no programme and the send is
refused — rather than asking somebody about their *"66 enquiry"*. The contact's
own course wins when it has one.

`leadtokens.ts` keys its programme table on **what the CRM actually holds**, not
on the full programme names the message library uses.

### B7 — Missing template values *(human-gated — Tanvi)*

- min CTC for **Business Analytics** and **Data Science with GenAI**
- two job roles for the **Executive** programme

`leadtokens.ts` refuses to send rather than fill a blank, so the affected
templates simply do not go out.

### B8 — Unverified marketing claims in templates *(measured, needs sign-off)*

- "90%+ placement" and "40% hike" are **unsupported** — the site says
  "Upto 97%" and "Upto 200%".
- "21,000 learners" is confirmed, but on the homepage FAQ (July 2024), not the
  why-us page.
- min CTC is already correct for the three programmes the site states.
- Centres (Noida / Gurgaon / Bangalore) confirmed.

---

## 6. Open design questions worth a coding agent's time

The three blockers that are genuinely code problems, stated as questions:

1. **Can the stage drip start without any LSQ Automation at all?** The poll
   (B2) is the current answer, and it works, but it is a workaround for a
   missing API. Is there a trigger in LSQ that *can* be created through the
   API — a webhook on a different object, an activity-based rule — that would
   be less fragile than polling?

2. **Can `/crm/chat` stop carrying a standing credential in its URL?** (B4) The
   constraint is hard: an iframe `src` cannot carry a header. The exchange has
   to happen after the page loads.

3. **Should `bot_enabled = false` be permanent?** (B5) 1,583 conversations are
   in a state no UI reports and nothing clears.

---

## 7. Rules in force

Operational constraints from the owner. These are not suggestions.

- **Any write to LeadSquared outside the normal webhook flow goes through
  Dhaval first.**
- **Never delete production data without asking.** Stated directly: *"I don't
  want to delete anything, just to make it secure."*
- **Never print a secret that is already in use** into chat, a ticket, or a
  screenshot showing the address bar.
- **Pushing to `main` deploys to production.** There is no staging gate.
- **Never run `npm run build` while the dev server is running** — it corrupts
  the build. Use `npm run build:check`.
- **Check the exit code**, not just grepped output. A `grep | head -2` once
  truncated before "Failed to compile" and nearly shipped a lint error.
- `window.confirm` is **test-forbidden** — `confirm-dialog.tsx` is the only
  confirmation UI, `channel-label.ts` the only place a channel is named.
- **LSQ Type Filter rules (Dhaval's standing rules):** Source and Type Filter
  are set **on creation only**, **fill-if-empty**, and the Source is **never**
  rewritten. Paid WhatsApp leads get Source `PPC-whatsapp` and the page label in
  `mx_Type_Filter`.
- Prefer flagging uncertainty over guessing.

### The incident the fail-safes came from

The stage poll was enabled before observe mode had actually deployed. The deploy
check waited for `/api/admin/stage-poll` to stop returning 404 — but that route
already existed from an earlier commit, so the check passed instantly and the
poll ran in **apply** mode for two passes. It created 5 contacts and stamped 12
with `lsq_stage`. No messages went out, only because `stage_drips` was empty.

That is why `mode` now defaults to `observe`, why anything not literally
`"apply"` observes, and why the seeding pass enrols nobody. **A deploy check
must test for the new behaviour, not for a route's existence.**

---

## 8. How to verify things

```bash
npm run build:check          # never `npm run build` with the dev server up
npx vitest run src/lib/__tests__/lsqwebhook.test.ts
npx vitest run src/lib/__tests__/loosejson.test.ts
npx vitest run src/lib/__tests__/querytoken.test.ts
npx vitest run src/lib/__tests__/stagepoll.test.ts
npx vitest run src/lib/__tests__/crmcors.test.ts
```

The inbound probe is the fastest diagnostic for *"is anything reaching us?"* —
it records **refusals too**, which is the whole point: from inside the server,
"LSQ is not calling", "LSQ is calling with the wrong secret" and "LSQ is calling
the wrong URL" otherwise look identical. Read it at
`/api/admin/inbound-probe`, or query `wa_settings` for keys beginning
`inbound_probe:`.

`docs/lsq-webhooks.md` documents the inbound webhook contract for whoever
configures it inside LeadSquared.

### Relevant recent commits

```
5254999  fix(crm): accept the body LeadSquared actually sends
9c84256  feat(crm): show WHY a body would not parse, without reading it
9efb37f  fix(crm): put the mangled-token shim where the request is actually checked
f9b149e  fix(crm): LeadSquared's button sends the token where we were not looking
52a3225  CORS for the lead-grid button
cba68a8  drips respect the daily cap; owner sync only on an actual change
aefcc1b  inbound probe
7bd34bc  extract applyLsqLead
```
