# Facebook Page (Messenger) — one-click connect

Goal: an admin clicks **Connect with Facebook**, picks a Page, and Messenger DMs
start landing in Live Chat — no Page ID to look up, no Page access token to mint.

Shipped in `src/lib/embeddedsignup.ts` (`resolveFacebookPages`, `grantedScopes`,
`granularPageTargets`, `exchangeForLongLivedToken`),
`/api/admin/onboarding/messenger`, `launchFacebookSignup` in
`src/lib/embedded-signup-client.ts`, and the button in the Facebook tab.

## Unlike Instagram, this DOES need a configuration

Messenger runs on **Facebook Login for Business**, so it needs a `config_id` —
Instagram deliberately has none (see `docs/instagram-connect.md` for why).

Facebook Login for Business → Configurations → **Create configuration**:

| Setting | Value |
|---|---|
| Permissions | `pages_messaging`, `pages_show_list`, `pages_read_engagement`, `pages_manage_metadata` |
| Comment-to-DM (optional) | `pages_read_user_content`, `pages_manage_engagement` — **leave out until approved** |

Copy the **Configuration ID** into `NEXT_PUBLIC_META_MESSENGER_CONFIG_ID`, and add
the portal origin under **Settings → Allowed Domains for the JavaScript SDK**.

`NEXT_PUBLIC_*` is baked in at build time — **redeploy** after setting it.

## It returns a token, not a code — and that is deliberate

A Messenger configuration is a **General** login variation, and Meta will not let
a variation change after the configuration is created. A General configuration
issues an *ordinary* Facebook Login code, which must be redeemed against the same
`redirect_uri` the dialog used. Only a **Business** variation issues the
business-login code that `/oauth/access_token` accepts with just
client_id + client_secret — which is all `exchangeSignupCode` sends.

So asking for a code fails with:

> Error validating verification code. Please make sure your redirect_uri is
> identical to the one you used in the OAuth dialog request  (100 / 36008)

— literally true, and indistinguishable from a domain misconfiguration. Hours
disappear into App Domains that were never the problem. `launchFacebookSignup`
takes the short-lived **user token** the SDK returns by default instead. The
server upgrades it and derives the Page tokens, so the user token is in the
browser for exactly one POST and **Page tokens never are**.

## Env

| Env var | Value |
|---|---|
| `NEXT_PUBLIC_META_MESSENGER_CONFIG_ID` | Configuration ID above (**public**, build-time) |
| `NEXT_PUBLIC_META_APP_ID` | same value as `META_WA_APP_ID` (**public**) |
| `META_WA_APP_ID` / `META_APP_SECRET` | already set for WhatsApp — reused for the long-lived exchange and `debug_token` |

## Why "no Facebook Page found" was usually wrong

Three separate causes, all of which used to report the same sentence while
Meta's own dialog listed the Pages:

1. **No inline token.** `/me/accounts` does not always include `access_token` — a
   Page reached through a Business portfolio comes back as id + name + tasks. The
   resolver now fetches each Page's own token when the listing omits it.
2. **Asset-scoped grant.** "Opt in to current Pages only" puts the Page ids in the
   token's `granular_scopes`, and they may not appear in `/me/accounts` at all.
   `granularPageTargets` reads them via `debug_token`.
3. **Listed but no token issuable.** A real Page-role problem inside a business
   portfolio, and it now says so — rather than telling someone to create a Page
   they already have.

The route also distinguishes *no `pages_*` permission at all* (our App Review),
*`pages_show_list` missing* (same, narrower), and *permissions fine but no Page
ticked* (Facebook won't re-ask while the grant stands — remove the app under
Facebook → Settings → Business integrations first).

## Comment events degrade instead of failing

Meta rejects the **whole** webhook subscription when one field isn't permitted, so
asking for `feed` alongside the messaging fields meant an unapproved
`pages_read_user_content` cost the Page its DMs — the thing it was connected for.
`subscribePageToApp` now retries with the messaging fields alone and reports the
connect as **degraded**: DMs on, comment rules dormant, said out loud.

A Page can also carry the `feed` subscription without the permission that makes
Meta deliver it, so the subscription proves nothing either way. The granted-scope
list is stored per channel under `fb_scopes:<channelId>`; that is the honest check.

## Verify

1. Facebook tab → **Connect with Facebook** → approve → pick the Page.
2. Message the Page from another account → it appears in Live Chat.
3. A yellow/degraded message means saved-but-not-fully-subscribed; the reason is
   in the text.

Reconnecting the same Page updates the row in place — a duplicate `page_id` breaks
inbound routing, because `getChannelByPageId` uses `.maybeSingle()` and errors on
duplicates.
