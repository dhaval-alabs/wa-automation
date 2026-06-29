import { describe, it, expect } from "vitest";
import { scrubContactEmails } from "../llm";

// The model invents plausible-but-fake staff/department emails (training@,
// admissions@, support@) — the production leak was "contact
// training@analytixlabs.co.in", an address that exists nowhere public. Only the
// approved public inbox may survive; every other company-domain address is
// rewritten to it. Default approved = info@analytixlabs.co.in.
describe("scrubContactEmails", () => {
  it("rewrites the hallucinated training@ email to the public inbox", () => {
    expect(scrubContactEmails("For details, contact training@analytixlabs.co.in.")).toBe(
      "For details, contact info@analytixlabs.co.in.",
    );
  });

  it("rewrites any other department address on the company domain", () => {
    expect(scrubContactEmails("Email admissions@analytixlabs.co.in or support@analytixlabs.co.in")).toBe(
      "Email info@analytixlabs.co.in or info@analytixlabs.co.in",
    );
  });

  it("leaves the approved public email untouched (any case)", () => {
    expect(scrubContactEmails("Reach us at info@analytixlabs.co.in")).toBe("Reach us at info@analytixlabs.co.in");
    expect(scrubContactEmails("Reach us at INFO@analytixlabs.co.in")).toBe("Reach us at INFO@analytixlabs.co.in");
  });

  it("never touches plain URLs on the domain (no @)", () => {
    expect(scrubContactEmails("Sign in at lms.analytixlabs.co.in for your courses")).toBe(
      "Sign in at lms.analytixlabs.co.in for your courses",
    );
  });

  it("leaves off-domain / customer emails alone", () => {
    expect(scrubContactEmails("Your email priya@gmail.com is saved")).toBe("Your email priya@gmail.com is saved");
  });
});
