# Instagram — one-click connect

(For the Facebook Page equivalent see `docs/facebook-connect.md`.)

Goal: an admin clicks **Connect with Instagram** in the portal, signs in on
instagram.com, and the account is live — no IGSID to look up, no access token to
create, no Facebook Page required.

Shipped in `src/lib/iglogin.ts`, `/api/admin/onboarding/instagram/start`,
`/api/admin/onboarding/instagram/callback`, and the button in the Instagram tab.
The button is always visible; until the env below is set, clicking it opens a
popup that names the missing variable and points at **Add manually**.

## Why this is not a Facebook Login configuration

There are two different Meta products here, and they are not interchangeable:

| | Facebook Login for Business | Business Login for Instagram |
|---|---|---|
| authorize | `facebook.com/dialog/oauth` | `instagram.com/oauth/authorize` |
| exchange | `graph.facebook.com/oauth` | `api.instagram.com/oauth/access_token` |
| app id | `META_WA_APP_ID` | `INSTAGRAM_APP_ID` |
| secret | `META_APP_SECRET` | `INSTAGRAM_APP_SECRET` |
| permissions | `instagram_basic`, `pages_*` | `instagram_business_*` |
| mechanism | `FB.login()` popup | redirect + callback |

The permissions this app needs (`instagram_business_*`) **cannot be selected in a
Facebook Login for Business configuration** — the picker returns "No matching
results". So there is no `config_id` for Instagram: the scopes live in the
authorize URL the server builds. Creating an FB Login config for Instagram
produces a token that grants nothing while Meta still shows a success screen.

The runtime was always on this side of the line — `lib/instagram.ts` sends via
`graph.instagram.com` and `channels.ts` subscribes there. Only onboarding wasn't.

## Step 1 — Meta App Dashboard

**Instagram** product → **API setup with Instagram login**:

1. Copy the **Instagram app ID** and **Instagram app secret**. These are *not*
   the Meta app's id/secret.
2. **OAuth redirect URI** — add, byte-exact:
   `https://waba.analytixlabs.co.in/api/admin/onboarding/instagram/callback`
   (Meta matches the whitelist exactly; a trailing slash is a different URI.)
3. Webhook: the account is subscribed to `messages,comments` automatically by
   the callback (`POST /{ig-user-id}/subscribed_apps`), so nothing per-account
   here. The app-level Instagram webhook must still point at
   `/api/webhooks/instagram`.

## Step 2 — Env vars

Set these in **Vercel** (Settings → Environment Variables). `.env.local` is the
local dev file only — production never reads it, which is exactly how the button
comes to report a variable "missing" that is sitting in the repo.

| Env var | Value |
|---|---|
| `INSTAGRAM_APP_ID` | Instagram app ID (Step 1) |
| `INSTAGRAM_APP_SECRET` | Instagram app secret (Step 1) — the **same** variable the Instagram webhook verifies signatures with, so if inbound DMs already work this is set |
| `INSTAGRAM_SCOPES` | *see below* |
| `INSTAGRAM_REDIRECT_URI` | optional — pins the callback when a proxy rewrites the host |

The `META_INSTAGRAM_*` spellings are accepted as aliases (the SaaS build uses
them), but prefer the unprefixed names here: `INSTAGRAM_APP_SECRET` is already
what `/api/webhooks/instagram` reads, and one app secret under two names is a
silent mismatch waiting to happen.

`ADMIN_JWT_SECRET` is reused to sign the CSRF state; it is already required for
sessions, so nothing new.

### Set `META_INSTAGRAM_SCOPES` before anyone clicks the button

Instagram rejects the **entire** authorize if the app is not approved for even
one requested scope. `instagram_business_manage_comments` is still in App Review,
so leaving the default in place fails **DM connect too** — not just comments:

```
INSTAGRAM_SCOPES=instagram_business_basic,instagram_business_manage_messages
```

Drop the override once the comments permission clears review. Comment-to-DM rules
cannot fire until then, and the callback says so out loud rather than reporting a
clean connect.

## Step 3 — App Review

`instagram_business_basic` and `instagram_business_manage_messages` need
**Advanced Access**. At Standard Access the whole flow works perfectly for
accounts with a role on the app — i.e. yours — and grants nothing to anyone else.
So testing with your own Instagram proves nothing; check the granted scopes,
which the callback stores per channel under `ig_scopes:<channelId>`.

## Verify a connect

1. Instagram tab → **Connect with Instagram** → sign in → approve.
2. The popup says `@handle is connected and receiving.` and the account appears
   in the list. A yellow **"Connected — but not receiving yet"** heading means
   the row saved but Meta refused webhook delivery — the reason is in the message.
3. DM the account from another phone → the chat appears in Live Chat.

Prerequisites on the account's side: an Instagram **Professional** account
(Business or Creator), and *Settings → Messages → Connected Tools → "Allow access
to messages"* switched ON.

## Token upkeep (already automatic)

An Instagram long-lived token lasts 60 days and dies invisibly — the channel row
still reads active while inbound stops. `drainIgTokenRefresh()` in
`src/lib/igtokens.ts` extends every active Instagram token, called from the
per-minute `process-queue` cron and self-gated to once a day per channel. Meta
refuses a token younger than 24 hours, so a fresh channel is skipped on its first
day; there are 59 days of slack.

Watch for `ig_token_refresh_failed` in the logs — expected on a brand-new
channel, a real warning on an old one.
