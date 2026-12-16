// Server load from screens that refresh themselves (16 Dec 2026).
//
// Every refresh is a request to the server, so a screen nobody is looking at
// should not keep asking: a hidden tab skips its refresh and catches up the
// moment it is shown again, which is exactly when its content is stalest. A
// visible screen refreshes exactly as often as before. And the website chat
// script, the same for every visitor of a site, is answered from Vercel's CDN
// instead of being rebuilt by the server for each page view.
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/channels", () => ({
  getChannelBySiteKey: async () => ({ widgetConfig: { color: "#123456", title: "Hi" } }),
  sanitizeWidgetConfig: (c: Record<string, unknown> | undefined) => c ?? {},
}));
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

describe("refreshes pause in hidden tabs and catch up on return", () => {
  const cases: [string, string, number][] = [
    ["src/app/crm/chat/page.tsx", "load()", 5000],          // the chat panel inside LeadSquared
    ["src/app/crm/insights/page.tsx", "load()", 15000],     // the insights panel inside LeadSquared
  ];
  for (const [file, call, every] of cases) {
    it(`${file} keeps its ${every} ms refresh but skips hidden tabs`, () => {
      const src = read(file);
      const n = String(every).replace("_", "_?");
      expect(src).toMatch(new RegExp(`setInterval\\(\\(\\) => \\{ if \\(!document\\.hidden\\) ${call.replace(/[()]/g, "\\$&")}; \\}, ${n}\\)`));
      expect(src).toMatch(/addEventListener\("visibilitychange", wake\)/);
      expect(src).toMatch(/removeEventListener\("visibilitychange", wake\)/);
    });
  }
});

describe("the website chat widget", () => {
  const src = read("src/app/api/widget/[siteKey]/loader.js/route.ts");

  it("its script is cached by the CDN for the same minute browsers already cache it", () => {
    expect(src).toContain('"Cache-Control": "public, max-age=60, s-maxage=60, stale-while-revalidate=600"');
  });

  it("an open chat keeps checking for replies every 4 s, but not while the visitor's tab is hidden", () => {
    expect(src).toContain("timer=setInterval(poll, 4000)");
    expect(src).toMatch(/function poll\(\)\{ if\(document\.hidden\) return; fetch\(/);
    expect(src).toMatch(/document\.addEventListener\('visibilitychange', function\(\)\{ if\(timer && !document\.hidden\) poll\(\); \}\);/);
  });

  it("the script it serves still parses, and carries the CDN header", async () => {
    const { GET } = await import("@/app/api/widget/[siteKey]/loader.js/route");
    const res = await GET(new Request("https://portal.example/api/widget/k1/loader.js"), { params: Promise.resolve({ siteKey: "k1" }) });
    const js = await res.text();
    expect(() => new Function(js)).not.toThrow();
    expect(js).toContain("if(document.hidden) return;");
    expect(res.headers.get("cache-control")).toContain("s-maxage=60");
  });
});

// Inbox alerts run on every Mindbird screen, so a person with five tabs open
// asked the server five times over for the same list. One tab's answer now
// serves this browser's other tabs while it is fresher than their own interval.
describe("inbox alerts share one check across a browser's tabs", () => {
  it("another tab's answer is used only while it is newer than this tab's own interval", async () => {
    const { shareIsFresh } = await import("../use-inbox-alerts");
    expect(shareIsFresh(5_000, false)).toBe(true);     // visible: checks every 15 s
    expect(shareIsFresh(14_500, false)).toBe(false);
    expect(shareIsFresh(25_000, true)).toBe(true);     // hidden: checks every 30 s
    expect(shareIsFresh(29_500, true)).toBe(false);
    expect(shareIsFresh(-1, false)).toBe(false);       // a clock that went backwards: ask the server
  });

  // A stand-in for BroadcastChannel: delivers to every other open "tab" at once.
  function hub() {
    const open = new Set<{ postMessage(m: unknown): void; onmessage: ((e: MessageEvent) => void) | null; close(): void }>();
    return () => {
      const ch = {
        onmessage: null as ((e: MessageEvent) => void) | null,
        postMessage(m: unknown) { for (const o of open) if (o !== ch) o.onmessage?.({ data: m } as MessageEvent); },
        close() { open.delete(ch); },
      };
      open.add(ch);
      return ch;
    };
  }
  const answer = (n: number) => ({ count: n, chats: [] });

  async function tabs(spec: { hidden: boolean }[], shared = true) {
    const { startInboxPoller } = await import("../use-inbox-alerts");
    const openChannel = hub();
    let server = 0;
    const applied = spec.map(() => [] as { count: number; announce: boolean }[]);
    const pollers = spec.map((tab, k) => startInboxPoller({
      fetchWaiting: async () => answer(++server),
      apply: (d, announce) => { applied[k].push({ count: d.count, announce }); },
      hidden: () => tab.hidden,
      openChannel: () => (shared ? openChannel() : null),
    }));
    await vi.advanceTimersByTimeAsync(0);
    return { pollers, applied, calls: () => server };
  }

  it("two visible tabs ask the server once per 15 s between them, and both stay current", async () => {
    vi.useFakeTimers();
    try {
      const t = await tabs([{ hidden: false }, { hidden: false }]);
      expect(t.calls()).toBe(2);                    // each new tab checks once itself
      await vi.advanceTimersByTimeAsync(60_000);
      expect(t.calls()).toBe(2 + 4);                // then one check per 15 s, not two
      expect(t.applied[1].at(-1)?.count).toBe(t.applied[0].at(-1)?.count);
      t.pollers.forEach(p => p.stop());
    } finally { vi.useRealTimers(); }
  });

  it("a hidden tab beside a visible one stops asking; without sharing, both ask as before", async () => {
    vi.useFakeTimers();
    try {
      const a = await tabs([{ hidden: false }, { hidden: true }]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(a.calls()).toBe(2 + 4);
      a.pollers.forEach(p => p.stop());

      const b = await tabs([{ hidden: false }, { hidden: true }], false);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(b.calls()).toBe(2 + 4 + 2);            // 15 s visible + 30 s hidden, each on its own
      b.pollers.forEach(p => p.stop());
    } finally { vi.useRealTimers(); }
  });

  it("only the tab that asked announces; the others show the answer silently", async () => {
    vi.useFakeTimers();
    try {
      const t = await tabs([{ hidden: false }, { hidden: false }]);
      await vi.advanceTimersByTimeAsync(15_000);
      const shared = t.applied.flat().filter(x => !x.announce);
      expect(shared.length).toBeGreaterThan(0);
      for (const k of [0, 1]) for (const x of t.applied[k]) {
        const askedBy = t.applied.findIndex(list => list.some(y => y.count === x.count && y.announce));
        expect(askedBy).toBeGreaterThanOrEqual(0);
      }
      t.pollers.forEach(p => p.stop());
    } finally { vi.useRealTimers(); }
  });

  it("coming back to a tab asks the server at once, and never doubles its own timer", async () => {
    vi.useFakeTimers();
    try {
      const t = await tabs([{ hidden: false }], false);
      t.pollers[0].wake();
      t.pollers[0].wake();
      await vi.advanceTimersByTimeAsync(0);
      expect(t.calls()).toBe(3);
      await vi.advanceTimersByTimeAsync(45_000);
      expect(t.calls()).toBe(3 + 3);                // still one check per 15 s
      t.pollers[0].stop();
    } finally { vi.useRealTimers(); }
  });

  it("the hook wires the real BroadcastChannel, with a fallback", () => {
    const src = read("src/lib/use-inbox-alerts.ts");
    expect(src).toMatch(/typeof BroadcastChannel !== "undefined" \? new BroadcastChannel\(SHARE_CHANNEL\) : null/);
    expect(src).toMatch(/addEventListener\("visibilitychange", onVisible\)/);
    expect(src).toMatch(/poller\.stop\(\)/);
  });
});
