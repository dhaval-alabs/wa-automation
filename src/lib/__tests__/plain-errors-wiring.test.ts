// Plain-language errors, wired end to end (4 Dec): every portal route sends
// plain words plus masked detail, and the screen translates anything that still
// arrives raw.
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { ApiError, apiErrorText, getJson } from "../apicall";
import { failureText, failureInfo } from "../../components/notice";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const routes = (dir: string): string[] => readdirSync(dir).flatMap(n => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? routes(p) : /route\.tsx?$/.test(n) ? [p] : [];
});

afterEach(() => vi.unstubAllGlobals());

describe("the browser translates what still arrives raw", () => {
  it("apiErrorText", () => {
    expect(apiErrorText(new ApiError(500, 'relation "wa_x" does not exist')))
      .toBe("This part of Mindbird isn't set up yet. Contact support. Nothing you did caused this.");
    expect(apiErrorText(new ApiError(400, "Pick a template first."))).toBe("Pick a template first.");
  });
  it("the server's detail rides along on the error", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "That took too long to answer. Try again in a minute.", errorDetail: "aborted due to timeout" }), { status: 504 }));
    const e = await getJson("/api/admin/x").catch(x => x) as ApiError;
    expect(e.message).toBe("That took too long to answer. Try again in a minute.");
    expect(e.detail).toBe("aborted due to timeout");
  });
  it("failureText and failureInfo", async () => {
    const res = () => new Response(JSON.stringify({ error: "(#100) Invalid parameter" }), { status: 400 });
    expect(await failureText(res())).toBe("Meta didn't accept one of the values sent. Check the details you entered and try again.");
    expect(await failureInfo(res())).toEqual({ text: "Meta didn't accept one of the values sent. Check the details you entered and try again.", detail: "(#100) Invalid parameter" });
    expect(await failureInfo(new Response(JSON.stringify({ error: "Plain words.", errorDetail: "x_y" }), { status: 400 })))
      .toEqual({ text: "Plain words.", detail: "x_y" });
  });
});

describe("no portal route sends raw error text", () => {
  const RAW = [
    /\berror:\s*(errorMessage\(|String\((err|e|error)\b|(err|e|error|ex)\.message\b|(err|e) instanceof Error)/,
    /\berror:\s*`[^`]*\$\{\s*(errorMessage\(|(err|e|error)\.message)/,
  ];
  const files = ["src/app/api/admin", "src/app/api/owner", "src/app/api/upload", "src/app/api/creatives", "src/app/api/signup"].flatMap(routes);
  it("covers the portal's routes", () => expect(files.length).toBeGreaterThan(150));
  it("each goes through errorBody / plainError", () => {
    const bad = files.flatMap(f => readFileSync(f, "utf8").split("\n").map((l, i) => ({ f, i: i + 1, l }))).filter(x => RAW.some(r => r.test(x.l)));
    expect(bad.map(x => `${x.f}:${x.i}`)).toEqual([]);
  });
});

describe("the screen", () => {
  const page = read("src/app/admin/page.tsx");
  it("never falls back to a bare HTTP status", () => {
    expect(page).not.toMatch(/\|\| `[^`]*HTTP \$\{/);
    expect(page).not.toMatch(/\?\? `Failed \(HTTP/);
  });
  it("saved problems are shown in plain words", () => {
    expect(page).toContain("plainError(cfg.lastError)");
    expect(page).toContain("plainError(e.lastError)");
    expect(page).toContain("plainError(lastError)");
  });
  it("the pop-up offers the details", () => {
    expect(read("src/components/notice.tsx")).toContain("Details");
  });
});
