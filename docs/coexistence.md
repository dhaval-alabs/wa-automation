# Coexistence — connect counselors' WhatsApp Business app numbers

Goal: a counselor's existing number keeps working in the **WhatsApp Business
phone app** (their chats, their phone) AND shows up in the portal — Live Chat
visibility, CRM timeline logging, template sends. This is Meta's *coexistence*
onboarding, run from Settings → WhatsApp numbers → **Connect existing app
number**.

The code is already shipped (`src/lib/embedded-signup-client.ts`,
`src/lib/embeddedsignup.ts`, `/api/admin/onboarding/whatsapp`, the two connect
buttons in the channels card). The buttons appear once the env vars in Step 3
are set. Nothing below requires code changes.

## How it works

1. Admin clicks **Connect existing app number** → Meta-hosted popup opens
   inside the portal.
2. Admin signs in with the company Meta account, picks/creates the WABA, and
   the popup shows a **QR code**.
3. The counselor scans the QR from their WhatsApp Business app (the app walks
   them through it, like linking a device).
4. The portal exchanges the returned code for a business token, subscribes the
   app to the WABA's webhooks, and saves the number as a channel:
   - **mode = manual** — no AI/flows/sequences/follow-ups ever run on the line
     (it's a counselor's 1:1 number). Flip to full in the channel editor if you
     ever want automation on it.
   - **coex = true** — shown as an **APP+API** badge (migration `0063_coex.sql`).
   - **never default-for-sends** — broadcasts keep leaving from the primary
     number.
5. From then on: inbound customer messages appear in Live Chat as usual, and
   replies the counselor sends **from the phone app** flow back via the
   `smb_message_echoes` webhook — logged in the conversation and pushed to the
   LeadSquared timeline.

Direction is **app → API only** (Meta rule). A number already registered
pure-API (Organic / PPC SM) cannot add the phone app afterward. The counselor's
number must be on the WhatsApp **Business** app (not consumer WhatsApp), on a
recent version, in a supported country (India ✓). On connect, Meta disables the
app's own greeting/away auto-replies.

## Step 1 — Meta App Dashboard (one-time)

On the existing app (the one whose id is `META_WA_APP_ID`):

1. **Add product → Facebook Login for Business** (if not already added).
2. **Facebook Login for Business → Configurations → Create configuration**
   - Include the WhatsApp permissions (`whatsapp_business_management`,
     `whatsapp_business_messaging`). These need **Advanced Access** (App
     Review) if the app doesn't have it yet — for connecting numbers under
     *your own* verified business, this is the standard review, no Tech
     Provider status required.
   - If the configuration UI shows a coexistence / "WhatsApp Business app
     onboarding" option, enable it.
   - Copy the **Configuration ID**.
3. **Facebook Login for Business → Settings → Allowed Domains for the
   JavaScript SDK**: add `https://waba.analytixlabs.co.in`.
4. **Webhooks**: `smb_message_echoes` must be subscribed (part of the P5
   go-live checklist; NOT the similarly-named `message_echoes`).

## Step 2 — App secret

`META_APP_SECRET` = App Dashboard → Settings → Basic → App secret. (The
Messenger webhook signature check already reads this var — if it's already set
in Vercel, skip.)

## Step 3 — Vercel env vars (this flips the buttons on)

| Env var | Value | Public? |
|---|---|---|
| `META_APP_SECRET` | App secret (Step 2) | server |
| `NEXT_PUBLIC_META_APP_ID` | same value as `META_WA_APP_ID` | **public** |
| `NEXT_PUBLIC_META_EMBEDDED_SIGNUP_CONFIG_ID` | Configuration ID (Step 1) | **public** |
| `NEXT_PUBLIC_META_GRAPH_VERSION` | `v22.0` (optional; default) | **public** |

`NEXT_PUBLIC_*` values are baked into the client bundle at build time —
**redeploy after setting them**. To preview the buttons' placement before the
Meta setup is done, set `NEXT_PUBLIC_META_PREVIEW=1` (clicking shows a "setup
pending" message).

Database: apply migration `0063_coex.sql` (adds the `coex` flag column).

## The other button — "Connect with Facebook" (new number)

Same popup, standard flavour: registers a fresh number (or one not on any app)
straight onto Cloud API — no QR, no phone app afterward. The portal makes a
best-effort `/register` call so the number can send immediately; it lands in
mode **full** (automation on).

## Verify a coexistence connect

1. The number appears in Settings → WhatsApp numbers with **MANUAL · APP+API**.
2. Customer texts the number → shows in Live Chat; bot does NOT reply (manual).
3. Counselor replies from the phone app → the reply appears in the portal
   conversation within seconds and is logged to the LSQ timeline.
4. If (3) shows nothing, re-check the `smb_message_echoes` subscription in the
   Meta App Dashboard.

## Troubleshooting — "It looks like this app isn't available"

The Meta popup opens, renders **our** app name and privacy/terms links, then
refuses. Because Facebook resolved the app object, the app id is fine — Meta is
refusing to show it *to the signed-in Facebook account*. Nothing in this repo
can fix it; the whole cause is in the App Dashboard. In order of likelihood:

1. **The app is in Development mode.** A Development-mode app is invisible to
   every Facebook account that has no role on it. App Dashboard → top bar →
   switch **App Mode** to *Live*. (The "Publish → Published" badge is about the
   listing, not app mode — they are separate.)
2. **The signed-in account has no role on the app.** Whoever clicks the button
   must be an Admin/Developer/Tester under **App roles**, or be an admin of the
   business portfolio that owns the app. Check *which* Facebook account the
   browser profile is logged into — this bites when the portal is open in one
   Chrome profile and Facebook is logged in as another account.
3. **The configuration id doesn't belong to this app** (or was deleted).
   `NEXT_PUBLIC_META_EMBEDDED_SIGNUP_CONFIG_ID` must be a configuration created
   under **this** app's Facebook Login for Business → Configurations.
4. **The domain isn't allowed.** Facebook Login for Business → Settings →
   *Allowed Domains for the JavaScript SDK* must list the portal origin.

Unapproved permissions in an App Review submission (e.g. `pages_read_user_content`,
`ads_read`) do **not** by themselves cause this — the WhatsApp Embedded Signup
dialog only needs `whatsapp_business_management` + `whatsapp_business_messaging`.
Leftover rejections in the same submission are unrelated to this error.

The portal now distinguishes the three failure shapes rather than calling them
all "cancelled": Meta's own error text when the popup reports one, a genuine
cancellation when the flow had started, and this checklist when the popup
produced no `WA_EMBEDDED_SIGNUP` events at all (i.e. it never got going).

## Later phase (not built yet)

Chat-history import: Meta can sync up to ~6 months of the number's existing app
chats + contacts via the `history` / `smb_app_state_sync` webhook fields.
Subscribing and ingesting those is a separate build — ask when you want it.
