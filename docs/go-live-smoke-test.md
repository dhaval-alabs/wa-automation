# Go-Live Smoke Test — On-the-Ground Runbook

**Portal:** waba.analytixlabs.co.in · **Time needed:** ~40 min (plus a 10-min wait in step 6)
**You need:** admin portal login · your own phone on WhatsApp · access to LeadSquared · one LSQ **test lead whose phone number is your own**.

**Ground rules**
- Use YOUR phone as the test lead everywhere. Never create leads through the LSQ API (live automations fire on them) — if you need a test lead, make it by hand in the LSQ UI.
- Sequences and canned buttons send REAL WhatsApp messages — point drip rules at a harmless test sequence while testing.
- Anything you toggle for a test (manual mode, drip rules), flip back at the end. The checklist reminds you.

**Preflight — confirm once before starting**
- [ ] Supabase migrations applied: internal `0060`–`0063`
- [ ] Vercel envs set + redeployed: `LSQ_WEBHOOK_SECRET` (+ the same value in the LSQ automation header)
- [ ] Meta App Dashboard: webhook field `smb_message_echoes` subscribed (`messages` still on; plain `message_echoes` OFF)
- [ ] The 3 LSQ automations are live (per `docs/lsq-webhooks.md`)
- [ ] Meta-approved templates exist for the canned messages (intro / RNR / follow-up)

---

## Step 1 — System health: is the plumbing alive?
**Do:** Settings → **System health** → press **Re-check**.
**Expect:** every number shows *Meta token & number* **OK** and *webhook subscription* **OK**; *Cron* **OK** (invoked ≤10 min ago); *LeadSquared sync queue* `0 pending · 0 dead`.
**If not:** a red token pill = dead/expired access token (replace in Settings → WhatsApp numbers). Red webhook pill = app unsubscribed from that WABA (Meta App Dashboard). Cron red = check the GitHub Actions pinger / Vercel cron.
- [ ] PASS

## Step 2 — Inbound + alert channel: the "hi" message
**Do:** save your number in **ALERT WHATSAPP** (format `91XXXXXXXXXX`) → Save. Then from that phone, WhatsApp **"hi" to the primary number**. Wait ~2 min, press **Re-check**.
**Expect:** *Inbound webhooks* flips WATCH → **OK** ("last inbound message X min ago"). Your "hi" also opens Meta's 24-h window so future failure alerts can reach you. The bot may auto-reply — normal.
**If not:** no flip = inbound isn't reaching the webhook — verify the callback URL + `messages` field in Meta, then check Vercel logs for `/api/webhooks/whatsapp`.
- [ ] PASS

## Step 3 — Canned templates + CRM logging (the core requirement)
**Do:** open your conversation in **Live Chat** (created by step 2). Click the **RNR** canned button in the composer.
**Expect:**
1. The template arrives on your phone, sent from the same number the chat lives on.
2. Within ~1 min the send appears in the **LSQ activity timeline** of your test lead.
3. If the button is configured with a stage change → the lead's stage in LSQ flips to **RNR**.
**If not:** button missing = configure it in Settings → Canned templates (right WABA?). Send fails = template not approved on this WABA. No LSQ activity = check *LeadSquared sync queue* in System health (a `pending` count means it's retrying; `dead` means the LSQ key/config is wrong).
- [ ] PASS

## Step 3b — Website chat lead capture → CRM
**Do:** open the website widget (fresh browser/incognito), say "Hi", and complete the capture form with your **real 10-digit number** and a test email. Then, in a second fresh session, try an **invalid 8-digit number**.
**Expect:**
1. Real number: a contact appears in **Contacts** with the email/city attributes, the conversation carries the lead phone, and the lead + chat activity show in LeadSquared within ~1 min.
2. Invalid number: the bot **re-asks** ("that doesn't look right") instead of accepting it — it must NOT say "thank you" and move on.
**If not:** re-ask missing = deploy is older than the 17 Jul phone-validation fix. No CRM entry despite a real number = check *LeadSquared sync queue* in System health and the Vercel logs for `/api/widget/message`.
- [ ] PASS

## Step 4 — Manual mode (counselor line behavior)
**Do:** Settings → WhatsApp numbers → **Edit** a non-primary number → tick **manual (counselor line)** → Save. Text it from your phone.
**Expect:** message shows in Live Chat; **no bot/flow/welcome reply comes back**; you can still reply manually and fire canned buttons; the inbound is still logged to LSQ.
**Cleanup:** untick manual mode if that number should run automation.
- [ ] PASS · [ ] flipped back

## Step 5 — LSQ → portal: owner auto-assign
**Do:** in LeadSquared, change your test lead's **Owner** to a counselor whose email matches a portal team member (Settings → Team).
**Expect:** within seconds the Live Chat conversation shows that counselor as assignee; the contact carries `lsq_owner` / `lsq_stage` attributes. LSQ's automation report logs a **200** with `handled: true`.
**If not:** automation report shows 401 = secret mismatch (header vs `LSQ_WEBHOOK_SECRET`). 200 but no assignment = owner email has no matching **active** team member, or the member has no display name — the response's `note` field says which.
- [ ] PASS

## Step 6 — Stage drips (LSQ-stage-driven sequences)
**Do:** Sequences tab → **Stage drips** → map a stage (e.g. `RNR`) to a harmless **test sequence**. In LSQ, set your test lead's stage to that value.
**Expect:** the phone appears enrolled under that sequence (Sequences tab) and step 1 arrives on your phone per its delay. Change the lead to another mapped stage → old enrollment stops, new one starts. Re-saving the same stage = no duplicate sends.
**Cleanup:** remove/repoint the test drip rule.
- [ ] PASS · [ ] rule cleaned up

## Step 7 — Flow no-reply nudge
**Do:** Settings → **Flow no-reply nudges** — confirm the copy ("🔎 Still Have Questions?" at 10 min). From your phone, send a fresh message to the **primary** number, let the flow greet you, then **don't reply** for 10 minutes.
**Expect:** the nudge arrives on schedule (second one at its configured delay).
**If not:** nudges disabled in that settings section, or the conversation isn't sitting in an active flow (send something the flow responds to first).
- [ ] PASS

## Step 8 — OTP service
**Do:** Settings → **OTP card** → use the snippet generator's test call with your `x-otp-secret` (from env — never share/paste it anywhere public), targeting your phone with country code (`918368872108` style).
**Expect:** 4-digit code arrives from the number you picked in the per-number list; verify endpoint accepts it once and rejects a reuse.
- [ ] PASS

## Step 9 — Final health pass
**Do:** Settings → System health → **Re-check** one last time.
**Expect:** everything OK; *LeadSquared sync queue* back to `0 pending · 0 dead` (a brief pending count right after the tests is fine — it drains within minutes).
- [ ] PASS

---

## Not testable yet (expected — don't file as failures)
- **Coexistence connect buttons** (Settings → WhatsApp numbers) — awaiting deploy + Meta Embedded Signup config (`docs/coexistence.md`).
- **Phone-app echo → bot pause** — fires only once a coexistence number exists; the `smb_message_echoes` subscription is the prerequisite, not the test.
- **Health failure alerts** — no safe way to fake a dead token; the ⚠️ WhatsApp alert fires on real failures (hourly check). Step 2's "hi" is what keeps that channel deliverable.

## When something fails
Note the step number + screenshot (portal state, and the LSQ automation report row for steps 5–6), check the Vercel function logs for the matching route, and send the symptom to Priyesh. Every queue failure also self-reports in **Settings → System health**, so start there.
