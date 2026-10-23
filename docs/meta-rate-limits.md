# Meta Graph API rate limits: app-level (platform) vs Business Use Case (BUC)

Researched 2026-10-23 for app "ALabs WABA Organic" (App ID 2211203386300294), whose App Dashboard shows "Application Rate Limit: 86% of limit used".

Sources are Meta's own developer documentation only. Quotes are verbatim; long sentences are quoted in pieces joined with "...". Where a statement is my inference rather than Meta's text, it says **Inference**. Empirical observations are the ones supplied with the research brief, not re-tested.

Source key (referenced below):

- [GRL] Graph API, Rate Limits: https://developers.facebook.com/docs/graph-api/overview/rate-limiting
- [GERR] Graph API, Handling Errors: https://developers.facebook.com/docs/graph-api/guides/error-handling
- [BATCH] Graph API, Batch Requests: https://developers.facebook.com/docs/graph-api/batch-requests
- [FE] Graph API, Field Expansion: https://developers.facebook.com/docs/graph-api/guides/field-expansion
- [WH] Graph API, Webhooks: https://developers.facebook.com/docs/graph-api/webhooks
- [DASH] App Dashboard: https://developers.facebook.com/documentation/development/create-an-app/app-dashboard
- [WAABOUT] About the WhatsApp Business Platform (Throughput, Rate limits, Pair rate limits): https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform
- [WATP] WhatsApp Throughput: https://developers.facebook.com/documentation/business-messaging/whatsapp/throughput
- [WAERR] WhatsApp error codes: https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes
- [WATPL] WhatsApp webhook `message_template_status_update`: https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/message_template_status_update
- [MRL] Marketing API Rate Limiting: https://developers.facebook.com/docs/marketing-api/overview/rate-limiting (current location: https://developers.facebook.com/documentation/ads-commerce/marketing-api/overview/rate-limiting)
- [MAUTH] Marketing API, Authorization (access tiers): https://developers.facebook.com/docs/marketing-api/get-started/authorization
- [IGO] Instagram Platform overview (Rate limiting): https://developers.facebook.com/docs/instagram-platform/overview

---

## Bottom line for this app

**What fills the meter.** Meta puts almost everything this portal does under BUC limits, not the app-level meter:

- WhatsApp Business Management endpoints have their own per-WABA BUC limit ([GRL], [WAABOUT]).
- Pages calls made with Page or system user tokens are BUC ([GRL]).
- The Instagram Platform, including Instagram Login, is BUC ([GRL], [IGO]).
- The Marketing API "is excluded from all the Graph API rate limitations" ([MRL]).

That matches what you saw: successful WhatsApp and Ads calls returned only `X-Business-Use-Case-Usage`. So the app-level meter is fed by calls that fall into no BUC bucket. Two such calls were seen:

- `GET /me/accounts` with the system user token returned `X-App-Usage`.
- Failed calls (400 "object does not exist", 403 missing permission) returned `X-App-Usage` and raised `call_count`.

Meta does not publish a list of which non-BUC calls count. It does say "All calls count towards the rate limits" ([GRL]).

**Why the ceiling is low.** The app-level allowance is "Calls within one hour = 200 * Number of Users", based on "unique daily active users" ([GRL]). An internal app with only a few daily active users therefore has an hourly allowance in the hundreds of calls (**Inference** from the formula; Meta does not show this app's user count). A small number of discovery calls and failed calls per hour can keep the meter at 60 to 95%.

**What happens at 100%.** Error `#4` "Application request limit reached". [MRL] says "When your app is rate limited, all calls for the app are limited." [GRL] says "any subsequent requests made by your app will fail ... until enough time has passed for the call count to drop below the limit." If the meter tips over, sends could also fail, so this is a production risk and not just a cosmetic dashboard number. (Whether BUC-routed calls such as message sends are actually blocked is not stated outright; see the last section.)

**Controls to apply, in priority order:**

1. **Stop making calls that fail. This is the single most important control.**
   - Do not probe IDs that may not exist (for example, the wrong Instagram or Page ID).
   - Do not call endpoints the token lacks permission for.
   - Do not retry 400s and 403s; they are not transient.
   - Basis: "All calls count towards the rate limits" ([GRL]). Your observation shows failed calls landing on the app-level meter. Meta also penalises errors elsewhere: Ads Insights quota subtracts "0.001 * User Errors", and the Marketing tier upgrade requires "an error rate of less than 15%" ([GRL], [MAUTH]).
2. **Cache discovery and identity calls.** This covers `/me/accounts`, Page-token lookups, `/me`, `debug_token`-style checks and permission probes. Fetch them once and store the result; do not run them on every request or cron tick.
   - [MRL]: "Understand if there is a need for these calls and reduce them if unnecessary."
   - [GRL] advises using filters to limit response size and avoiding calls that request overlapping data (paraphrase of the Best Practices bullet).
3. **Read the usage headers on every response and add a circuit breaker.**
   - Parse `X-App-Usage` (`call_count`, `total_cputime`, `total_time`) and `X-Business-Use-Case-Usage` (per business ID: `call_count`, `estimated_time_to_regain_access`).
   - Pause non-essential callers when usage nears 100, and stop entirely at the limit.
   - [GRL]: "When the limit has been reached, stop making API calls." / "Continuing to make calls will continue to increase your call count, ... which will increase the time before calls will be successful again."
4. **Cut WABA-management polling, which is the cause of `#80008`.**
   - These endpoints share a limit of 200 per hour per app per WABA, or 5,000 per hour once the WABA has a registered number ([GRL], [WAABOUT]): `GET /{waba}` (including `?fields=analytics`), `/{waba}/phone_numbers`, `/{waba}/message_templates`, `/{waba}/subscribed_apps` and `/{waba}/assigned_users`.
   - Use webhooks instead of polling, for example `message_template_status_update` ([WATPL]). Webhooks "prevent you from having to query the Graph API for changes" and help "avoid reaching your rate limit" ([WH]).
   - Cache template lists, and spread sync jobs across the hour. [GRL] advises spreading queries evenly to avoid traffic spikes (paraphrase).
5. **Back off on throttling errors.**
   - [MRL]: "Implement exponential backoff when receiving throttling errors, gradually increasing the time between retries."
   - For WhatsApp pair limits (`#131056`), Meta's schedule is "retry after 4^X seconds" ([WAABOUT]).
   - Honour `estimated_time_to_regain_access` ([GRL]).
6. **Do not count on batching to save quota.** [BATCH] says "Each call within the batch is counted separately for the purposes of calculating API call limits and resource limits", and `?ids=a,b,c` counts each ID ([GRL]).
   - Field expansion nests queries "into a single call" ([FE]). This is the documented way to merge reads, although Meta does not say how it is metered.
7. **Ads tier (does not affect the app-level meter).** Ads is on `development_access`. Upgrading needs "at least 500 Marketing API calls in the last 15 days" and "an error rate of less than 15% in the last 500 calls" ([MAUTH]).

---

## 1. Which calls count toward the app-level (platform) limit vs BUC limits

**General split.** [GRL]:

- "Graph API requests are subject to Platform Rate Limits, while Marketing API and Instagram Platform requests ... are subject to Business Use Case (BUC) Rate Limits."
- "If both Platform and Business Use Case rate limits can be applied to a request, BUC rate limits will be applied."
- Applications subsection: "Graph API requests made with an application access token are counted against that app's rate limit."

The App Dashboard's own wording (quoted in the brief) is broader than the docs. It says the app-level limit applies to "calls made using any access token other than a Page access token and ads APIs calls." [DASH] only says the card "Displays your app's Graph API application rate usage."

**By product and token:**

| Product / token used by this portal | Documented limit type | Source |
|---|---|---|
| WhatsApp Business Management API: `GET /{waba}`, `/{waba}/phone_numbers`, `/{waba}/message_templates`, `/{waba}/subscribed_apps`, `/{waba}/assigned_users`, `GET /{waba-to-number-current-status-id}` | BUC "WhatsApp Business Management API" (error 80008). [GRL]: "your app can make 200 requests per hour, per app, per WABA, by default." / "For active WABAs with at least one registered phone number, your app can make 5000 requests per hour, per app, per active WABA." | [GRL], [WAABOUT] |
| WhatsApp Cloud API sends (`POST /{phone-number-id}/messages`) | Throughput: "up to 80 messages per second (mps) by default", plus per-recipient pair limits. Numbers are "subject to their WhatsApp Business account rate limit and template messaging limits." Not listed under Platform or BUC in [GRL]. | [WATP], [WAABOUT] |
| `GET /{phone-number-id}`, media `GET /{media-id}` | **Not listed** in either the WABA endpoint table or the Platform section. | [GRL], [WAABOUT] |
| Pages / Messenger with Page or system user token | BUC: "requests made with system user or page access tokens are subject to Business Use Case Rate Limits." / "Calls within 24 hours = 4800 * Number of Engaged Users" (error 80001). Messenger Send API has its own per-second limits. | [GRL] |
| Pages with app or user token | Platform: "requests made with application or user access tokens are subject to Platform Rate Limits" (error 32). | [GRL] |
| Marketing API (ads, insights) | Own logic: "has its own rate limiting logic and is excluded from all the Graph API rate limitations"; such a call "won't be calculated into the Graph API throttling". Per-ad-account BUC types `ads_management` and `ads_insights`. | [MRL], [GRL] |
| Instagram API (Instagram Login and Facebook Login) | BUC: "All endpoints are subject to ... Instagram Business Use Case rate limiting", "Calls within 24 hours = 4800 * Number of Impressions", unique "for each app and app user pair". Exceptions: Business Discovery and Hashtag Search are "subject to ... Platform Rate limiting." Messaging has its own per-second limits (error 80002). | [IGO], [GRL] |

**Do error responses count?**

- Meta does not say explicitly that failed calls count, or that they do not.
- The closest statement is [GRL]: "All calls count towards the rate limits, not just individual API requests."
- Errors are penalised in BUC formulas: Ads Insights quota is "600 + 400 * Number of Active ads - 0.001 * User Errors" (development tier) ([GRL], [MRL]).
- The empirical observation (failed 400 and 403 calls returned `X-App-Usage` and raised `call_count`) is consistent with failed calls counting at app level. Meta does not document this.

## 2. How the app-level limit is computed

All of the following are from [GRL]:

- Formula: "Calls within one hour = 200 * Number of Users".
- Who counts as a user: "The Number of Users is based on the number of unique daily active users an app has."
- Uneven usage: "In cases where there are slow periods of daily usage, such as if your app has high activity on weekends but low activity over weekdays, the weekly and monthly active Users are used to calculate the number of Users for your app."
- App-wide, not per user: "Note that this is not a per User limit but a limit on calls made by your app."
- Window: the app's call count is the number of calls it can make in a rolling one-hour window. The Users subsection uses the same wording: "the number of calls a user can make during a rolling one hour window."
- Multiple IDs: "you can make a single API request specifying multiple IDs, but each ID counts as one API call."

**Do system users count as users?** Not documented. [GRL] does not say whether a system user counts toward "Number of Users". It only says system user tokens route Pages calls to BUC.

**`X-App-Usage` fields** ([GRL], Platform Rate Limits > Headers):

- `call_count`: the percentage of calls your app has made within a rolling one-hour window.
- `total_cputime`: the percentage of CPU time allotted for query processing.
- `total_time`: the percentage of total time allotted for query processing.
- "When total_cputime reaches 100, calls may be throttled." The same wording is used for `total_time`.
- The intro adds: "If this limit is exceeded or if CPU or total time limits are exceeded, the app or user may be throttled."
- When the header appears: headers "are included with most API responses once enough calls have been made to an endpoint."

**Dashboard** ([GRL], Dashboard):

- "Platform Rate Limit usage statistics are also displayed in the App Dashboard."
- "The app dashboard displays the number of rate limited app users, the app's current Application Rate Limits usage percentage, and displays average activity for the past 7 days."

**Dashboard percentage vs header fields.** The chart's three series (Call Count, Total Time, Total CPU Time) carry the same names as the `X-App-Usage` fields. Meta does not document how the headline percentage is derived. **Inference:** it tracks the highest of the three, which here is Call Count.

## 3. What happens at 100%

**Error codes.** [GRL], Platform Error Codes:

| Code | Meaning (from [GRL] / [GERR]) |
|---|---|
| 4 | The app whose token is in the request has hit its rate limit. [GERR] names it "API Too Many Calls": "Temporary issue due to throttling. Wait and retry the operation, or examine your API request volume." [MRL] App-Level Limits: "4, Message: Application request limit reached". |
| 17 | The user whose token is in the request has hit their rate limit ([GERR]: "API User Too Many Calls"). Code 17 with subcode 2446079 is the v3.3-and-older Ads API limit. |
| 32 | The user or app whose token is in a Pages API request has hit its rate limit. |
| 613 | A custom rate limit has been reached; see the relevant API's docs. Subcode 1996 means inconsistent request volume. |
| 341 | [GERR]: "Application limit reached" ("Temporary issue due to downtime or throttling."). |

**Which calls are blocked:**

- [GRL]: "API requests made by a throttled user or app will fail." / "Once a rate limit is reached, any subsequent requests made by your app will fail ... until enough time has passed for the call count to drop below the limit."
- [MRL], App-Level Limits: "Rate limiting is at the application level." / "When your app is rate limited, all calls for the app are limited." / "When this error is encountered, scale back your calls."

**How long throttling lasts:**

- There is no fixed duration for the app-level limit. It lasts until the rolling one-hour count drops below the limit ([GRL]).
- Calling while throttled makes it last longer: "Continuing to make calls will continue to increase your call count, ... which will increase the time before calls will be successful again" ([GRL]).
- Fixed block durations are documented only for Marketing API ad-account scoring: development tier "blocked for 300 seconds", full tier "blocked for 60 seconds" ([MRL]).

## 4. WhatsApp-specific limits

**`#80008`.** [GRL]'s BUC Error Codes table maps `80008` to "WhatsApp Business Management API". That table gives no longer description. `80008` does **not** appear in [WAERR]. The closest WhatsApp-table code is `80007`: "The WhatsApp Business Account has reached its rate limit." / "Try again later or reduce the frequency or amount of API queries the app is making."

**WhatsApp Business Management API limit.** From [GRL] and [WAABOUT]:

- "your app can make 200 requests per hour, per app, per WABA, by default."
- "For active WABAs with at least one registered phone number, your app can make 5000 requests per hour, per app, per active WABA."
- Endpoints covered:
  - `GET /<WHATSAPP_BUSINESS_ACCOUNT_ID>`
  - `GET, POST, DELETE /<WABA_ID>/assigned_users`
  - `GET /<WABA_ID>/phone_numbers`
  - `GET, POST, DELETE /<WABA_ID>/message_templates`
  - `GET, POST, DELETE /<WABA_ID>/subscribed_apps`
  - `GET /<WHATSAPP_BUSINESS_ACCOUNT_TO_NUMBER_CURRENT_STATUS_ID>`
- Credit Line API: "your app can make 5000 requests per hour."
- Window: "An app's request count is the number of requests it can make during a rolling one hour" ([WAABOUT]).
- Usage: "For more information on how to get your current rate usage, see Headers", which links to [GRL]#headers ([WAABOUT]).

**Cloud API throughput.** [WATP]:

- "For each registered business phone number, Cloud API supports up to 80 messages per second (mps) by default."
- A number is "automatically upgraded to 1,000 mps" if it is eligible. Eligibility means an unlimited messaging limit, 100K+ unique users messaged outside customer service windows in 24h, and quality YELLOW or higher.
- During the upgrade, requests can return error `131057`.
- Exceeding throughput returns error `130429`. [WAERR]: "Cloud API message throughput has been reached."

**Pair rate limit (`#131056`).** [WAABOUT]:

- "Business phone numbers can send 1 message every 6 seconds to the same WhatsApp user (0.17 messages/second)."
- Bursts of up to 45 messages are allowed but borrow from future quota.
- "Exceeding this limit triggers error code 131056 until you are back within the allowed rate."
- Retry with "retry after 4^X seconds (starting with X=0 and increasing X by 1 after each failure) until successful."
- [WAERR]: "Too many messages sent from the sender phone number to the same recipient phone number in a short period of time."

**Do `#80008` errors count toward app-level usage?** Not documented.

## 5. Headers

**`X-App-Usage`** (Platform). Fields `call_count`, `total_cputime` and `total_time`, defined in section 2 ([GRL]).

**`X-Business-Use-Case-Usage`** (BUC). [GRL]:

- When sent: "All API responses made by your app that are rate limited using the BUC logic include an X-Business-Use-Case-Usage ... HTTP header with a JSON-formatted string that describes current application rate limit usage."
- Keyed by business ID: "The ID of the business associated with the token making the API calls."
- `type`: "Type of rate limit applied." The documented values are `ads_insights`, `ads_management`, `custom_audience`, `instagram`, `leadgen`, `messenger` and `pages`. **`whatsapp_business_management` is not in the documented list**, although you observed it returned in practice.
- `call_count`: "A whole number expressing the percentage of allowed calls made by your app over a rolling one hour period."
- `total_cputime`: "A whole number expressing the percentage of CPU time allotted for query processing."
- `total_time`: "A whole number expressing the percentage of total time allotted for query processing."
- `estimated_time_to_regain_access`: "Time, in minutes, until calls will not longer be throttled." (sic)
- `ads_api_access_tier`: "For `ads_insights` and `ads_management` types only."

**`X-Ad-Account-Usage`** (Ads API v3.3 and older). [GRL]:

- `acc_id_util_pct`: "The percentage of calls made for this ad account before the rate limit is reached."
- `reset_time_duration`: "Time duration (in seconds) it takes to reset the current rate limit to 0."
- `ads_api_access_tier`: "By default, apps are in the `development_access` tier."

[MRL] also lists `X-FB-Ads-Insights-Throttle` (`app_id_util_pct`, `acc_id_util_pct`, `ads_api_access_tier`) for Insights endpoints.

## 6. Marketing API access tiers

**Default tier.** [MRL]: "By default, apps have `development_access` to the Marketing API." / "If you keep getting rate limiting errors, consider upgrading to the `standard_access` tier of Marketing API Access Tier."

**Tier naming.** [MRL]'s quotas table maps "Development access" to "Limited access" ("Basic rate limiting quota"), and "Standard access" to "Full access" ("More rate limiting quota"). The page's own banner conflicts with this: it says "Standard Access" is now Limited Access and "Advanced Access" is now Full Access. Meta does not reconcile the two.

**Quotas per ad account, per hour** ([GRL], [MRL]):

| Use case | Development / Limited tier | Standard / Full tier |
|---|---|---|
| `ads_management` | 300 + 40 * active ads | 100000 + 40 * active ads |
| `ads_insights` | 600 + 400 * active ads - 0.001 * user errors | 190000 + 400 * active ads - 0.001 * user errors |
| Ad-account scoring ([MRL]) | Maximum score 60, "blocked for 300 seconds" | Maximum score 9000, "blocked for 60 seconds" |

[MRL] scores calls as "a read API call is equal to 1 point, and a write API call is equal to 3 points."

**Tier descriptions.** [MAUTH]:

- Limited: "Heavily rate-limited per ad account. For development only." / "Not for production apps running for live advertisers."
- Full: "Lightly rate limited per ad account."
- "The Marketing API Access Tier controls your rate limits, Business Manager access, and system user capacity."

**How to upgrade.** [MAUTH]:

- "Click +Upgrade for the Marketing API Access Tier feature in your App Dashboard."
- The app must "Have successfully made at least 500 Marketing API calls in the last 15 days."
- The app must "Have made Marketing API calls with an error rate of less than 15% in the last 500 calls."

## 7. Meta's best practices

**Platform rate limits** ([GRL]):

- "When the limit has been reached, stop making API calls." / "Continuing to make calls will continue to increase your call count, ... which will increase the time before calls will be successful again."
- Spread queries evenly over time to avoid traffic spikes.
- Use filters to limit response size and avoid calls that request overlapping data.
- Check `X-App-Usage` to see how close the app is to its limit and when it can resume calls.
- If users are throttled, confirm the app is not the cause, then reduce or spread that user's calls.

**BUC rate limits** ([GRL]). The same stop, spread and filter advice, plus:

- Check `X-Business-Use-Case-Usage`.
- Verify the error code and API endpoint to confirm the throttling type (paraphrase).
- Ads only: switch to other ad accounts, and create new ads instead of editing existing ones.

**Marketing API** ([MRL]):

- "Distribute API requests evenly to avoid throttling caused by a large number of accesses in a short period of time."
- "Combine multiple smaller requests into batch requests, either IDs batch or async request ... to minimize the total number of API calls."
- "Implement exponential backoff when receiving throttling errors, gradually increasing the time between retries."
- "Understand if there is a need for these calls and reduce them if unnecessary."
- Use Asynchronous Requests for large Insights queries, and level parameters or filtering for Insights.

**Batching and field expansion:**

- [BATCH]: "Batch requests are limited to 50 requests per batch." / "Each call within the batch is counted separately for the purposes of calculating API call limits and resource limits." / "a batch of 10 API calls will count as 10 calls." Batching saves round-trips, not quota.
- [FE]: "The field expansion feature of the Graph API allows you to effectively nest multiple graph queries into a single call."

**Webhooks instead of polling:**

- [WH]: "This prevents you from having to query the Graph API for changes to objects that may or may not have happened" and "helps you avoid reaching your rate limit."
- For templates, subscribe to `message_template_status_update` ([WATPL]).

**WhatsApp:**

- Retry pair-limit errors on a 4^X-second backoff ([WAABOUT]).
- Throughput is intended for campaigns across different user numbers, not repeated messages to one user (paraphrase, [WATP]).
- For `80007`: "Try again later or reduce the frequency or amount of API queries the app is making" ([WAERR]).

---

## Unclear / not documented

Meta does not state any of the following explicitly:

1. **Whether failed requests (4xx) count toward the app-level limit.** Only "All calls count towards the rate limits" ([GRL]). Your observation suggests they do.
2. **Whether a system user counts as a "User"** in "200 * Number of Users", and what floor applies when daily active users are near zero.
3. **Which system-user-token calls go to the platform meter.** The docs name only application-token Graph calls ([GRL]), Pages calls with user or app tokens ([GRL]), and Instagram Business Discovery and Hashtag Search ([IGO]). The dashboard's wording ("any access token other than a Page access token and ads APIs calls") is broader than the docs. There is no documented list of which system-user-token calls (for example `/me/accounts`) are platform-metered.
4. **Whether WhatsApp Cloud API sends, `GET /{phone-number-id}` or media downloads (`GET /{media-id}`) consume app-level quota.** None of them appear in the Platform or WABA endpoint tables.
5. **The `whatsapp_business_management` value of `X-Business-Use-Case-Usage.type`** is not in the documented `type` list, even though it is returned in practice.
6. **The full meaning of `#80008` beyond "WhatsApp Business Management API".** It is absent from the WhatsApp error-code page. Its window is not stated separately; **Inference:** it is the rolling-hour per-WABA limit above.
7. **Whether calls that are already throttled (`#4`, `#80008`) add to `call_count`.** [GRL] implies they do: "Continuing to make calls will continue to increase your call count". It does not say so specifically for error responses.
8. **Whether calls routed to a BUC limit (WhatsApp sends, Page-token calls) are blocked when the app-level limit hits 100%.** [GRL] says "any subsequent requests made by your app will fail" and [MRL] says "all calls for the app are limited". [GRL] also says BUC limits are applied when both could apply. The interaction is not spelled out.
9. **How the dashboard's single percentage is derived** from `call_count`, `total_time` and `total_cputime`.
10. **How field expansion (nested `fields=`) is metered.** [FE] does not say.
11. **Marketing API tier naming.** [MRL] contradicts itself on the Development/Standard to Limited/Full mapping.
