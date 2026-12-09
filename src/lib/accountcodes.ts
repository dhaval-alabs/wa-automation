// Codes that protect a Mindbird ACCOUNT: proving a phone at signup, confirming
// a recovery number, resetting a forgotten password.
//
// They are the platform's messages, not any one business's, so they come from
// the platform's own number: the owner business's (OWNER_TENANT_ID, MindBird.in).
// Until 9 Dec 2026 they used the AnalytixLabs "PPC" number, looked up in the
// settings of whichever business was asking — so once each business was
// confined to its own settings, "Send code" on any other business's account
// failed with 'OTP area "PPC" is not configured', and every business's signup
// and reset codes arrived under AnalytixLabs' name.
//
// The code is stored and checked in the owner business too, so a code sent
// here can only be spent here, never against a business's own OTP API codes.
//
// A business's own OTP API (/api/otp/send, its website's codes) is separate
// and unchanged: those are that business's messages, from its numbers.
import { ownerTenantId } from "./tenant";
import { issueOtp, verifyOtp, OTP_CHANNEL_KEY, type IssueResult, type VerifyResult } from "./otp";
import { getSetting } from "./store";

// Loaded when a code is sent, not when this module is: tenantcontext registers
// itself with the database client on load, which lib modules leave to the
// route layer (routescope.ts) — and channels.ts is only needed then too.
async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
  const { withTenantIfEnabled } = await import("./tenantcontext");
  return withTenantIfEnabled(ownerTenantId(), fn);
}

const NO_NUMBER = "Mindbird has no WhatsApp number to send sign-in codes from. In the Mindbird workspace, set the OTP number in Settings, or mark one number as the default.";

/**
 * The number account codes go from, read inside the owner business: its OTP
 * number, else its default number, else its only number. Several numbers and
 * none chosen → null: guessing could send codes from a personal number.
 * Never the env number, which is AnalytixLabs'.
 */
async function accountCodeChannelId(): Promise<string | null> {
  const chosen = String(await getSetting<string>(OTP_CHANNEL_KEY, "") ?? "").trim();
  if (chosen) return chosen;
  const { listWhatsappChannelsStrict } = await import("./channels");
  const numbers = (await listWhatsappChannelsStrict()).filter(c => c.kind === "whatsapp" && c.active !== false);
  return (numbers.find(c => c.isDefault) ?? (numbers.length === 1 ? numbers[0] : undefined))?.id ?? null;
}

/** Send an account code from the platform's number. */
export function sendAccountCode(phone: string): Promise<IssueResult> {
  return asOwner(async () => {
    const channelId = await accountCodeChannelId().catch(() => null);
    if (!channelId) {
      console.error(JSON.stringify({ tag: "account_code_no_number" }));
      return { error: NO_NUMBER, status: 503 };
    }
    return issueOtp(phone, { channelId });
  });
}

/** Check (and spend) an account code, in the business it was sent from. */
export function checkAccountCode(phone: string, code: string): Promise<VerifyResult> {
  return asOwner(() => verifyOtp(phone, code));
}
