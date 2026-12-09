/**
 * Seals every plain-text Meta access token in wa_channels (audit WABA-012).
 *
 * ORDER MATTERS. Run this only AFTER CHANNEL_TOKEN_KEY is set in Vercel and
 * that deployment is live. If the database holds sealed tokens that production
 * cannot open, every number stops sending.
 *
 *   1. Generate a key once:            openssl rand -base64 32
 *   2. Put it in Vercel (Production) as CHANNEL_TOKEN_KEY, and redeploy.
 *   3. Put the SAME value in .env.local as CHANNEL_TOKEN_KEY.
 *   4. Dry run:   node scripts/seal-channel-tokens.mjs
 *   5. For real:  node scripts/seal-channel-tokens.mjs --apply --vercel-has-key
 *
 * Prints counts only, never a token. Each row is re-read after it is written
 * and must open back to the original token, or the script stops.
 */
import fs from "node:fs";
import path from "node:path";
import { sealToken, openToken, isSealed } from "./lib/channeltoken.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const env = {};
for (const line of fs.readFileSync(path.join(ROOT, ".env.local"), "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "").replace(/\\\$/g, "$");
}
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const key = env.CHANNEL_TOKEN_KEY;
if (!key) { console.error("CHANNEL_TOKEN_KEY is not in .env.local. See the steps at the top of this file."); process.exit(1); }
if (apply && !args.includes("--vercel-has-key")) {
  console.error("Refusing: add --vercel-has-key to confirm CHANNEL_TOKEN_KEY is set in Vercel and deployed. Sealing first would stop every number sending.");
  process.exit(1);
}

const H = { apikey: env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`, "Content-Type": "application/json" };
const base = `${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/wa_channels`;
const r = await fetch(`${base}?select=id,access_token`, { headers: H });
if (!r.ok) { console.error(`read failed: ${r.status}`); process.exit(1); }
const rows = await r.json();
const plain = rows.filter(x => x.access_token && !isSealed(x.access_token));
console.log(`channels: ${rows.length} · already sealed: ${rows.filter(x => isSealed(x.access_token)).length} · plain: ${plain.length} · empty: ${rows.filter(x => !x.access_token).length}`);
if (!apply) { console.log("Dry run. Nothing written. Add --apply --vercel-has-key to seal."); process.exit(0); }

let done = 0;
for (const row of plain) {
  const sealed = sealToken(row.access_token, key);
  if (openToken(sealed, key) !== row.access_token.trim()) { console.error(`round-trip check failed on a row; stopped after ${done}.`); process.exit(1); }
  // Only if still the same plain value, so a token re-saved meanwhile is not overwritten.
  const u = await fetch(`${base}?id=eq.${row.id}&access_token=eq.${encodeURIComponent(row.access_token)}`, {
    method: "PATCH", headers: { ...H, Prefer: "return=representation" }, body: JSON.stringify({ access_token: sealed }),
  });
  if (!u.ok) { console.error(`write failed (${u.status}); stopped after ${done}.`); process.exit(1); }
  const back = (await u.json())[0];
  if (back && openToken(back.access_token, key) !== row.access_token.trim()) { console.error(`read-back check failed; stopped after ${done}.`); process.exit(1); }
  done++;
}
console.log(`sealed ${done} of ${plain.length}.`);
