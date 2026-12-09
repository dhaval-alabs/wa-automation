#!/usr/bin/env node
/**
 * WABA security tool — audit and clean up after the 14 Sep 2026 hijack.
 *
 *   node scripts/waba-security.mjs audit
 *       Read-only. For every WhatsApp channel: number health, quality, and
 *       every app subscribed to its WABA including any override_callback_uri.
 *
 *   node scripts/waba-security.mjs templates [--pattern '^confirm_v2_']
 *       Read-only. Lists templates matching the pattern, per WABA.
 *
 *   node scripts/waba-security.mjs rearm
 *       Clears the profile and template tamper baselines so the next health
 *       sweep re-adopts the CURRENT state as correct. Run it AFTER the purge
 *       and after the profile has been restored — never before, or the sweep
 *       will baseline the attacker's work as legitimate.
 *
 *   node scripts/waba-security.mjs purge --confirm [--pattern '^confirm_v2_']
 *       DESTRUCTIVE. Deletes matching templates. Without --confirm it is a
 *       dry run. Refuses any pattern that would match a template we recognise
 *       as ours, so a slipped pattern cannot wipe the real template library.
 *
 * All four commands accept --waba <id> --token <access_token> to act on a WABA
 * that has no live wa_channels row — e.g. a hijacked number's channel was
 * deleted from the portal after the number was banned, but the WABA itself
 * (and its templates) still exist on Meta's side and still need cleaning up.
 * Pass EITHER a positional target (--waba+--token) OR let it read wa_channels;
 * passing both --waba and a channel scan would double-process the same WABA.
 *
 * Note on removing the hostile APP: it cannot be done here. Graph's
 * `DELETE /<waba_id>/subscribed_apps` unsubscribes the app that owns the
 * TOKEN — ours — so calling it would switch OUR inbound off and leave the
 * attacker's app subscribed. Removal is a Business Manager action; see
 * ~/Desktop/RECOVERY-wa-95552-19007.txt.
 */
import fs from "node:fs";
import path from "node:path";
import { openToken } from "./lib/channeltoken.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const env = {};
for (const line of fs.readFileSync(path.join(ROOT, ".env.local"), "utf8").split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "").replace(/\\\$/g, "$");
}
const V = env.NEXT_PUBLIC_META_GRAPH_VERSION || "v22.0";

async function rest(p) {
  const r = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/${p}`, {
    headers: { apikey: env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}` },
  });
  if (!r.ok) throw new Error(`supabase ${r.status}: ${await r.text()}`);
  return r.json();
}
async function graph(p, token, method = "GET") {
  const sep = p.includes("?") ? "&" : "?";
  const r = await fetch(`https://graph.facebook.com/${V}/${p}${sep}access_token=${encodeURIComponent(token)}`, { method });
  return { ok: r.ok, status: r.status, j: await r.json().catch(() => ({})) };
}
const args = process.argv.slice(2);
const flag = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };

// A manually-supplied WABA (no portal channel row for it, e.g. already
// deleted) is treated as its own single-row "channel list" — everything below
// this point doesn't need to know the difference.
async function channels() {
  const manualWaba = flag("--waba"), manualToken = flag("--token");
  if (manualWaba || manualToken) {
    if (!manualWaba || !manualToken) throw new Error("--waba and --token must be passed together");
    return [{ name: `WABA ${manualWaba} (manual)`, phone_number_id: null, waba_id: manualWaba, app_id: null, access_token: manualToken }];
  }
  // Tokens may be sealed at rest (src/lib/channeltoken.ts).
  const rows = await rest("wa_channels?select=name,phone_number_id,waba_id,app_id,access_token&kind=eq.whatsapp&active=eq.true");
  return rows.map(r => ({ ...r, access_token: openToken(r.access_token, env.CHANNEL_TOKEN_KEY) }));
}

// Template names the portal itself sends. A purge pattern that matches any of
// these is a mistake, not an instruction.
async function ourTemplateNames() {
  const rows = await rest("wa_campaigns?select=template_name").catch(() => []);
  return new Set(rows.map(r => r.template_name).filter(Boolean));
}

const cmd = args[0] ?? "audit";
const PATTERN = new RegExp(flag("--pattern") ?? "^confirm_v2_");

async function audit() {
  let findings = 0;
  for (const c of await channels()) {
    const ours = c.app_id ?? env.META_WA_APP_ID;
    // A manual --waba target has no phone_number_id — the WABA itself is still
    // worth auditing (its apps, its templates) even with the number gone.
    if (c.phone_number_id) {
      const n = await graph(`${c.phone_number_id}?fields=display_phone_number,quality_rating,status,health_status,is_pin_enabled,code_verification_status`, c.access_token);
      const hs = n.j?.health_status?.can_send_message ?? "?";
      console.log(`\n=== ${c.name} — ${n.j?.display_phone_number ?? c.phone_number_id}`);
      console.log(`    quality ${n.j?.quality_rating ?? "?"} · ${n.j?.status ?? "?"} · can_send ${hs} · PIN ${n.j?.is_pin_enabled ? "on" : "OFF"} · code ${n.j?.code_verification_status ?? "?"}`);
      if (hs !== "AVAILABLE") { findings++; console.log(`    !! SENDING ${hs}`); }
    } else {
      console.log(`\n=== ${c.name} (no tracked number — WABA only)`);
    }

    const a = await graph(`${c.waba_id}/subscribed_apps`, c.access_token);
    if (!a.ok) { console.log(`    apps: unreadable (${a.j?.error?.message ?? a.status})`); continue; }
    for (const app of a.j?.data ?? []) {
      const d = app.whatsapp_business_api_data ?? {};
      const foreign = d.id !== ours;
      const ovr = app.override_callback_uri;
      console.log(`    app ${d.id} ${d.name ?? ""}${foreign ? "   << NOT OURS" : ""}`);
      if (ovr) console.log(`        << CALLBACK OVERRIDE → ${ovr}`);
      if (foreign || ovr) findings++;
    }
  }
  console.log(findings ? `\n${findings} finding(s) — see RECOVERY-wa-95552-19007.txt` : "\nClean.");
  process.exitCode = findings ? 1 : 0;
}

async function templates({ destructive }) {
  const mine = await ourTemplateNames();
  let total = 0, deleted = 0;
  for (const c of await channels()) {
    const r = await graph(`${c.waba_id}/message_templates?fields=name,status,category,language&limit=500`, c.access_token);
    const hits = (r.j?.data ?? []).filter(t => PATTERN.test(t.name));
    if (!hits.length) continue;

    const collision = hits.filter(t => mine.has(t.name));
    if (collision.length) {
      console.error(`\n!! REFUSING on ${c.name}: pattern ${PATTERN} matches templates this portal has sent with (${collision.map(t => t.name).join(", ")}). Narrow --pattern.`);
      process.exitCode = 2;
      return;
    }

    console.log(`\n=== ${c.name} (WABA ${c.waba_id}) — ${hits.length} match ${PATTERN}`);
    // Deleting by name removes every language variant of that name at once.
    for (const t of [...new Set(hits.map(t => t.name))]) {
      total++;
      if (!destructive) { console.log(`    would delete  ${t}`); continue; }
      const d = await graph(`${c.waba_id}/message_templates?name=${encodeURIComponent(t)}`, c.access_token, "DELETE");
      if (d.ok && d.j?.success !== false) { deleted++; console.log(`    deleted       ${t}`); }
      else console.error(`    FAILED        ${t} — ${d.j?.error?.message ?? d.status}`);
    }
  }
  console.log(destructive ? `\n${deleted}/${total} deleted.` : `\n${total} would be deleted. Re-run with --confirm.`);
}

async function rearm() {
  for (const key of ["waba_template_baseline", "waba_profile_baseline"]) {
    const r = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/wa_settings?key=eq.${key}`, {
      method: "DELETE",
      headers: { apikey: env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}` },
    });
    console.log(r.ok ? `cleared ${key}` : `FAILED ${key}: ${r.status} ${await r.text()}`);
  }
  console.log("\nNext health sweep will re-adopt current state. Confirm it is clean first:");
  console.log("  node scripts/waba-security.mjs audit && node scripts/waba-security.mjs templates");
}

const run = { audit, rearm, templates: () => templates({ destructive: false }), purge: () => templates({ destructive: args.includes("--confirm") }) }[cmd];
if (!run) { console.error(`unknown command "${cmd}" — audit | templates | purge | rearm`); process.exit(2); }
await run();
