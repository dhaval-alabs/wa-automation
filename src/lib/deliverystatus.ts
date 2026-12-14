// One set of words for where a message stands, said the same way everywhere:
// the recipient list, Live Chat, the CSV download and the broadcast status API
// (which the fee sheet reads).
//
// The team couldn't tell what "sent" or "skipped" meant: the list explained only
// failures and skips, and "sent" was a bare word. Each word now comes with what
// it means. Pure and import-free, so the page can use it too. Copy stays
// industry-neutral: any business reads these words.

export type DeliveryWord = "Waiting" | "Sent" | "Delivered" | "Read" | "Failed" | "Skipped";

/** After this long without arriving, "Sent" says the person may have blocked the number. */
export const SENT_STUCK_HOURS = 24;

const MEANING: Record<DeliveryWord, string> = {
  Waiting: "Not sent yet. It's in line and goes out within the next few minutes.",
  Sent: "WhatsApp accepted it, but it hasn't reached the phone yet. Usually the phone is off or has no internet. It changes to Delivered on its own when the phone comes back online.",
  Delivered: "It reached the phone, but hasn't been opened yet. Some people turn off read receipts, so they may have read it without it ever showing Read.",
  Read: "The person opened the message.",
  Failed: "WhatsApp didn't deliver it. Each person shows the reason and what to do.",
  Skipped: "Held back on purpose before sending, for example the person opted out or hasn't agreed to promotional messages. Nothing was sent.",
};

const SENT_STUCK = `Sent over a day ago and still not on the phone. The phone may have been off all this time, the number may no longer use WhatsApp, or the person may have blocked your number. It changes to Delivered if it arrives.`;

/** The words in the order a message moves through them, each with what it means. */
export const DELIVERY_LEGEND: { word: DeliveryWord; meaning: string }[] =
  (["Waiting", "Sent", "Delivered", "Read", "Failed", "Skipped"] as DeliveryWord[]).map(word => ({ word, meaning: MEANING[word] }));

/** Any status Mindbird records (send log, send queue) → one word. */
export function deliveryWord(status: string | null | undefined): DeliveryWord {
  switch ((status ?? "").trim().toLowerCase()) {
    case "read": return "Read";
    case "delivered": return "Delivered";
    case "sent": case "accepted": return "Sent";
    case "pending": case "queued": case "processing": case "sending": return "Waiting";
    case "skipped": case "cancelled": case "canceled": return "Skipped";
    // The recipient list counts any other status as a failure; say the same here.
    default: return "Failed";
  }
}

/**
 * The word and what it means for one person. Failed and Skipped carry their own
 * reason and what to do (sendfailure.ts / campaignrecipients.explainSkip);
 * Sent says more once it has been stuck for a day.
 */
export function deliveryMeaning(
  r: { status: string | null | undefined; reason?: string | null; fix?: string | null; sentAt?: string | null },
  now: number = Date.now(),
): { word: DeliveryWord; meaning: string } {
  const word = deliveryWord(r.status);
  if (word === "Failed" || word === "Skipped") {
    const own = [r.reason, r.fix].map(s => (s ?? "").trim()).filter(Boolean).join(" ");
    return { word, meaning: own || MEANING[word] };
  }
  if (word === "Sent") {
    const at = r.sentAt ? Date.parse(r.sentAt) : NaN;
    if (Number.isFinite(at) && now - at > SENT_STUCK_HOURS * 3600_000) return { word, meaning: SENT_STUCK };
  }
  return { word, meaning: MEANING[word] };
}
