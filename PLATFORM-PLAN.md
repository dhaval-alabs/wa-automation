# Platform Plan — inspiration from AiSensy & Interakt

Research date: 2026-06-10. Sources: aisensy.com features/tutorials/help-center,
interakt.shop, G2/comparison reviews. Goal: make this internal tool as
self-explanatory and capable as the commercial platforms, without billing/multi-tenant
complexity.

## What the leaders do well

### AiSensy
- **Guided onboarding**: account → embedded Meta signup → display-name verification
  → first template → first campaign. Help-center quick-start collection mirrors the
  in-app checklist. Heavy handholding to first message.
- **Campaign funnel + smart retargeting** (their killer feature): every broadcast
  shows Sent → Delivered → Read → Replied → Clicked in real time, and you can
  one-click re-broadcast to a behavioral segment ("delivered but not read",
  "read but not clicked").
- Template approval tracking inside the dashboard (10min–1hr turnaround visible).
- Click-to-WhatsApp ads attribution.

### Interakt
- **Nav IA**: Inbox · Contacts · Campaigns ("Market") · Templates · Automation ·
  Commerce · Analytics · Settings — task-oriented, inbox first.
- **Shared team inbox depth**: filters (unassigned/open/resolved), agent assignment,
  labels, private notes, canned/quick replies, working-hours + away message,
  welcome message on first contact.
- **Drag-drop flow builder**: no-code chatbot flows for FAQs/lead capture/order
  tracking; claims ~80% query automation. WhatsApp Flows (native forms) for
  structured data collection.
- Auto-segmentation on customer events; Shopify-first commerce (catalog, cart
  reminders).

## What we already match or beat
- AI answers grounded in a knowledge base (neither does RAG this well)
- Knowledge Router (FAQ/cache/memory) — cost control they don't expose
- CRM deep-link (LeadSquared chat panel + timeline sync)
- Attribute segmentation, opt-out compliance, daily-cap quality protection

## Incubation roadmap (ranked by value ÷ effort)

### Phase 1 — usability (DONE 2026-06-10)
1. ✅ **Home tab with setup checklist** (AiSensy onboarding pattern):
   `/api/admin/system/status` probes every integration and shows
   green/amber steps with fix instructions + a 4-step "how to use" guide.

### Phase 2 — inbox parity (small, high value)
2. **Quick replies (canned responses)**: saved snippets table + picker in
   ThreadPanel and /crm/chat. ~½ day.
3. **Welcome + away messages**: settings (working hours, greeting text);
   webhook sends greeting on first-ever inbound, away message outside hours
   (both bypass the AI). ~½ day.
4. **Conversation labels + agent assignment**: `labels text[]`, `assigned_to`
   on wa_conversations, filter chips in inbox. ~1 day. (Full RBAC later.)

### Phase 3 — campaign intelligence (AiSensy's core)
5. **Campaign funnel view**: we already log sent/delivered/read per recipient
   in wa_send_log — render the funnel per campaign in History. ~½ day.
6. **Smart retargeting**: "Re-send to delivered-but-not-read" button on a
   campaign → builds recipient list from wa_send_log statuses → new campaign
   prefilled. ~1 day. Biggest marketing win available.
7. **Scheduled + recurring campaigns**: scheduling exists; add recurrence rule.

### Phase 4 — automation builder (large)
8. **Keyword auto-replies** (precursor to flows): "if message matches X → send
   template/text Y" rules table — covers most flow-builder use cases cheaply.
9. **Flow builder** (drag-drop, Interakt-style) only if keyword rules prove
   insufficient. Consider WhatsApp Flows (native forms) for lead capture.

### Phase 5 — growth surface
10. **Click-to-WhatsApp ads attribution** (referral payload already arrives in
    the webhook — log + report it).
11. **Opt-in widget / wa.me QR generator** page for the website.
12. **Multi-number support** once a second WABA exists.

## Explicitly NOT copying
- Billing/plans/conversation-credit metering (internal tool)
- Multi-tenant workspace switching
- Their generic GPT chatbot add-on (our RAG + router is stronger)
