import type { Metadata } from "next";
import { LegalPage, H, Table, operator } from "../_shell";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What this service collects, who processes it, and how to have it removed.",
};

// Written from the actual data flows in this codebase rather than from a
// template: the processors named below are the ones the code genuinely sends
// data to (re-checked against every outside host the code calls, 16 Dec 2026 —
// person-erase and DPDP audit), and the retention and deletion sections describe what 0096 and the
// export route actually do. A privacy policy that does not match the software
// is worse than none, because it is a promise nobody is keeping.
export default function Privacy() {
  const op = operator();
  return (
    <LegalPage title="Privacy">
      <p>
        {op.product} is software that businesses use to talk to their customers on WhatsApp,
        Instagram, Facebook and their own websites. Most of the personal data here belongs to those
        businesses&apos; customers, and we hold it on their behalf — they decide what is collected
        and why; we process it for them. Where the law uses those words, each business is the
        <b> controller</b> and {op.name} is the <b>processor</b>.
      </p>

      <H>What is collected</H>
      <Table rows={[
        ["Messages", "The content of conversations between a business and its customers, with timestamps and delivery status."],
        ["Contact details", "Phone number, and a name and email where the customer gives one or the business already holds it."],
        ["Profile information", "The display name and profile picture Meta provides for a WhatsApp, Instagram or Facebook account that starts a conversation."],
        ["Comments", "Public comments on a business's own Instagram and Facebook posts, where comment automations are switched on."],
        ["Website chat", "Messages sent through a chat widget, and the page the visitor was on."],
        ["Campaign activity", "Which messages were delivered, and which links were tapped."],
        ["Staff accounts", "Name, work email, role, and a hashed password, for the people who sign in."],
      ]} />
      <p>
        Nothing is bought from data brokers, and nothing is collected by tracking people across
        other websites.
      </p>

      <H>Why</H>
      <p>
        To deliver messages a business sends and replies its customers send back; to answer
        questions automatically from documents the business supplies; to record consent and
        opt-outs; to show the business how its campaigns performed; and to keep the service
        secure — sign-in throttling, abuse limits and audit records.
      </p>

      <H>Who else processes it</H>
      <p>These are the only services that receive personal data from {op.product}:</p>
      <Table rows={[
        ["Meta Platforms", "WhatsApp, Instagram and Facebook themselves. Messages travel through Meta, which keeps its own copies under its own policies. Only where a business connects its ad account: a lead's stage, with identifiers hashed, so the business can measure its ads."],
        ["Vercel", "Hosting. Every request is processed on their servers in Singapore."],
        ["Supabase", "The database and older stored files, running on Amazon Web Services in Singapore."],
        ["Cloudflare", "Files sent and received in chats, and older messages moved to the archive, stored on Cloudflare R2."],
        ["Backblaze", "A backup copy of those stored files."],
        ["Resend", "Emails to the staff who sign in: sign-up, sign-in codes and password resets. Customers are never emailed through it."],
        ["Google", "Message and comment text is sent to the Gemini API to generate replies and to index a business's own documents. Only where a business connects its Google Ads account: a lead's stage, with their phone number or email hashed so it cannot be read, so the business can measure its ads."],
        ["OpenAI", "Only where a business chooses OpenAI for its assistant or for voice replies, using its own key: the message text needed to write the reply."],
        ["Tools a business connects", "Only where a business connects them under Integrations: its own LeadSquared, Pipedrive or Freshsales account, Slack workspace, Google Sheet or Google Calendar. A lead's name, number and message, or a booking's name and number, are copied to that business's own account there, under that tool's own terms."],
      ]} />
      <p>
        Apart from Meta, which runs those channels under its own terms, none of them is permitted
        to use the data for its own purposes. A business can avoid the Google one entirely by
        supplying its own API key, or by switching automatic replies off.
      </p>

      <H>How long it is kept</H>
      <p>
        For as long as the business using {op.product} keeps it, and then as described under
        deletion below. Sign-in attempt records and abuse counters are short-lived and are cleared
        automatically. Records of what an administrator did are kept after an account closes,
        because the point of them is to be answerable later.
      </p>

      <H>Security</H>
      <p>
        Traffic is encrypted in transit. Passwords are hashed and never stored in a readable form.
        A second factor is required for every account that signs in. Integration credentials a
        business supplies are encrypted before they are stored. Every record carries the business
        it belongs to, and every read and write the software makes is limited to the business that
        is signed in. Incoming messages from Meta are rejected unless they carry a valid signature.
        Sign-ins, failed sign-ins and downloads of contact lists are recorded in each business&apos;s
        activity log.
      </p>
      <p>
        No system is perfectly secure. If a breach affects personal data we hold for a business,
        we tell that business without undue delay, with what happened, what it affects and what to
        do, in time for it to make the reports the DPDP Rules require to the Data Protection Board
        and to the people affected. For the staff accounts we hold ourselves, we report to the
        Board and tell each affected person directly.
      </p>

      <H>Your choices</H>
      <ul className="list-disc pl-5 space-y-1.5">
        <li><b>Stop the messages</b> — reply STOP to any WhatsApp message. It takes effect at once, on every channel.</li>
        <li><b>Ask what is held</b> — we will tell you, or get it from the business you were talking to.</li>
        <li><b>Correct it</b> — a wrong name or number can be fixed.</li>
        <li><b>Have it deleted</b> — the business you were talking to can erase everything about
            you in one step; or see <a className="text-brand-700 underline" href="/legal/data-deletion">Delete my data</a>.</li>
        <li><b>Take a copy</b> — a business can export everything in its workspace as a single file.</li>
        <li><b>Nominate someone</b> — under India&apos;s DPDP Act you may nominate another person to
            exercise these rights on your behalf if you die or become unable to act. Tell us in
            writing and we will record it.</li>
      </ul>

      <H>Children</H>
      <p>
        The service is sold to businesses and is not directed at children. We do not knowingly
        collect data from anyone under 18; if you believe we have, tell us and it will be removed.
      </p>

      <H>Where data is held</H>
      <p>
        Mainly in Singapore, where the database and servers run, with stored files on
        Cloudflare&apos;s network and a backup copy with Backblaze — so it may be outside your
        country. Where data leaves the region it was collected in, it is transferred under the
        safeguards those providers offer, and we will stop any transfer the Government of India
        restricts under the DPDP Act.
      </p>

      <H>Changes</H>
      <p>
        If this policy changes in a way that affects how data is used, the businesses using the
        service will be told before it takes effect. The date at the top always reflects the last
        substantive change.
      </p>

      <H>If you are in India</H>
      <p>
        India&apos;s Digital Personal Data Protection Act, 2023 applies to this service. Under it,
        the business you were talking to is the <b>Data Fiduciary</b> for your data and {op.name} is
        its <b>Data Processor</b>. For the accounts of the staff who sign in to {op.product},
        {" "}{op.name} is the Data Fiduciary.
      </p>
      <p>
        Personal data is processed on the basis of your consent, or for a legitimate use the Act
        permits. Consent can be withdrawn at any time and withdrawing it is as easy as giving
        it — replying STOP to a WhatsApp message withdraws it instantly, on every channel.
        Withdrawing consent does not undo processing that already happened lawfully.
      </p>
      <p>
        If you would rather read this notice in another language listed in the Eighth Schedule to
        the Constitution of India, write to us and we will send it to you in that language.
      </p>

      <H>Grievance Officer</H>
      <p>
        If you are unhappy with how your data has been handled, raise it with our Grievance
        Officer. They are required to respond, and going to them first is the route the Act
        expects you to take.
      </p>
      <Table rows={[
        ["Grievance Officer", op.grievance || "Not yet published — contact the operator of this service."],
        ["Email", op.grievanceEmail || "Not yet published."],
        ["Postal address", op.address ? `${op.name}, ${op.address}` : "Not yet published."],
        ["Response time", "We aim to acknowledge within 72 hours and resolve within 30 days."],
      ]} />
      <p>
        If we do not answer, or you are not satisfied with the answer, you can complain to the{" "}
        <b>Data Protection Board of India</b>. You are expected to have raised it with the
        Grievance Officer first.
      </p>

      <H>Contact</H>
      <p>
        {op.email
          ? <>Write to <a className="text-brand-700 underline" href={`mailto:${op.email}`}>{op.email}</a>.</>
          : <>Contact the operator of this service.</>}
        {op.address ? <> {op.name}, {op.address}.</> : null}
      </p>
    </LegalPage>
  );
}
