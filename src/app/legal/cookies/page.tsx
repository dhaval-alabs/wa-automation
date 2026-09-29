import type { Metadata } from "next";
import { LegalPage, H, Table, operator } from "../_shell";

export const metadata: Metadata = {
  title: "Cookies",
  description: "The three cookies this service sets, why each one exists, and why there is no consent banner.",
};

// Written from the cookies the code ACTUALLY sets — auth.ts, impersonation.ts
// and passkeys.ts define exactly three between them — rather than from a
// template listing analytics vendors this deployment does not use.
//
// The interesting part of this page is the absence. There is no Google
// Analytics, no Meta pixel, no Hotjar, no tag manager, and no advertising
// cookie anywhere in the codebase. A cookie policy that implies otherwise
// would be inventing a disclosure, and a consent banner covering cookies
// nobody sets is theatre that trains people to click through real ones.
export default function Cookies() {
  const op = operator();
  return (
    <LegalPage title="Cookie policy">
      <p>
        {op.product} sets three cookies. All three are strictly necessary — they exist to sign you
        in and keep you signed in safely. There are no advertising cookies, no analytics cookies,
        and nothing that follows you to another website.
      </p>

      <H>The cookies</H>
      <Table rows={[
        ["wa_admin_session", "Keeps you signed in. Set when you sign in, cleared when you sign out, and expires after 7 days. Without it every page would ask for your password again."],
        ["wa_pk_challenge", "A short-lived, single-use value used while registering or using a passkey. It exists for seconds and is deleted as soon as the passkey step finishes."],
        ["mb_impersonate", "Only ever set when the platform operator is viewing a customer workspace for support. That session is read-only. It is never set during ordinary use."],
      ]} />
      <p>
        All three are <b>HttpOnly</b>, so page scripts cannot read them; <b>Secure</b>, so they
        travel only over HTTPS; and <b>SameSite</b>, so another site cannot cause your browser to
        send them.
      </p>

      <H>Why there is no cookie banner</H>
      <p>
        Consent is required for cookies that are not necessary to provide the service you asked
        for — advertising, cross-site tracking and audience measurement. This service sets none of
        those, so there is nothing to ask permission for. A banner here would be asking you to
        consent to your own login.
      </p>
      <p>
        If that ever changes — if an analytics or advertising tool is added — consent will be
        asked for before it loads, not after, and this page will say so first.
      </p>

      <H>Things stored in your browser that are not cookies</H>
      <p>
        A few values are kept in your browser&apos;s local storage rather than sent to us as
        cookies. They stay on your device:
      </p>
      <Table rows={[
        ["Website chat visitor id", "A random identifier the chat widget creates so a conversation continues if you reload the page. It is not linked to any advertising profile."],
        ["Campaign source (utm)", "Where a chat visitor arrived from, so the business can tell which of their own links is working. Only set if the visitor arrived through a tagged link."],
        ["Interface preferences", "Small conveniences for signed-in staff, such as favourite message templates. Never personal data about your customers."],
      ]} />
      <p>
        You can clear all of it at any time through your browser&apos;s &ldquo;clear site
        data&rdquo; option. Clearing it signs you out and starts a new chat session; nothing else
        is lost.
      </p>

      <H>Cookies set by other companies</H>
      <p>
        When a message travels through WhatsApp, Instagram or Facebook, Meta applies its own
        policies on its own surfaces — but that happens inside Meta&apos;s apps, not on this site.
        This site embeds no third-party scripts, no social buttons, no video players and no
        advertising tags, so no other company sets a cookie through it.
      </p>

      <H>Contact</H>
      <p>
        {op.email
          ? <>Questions about this page go to <a className="text-brand-700 underline" href={`mailto:${op.email}`}>{op.email}</a>.</>
          : <>Contact the operator of this service.</>}
        {op.address ? <> {op.name}, {op.address}.</> : null}
      </p>
    </LegalPage>
  );
}
