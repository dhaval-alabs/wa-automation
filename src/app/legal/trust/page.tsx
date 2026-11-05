import type { Metadata } from "next";
import { LegalPage, H, Table, operator } from "../_shell";

export const metadata: Metadata = {
  title: "Security and trust",
  description: "How your customers' data, your team's access and your AI assistant are protected.",
};

// ── Read this before editing ────────────────────────────────────────────────
//
// Every sentence here is a promise a prospect will hold us to. Each one is
// backed by code, and trust-page.test.ts checks that the code it relies on is
// still there. Do NOT add a claim (certifications, encryption at rest, data
// region, uptime figures) unless it is true today and can be shown.

export default function Trust() {
  const op = operator();
  const contact = op.email
    ? <a className="text-brand-700 underline" href={`mailto:${op.email}`}>{op.email}</a>
    : <>the operator of this service</>;
  return (
    <LegalPage title="Security and trust">
      <p>
        Your customers trust you with their conversations, and you trust {op.product} with them. This page
        says plainly how that trust is protected: what we do, what you control, and how to reach us if
        anything looks wrong.
      </p>

      <H>Your business&apos;s data stays your business&apos;s</H>
      <p>
        Every request is tied to your business on our servers, from your signed-in session. We never take
        a business ID from what a browser or an API call sends, so nobody can ask for another business&apos;s
        data by changing a number in a request.
      </p>
      <p>
        Your AI assistant searches only your own knowledge base, answer history and contact details. One
        business&apos;s answers, prices or contacts are never used to reply to another business&apos;s customers.
      </p>

      <H>Your team sees what their role allows</H>
      <Table rows={[
        ["Admin", "Everything in your workspace, including the AI, the knowledge base, your numbers, API keys and the team."],
        ["Team lead", "Their team's numbers and conversations, plus a view of how their team is doing."],
        ["Member", "Day-to-day work (live chat, contacts, broadcasts) on the numbers their team is given."],
      ]} />
      <p>
        Changing the AI or the knowledge base, and managing numbers, keys and the team, are admin-only. Our
        servers refuse them for anyone else; they are not just hidden on screen.
      </p>

      <H>Signing in</H>
      <p>
        Everyone can protect their account with an authenticator app, a passkey (fingerprint, face or
        device PIN, which cannot be typed into a fake sign-in page), or both, plus a verified recovery number.
        Admins can see which of their team members are protected.
      </p>

      <H>Your AI assistant can&apos;t make things up about you</H>
      <ul className="list-disc pl-5 space-y-1">
        <li>It only gives a phone number, email address or link that appears in your own knowledge base. An invented one is removed before the message is sent.</li>
        <li>It only quotes a price, date or figure it can see in your knowledge base. When it can&apos;t, it says your team will confirm, and your team is alerted so nobody is left waiting.</li>
        <li>A customer who asks for a person, or raises a complaint, is handed to your team.</li>
        <li>Website pages it learns from are fetched safely: it cannot be pointed at private or internal addresses.</li>
      </ul>

      <H>WhatsApp&apos;s rules, followed for you</H>
      <ul className="list-disc pl-5 space-y-1">
        <li>Every message from Meta is checked against Meta&apos;s signature before it is accepted.</li>
        <li>A customer who replies STOP is opted out at once, and broadcasts skip them from then on.</li>
        <li>Daily sending follows the limit Meta sets for your number, with headroom, so a broadcast never pushes your number over it.</li>
      </ul>

      <H>When our team looks at your workspace</H>
      <p>
        If you ask us for help, our team can view your workspace to see what you see. That view is
        read-only: nothing can be changed, sent or deleted from it. Every time it starts and stops is
        recorded.
      </p>

      <H>Every change is tested before it reaches you</H>
      <p>
        Thousands of automated checks run on every change before it is released, including checks that
        one business can&apos;t see another&apos;s data, that admin-only actions stay admin-only, and that the
        assistant&apos;s safeguards still hold. A change that fails them is not released.
      </p>

      <H>Your data, your decision</H>
      <p>
        What we collect, why, and who processes it on our behalf is in the{" "}
        <a className="text-brand-700 underline" href="/legal/privacy">Privacy policy</a>. You can ask us to delete
        your data at any time: see <a className="text-brand-700 underline" href="/legal/data-deletion">Delete my data</a>.
      </p>

      <H>Found a problem?</H>
      <p>
        If you think something is wrong with how {op.product} protects data, tell us at {contact}. We will
        acknowledge it, look into it, and tell you what we found.
      </p>
    </LegalPage>
  );
}
