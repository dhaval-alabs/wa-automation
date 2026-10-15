// The one way a correctly authenticated tenant could still read across
// tenants.
//
// withTenantIfEnabled swaps the database client for one confined to the
// caller. serviceDb() ignores that context by design — it is how platform
// tables (logins, 2FA, passkeys) are reached. A tool that reaches a lib
// which reaches serviceDb would therefore run unconfined while looking
// exactly like every other tool.
//
// It is a static property, so a test can hold it.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const MCP = path.join(ROOT, "src/lib/mcp");

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : full.endsWith(".ts") ? [full] : [];
  });

describe("nothing under src/lib/mcp bypasses tenant confinement", () => {
  it("no file imports serviceDb", () => {
    const offenders = walk(MCP)
      .filter(f => /\bserviceDb\b/.test(fs.readFileSync(f, "utf8")))
      .map(f => path.relative(ROOT, f));
    expect(offenders, `these would run unconfined: ${offenders.join(", ")}`).toEqual([]);
  });
});
