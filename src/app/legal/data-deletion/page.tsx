import type { Metadata } from "next";
import { LegalPage, H, operator } from "../_shell";

export const metadata: Metadata = {
  title: "Delete my data",
  description: "How to have your data removed from this service.",
};

// Meta requires a reachable Data Deletion Instructions URL for any app using
// Facebook Login. This is that page, and it is deliberately the plainest of
// the three: somebody arriving here wants one thing, and it should be the
// first thing they read.
export default function DataDeletion() {
  const op = operator();
  return (
    <LegalPage title="Delete my data">
      <p>
        You can ask for your data to be deleted at any time, and it will be, without
        conditions and at no cost.
      </p>

      <H>If you messaged a business on WhatsApp, Instagram or Facebook</H>
      <p>
        Your messages belong to the business you were talking to — {op.product} stores them on
        that business&apos;s behalf. Ask them directly: they can erase everything about you in one
        step — your contact, every chat, the files you sent and the record of what was sent to you —
        and keep only your number on their do-not-contact list so you are not messaged again. Or
        write to us at{" "}
        {op.email ? <a className="text-brand-700 underline" href={`mailto:${op.email}`}>{op.email}</a> : "the address below"}{" "}
        with the phone number or account you used, and we will pass the request to them and confirm
        when it is done.
      </p>
      <p>
        You can also stop the messages immediately without deleting anything: reply <b>STOP</b> to
        any WhatsApp message. That is honoured at once and across every channel.
      </p>

      <H>If your business uses {op.product}</H>
      <p>Ask us, or your account administrator, to close the account. What happens then:</p>
      <ol className="list-decimal pl-5 space-y-1.5">
        <li>
          <b>Immediately</b> — the workspace stops. Nothing is sent, and nobody on the team can
          sign in.
        </li>
        <li>
          <b>For 30 days</b> — nothing is destroyed. If the request was a mistake, or you change
          your mind, everything is restored exactly as it was. Tell us within that window.
        </li>
        <li>
          <b>After 30 days</b> — every record belonging to your business is deleted: contacts,
          conversations, messages, campaigns, knowledge base and settings. What remains is an
          anonymous record that an account existed and was closed, which we keep because our own
          accounting and audit history refer to it. It contains no name, no contact details and no
          messages.
        </li>
      </ol>
      <p>
        Ask for a copy first if you want one — we will send your contacts, conversations and
        message history as a single file. It is worth doing before the 30 days are up, because
        afterwards there is nothing left to copy.
      </p>

      <H>What we cannot delete for you</H>
      <p>
        Messages are delivered by WhatsApp, Instagram and Facebook, which are operated by Meta and
        keep their own copies under their own policies. Deleting your data here does not delete
        it from Meta. To remove an app&apos;s access to your Facebook or Instagram account, use{" "}
        <b>Settings → Apps and Websites</b> on that account, and contact Meta for their copy.
      </p>

      <H>How to ask</H>
      <p>
        {op.email
          ? <>Email <a className="text-brand-700 underline" href={`mailto:${op.email}`}>{op.email}</a> with the word &quot;delete&quot; and enough detail to find you — a phone number, an email address or a business name.</>
          : <>Contact the operator of this service with enough detail to find you — a phone number, an email address or a business name.</>}
        {" "}We will confirm within 30 days, usually sooner.
      </p>
    </LegalPage>
  );
}
