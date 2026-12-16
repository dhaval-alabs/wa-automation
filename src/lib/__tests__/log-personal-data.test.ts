// Logs must not carry a customer's or staff member's full number or address.
//
// Vercel keeps function logs outside the business's control and readable by
// anyone with project access, so the rule everywhere else in the code is the
// last four digits of a number and no message text. The DPDP audit of 16 Dec
// 2026 found five lines that broke it; these pin them.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const consoleLines = (text: string) => text.split("\n").filter(l => /console\.(log|info|warn|error)\(/.test(l));

describe("log lines carry no full number or address", () => {
  it("WhatsApp webhook: voice-note failures name the sender by last four digits only", () => {
    const lines = consoleLines(src("src/app/api/webhooks/whatsapp/route.ts")).filter(l => /voice_(download|transcribe)_failed/.test(l));
    expect(lines).toHaveLength(2);
    for (const l of lines) {
      expect(l).not.toMatch(/[{,]\s*from\s*[,}]/);
      expect(l).toMatch(/from: `…\$\{from\.slice\(-4\)\}`/);
    }
  });

  it("mail: a failed send does not print the recipient's address", () => {
    const lines = consoleLines(src("src/lib/mail.ts")).filter(l => /\[mail\] send to/.test(l));
    expect(lines).toHaveLength(2);
    for (const l of lines) expect(l).not.toMatch(/\$\{to\}/);
  });

  it("sign-in: the Meta review bypass warning does not print the email", () => {
    const lines = consoleLines(src("src/app/api/admin/login/route.ts")).filter(l => /META REVIEW BYPASS/.test(l));
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toMatch(/\$\{user\.email\}/);
  });
});

describe("maskAddress", () => {
  it("keeps the first letter and the domain", async () => {
    const { maskAddress } = await import("../mail");
    expect(maskAddress("priya@example.com")).toBe("p…@example.com");
    expect(maskAddress("not-an-address")).toBe("…");
  });
});
