// The forgot-password route: WhatsApp first; an account with no recovery
// number gets the emailed link; the answer on screen never says which.
import { describe, it, expect, beforeEach, vi } from "vitest";

const H = vi.hoisted(() => ({ via: "none" as "none" | "whatsapp", codes: [] as string[], emails: [] as string[] }));

vi.mock("@/lib/routescope", () => ({ scoped: <T,>(h: T) => h }));
vi.mock("@/lib/loginthrottle", () => ({ loginThrottle: async () => ({ allowed: true }), recordLoginFailure: async () => {} }));
vi.mock("@/lib/recovery", () => ({ sendResetCode: async (id: string) => { H.codes.push(id); return H.via; } }));
vi.mock("@/lib/passwordreset", () => ({ sendResetEmail: async (id: string) => { H.emails.push(id); return true; } }));

const { POST } = await import("../../app/api/admin/login/forgot/route");
const ask = async (identifier: string) => (await POST(new Request("https://x/api/admin/login/forgot", { method: "POST", body: JSON.stringify({ identifier }) }))).json();

beforeEach(() => { H.codes.length = 0; H.emails.length = 0; H.via = "none"; });

describe("forgot password picks the channel", () => {
  it("an account with a WhatsApp recovery number gets the code, and no email", async () => {
    H.via = "whatsapp";
    await ask("owner@biz.com");
    expect(H.codes).toEqual(["owner@biz.com"]);
    expect(H.emails).toEqual([]);
  });
  it("no recovery number: the reset link goes to the email that was typed", async () => {
    await ask("Owner@Biz.com");
    expect(H.emails).toEqual(["owner@biz.com"]);
  });
  it("a phone number with no recovery row gets nothing by email (there is no address to send to)", async () => {
    await ask("919876543210");
    expect(H.emails).toEqual([]);
  });
  it("the answer is the same whatever happened", async () => {
    H.via = "whatsapp";
    const a = await ask("owner@biz.com");
    H.via = "none";
    const b = await ask("nobody@nowhere.com");
    expect(a).toEqual(b);
    expect(a.message).toMatch(/WhatsApp recovery number.*reset link to its email/);
  });
});
