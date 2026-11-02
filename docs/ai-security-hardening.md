# AI answer path — security hardening (2026-11)

What was audited, what was changed, what the tests prove and do not prove, how to operate it, and what is still open. Covers **Mindbird** (this repo). The personal SaaS (`alabs-connect-saas`) got the same pass. Its differences are in its own copy of this document.

Passing every test below does **not** prove the AI path is secure. The tests prove that the specific leaks found here are closed, and stay closed. Hallucination and prompt injection are reduced and contained, not eliminated.

---

## 1. How an answer is produced (traced, not assumed)

```
WhatsApp webhook ─▶ respondToConversation (assistant.ts)
   │  business = aiTenantId()  ← server tenant context, never input; none → refuse
   ├─ human-handoff request? ─▶ escalate
   ├─ standaloneQuestion (rewrite "fees?" → full question)
   ├─ routeMessage (router/index.ts)
   │     memory → static FAQ   ← company only
   │     → semantic cache      ← this business only
   └─ generateReply (llm.ts)
         retrieve (kb.ts) ─▶ kb_match_* (0117: business + 'ready' docs only)
         prompt = persona + rules + RUNTIME_POLICY + <knowledge-base>fenced</knowledge-base>
         tools: remember_customer (WhatsApp ids only), business's AI functions
         sanitizeOutbound ─▶ grounding firewall (deterministic)
   ─▶ send ─▶ deferred? escalate ─▶ audit ─▶ cache only if cacheable AND audited grounded
Instagram / Messenger / web chat: same generateReply, inline; replybackstop.ts on the cron.
```

## 2. Gap assessment

| # | Finding (verified in code) | Exploit | Sev | Fix |
|---|---|---|---|---|
| 1 | `router/faq.ts` serves the bundled AnalytixLabs `faq.json` (100 entries, phones, emails) to **every** business's WhatsApp customers; the memory layer replays FAQ follow-ups | Another business's lead asks "fees?" and gets AnalytixLabs' fees and phone numbers | Critical | FAQ + memory run for the company only; no business → router does nothing |
| 2 | KB search / answer cache / AI personas / AI functions had **no business filter**; isolation relied on RLS, which the company (service client) and any isolation-off deployment bypass | Company bot answers from other businesses' documents and cache, loads their AI functions (webhook URLs — exfiltration with customer data); `saveAgent` switched off every business's personas | Critical | Migration 0117 tenant-explicit search functions + ownership post-filter fallback; explicit `tenant_id` on every aihub query and write; `aiTenantId()` fails closed |
| 3 | KB, concepts, export, AI functions/agents/prompts/routing, grounding audits, test console: **no role check** | A member uploads/poisons/deletes knowledge, exports it all, or adds an AI function pointing at their server | High | `requireRoleAdmin` (403 before any data access); members see persona names only |
| 4 | Web-chat visitor id `web:<digits>` → `getContactByPhone(digits)` | Visitor id `919876543210` gets that customer's profile injected into the prompt, and `remember_customer` overwrites their email and syncs it to LeadSquared | High | Contact read/write only for WhatsApp identities, scoped to the business |
| 5 | Cache poisoning: audit is shadow-only (never gated the cache); a failed audit cached by default; tool/profile turns cached; no invalidation on KB change | One manipulated or personal answer replayed to every customer; corrected facts keep being served | High | Cache only `cacheable` replies (no tool, no profile, no media, firewall unchanged) **and** audit `grounded === true`; cache cleared per business on every KB change |
| 6 | Grounding firewall bypasses: suffix domain match (`evilanalytixlabs.co.in`); host-only URL match (`forms.gle/ANYTHING`); 8-TLD bare-link list; invented third-party emails pass; lakh/crore and Devanagari digits unseen; `rs` matched inside words; AnalytixLabs contact approved for all businesses | Phishing link or invented fee/email reaches the customer | High | Dot-boundary domains; host+path match (parent pages allowed); broad TLD list minus code extensions; only grounded, approved or customer-written emails survive; magnitude-normalised money; Indic digits; word-bounded markers; company contact only for the company |
| 7 | KB text and customer profile went into the system prompt unfenced, after the persona, with no data-not-instructions rule | Injected document text steers the model | High | `guard/fence.ts` (tag-escape and invisible-char safe) + versioned `prompts/runtime-policy.ts` placed after the persona |
| 8 | SSRF: DNS checked once, connection resolves again (rebinding); missing reserved ranges (TEST-NET, 198.18/15, IPv4-compatible/NAT64/6to4 IPv6); no timeout, size or type cap on URL ingest | KB URL or AI-function webhook reaches cloud metadata / internal hosts | High | Connect-time pinned lookup (undici Agent as dispatcher, verified on Node 22 and 24); ranges added; 15 s timeout; 5 MB streamed cap; HTML/text only |
| 9 | Retrieval served chunks of `processing`/`failed` docs and concept vectors (incl. superseded) from the document index; `replaceChunks` relied on column default for `tenant_id` | Half-ingested or retired text answered customers | Medium | 0117 filters `status='ready'`, `concept_id is null`; chunks take their document's tenant |
| 10 | Grounding deferral promised "our team will share…" but nobody was told | Customer waits forever | Medium | Abstention wording + chat escalated on every channel |
| 11 | Logs: router logged full phone + message text; webhook logged `from` | PII in log drains | Medium | Last-4 digits, no message text, firewall logs classes only |
| 12 | No upload/text size limits | Cost blow-up; retrieval flooding | Medium | 20 MB file, 1.5 M chars per document |
| 13 | No CI ran tests or typecheck | Regressions ship | High | `.github/workflows/ci.yml` |
| 14 | Temperature unset (Gemini default ≈1.0) | Variance | Low | 0.4 default, `GEMINI_CHAT_TEMPERATURE` (steadier, not "correct") |

**Conditional / not applicable:** there is no MCP or tool server in the reply path. The model's tools are a closed set: `remember_customer`, plus the business's own AI functions, which only POST to an admin-configured URL through `safeFetch`. Ask-your-data uses a closed, read-only tool set.

## 3. Threat model (short)

- **Assets:** each business's knowledge base, customers' profiles, conversation text, AI keys, the company's contact identity.
- **Actors:**
  - a customer, including an attacker typing into WhatsApp or the web widget;
  - a non-admin team member;
  - an admin of business A against business B;
  - a hostile document or URL ingested into the knowledge base;
  - a hostile DNS server or webhook host;
  - the model itself, wrong or manipulated.
- **Boundaries in code:**
  - business id from the server context only (`ai-tenant.ts`);
  - role checks before data access;
  - business-scoped SQL;
  - the closed tool set;
  - the deterministic firewall on every outbound AI text;
  - SSRF checks at connect time.
- **Not boundaries:**
  - the runtime policy;
  - the fences;
  - the audit model.

  These lower the rate of failure. They don't bound its impact.

## 4. Changes

- **New:**
  - `src/lib/ai-tenant.ts`;
  - `src/lib/guard/fence.ts`;
  - `src/lib/prompts/runtime-policy.ts`;
  - `supabase/migrations/0117_ai_tenant_scoped_retrieval.sql`;
  - `.github/workflows/ci.yml`.
- **Changed:**
  - `store.ts`: search functions, `replaceChunks`, contact helpers, `Conversation.tenantId`;
  - `kb.ts`: tenant search, size limits, `knowledgeChanged`, URL caps;
  - `router/index.ts` and `router/cache.ts`: company-only FAQ, tenant cache, invalidation;
  - `aihub.ts`: tenant on every query and write;
  - `llm.ts`: identity rule, policy, fences, temperature, contact scoping, `cacheable`, `deferredToTeam`;
  - `assistant.ts`: business check, cache gate, deferral escalation;
  - `guard/grounding.ts`;
  - `ssrf.ts`;
  - `router/metrics.ts`;
  - `kbpublish.ts`;
  - the Instagram, Messenger, widget and backstop reply points;
  - KB and AI admin routes: role checks.

**Migration 0117** is additive. It creates the `kb_match_*` and `semantic_cache_match` functions and backfills `kb_chunks.tenant_id` from each chunk's document. Until it is applied, the app uses the old functions plus an ownership post-filter. Isolation holds either way; search recall is lower until it runs.

## 5. Runtime prompt and config

- **Prompt:** `src/lib/prompts/runtime-policy.ts`, `RUNTIME_POLICY_VERSION` = `2026-11-02.1`. The version is logged with every `grounding_guard` line.
- **Abstention sentence:** "I couldn't verify this in the available knowledge base."
- **Env settings:**
  - `GEMINI_CHAT_TEMPERATURE` (default 0.4);
  - `GROUNDING_AUDIT` = `shadow`|`active`|`off`. The cache now needs an audit verdict, so with `off` the cache stops filling;
  - `GROUNDING_FIREWALL_STRICT` turns on the DATE and NUMBER classes;
  - `KNOWLEDGE_ROUTER_ENABLED`;
  - `LLM_BOT_ENABLED`.

## 6. Tests and evaluations (results 2026-11-02)

| Suite | Cases | Result |
|---|---|---|
| `ai-security-evals.test.ts`: hostile model output (13 leak cases, **0 disclosures**), grounded facts not over-blocked, abstention wording, fence escapes, prompt order, SSRF ranges | 53 | pass |
| `ai-isolation.test.ts`: business resolution, scoped search and fallback post-filter, cache scoping and invalidation, company-only FAQ, visitor-id identity | 17 | pass |
| `ai-routes-authz.test.ts`: member and lead get 403 on 18 handlers with zero data access; persona trimming | 39 | pass |
| `grounding.test.ts` (+9 bypass regressions), `ssrf.test.ts` (+3), `kbpublish`, `reply-backstop` (+1) | — | pass |
| **Full suite** | 3,793 | **3,793 pass** |
| `tsc --noEmit` | — | exit 0 |
| `npm run build:check` | — | pass |

**Mutation checks.** Each of these reintroduced bugs made the suite fail:
- removing the FAQ gate;
- removing the identity check;
- disabling the ownership post-filter;
- removing one route's role check.

**Live checks:**
- a real HTTPS fetch through `safeFetch` works;
- the connect-time lookup refuses `localhost`;
- Node 22 and 24 both honour the dispatcher.

**Not tested here:**
- live model behaviour under injection (the suites stub the model);
- migration 0117 against the real database;
- a real cross-tenant deployment with `MINDBIRD_TENANT_DB=on`;
- load and cost.

## 7. Operating it

- **Monitor:**
  - `grounding_guard` log lines (classes, policy version);
  - `grounding_audit` lines and the Grounding panel;
  - chats escalated with reason "could not verify";
  - KB documents in `failed`;
  - the CI status on `main`.
- **Incident: wrong or leaked answer.**
  1. Turn off AI replies (Settings), or set `LLM_BOT_ENABLED=false`.
  2. Purge that business's cache: `delete from wa_semantic_cache where tenant_id = '<id>'`.
  3. Fix or delete the KB document. Saving it clears the cache again.
  4. Set `GROUNDING_AUDIT=active` while investigating.
- **Incident: hostile AI function.** Deactivate it in AI Hub, check `wa_ai_functions` for that business, and rotate the receiving system's credentials.
- **Rollback:**
  - revert the commit;
  - 0117 needs no rollback (additive); to remove it, drop its five functions;
  - `GROUNDING_FIREWALL=false` remains as an emergency switch for over-blocking only.
- **Maintenance:**
  - a policy edit bumps `RUNTIME_POLICY_VERSION` and runs the eval suite;
  - every new leak gets a case in `ai-security-evals.test.ts`;
  - once every deploy reads the new functions, drop the old tenant-less `match_*` functions in a later migration.

## 8. Remaining risks and setup dependencies

**Setup (yours):**
1. Apply migration 0117.
2. After deploy, purge the existing answer cache once: `delete from wa_semantic_cache;`. Entries written before this change were not gated.
3. Confirm whether production runs `MINDBIRD_TENANT_DB=on`.
4. Make the CI check required in branch protection for `main`.

**Open risks:**
- **Knowledge the business uploads is trusted.** A planted link or fee inside an admin's document passes the firewall. Admin-only upload is the control. There is no injection scan at ingest.
- **A fee with no currency word** ("it's 45000") is unchecked unless `GROUNDING_FIREWALL_STRICT=true`.
- **Policy and guarantee claims** are checked only by the audit, which runs in shadow mode by default.
- **No citations:** retrieval does not return sources to the customer.
- **Company-context reads outside the AI path** are still unfiltered on the service client. Examples: `getSetting` and the KB admin list, retag and reprocess by id.
- **AI cost controls:**
  - no rate limit on the webhooks;
  - the budget counts calls, not tokens, and fails open.
- **Data handling:**
  - router events and audits have no retention job;
  - export and erasure miss the cache, memory and audits;
  - erasure misses the storage bucket.
- **Uploads:** the 20 MB cap is the only guard against decompression bombs in DOCX or PDF.
