// Plain-language errors (4 Dec): anyone using the portal, with no technical
// background, must understand what went wrong and what to do. The technical
// text stays behind "Details", masked.
import { describe, it, expect } from "vitest";
import { explainError, plainError, redactDetail, errorBody, looksTechnical } from "../plainerror";

const LSQ_429 = 'HTTP 429 (lead 3f2a9c10-1111-2222-3333-444455556666, event 210): {"Status":"Error","ExceptionType":"MXAPIRateLimitExceededException","ExceptionMessage":"Rate limit exceeded"}';

describe("already plain text is left alone", () => {
  for (const s of [
    "Pick a template first.",
    "That number is opted out.",
    "Not sent: this lead has no first name saved.",
    "Website must start with https://",
    "You can add up to 5 numbers on this plan.",
  ]) it(s, () => expect(plainError(s)).toBe(s));

  it("is safe to apply twice, for every kind of error", () => {
    for (const raw of [LSQ_429, "(#132012) x", "(#190) x", "(#10) x", "(#4) x", "(#100) x", "duplicate key value", 'relation "a" does not exist',
      "canceling statement due to statement timeout", "violates foreign key constraint", "exceeded your current quota", "API key not valid",
      "blocked due to SAFETY", "fetch failed", "aborted due to timeout", "EntityTooLarge", "Unsupported Media Type", "X_Y is not set",
      "TypeError: x is not a function", "HTTP 500", "HTTP 404", "HTTP 401", "HTTP 429", "MXInvalidEntityException", "MXDuplicateEntryException", "HTTP 500 (event 210): MXInvalidActivityException",
      "leadsquared HTTP 401", "Could not save it: fetch failed", "Could not save it: {\"a\":1}"]) {
      const once = plainError(raw);
      expect(plainError(once), raw).toBe(once);
      expect(looksTechnical(once), once).toBe(false);
    }
  });
});

describe("what people actually saw, now in plain words", () => {
  it("LeadSquared busy", () => {
    const e = explainError(`Not reaching LeadSquared — ${LSQ_429}`);
    expect(e.message).toBe("LeadSquared is busy right now.");
    expect(e.fix).toBe("Updates will go through by themselves in a few minutes. Nothing to do.");
    expect(e.detail).toContain("MXAPIRateLimitExceededException");
  });
  it("LeadSquared key refused", () => {
    expect(explainError("LeadSquared refused the new lead (HTTP 401): Invalid Access Key or Secret Key").message)
      .toBe("LeadSquared refused Mindbird's access key.");
  });
  it("LeadSquared activity type refused keeps the code", () => {
    expect(explainError("HTTP 500 (event 210): MXInvalidActivityException").message)
      .toBe("LeadSquared doesn't accept the activity type Mindbird writes to (code 210).");
  });
  it("LeadSquared lead gone", () => {
    expect(explainError('{"ExceptionType":"MXInvalidEntityException","ExceptionMessage":"Lead does not exist in the system"}').message)
      .toBe("LeadSquared couldn't find this lead. It may have been merged or deleted.");
  });
  it("a WhatsApp send code uses the send-failure wording", () => {
    expect(explainError("(#132012) Parameter format does not match format in the created template").message)
      .toBe("The template needed an image or a value that wasn't included.");
    expect(explainError("(#131049) This message was not delivered to maintain healthy ecosystem engagement.").message)
      .toBe("Meta held it back: this person has had many marketing messages lately.");
  });
  it("Meta sign-in expired", () => {
    const e = explainError("Error validating access token: Session has expired on Tuesday, 02-Dec-25 10:00:00 PST.");
    expect(e.message).toBe("The connection to Meta has expired.");
    expect(e.fix).toBe("Reconnect the number or page in Settings.");
  });
  it("Meta permission", () => {
    expect(explainError("(#10) Application does not have permission for this action").message)
      .toBe("Meta didn't give Mindbird permission to do this.");
  });
  it("Meta rate limit", () => {
    expect(explainError("(#80008) There have been too many calls to this WhatsApp Business account. Wait a bit and try again.").message)
      .toBe("Meta is limiting requests right now.");
  });
  it("Meta invalid parameter", () => {
    expect(explainError("(#100) Invalid parameter").message).toBe("Meta didn't accept one of the values sent.");
  });
  it("database: already exists", () => {
    expect(explainError('duplicate key value violates unique constraint "wa_contacts_tenant_phone_key"').message)
      .toBe("This already exists.");
  });
  it("database: setup missing", () => {
    expect(explainError('relation "public.wa_contact_events" does not exist').message)
      .toBe("This part of Mindbird isn't set up yet.");
    expect(explainError("Could not find the table 'public.wa_notes' in the schema cache").message)
      .toBe("This part of Mindbird isn't set up yet.");
    expect(explainError("column wa_campaigns.series does not exist").fix).toBe("Contact support. Nothing you did caused this.");
  });
  it("database: too slow", () => {
    expect(explainError("canceling statement due to statement timeout").message).toBe("That took too long to load.");
  });
  it("AI provider", () => {
    expect(explainError("[GoogleGenerativeAI Error]: [429 Too Many Requests] You exceeded your current quota").message)
      .toBe("The AI service has reached its limit for now.");
    expect(explainError("API key not valid. Please pass a valid API key.").message).toBe("The AI key was refused.");
    expect(explainError("Candidate was blocked due to SAFETY").message).toBe("The AI declined to answer this one.");
  });
  it("network", () => {
    expect(explainError("TypeError: fetch failed").message).toBe("Couldn't reach the service.");
    expect(explainError("connect ETIMEDOUT 10.0.0.1:443").message).toBe("Couldn't reach the service.");
    expect(explainError("The operation was aborted due to timeout").message).toBe("That took too long to answer.");
  });
  it("files", () => {
    expect(explainError("EntityTooLarge: Your proposed upload exceeds the maximum allowed size").message).toBe("That file is too big.");
  });
  it("a program fault", () => {
    const e = explainError("TypeError: Cannot read properties of undefined (reading 'map')");
    expect(e.message).toBe("Something went wrong on our side.");
    expect(e.fix).toBe("Try again in a minute. If it keeps happening, contact support and share the details.");
  });
  it("an internal setting is missing", () => {
    expect(explainError("CRON_SECRET is not set").message).toBe("Mindbird isn't fully set up for this yet.");
    expect(explainError("apply 0074_crm_session_last_error.sql").message).toBe("Mindbird isn't fully set up for this yet.");
  });
});

describe("a plain start with a technical end keeps the start", () => {
  it("names what failed, then why", () => {
    const e = explainError('Could not queue the retry: duplicate key value violates unique constraint "x"');
    expect(e.message).toBe("Could not queue the retry. This already exists.");
  });
  it("unknown technical end", () => {
    const e = explainError('Could not save the rule: {"code":"XX000","message":"x"}');
    expect(e.message).toBe("Could not save the rule.");
    expect(e.fix).toBe("Try again in a minute. If it keeps happening, contact support and share the details.");
  });
  it("one plain sentence", () => {
    expect(plainError("Could not queue the retry: fetch failed"))
      .toBe("Could not queue the retry. Couldn't reach the service. Check your connection and try again.");
  });
});

describe("details are masked", () => {
  it("phones, emails, keys and tokens", () => {
    const d = redactDetail("to 919876543210 for a.b@example.com key=AIzaSyA1234567890abcdefghijklmnopqrs token EAAGm0PX4ZCpsBAKZB1234567890abcdef Bearer abc.def.ghi https://x.io/a?access_token=secret123&x=1");
    expect(d).not.toMatch(/9876543210|a\.b@example\.com|AIzaSy|EAAGm0|abc\.def\.ghi|secret123/);
    expect(d).toContain("…210");
  });
  it("capped", () => expect(redactDetail("x".repeat(900)).length).toBeLessThanOrEqual(401));
  it("no detail for text that was already plain", () => expect(explainError("Pick a template first.").detail).toBeUndefined());
});

describe("what a portal route sends", () => {
  it("plain error plus masked detail", () => {
    expect(errorBody(new Error("connect ECONNREFUSED 127.0.0.1:5432"))).toEqual({
      error: "Couldn't reach the service. Check your connection and try again.",
      errorDetail: "connect ECONNREFUSED 127.0.0.1:5432",
    });
  });
  it("nothing to say stays nothing", () => {
    expect(errorBody(undefined)).toEqual({ error: undefined });
    expect(errorBody(null)).toEqual({ error: null });
  });
  it("plain text has no detail", () => expect(errorBody("Pick a template first.")).toEqual({ error: "Pick a template first." }));
  it("reads Supabase error objects", () => {
    expect(errorBody({ message: "duplicate key value violates unique constraint", code: "23505" }).error).toBe("This already exists. Use a different name or open the existing one.");
  });
});

describe("what counts as technical", () => {
  it.each([
    ['{"a":1}', true], ["HTTP 500", true], ["(#100) x", true], ["MXFooException", true],
    ["wa_contacts_phone_key", true], ["Cannot read properties of undefined", true],
    ["Pick a template first.", false], ["Use {first_name} for their name.", false], ["Not sent: no value for {first_name}", false],
  ])("%s", (s, want) => expect(looksTechnical(s as string)).toBe(want));
});
