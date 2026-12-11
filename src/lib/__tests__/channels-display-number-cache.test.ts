// displayNumberFor remembers each line's number for the life of the process.
// It also remembered FAILURES that long, so one bad moment at Meta blanked a
// line's number until the next deploy, and Settings' "try again in a minute"
// could never come true (11 Dec 2026). A number is still kept; a failure is
// asked again after a few minutes.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../supabase", () => ({ db: () => ({}), serviceDb: () => ({}) }));

let answer: () => { ok: boolean; body: unknown } = () => ({ ok: true, body: { id: "p1", display_phone_number: "+91 98000 00001" } });
let asked = 0;

beforeEach(() => {
  asked = 0;
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("fetch", async () => { asked++; const a = answer(); return { ok: a.ok, status: a.ok ? 200 : 400, json: async () => a.body }; });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const line = { phoneId: "p1", token: "t", wabaId: "w" };
const MIN = 60_000;

describe("displayNumberFor", () => {
  it("keeps a number it found, without asking again", async () => {
    const { displayNumberFor } = await import("../channels");
    expect(await displayNumberFor(line)).toBe("+91 98000 00001");
    vi.advanceTimersByTime(60 * MIN);
    expect(await displayNumberFor(line)).toBe("+91 98000 00001");
    expect(asked).toBe(1);
  });

  it("doesn't ask again straight after a failure", async () => {
    answer = () => ({ ok: false, body: { error: { message: "Unsupported get request." } } });
    const { displayNumberFor } = await import("../channels");
    expect(await displayNumberFor(line)).toBeNull();
    vi.advanceTimersByTime(1 * MIN);
    expect(await displayNumberFor(line)).toBeNull();
    expect(asked).toBe(1);
  });

  it("asks again a few minutes after a failure, and keeps the number once it comes back", async () => {
    answer = () => ({ ok: false, body: { error: { message: "temporarily unavailable" } } });
    const { displayNumberFor } = await import("../channels");
    expect(await displayNumberFor(line)).toBeNull();
    answer = () => ({ ok: true, body: { id: "p1", display_phone_number: "+91 98000 00001" } });
    vi.advanceTimersByTime(6 * MIN);
    expect(await displayNumberFor(line)).toBe("+91 98000 00001");
    expect(asked).toBe(2);
  });
});
