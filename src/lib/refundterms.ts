// The numbers the refund policy (src/app/legal/refunds/page.tsx) states.
//
// Restated rather than imported: signup.ts and ownerplans.ts pull in the
// database, mail and OTP modules, and a static policy page has no business
// loading them. legal-pages.test.ts pins TRIAL_DAYS and GST_PCT to their
// sources, so the page can't drift from what the code applies.

export const TRIAL_DAYS = 14;
export const GST_PCT = 18;
/** Days to tell us about a charge that looks wrong. */
export const BILLING_ERROR_DAYS = 30;
/** Business days to acknowledge, and to decide, a refund request. */
export const ACK_BUSINESS_DAYS = 2;
export const DECIDE_BUSINESS_DAYS = 7;
/** An outage of ours this long, in a row, earns credit for the day(s) affected. */
export const OUTAGE_HOURS = 24;
