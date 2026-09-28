# Two AIDA funnels, one engine

**Date:** 2026-09-28 · **Status:** approved conversationally, sections 4–6 written here first

## What this is for

Marketing and Sales both run a full Attention → Interest → Desire → Action
funnel, on different audiences, in different voices. Today neither runs at all:
there is one test sequence, no stage drips, no score drips, and every pipeline
stage has a null `on_enter_sequence_id`.

The ask was two separate systems, simple to set up, with the hard parts in the
backend. This delivers separation where it is visible — separate journeys,
separate senders, separate template sets, a counsellor sees only Sales — over a
single engine, so the 24-hour rule, opt-outs and window checks are written once
and are correct in both lanes.

**Rejected:** two genuinely separate features with their own tables and code
paths. It is the most literal reading of "separate system" and it means two
engines to fix every bug in, and two places for the 24-hour rule to be got
wrong. Separation the user can see does not require separation the maintainer
has to keep in step.

**Not a handover model.** A lead is in one lane at a time, decided by whether a
counsellor owns it. There is no stage at which Marketing passes a warm lead to
Sales inside this system; LeadSquared already owns that.

## 1. Data model

`wa_sequences` gains two nullable columns and nothing else:

| column | values | meaning |
|---|---|---|
| `team` | `marketing` \| `sales` | which lane owns this journey |
| `aida_stage` | `attention` \| `interest` \| `desire` \| `action` \| `retention` | the job this journey does |

Both nullable on purpose. The one existing sequence has neither, and a NOT NULL
would force a guess about which lane a test sequence called "Cart Abandoned"
belongs to. Unfiled sequences show as *Unassigned* and behave exactly as they do
today.

`team` reuses `TEAMS` from `teams.ts` rather than a new enum. `ops` and `api`
are accepted by the constraint but not offered in the picker — ops journeys are
a later question and an api number has no human inbox to run a funnel from.

No new tables. Stage-drip and score-drip maps already live in `wa_settings`.

## 2. Which funnel a lead is in

```
leadLane(phone):
  contact has an lsq_owner attribute  ->  "sales"
  otherwise                           ->  "marketing"
```

One function, and it is the only place the question is answered — the same
discipline as `visibleChannelIds()`, so there is one rule to audit rather than
one per call site.

Evaluated at **enrolment**, not at send. `enroll()` refuses when the sequence's
team does not match the lead's lane, so a marketing nurture cannot reach an
assigned lead no matter which trigger fires it.

Why enrolment rather than send: a send-time check would leave an enrolment
sitting in the queue accumulating skipped steps, which reads on the monitor as a
broken sequence rather than a lead who moved on.

**The one cross-lane rule.** When LeadSquared reports an owner change, every
marketing-lane enrolment for that lead stops. Not a handover — a stop. A
counsellor is now talking to them personally, and a mass nurture arriving
alongside that conversation is what makes automation feel cheap. Sales-lane
enrolments are untouched: being reassigned from one counsellor to another is not
a reason to abandon the nurture.

Unassignment (owner removed) does **not** move the lead back to marketing
automatically. Losing an owner is usually a CRM edit, not a decision to start
mass-nurturing someone a human was just handling.

## 3. Sender and templates

```
laneSender(team)    -> the channel tagged with that team
laneTemplates(team) -> templates approved on THAT sender's WABA
```

This is where the hidden complexity goes.

All 88 approved templates sit on one WABA (PPC SM); the ten counsellor numbers
have zero. A step landing outside the 24-hour window must be an approved
template, and templates cannot cross WABAs — so a journey attached to a number
without the template delivers step 1 and silently skips the rest.

Filtering the picker to the sending number's own WABA makes that unchoosable
rather than merely warned about.

When a team has several tagged numbers, the one marked default for the team
wins. When it has none, the sequence cannot be saved and the message names the
team that needs a number — rather than falling back to the env default, which is
how a journey ends up sending from a number nobody expected.

**Known setup gap:** no channel is tagged `marketing` today. Organic and PPC SM
are both `api`. One needs retagging or the marketing lane has no sender. This is
a decision for the business, not a default this code should pick: retagging PPC
SM also changes who sees it in the inbox.

## 4. The setup screen

Two fields added to the sequence editor, above the trigger picker:

- **Which team runs this** — Marketing or Sales. Sets the sender, the template
  list and who can see it.
- **What job it does** — the five AIDA stages, each with a sentence. Attention:
  *get a stranger to start a conversation.* Desire: *make them want it — proof,
  outcomes, urgency.* The stage is documentation and filtering, not behaviour;
  nothing branches on it.

The Sequences list groups by team, with the AIDA stage as a chip, so the gaps
are visible: a Sales lane with no Desire journey is the thing this whole audit
found, and it should be readable at a glance rather than reconstructed.

Everything else stays where it is. No WABA, window or ownership concept appears
on screen.

## 5. Guardrails

| Situation | Behaviour |
|---|---|
| Lead's lane ≠ sequence's team | `enroll()` refuses, reason recorded |
| Team has no tagged number | Save refused, message names the team |
| Template not on the sender's WABA | Not offered in the picker |
| Step lands past 24h and is not a template | Warned in the editor (already shipped) |
| Lead opts out | Not enrolled — and, separately, opt-outs must start being checked at *send* time too, which is an open defect |
| Owner assigned mid-drip | Marketing enrolments stop; sales untouched |
| Unfiled legacy sequence | No lane check, behaves exactly as today |

## 6. Testing

Pure functions first, because the value is in what they refuse:

- `leadLane` — owner present/absent/blank string, and that a blank owner
  attribute is not read as ownership.
- `enroll` lane guard — a marketing sequence refuses an assigned lead; a sales
  sequence refuses an unassigned one; an unfiled sequence refuses nobody.
- Owner-change stop — stops marketing enrolments, leaves sales ones alone, is
  idempotent on a replayed webhook.
- `laneSender` — one number, several numbers, none.

Mutation testing on each: the guard is the feature, so a guard that can be
removed without a test failing is not built.

## Out of scope

Per-counsellor sending (ten WABAs, ten approvals per template, again on every
edit), ops and retention journeys, and writing the actual Desire copy — which is
the real missing product and a separate piece of work.
