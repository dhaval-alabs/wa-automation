import type { Metadata } from "next";
import { LegalPage, H, Table, operator } from "../_shell";
import { TRIAL_DAYS, GST_PCT, BILLING_ERROR_DAYS, ACK_BUSINESS_DAYS, DECIDE_BUSINESS_DAYS, OUTAGE_HOURS } from "@/lib/refundterms";

export const metadata: Metadata = {
  title: "Refunds and cancellation",
  description: "What is charged, what is refunded and what is not, and how to cancel.",
};

// ── Read this before editing ────────────────────────────────────────────────
//
// Two things are true at once, and the page says both:
//
//  1. TODAY nothing is invoiced. No payment provider is wired (there is no
//     Razorpay or Stripe integration in this repository), and Meta's
//     per-conversation charges are billed by Meta to the customer's own
//     WhatsApp Business Account without passing through us.
//  2. Paid plans are coming, and India's Consumer Protection (E-Commerce)
//     Rules 2020 want the refund terms published BEFORE the sale. So the terms
//     that will apply are written out now, and nobody is charged without
//     being shown them first.
//
// The terms follow what the market does (AiSensy, Interakt, WATI, Gallabox,
// DoubleTick and Zoko, read 3 Nov 2026): fees for a period that has started
// are not refunded; cancelling stops the next renewal and the plan runs to
// the end of what was paid; the free trial is the "try before you pay"
// window. On top of that, the things it is fair and safe to promise: a full
// refund for a charge made in error, and credit (or the unused part back) for
// an outage that is ours. Deliberately NOT promised: a pro-rata refund on
// cancelling (Gallabox's own pages contradict each other on it), refunds of
// Meta's charges (Meta does not refund us), refunds after a ban by Meta, or a
// payout date the bank controls.
//
// The numbers live in src/lib/refundterms.ts. REVIEW THIS PAGE WITH A LAWYER
// BEFORE THE FIRST INVOICE GOES OUT, and set the governing law and court city
// in the Terms at the same time.

export default function Refunds() {
  const op = operator();
  const contact = op.email
    ? <a className="text-brand-700 underline" href={`mailto:${op.email}`}>{op.email}</a>
    : <>the operator of this service</>;
  return (
    <LegalPage title="Refunds and cancellation">
      <p>
        This page explains what {op.product} charges for, what is refunded and what is not, and
        how to stop. If it and our <a className="text-brand-700 underline" href="/legal/terms">Terms</a> ever
        disagree about refunds or cancelling, this page applies.
      </p>

      <H>What we charge today</H>
      <p>
        Nothing. The software is not currently invoiced. Businesses are being onboarded one at a
        time, and no subscription fee is being collected for the platform while that is the case.
      </p>
      <p>
        When paid plans begin, the price and the billing period will be shown to you before you
        are asked to pay, and the terms below will apply. Nobody will be charged under terms they
        were not shown first.
      </p>

      <H>Free trial</H>
      <p>
        A new workspace starts with a {TRIAL_DAYS}-day free trial. No payment details are needed
        and nothing is charged when it ends. The trial is the time to decide whether {op.product}
        suits you: when it ends, scheduled sending stops until you choose a paid plan. Your
        inbox and data stay as they are.
      </p>

      <H>How paid plans are billed</H>
      <p>
        Plans are paid in advance, monthly or yearly, and renew automatically at the start of each
        period until you cancel. Prices are shown without tax; GST at {GST_PCT}% is added and shown
        on the invoice. If a plan&apos;s price changes, you are told before the renewal it applies
        to, not after.
      </p>
      <p>
        Moving to a bigger plan takes effect at once, and you pay only the difference for the rest
        of the current period. Moving to a smaller plan takes effect at the next renewal; the
        current period is not partly refunded.
      </p>

      <H>What is refunded, and what is not</H>
      <Table rows={[
        ["Charged in error", `A duplicate payment, a charge after you cancelled, a wrong amount, or a payment you did not authorise: refunded in full, including GST. Tell us within ${BILLING_ERROR_DAYS} days of the charge.`],
        ["An outage that is ours", `If ${op.product} is unusable for more than ${OUTAGE_HOURS} hours in a row because of a fault on our side, the affected days are credited to your next bill. If you would rather leave over it, we refund the unused part of that period instead.`],
        ["A period that has started", "Not refunded, in whole or in part, once it has begun. Cancelling stops the next renewal; you keep the plan until the end of what you paid for."],
        ["Unused features or limits", "Not refunded. Messages, seats or numbers a plan allows but you did not use do not carry over or come back as money."],
        ["Setup or onboarding work", "Where a separate fee is agreed for setup, training or building flows for you, it is not refunded once that work has been delivered."],
        ["Meta's conversation charges", "Not ours to refund: Meta bills them to your own WhatsApp Business Account, and the money never reaches us (see below)."],
        ["Suspension by Meta, or for breach", "No refund if WhatsApp, Meta or we restrict the account because of how it was used, for example spam, purchased contact lists or content Meta forbids."],
      ]} />

      <H>What Meta charges, and why we cannot refund it</H>
      <p>
        WhatsApp conversations are priced by Meta and billed by Meta, directly to the payment
        method on <b>your own</b> WhatsApp Business Account. That money never reaches us, so we
        have nothing to return. Meta sets those rates, changes them from time to time, and
        operates its own billing support. We do not sell message credits or hold a wallet balance
        for you; if that ever changes, this page will say how unused credit is handled before you
        can buy any.
      </p>
      <p>
        If you believe Meta has charged you in error, that claim goes to Meta through your
        WhatsApp Business Account. We will help you gather the delivery records from your
        workspace to support it.
      </p>

      <H>How to ask for a refund</H>
      <p>
        Write to {contact} from the email you sign in with. Include your workspace name, the
        invoice or payment reference, and what went wrong. We acknowledge within{" "}
        {ACK_BUSINESS_DAYS} business days and give you a decision within {DECIDE_BUSINESS_DAYS}{" "}
        business days, with the reason if it is a no.
      </p>
      <p>
        An approved refund goes back to the payment method you paid with, with a GST credit note.
        It usually reaches you in 5 to 10 business days, but the last step is your bank&apos;s or
        card issuer&apos;s, and we cannot speed it up.
      </p>
      <p>
        Please ask us before raising a chargeback with your bank: most problems are fixed faster
        that way. While a chargeback is open, scheduled sending on the workspace may be paused;
        your data and inbox are not touched, and sending resumes when it is resolved.
      </p>

      <H>Cancelling</H>
      <p>
        You can cancel whenever you want. There is no notice period and no cancellation fee.
        Cancelling stops the next renewal; a paid plan stays active until the end of the period
        already paid for.
      </p>
      <p>
        Closing the workspace itself stops all sending immediately. Deletion then runs in two
        stages: the workspace stops at once, and nothing is destroyed for 30 days.{" "}
        <b>Take your export before that window closes</b>, because after it the data is gone and
        we cannot recover it. The steps are on{" "}
        <a className="text-brand-700 underline" href="/legal/data-deletion">Delete my data</a>.
      </p>
      <p>
        Cancelling here does not close your WhatsApp Business Account or stop Meta billing you for
        conversations. That is a separate account in your own name, and you control it.
      </p>

      <H>If something goes wrong</H>
      <p>
        If the service fails in a way that costs you, such as messages that should have sent and did not,
        or an outage during a campaign, tell us. We would rather hear it than have you find out from
        your customers, and a failure of ours is exactly what the outage credit above is for.
      </p>

      <H>Contact</H>
      <p>
        Billing, refund and cancellation questions go to {contact}.
        {op.phone ? <> Or call {op.phone}.</> : null}
        {op.address ? <> {op.name}, {op.address}.</> : null}
      </p>
    </LegalPage>
  );
}
