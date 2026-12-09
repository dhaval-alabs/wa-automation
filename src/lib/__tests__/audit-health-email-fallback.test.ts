// Backend audit, 9 Dec 2026 (WABA-011).
//
// Health alerts went out only as free-text WhatsApp to one number. Free text
// fails outside the 24-hour window, and when the thing that broke is the
// WhatsApp number itself the alert cannot leave at all. An alert that could
// not go by WhatsApp was logged and dropped. It now goes by email to the
// platform owner instead.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const health = readFileSync(`${process.cwd()}/src/lib/health.ts`, "utf8");
const fn = health.slice(health.indexOf("export async function drainHealthAlerts"));

describe("health alerts that cannot go by WhatsApp go by email", () => {
  it("alertSend falls back to sendMail to the owner", () => {
    const send = fn.slice(fn.indexOf("const ownerEmail"), fn.indexOf("for (const c of checks)"));
    expect(send).toMatch(/sendMail\(/);
    expect(send).toMatch(/ADMIN_USER/);
    expect(send).toMatch(/kind: "alert"/);
  });

  it("an alert is attempted with no alert phone set, so email still carries it", () => {
    expect(fn).not.toMatch(/if \(alertPhone && \(!prev\.failing/);
  });
});
