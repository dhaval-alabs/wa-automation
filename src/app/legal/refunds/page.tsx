import type { Metadata } from "next";
import { LegalPage, H, operator } from "../_shell";

export const metadata: Metadata = {
  title: "Refunds and cancellation",
  description: "What is charged, what is not, and how to cancel.",
};

// ── Read this before editing ────────────────────────────────────────────────
//
// This page describes the commercial position as the code actually stands:
// no payment provider is wired (there is no Razorpay or Stripe integration in
// this repository), the plans screen says in its own comments that nothing has
// been invoiced, and Meta's per-conversation charges are billed by Meta to the
// customer's own WhatsApp Business Account without passing through us.
//
// So the honest policy today is "we do not charge for the software, and the
// charges you do pay are not ours to refund". That is a real, defensible
// position — and it is the ONLY one that is true right now. A 7-day refund
// window written in advance would be a promise about a billing system that
// does not exist, attached to prices nobody has agreed.
//
// THIS PAGE MUST BE REWRITTEN BEFORE THE FIRST INVOICE GOES OUT. When billing
// is switched on it needs: the refund window, what is pro-rated, what happens
// to an annual prepayment, and how a chargeback is handled. Under India's
// Consumer Protection (E-Commerce) Rules 2020 the terms have to be published
// before the sale, not after it.
export default function Refunds() {
  const op = operator();
  return (
    <LegalPage title="Refunds and cancellation">
      <p>
        This page explains what {op.product} charges for, what it does not, and how to stop.
      </p>

      <H>What we charge today</H>
      <p>
        Nothing. The software is not currently invoiced. Businesses are being onboarded one at a
        time, and no subscription fee is being collected for the platform while that is the case.
      </p>
      <p>
        When paid plans begin, the price, the billing period and the refund terms will be
        published on this page and shown to you before you are asked to pay. Nobody will be
        charged under terms they were not shown first.
      </p>

      <H>What Meta charges, and why we cannot refund it</H>
      <p>
        WhatsApp conversations are priced by Meta and billed by Meta, directly to the payment
        method on <b>your own</b> WhatsApp Business Account. That money never reaches us, so we
        have nothing to return. Meta sets those rates, changes them from time to time, and
        operates its own billing support.
      </p>
      <p>
        If you believe Meta has charged you in error, that claim goes to Meta through your
        WhatsApp Business Account. We will help you gather the delivery records from your
        workspace to support it.
      </p>

      <H>Cancelling</H>
      <p>
        You can close your workspace whenever you want — there is no notice period and no
        cancellation fee. Closing it stops all sending immediately.
      </p>
      <p>
        Deletion then runs in two stages: the workspace stops at once, and nothing is destroyed
        for 30 days. <b>Take your export before that window closes</b>, because after it the data
        is gone and we cannot recover it. The steps are on{" "}
        <a className="text-brand-700 underline" href="/legal/data-deletion">Delete my data</a>.
      </p>
      <p>
        Cancelling here does not close your WhatsApp Business Account or stop Meta billing you for
        conversations. That is a separate account in your own name, and you control it.
      </p>

      <H>If something goes wrong</H>
      <p>
        If the service fails in a way that costs you — messages that should have sent and did not,
        an outage during a campaign — tell us. We would rather hear it than have you find out from
        your customers. Where a paid fee is involved once billing begins, a service failure of
        ours is the clearest case for a refund there is, and we will treat it that way.
      </p>

      <H>Contact</H>
      <p>
        {op.email
          ? <>Billing and cancellation questions go to <a className="text-brand-700 underline" href={`mailto:${op.email}`}>{op.email}</a>.</>
          : <>Contact the operator of this service.</>}
        {op.phone ? <> Or call {op.phone}.</> : null}
        {op.address ? <> {op.name}, {op.address}.</> : null}
      </p>
    </LegalPage>
  );
}
