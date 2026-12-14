// Why a WhatsApp send failed, in plain words, what to do about it, and whether
// sending again can help.
//
// wa_send_log.error_detail holds Meta's raw text ("(#131049) This message was
// not delivered to maintain healthy ecosystem engagement."). The campaign
// dashboard showed it as is; a person needs to know what it means and what to
// do. `retryable` drives "Retry failed": a number that is not on WhatsApp, or a
// person who stopped marketing messages, is never sent to again by a retry.

export interface FailureExplained { reason: string; fix: string; retryable: boolean }

export function explainSendFailure(detail: string | null | undefined): FailureExplained {
  const d = (detail || "").toLowerCase();
  const has = (...xs: string[]) => xs.some(x => d.includes(x));

  if (has("131049", "healthy ecosystem"))
    return { reason: "Meta held it back: this person has had many marketing messages lately.", fix: "Not a fault on your side. Try again in a day or two, or send a utility template.", retryable: true };
  if (has("131026", "undeliverable", "not a whatsapp user", "not registered", "133010"))
    return { reason: "This number isn't on WhatsApp, or can't receive messages.", fix: "Nothing to do: they don't use WhatsApp on this number.", retryable: false };
  if (has("131050", "stopped marketing", "opted out", "unsubscribed"))
    return { reason: "This person turned off marketing messages from you.", fix: "Leave them out: they chose not to receive these.", retryable: false };
  if (has("invalid phone", "not a valid", "invalid parameter value") && has("phone", "to"))
    return { reason: "The phone number isn't a valid mobile number.", fix: "Fix or remove the number in Contacts.", retryable: false };
  if (has("132012", "132000", "parameter format", "number of parameters", "param"))
    return { reason: "The template needed an image or a value that wasn't included.", fix: "Check the template's image and variables, then retry.", retryable: true };
  if (has("131053", "media upload", "media download", "could not be downloaded"))
    return { reason: "WhatsApp couldn't download the header image.", fix: "Use a JPEG or PNG under 5 MB on a public link, then retry.", retryable: true };
  if (has("132001", "does not exist", "template name"))
    return { reason: "The template doesn't exist on this number's account, or isn't approved yet.", fix: "Check the template's name, language and approval in Templates, then retry.", retryable: true };
  if (has("131047", "re-engagement", "24 hour", "24-hour"))
    return { reason: "Outside WhatsApp's 24-hour reply window for a non-template message.", fix: "Send an approved template instead.", retryable: true };
  if (has("131056", "130429", "rate limit", "too many", "daily limit", "throughput"))
    return { reason: "WhatsApp's sending limit was reached for a moment.", fix: "Retry in a little while.", retryable: true };
  if (has("131042", "payment", "billing", "#200", "balance"))
    return { reason: "A billing problem on the WhatsApp account.", fix: "Check the payment method in Meta Business settings, then retry.", retryable: true };
  if (has("368", "blocked", "restricted", "policy"))
    return { reason: "The number is restricted by Meta for a policy reason.", fix: "Check the number's status and quality rating in Meta before sending more.", retryable: false };
  // The number's connection key was refused (13 Dec 2026: a run sent through the
  // old address failed 3/3 with a bare "Authentication Error").
  if (has("authentication error", "access token", "#190", "(190)"))
    return { reason: "We couldn't connect to this WhatsApp number when sending, so nothing went out.", fix: "Check the number in WhatsApp numbers, then send again. If it keeps happening, reconnect the number.", retryable: true };
  if (has("aborted after"))
    return { reason: "Sending stopped early after several errors in a row (usually a template or image problem).", fix: "Fix the template or image, then retry.", retryable: true };
  if (has("131000", "temporar", "internal", "timeout", "timed out", "unavailable", "fetch failed"))
    return { reason: "A temporary WhatsApp glitch.", fix: "Retry: it usually works the second time.", retryable: true };
  return {
    reason: detail?.trim() ? `Couldn't be delivered (${detail.trim().slice(0, 80)}).` : "Couldn't be delivered (no reason was reported).",
    fix: "Retry; if it keeps failing, check the number and the template.",
    retryable: true,
  };
}
