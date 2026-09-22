import type { Metadata } from "next";
import { LegalPage, H, operator } from "../_shell";

export const metadata: Metadata = {
  title: "Terms",
  description: "The terms on which this service is provided.",
};

// Deliberately short. Terms nobody reads protect nobody, and the obligations
// that actually matter here are few: get consent, do not send what Meta
// forbids, pay Meta for the conversations, and expect the account to stop if
// any of that fails.
export default function Terms() {
  const op = operator();
  return (
    <LegalPage title="Terms of service">
      <p>
        These terms apply to businesses using {op.product}. By creating an account you agree to
        them on behalf of your business.
      </p>

      <H>What the service is</H>
      <p>
        Software for sending and receiving messages on WhatsApp, Instagram, Facebook and a website
        chat widget, with automation, a shared inbox and reporting. We provide the software. Your
        business decides what to send and to whom, and remains responsible for it.
      </p>

      <H>Your account</H>
      <ul className="list-disc pl-5 space-y-1.5">
        <li>Give accurate details, and keep your contact address current.</li>
        <li>Everyone who signs in needs their own login and a second factor. Do not share accounts.</li>
        <li>You are responsible for what the people you invite do in your workspace.</li>
        <li>Tell us promptly if you think an account has been compromised.</li>
      </ul>

      <H>What you must not do</H>
      <p>
        You must have permission to message the people you message. In practice that means a real,
        recorded opt-in — not a purchased list, not addresses scraped from somewhere, and not
        consent given for something unrelated.
      </p>
      <p>You must not use the service to:</p>
      <ul className="list-disc pl-5 space-y-1.5">
        <li>send unsolicited marketing, or anything unlawful, deceptive or harassing;</li>
        <li>impersonate another person or business;</li>
        <li>break the WhatsApp Business Messaging Policy, the Meta Platform Terms, or the rules of
            any channel you connect — those apply to you directly, not only to us;</li>
        <li>attempt to reach another customer&apos;s data, or to probe or overload the service.</li>
      </ul>
      <p>
        We may suspend an account immediately where there is a credible report of abuse or a
        serious security risk, and will explain why.
      </p>

      <H>Meta&apos;s charges are yours</H>
      <p>
        WhatsApp conversations are charged by Meta, directly to the payment method on your own
        WhatsApp Business Account. Those charges are separate from any fee for this software and
        never pass through us. Meta sets those prices and can change them.
      </p>
      <p>
        Meta also decides whether your number, your display name and each message template are
        approved, and can restrict or disable them. We will help, but we cannot overrule it.
      </p>

      <H>Availability</H>
      <p>
        We aim to keep the service running and available, but it depends on Meta, on Google and on
        our hosting providers, and we do not promise it will never be interrupted. Maintenance
        that requires downtime is announced in advance where we can.
      </p>

      <H>Your data</H>
      <p>
        Your contacts, conversations and content remain yours. We process them to run the service,
        as set out in our <a className="text-brand-700 underline" href="/legal/privacy">Privacy policy</a>.
        You can export everything at any time, and you can have it deleted — see{" "}
        <a className="text-brand-700 underline" href="/legal/data-deletion">Delete my data</a>.
      </p>

      <H>Ending it</H>
      <p>
        You can close your account whenever you like. Deletion follows the two stages described on
        the deletion page: the workspace stops immediately, and nothing is destroyed for 30 days.
        Take your export before that window closes.
      </p>
      <p>
        We may end an account for a serious or repeated breach of these terms, or for non-payment,
        having given notice and a chance to put it right where the circumstances allow.
      </p>

      <H>Liability</H>
      <p>
        The service is provided as it is. To the extent the law allows, we are not liable for lost
        profits, lost business or indirect losses, and our total liability is limited to the fees
        you paid us in the twelve months before the claim. Nothing here limits liability that
        cannot lawfully be limited.
      </p>

      <H>Changes</H>
      <p>
        If these terms change materially, we will tell you before the change takes effect.
        Continuing to use the service afterwards means accepting the new version.
      </p>

      <H>Contact</H>
      <p>
        {op.email
          ? <>Questions go to <a className="text-brand-700 underline" href={`mailto:${op.email}`}>{op.email}</a>.</>
          : <>Contact the operator of this service.</>}
        {op.address ? <> {op.name}, {op.address}.</> : null}
      </p>
    </LegalPage>
  );
}
