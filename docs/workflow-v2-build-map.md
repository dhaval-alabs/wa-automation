# ALABS Connect × LeadSquared — Workflow v2 Build Map

**Companion to:** "ALABS Connect × LeadSquared: Counselor WhatsApp Workflow, Version 2 (13 Jul 2026)"
**Status date:** 17 Jul 2026 · **Portal:** waba.analytixlabs.co.in
**Legend:** ✅ built & live · ◐ built, activation pending · ⏳ external dependency · ✎ not built (candidate follow-up)

Everything in the v2 workflow doc, mapped to where it lives in the portal.

---

## 1. Channel and number model

| Doc requirement | Status | Where to access |
|---|---|---|
| Central number runs lead-capture bot, AI/chat flows, drip campaigns | ✅ | Automatic on the primary number. Flows: **Flows** tab · AI: **AI Hub** tab |
| Counselor numbers: 1:1 + templates only — **no AI, no drip, no bot flows** | ✅ | **Settings → WhatsApp numbers → Edit → "manual (counselor line)"**. Manual mode disables every automation on that line while keeping Live Chat + CRM logging |
| Multi-number without AI firing on every line | ✅ | Per-number **AI persona** and **Knowledge** selectors in the same channel editor; per-number mode |
| Social / web-chat / FB / IG capture → details pushed to LeadSquared | ✅ | Capture flows in the **Flows** tab; each channel configured in its own tab |

## 2. Counselor workflow (doc steps 1–4)

1. **Lead arrives in LSQ, owner assigned → portal follows automatically.**
   ✅ The LeadSquared → portal webhook creates/updates the contact (stage, owner, source stamped) and auto-assigns the WhatsApp conversation to the counselor whose portal email matches the LSQ owner email.
   *Access:* nothing to click — maintain counselor emails in **Settings → Team**. Setup reference: `docs/lsq-webhooks.md`.

2. **Counselor engages from the portal.**
   ✅ **Live Chat** tab; assignee filter shows each counselor their own leads.

3. **Two one-click sends: post-conversation follow-up & RNR.**
   ✅ Canned template buttons in the **Live Chat composer**. The RNR button can flip the LSQ lead stage to RNR in the same click.
   *Configure:* **Settings → Canned templates** (per WABA; uses Meta-approved templates only).

4. **Every action written to the LeadSquared activity log.**
   ✅ Every portal send (canned, manual, bot, campaign) and every lead reply is pushed to the LSQ activity timeline. A retry queue re-delivers on CRM hiccups so entries are not lost.
   *Monitor:* **Settings → System health → "LeadSquared sync queue"** (pending / dead counts).
   This is the core requirement — management reads the follow-up trail directly in LeadSquared; sends from personal phones are exactly what this replaces.

## 3. Search-lead automation (bot auto-triggers on arrival)

✅ Achievable today: map the fresh-lead stage to an outreach sequence whose first step is the approved intro template. The webhook delivers the lead the moment LSQ logs it; the drip fires immediately, from the central number.
*Access:* **Sequences tab → Stage drips** (the rule) + a sequence whose step 1 is the capture/intro template.

## 4. Drip campaigns (doc: "next phase")

✅ Already built. LSQ-stage-driven sequences: a stage change in LeadSquared enrolls the mapped sequence and stops other stage-managed ones; replayed webhooks are harmless.
*Access:* **Sequences** tab — build sequences, then map stages in the **Stage drips** panel (first targets per doc: `RNR → re-engagement`, `Masterclass → nurture`).

## 5. Engineering constraints (doc list)

| Constraint | Status | Notes / access |
|---|---|---|
| 24-hour window — only approved templates outside it | ✅ | Canned messages are Meta-approved templates. Draft & submit intro / RNR / follow-up in the **Templates** tab (~1 day per Meta approval) |
| Coexistence liveness (~13-day app-open rule) | ◐ | Detection: **Settings → System health** checks every number hourly and WhatsApps the alert phone when a number degrades. A proactive "open your app" counselor nudge is a candidate follow-up ✎ |
| Per-number quality rating | ✅ | Per-number status/quality pills in **Settings → System health**; a shaky counselor number never affects the central number |
| Multi-number architecture without AI everywhere | ✅ | Resolved in-house — see §6. **Periscope vendor evaluation can be closed** |

## 6. Counselor number onboarding (coexistence)

◐ Built: **Settings → WhatsApp numbers** gets two connect buttons —
- **Connect with Facebook** — onboard a brand-new number straight onto the platform.
- **Connect existing app number** — coexistence: the counselor scans a QR from their WhatsApp Business phone app; the app and its chats keep working, and the number appears in the portal (manual mode, never the broadcast default). Replies sent from the phone app show in Live Chat and are logged to LSQ.

Activation gates (engineering): deploy of the latest build + Meta app approval of the Embedded Signup configuration — steps in `docs/coexistence.md`. Direction is app → API only (a pure-API number can't gain the phone app), which matches the pilot-one-counselor-first plan.

## 7. Open items from the doc — status

| Item | Status |
|---|---|
| LSQ plan supports webhook/automation path | ✅ endpoint live + per-automation secret; recipes in `docs/lsq-webhooks.md` |
| Template set drafted & submitted to Meta (intro, RNR, follow-up) | ⏳ submit via **Templates** tab; only item with an external clock |
| Coexistence: in-house vs vendor (Periscope) | ✅ built in-house — close the item |
| Pilot counselor + rollout order | business decision; platform supports one number at a time |
| Confirm Periscope vendor | moot |

## 8. Built beyond the doc

- **OTP service** — website login codes over WhatsApp, per-number routing (**Settings → OTP card**, snippet generator included).
- **System health + alerting** — hourly checks (tokens, webhook subscriptions, cron, CRM queue) with WhatsApp alerts to the configured phone.
- **Editable no-reply nudges** — the default flow's follow-up copy/timing (**Settings → Flow no-reply nudges**).
- SaaS mirror of the entire stack for future tenants.

## 9. Demo script (Sabrish: portal ↔ CRM connectivity)

1. In LSQ, change a test lead's **owner** to a counselor → the conversation in **Live Chat** auto-assigns within seconds; contact shows `lsq_stage` / `lsq_owner`.
2. Open the conversation, click the **RNR canned button** → the template sends from the portal and the send appears in the LSQ activity timeline; the lead stage flips to RNR.
3. Change the lead's **stage** in LSQ to a drip-mapped stage → the mapped sequence enrolls automatically (**Sequences** tab shows the enrollment) and step 1 goes out from the central number.
4. Show **Settings → System health** — the operational view: per-number status, webhook, cron, and CRM sync queue.
