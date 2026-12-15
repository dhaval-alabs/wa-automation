// The company's env Meta tokens (META_WA_ACCESS_TOKEN, META_ADS_ACCESS_TOKEN)
// are AnalytixLabs' own WhatsApp and ad accounts. Any code that reads one is a
// way for ANOTHER business to act on those accounts unless it goes through
// platformCredsAllowed() (platformcreds.ts) or is owner-only.
//
// This is the source guard: every non-test file that reads either token is on
// the list below with the reason it is safe. A new reader fails here on
// purpose — gate it behind platformCredsAllowed() and add it with a reason, or
// route it through getCreds()/wabaCreds()/adsToken(), which already are.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ALLOWED_READERS: Record<string, string> = {
  "src/lib/whatsapp.ts": "getCreds()/wabaCreds(): the env token only after platformCredsAllowed(), and never for another business's channel row",
  "src/lib/ads.ts": "adsToken(): returns nothing unless platformCredsAllowed()",
  "src/lib/health.ts": "the env number and its token only when companyInScope(tenantId): an owner-wide run or the company's own checks (not the owner's business, since the env number is the company's)",
  "src/app/api/admin/channels/route.ts": "Settings → Numbers: presence check only, after the !platformCredsAllowed() early return; the token is never sent",
  "src/app/api/admin/system/setup/route.ts": "owner-only setup page (isPlatformOwner): checks the token is set and starts with EAA; never calls Meta with it",
  "src/app/api/admin/system/status/route.ts": "owner-only readiness checklist (isPlatformOwner): presence check only (isReal)",
};

// Each lib/route reader must ALSO show its gate before the read, so moving the
// read above the gate (or deleting the gate) fails even though the file is
// still on the list.
const GATES: Record<string, RegExp> = {
  "src/lib/whatsapp.ts": /platformCredsAllowed\(\)/,
  "src/lib/ads.ts": /platformCredsAllowed\(\)/,
  "src/lib/health.ts": /companyInScope\(tenantId\)/,
  "src/app/api/admin/channels/route.ts": /if \(!platformCredsAllowed\(\)\)/,
  "src/app/api/admin/system/setup/route.ts": /if \(!\(await isPlatformOwner\(\)\)\)/,
  "src/app/api/admin/system/status/route.ts": /if \(!owner \|\| !lsq\) return/,
};

const ROOT = process.cwd();
const SRC = join(ROOT, "src");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "__tests__" || name === "node_modules") continue;
      out.push(...walk(p));
    } else if (/\.(ts|tsx|js|mjs)$/.test(name) && !/\.test\.ts$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

const rel = (p: string) => p.slice(ROOT.length + 1);
// Strip block and whole-line comments so prose naming a variable cannot trip it.
const code = (p: string) => readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const TOKENS = ["META_WA_ACCESS_TOKEN", "META_ADS_ACCESS_TOKEN"];
// process.env.X, process.env["X"], a bare "X" literal (process.env[name] over a
// list of names), or destructuring it out of process.env.
const readsOf = (t: string) => [
  new RegExp(`process\\.env\\.${t}\\b`),
  new RegExp(`process\\.env\\[\\s*["'\`]${t}["'\`]\\s*\\]`),
  new RegExp(`["'\`]${t}["'\`]`),
  new RegExp(`\\{[^}]*\\b${t}\\b[^}]*\\}\\s*=\\s*process\\.env`),
];
const READS = TOKENS.flatMap(readsOf);
const firstRead = (src: string) => Math.min(...READS.map(re => { const m = re.exec(src); return m ? m.index : Infinity; }));

describe("source guard: who reads the company's env Meta tokens", () => {
  const readers = walk(SRC)
    .filter(p => READS.some(re => re.test(code(p))))
    .map(rel)
    .sort();

  it("finds the known readers at all (the guard is not vacuous)", () => {
    expect(readers).toContain("src/lib/whatsapp.ts");
    expect(readers).toContain("src/lib/ads.ts");
  });

  it("no file outside the allowlist reads META_WA_ACCESS_TOKEN or META_ADS_ACCESS_TOKEN", () => {
    expect(readers.filter(r => !(r in ALLOWED_READERS))).toEqual([]);
  });

  it("every allowlisted reader still reads one (prune stale entries)", () => {
    expect(Object.keys(ALLOWED_READERS).filter(r => !readers.includes(r)).sort()).toEqual([]);
  });

  it("every reader's gate appears before its first read", () => {
    for (const [file, gate] of Object.entries(GATES)) {
      const src = code(join(ROOT, file));
      const g = gate.exec(src);
      expect(g, `${file}: gate ${gate} not found`).not.toBeNull();
      expect(g!.index, `${file}: the token is read before ${gate}`).toBeLessThan(firstRead(src));
    }
  });

  it("whatsapp.ts reads the token only inside getCreds() and wabaCreds(), each behind the gate", () => {
    const src = code(join(ROOT, "src/lib/whatsapp.ts"));
    const lines = src.split("\n").filter(l => READS.some(re => re.test(l)));
    expect(lines).toHaveLength(2);
    for (const fn of ["export function getCreds(", "export function wabaCreds("]) {
      const start = src.indexOf(fn);
      expect(start, fn).toBeGreaterThan(-1);
      const body = src.slice(start, src.indexOf("\n}\n", start));
      const gate = body.indexOf("platformCredsAllowed()");
      expect(gate, `${fn} has no gate`).toBeGreaterThan(-1);
      expect(gate).toBeLessThan(firstRead(body));
    }
  });

  it("ads.ts reads the tokens only inside adsToken(), behind the gate", () => {
    const src = code(join(ROOT, "src/lib/ads.ts"));
    const start = src.indexOf("function adsToken(");
    const body = src.slice(start, src.indexOf("\n}\n", start));
    expect(body.indexOf("if (!platformCredsAllowed()) return undefined;")).toBeGreaterThan(-1);
    const elsewhere = src.slice(0, start) + src.slice(start + body.length);
    expect(READS.some(re => re.test(elsewhere))).toBe(false);
  });
});
