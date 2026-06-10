# WhatsApp Broadcaster — Setup Guide

This gets the app from "login works" to "fully functional." There are two
external services to provision: **Supabase** (database + file storage) and the
**Meta WhatsApp Cloud API** (message sending). Everything else is already wired.

All secrets go in `.env.local` (gitignored). A working test file already exists
with placeholder Supabase/Meta values — replace those placeholders as you go.

---

## 1. Supabase — database + storage

Unlocks contacts, campaigns, templates, opt-outs, uploads, auto-sends.
**Without it, almost every admin feature errors.**

1. Create a project at https://supabase.com/dashboard (free tier is fine).
2. Wait for it to finish provisioning (~2 min).
3. **Run the schema.** In the dashboard → **SQL Editor** → **New query**, paste
   and run each migration in order:
   - [`0001_init.sql`](supabase/migrations/0001_init.sql) — contacts, opt-outs, campaigns, queue, send log, scheduled sends
   - [`0002_llm.sql`](supabase/migrations/0002_llm.sql) — conversations + message threads (AI assistant / inbox)
   - [`0003_kb.sql`](supabase/migrations/0003_kb.sql) — pgvector knowledge base + retrieval function
   - [`0004_attributes.sql`](supabase/migrations/0004_attributes.sql) — custom contact attributes
4. **Get the credentials.** Dashboard → **Project Settings** → **API**:
   - **Project URL** → `NEXT_PUBLIC_SUPABASE_URL`
   - **service_role** secret key (NOT the anon key) → `SUPABASE_SERVICE_KEY`
5. Paste both into `.env.local`:
   ```
   NEXT_PUBLIC_SUPABASE_URL=https://<your-project>.supabase.co
   SUPABASE_SERVICE_KEY=<service-role secret key>
   ```

> The storage bucket `wa-uploads` (for template header images) is created
> automatically on first upload — no manual step needed.

> ⚠️ The service_role key bypasses Row Level Security. It is server-only here
> (`src/lib/supabase.ts`) and must never reach the browser. Don't commit it.

---

## 2. Meta WhatsApp Cloud API — message sending

Unlocks actually sending templates and fetching your template list.
**Without it, sends return "WhatsApp credentials not configured".**

Prereqs: a Meta Business account, a WhatsApp Business Account (WABA), and a
phone number registered to it. Start at https://developers.facebook.com.

1. **Create / reuse a Meta app** with the **WhatsApp** product added.
2. **Phone Number ID & WABA ID:** Meta app → **WhatsApp** → **API Setup**.
   - "Phone number ID" → `META_WA_PHONE_NUMBER_ID`
   - "WhatsApp Business Account ID" → `META_WA_WABA_ID`
3. **Access token:** create a **System User** in Meta Business Settings with a
   token that has `whatsapp_business_messaging` + `whatsapp_business_management`
   scopes (prefer a long-lived / non-expiring system-user token over the
   24-hour temporary one). → `META_WA_ACCESS_TOKEN`
4. **App Secret:** Meta app → **Settings → Basic** → App Secret.
   → `META_WA_WEBHOOK_SECRET` (used to verify incoming webhook signatures).
5. **Verify token:** invent any random string; you'll paste the same value into
   Meta's webhook config in step 4 below. → `META_WA_WEBHOOK_VERIFY_TOKEN`
6. Fill `.env.local`:
   ```
   META_WA_ACCESS_TOKEN=<system-user token>
   META_WA_PHONE_NUMBER_ID=<phone number id>
   META_WA_WABA_ID=<waba id>
   META_WA_WEBHOOK_VERIFY_TOKEN=<any random string>
   META_WA_WEBHOOK_SECRET=<app secret>
   ```

> WhatsApp only allows **pre-approved message templates** for broadcasts.
> Create and submit them from the app's **Templates** tab (or in Meta →
> WhatsApp Manager) — only APPROVED templates send successfully.

---

## 2b. Google Gemini — AI auto-reply + knowledge base

Unlocks the AI assistant: grounded auto-replies, document embeddings, and the
in-portal "Test the assistant" box. **Without it, inbound messages are stored
but the bot escalates everything.**

1. Get an API key at https://aistudio.google.com/apikey (free tier works).
2. Fill `.env.local`:
   ```
   GEMINI_API_KEY=<your key>
   GEMINI_CHAT_MODEL=gemini-2.5-flash
   GEMINI_EMBED_MODEL=gemini-embedding-001
   LLM_BOT_ENABLED=true
   ```
3. After restart: admin → **AI Assistant** → add a business document to the
   knowledge base → use **Test the assistant** to verify grounded answers
   before any customer sees them.

> The embedding dimension is locked to 768 (`vector(768)` in `0003_kb.sql`).
> If you ever change `GEMINI_EMBED_MODEL` or the dimension, re-ingest all docs.

---

## 2b-ii. Knowledge Router — FAQ/cache/memory before RAG

Sits in front of the RAG pipeline and answers most messages without an LLM call:

1. **Conversation memory** — follow-ups ("tell me more") reuse the last FAQ.
2. **FAQ router** — in-memory index over `src/data/faq.json` (exact → phrasing →
   weighted keyword match). Serves `detailedAnswer` directly.
3. **Semantic cache** — `wa_semantic_cache` (pgvector); past RAG answers are
   reused when a new question is ≥0.92 cosine-similar. Global across users.
4. **RAG fallback** — unchanged `generateReply()`; its answers warm the cache.

- Toggle: `KNOWLEDGE_ROUTER_ENABLED=false` to always use RAG.
- Update FAQs: edit `src/data/faq.json` and redeploy (loaded at startup).
- Observability: `GET /api/admin/router/stats?days=7` → hit rates per layer,
  latency, estimated tokens saved. Raw events in `wa_router_events`.
- Migration: `supabase/migrations/0005_router.sql`.

---

## 2c. LeadSquared CRM — sales team messages leads on WhatsApp

Lets sales agents chat with a lead on WhatsApp **without leaving LeadSquared**,
and mirrors every WhatsApp message (lead / AI bot / agent) onto the lead's
LeadSquared activity timeline.

### App side (this repo)

Set in `.env.local` / Vercel:

```
CRM_API_KEY=<random 32+ chars>     # server-to-server: LSQ automations → POST /api/crm/send
CRM_PANEL_TOKEN=<random 32+ chars> # gates the embeddable /crm/chat panel
# Optional — timeline sync back into LeadSquared:
LSQ_ACCESS_KEY=<from LSQ My Profile → Settings → API and Webhooks>
LSQ_SECRET_KEY=<same page>
LSQ_API_HOST=https://api-in21.leadsquared.com    # your region's API host
LSQ_ACTIVITY_CODE=<event code>                   # see below

# ⚠ LSQ access keys often contain a `$` (e.g. u$rf…). In .env.local it MUST be
# escaped as `u\$rf…` or Next.js env expansion silently truncates it to "u".
# In the Vercel env UI, paste the raw value WITHOUT the backslash (no expansion there).
```

### LeadSquared side

1. **Chat panel (recommended)** — LeadSquared → Settings → Customization →
   **Lead Details → Custom Tab / Connector**, add an iframe/URL tab:
   ```
   https://<your-app>/crm/chat?phone=@{Lead:Phone,}&name=@{Lead:FirstName,}&agent=@{Owner:EmailAddress,}&token=<CRM_PANEL_TOKEN>
   ```
   Sales opens a lead → "WhatsApp" tab → sees the full thread and replies inline.
   Inside the lead's 24h window it sends free text; outside it, the panel asks
   for an approved template name (Meta policy).

2. **Automation / one-click send (optional)** — in any LSQ Automation add a
   **Webhook** action:
   - URL: `https://<your-app>/api/crm/send`
   - Method: POST, Content-Type: JSON, Header: `Authorization: Bearer <CRM_API_KEY>`
   - Body:
     ```json
     { "phone": "@{Lead:Phone,}", "name": "@{Lead:FirstName,}",
       "templateName": "your_approved_template", "templateParams": ["@{Lead:FirstName,}"],
       "agent": "automation" }
     ```

3. **Timeline sync (optional)** — LSQ → Settings → Customization →
   **Custom Activities & Scores** → create a custom activity named
   `WhatsApp Message`; copy its **event code** into `LSQ_ACTIVITY_CODE`.
   Every inbound/outbound WhatsApp message then appears on the lead's
   Activity History automatically.

### Behavior notes

- A CRM/agent send **pauses the AI bot** for that conversation (human took
  over). Re-enable it from the admin Team Inbox, or pass `"pauseBot": false`.
- Opted-out leads are refused with HTTP 422.
- All CRM messages appear in the admin Team Inbox thread, tagged with the agent.

---

## 3. Already configured (test values are OK)

These were set in `.env.local` for testing — keep or harden for production:

```
ADMIN_USER=admin@test.local
ADMIN_PASSWORD=test-password-123      # use a strong 20+ char password in prod
ADMIN_JWT_SECRET=<32-char random>     # rotate for prod
BROADCAST_API_KEY=test-broadcast-key  # bearer for server-to-server API
CRON_SECRET=test-cron-secret          # bearer guarding the cron endpoint
WA_DAILY_LIMIT=900                    # stay under your messaging tier
WA_SEND_CHUNK=80
```

---

## 4. Operational endpoints (production only)

- **Queue drain — `/api/cron/process-queue`**: sends queued recipients and due
  auto-sends. Schedule it (e.g. Vercel Cron, every minute) with the bearer:
  ```
  curl -H "Authorization: Bearer $CRON_SECRET" \
    https://<your-domain>/api/cron/process-queue
  ```
  Locally you can just run that curl by hand against http://localhost:3001.

- **Delivery webhook — `/api/webhooks/whatsapp`**: receives delivered/read
  receipts. In Meta → WhatsApp → Configuration → Webhooks, set the callback URL
  to `https://<your-domain>/api/webhooks/whatsapp`, the verify token to your
  `META_WA_WEBHOOK_VERIFY_TOKEN`, and subscribe to the `messages` field. Needs a
  public HTTPS URL (use a tunnel like ngrok for local testing).

---

## 5. Apply changes & verify

After editing `.env.local`, **restart the dev server** (env is read at boot):

```
npm run dev
```

Then sanity-check:

| Check | How |
|-------|-----|
| Login | Visit http://localhost:3001/login |
| Supabase wired | Open Contacts in the admin UI — should load (empty) without error |
| Templates wired | Open Templates — your approved Meta templates appear |
| Send works | Create a campaign to a test number you own and send |

If Contacts errors with "Supabase env not configured," the URL/key didn't load —
confirm the dev server was restarted and the values have no surrounding quotes.
