// The Numbers card says what's wrong in a few words (16 Dec 2026).
//
// A number that wasn't working printed its whole explanation, how to reconnect
// included, as a red paragraph on its card. With a few such numbers the list
// was a wall of red text, and the same steps were already in Edit.
//
// What this pins:
//   • every status carries a short reason of a few plain words;
//   • the card shows the badge and that short reason, never the long paragraph;
//   • a number that needs fixing gets a button on its card ("Reconnect" or
//     "How to fix") that opens Edit, where the full explanation still is.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describeNumber, type MetaPhoneAnswer } from "../numberstatus";
import { NumberStatusBrief, NumberStatusLine, numberFixLabel, type NumberStatusView } from "../../components/number-status";

const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
const health = (can: string, codes: number[] = []) => ({ can_send_message: can, entities: codes.map(error_code => ({ entity_type: "WABA", errors: [{ error_code }] })) });
// What a person reads: the markup with every tag (and so every hover title) removed.
const visible = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const ago = () => "5m ago";

const answers: [string, MetaPhoneAnswer | null, { coex?: boolean }, RegExp][] = [
  ["never linked", { status: "PENDING", platform_type: "NOT_APPLICABLE" }, { coex: true }, /never finished/i],
  ["gone from Meta", { error: { code: 100, message: "does not exist" } }, {}, /no longer finds/i],
  ["disconnected", { status: "DISCONNECTED" }, {}, /disconnected/i],
  ["restricted", { status: "BANNED" }, {}, /restricted/i],
  ["no payment method, phone-app number", { status: "CONNECTED", health_status: health("BLOCKED", [141006]) }, { coex: true }, /payment method/i],
  ["no payment method", { status: "CONNECTED", health_status: health("BLOCKED", [141006]) }, {}, /payment method/i],
  ["can't send", { status: "CONNECTED", health_status: health("BLOCKED", [131056]) }, {}, /can't send/i],
  ["not checked", null, {}, /couldn't reach Meta/i],
];

describe("every status has a short reason", () => {
  it.each(answers)("%s", (_n, resp, opts, words) => {
    const s = describeNumber(resp, opts);
    expect(s.short).toMatch(words);
    expect(s.short.length).toBeLessThanOrEqual(48);
    expect(s.short).not.toMatch(/WABA|phone[_ ]?id|token|platform_type|CLOUD_API|health_status|\d{6}/i);
  });
  it("a phone-app number's short reason doesn't claim the phone can't start chats", () => {
    const s = describeNumber({ status: "CONNECTED", health_status: health("BLOCKED", [141006]) }, { coex: true });
    expect(s.short).toMatch(/Mindbird/);
  });
});

describe("which numbers get a fix button on their card", () => {
  const view = (state: NumberStatusView["state"]): NumberStatusView => ({ state, label: "x", short: "x", detail: "x" });
  it("not connected: Reconnect", () => expect(numberFixLabel(view("not_connected"))).toBe("Reconnect"));
  it.each(["restricted", "replies_only", "cannot_send"] as const)("%s: How to fix", st => expect(numberFixLabel(view(st))).toBe("How to fix"));
  it.each(["connected", "unknown"] as const)("%s: no button", st => expect(numberFixLabel(view(st))).toBeNull());
  it("not loaded yet: no button", () => expect(numberFixLabel(undefined)).toBeNull());
});

describe("the card shows the short reason, not the paragraph", () => {
  const notConnected = describeNumber({ status: "PENDING", platform_type: "NOT_APPLICABLE" }, { coex: true });
  const brief = (status: NumberStatusView | undefined, pending = false) =>
    visible(renderToStaticMarkup(createElement(NumberStatusBrief, { status, pending, ago })));

  it("a number that isn't connected: badge and a few words", () => {
    const text = brief({ ...notConnected, lastInboundAt: null });
    expect(text).toContain("Not connected");
    expect(text).toContain(notConnected.short);
    expect(text).not.toMatch(/To bring it back|scans a code|Reconnect this number/);
    expect(text).not.toMatch(/no messages in the last day/);
  });
  it("a working number: badge and when its last message came in", () => {
    const ok = describeNumber({ status: "CONNECTED", health_status: health("AVAILABLE") });
    const text = brief({ ...ok, lastInboundAt: "2026-12-16T00:00:00Z" });
    expect(text).toContain("Connected");
    expect(text).toContain("last message 5m ago");
    expect(text).not.toContain(ok.detail);
  });
  it("still loading: says it is checking", () => {
    expect(brief(undefined, true)).toMatch(/Checking with Meta/);
  });
  it("the full explanation is still in Edit", () => {
    const text = visible(renderToStaticMarkup(createElement(NumberStatusLine, { status: notConnected, pending: false, ago })));
    expect(text).toContain("Not connected");
    expect(text).toMatch(/To bring it back/);
  });
});

describe("the Numbers screen uses them", () => {
  it("each number card shows the short status, the drawer the full one", () => {
    expect(page).toMatch(/<NumberStatusBrief[^>]*status=\{numStatus\[c\.id\]\}/);
    expect(page).toMatch(/<NumberStatusLine[^>]*status=\{numStatus\[form\.id\]\}/);
    expect(page).not.toMatch(/function NumberStatusLine/);
  });
  it("a number that needs fixing has a button on its card that opens Edit", () => {
    expect(page).toMatch(/numberFixLabel\(numStatus\[c\.id\]\)/);
    // The fix button and the Edit button open the same drawer.
    expect((page.match(/onClick=\{\(\) => openEdit\(c\)\}/g) ?? []).length).toBe(2);
  });
});
