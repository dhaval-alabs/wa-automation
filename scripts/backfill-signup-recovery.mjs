// One-off (26 Nov 2026): self-serve owners proved their WhatsApp number at
// signup, but it was never saved as their recovery number, so "Forgot
// password" could reach none of them. Signup saves it now (recovery.ts
// saveProvedPhone); this fills it in for businesses that signed up before.
//
// The number comes from the business's own signup note ("Phone X verified by
// OTP."), written by signup.ts at the moment the code was accepted. Only the
// business's ADMIN users who have no verified recovery number are filled in.
//
//   node --env-file=.env.local scripts/backfill-signup-recovery.mjs          (dry run)
//   node --env-file=.env.local scripts/backfill-signup-recovery.mjs --apply
const U = process.env.NEXT_PUBLIC_SUPABASE_URL, K = process.env.SUPABASE_SERVICE_KEY;
if (!U || !K) throw new Error("Supabase env missing");
const APPLY = process.argv.includes("--apply");
const h = { apikey: K, Authorization: `Bearer ${K}`, "Content-Type": "application/json" };
const get = async p => { const r = await fetch(`${U}/rest/v1/${p}`, { headers: h }); if (!r.ok) throw new Error(`${r.status} ${await r.text()}`); return r.json(); };
const mask = p => `••••••${p.slice(-4)}`;

const tenants = (await get("tenants?select=id,name,notes")).filter(t => /Self-serve signup\. Phone \d{10,15} verified by OTP/.test(t.notes ?? ""));
const recovery = await get("wa_user_recovery?select=email,phone,verified_at");
const byEmail = new Map(recovery.map(r => [r.email.toLowerCase(), r]));
let todo = 0;
for (const t of tenants) {
  const phone = /Phone (\d{10,15}) verified by OTP/.exec(t.notes)[1];
  const admins = await get(`wa_users?select=email,role,active&tenant_id=eq.${t.id}&role=eq.admin&active=eq.true`);
  for (const a of admins) {
    const email = a.email.toLowerCase();
    const have = byEmail.get(email);
    if (have?.verified_at) { console.log(`skip  ${t.name}: already has a verified number`); continue; }
    // A number already proved for a DIFFERENT account must not identify two.
    if (recovery.some(r => r.verified_at && r.phone.replace(/\D/g, "").slice(-10) === phone.slice(-10) && r.email.toLowerCase() !== email)) {
      console.log(`skip  ${t.name}: ${mask(phone)} is already another account's recovery number`); continue;
    }
    todo++;
    console.log(`${APPLY ? "save" : "would save"}  ${t.name}: admin gets recovery number ${mask(phone)}`);
    if (APPLY) {
      const now = new Date().toISOString();
      const r = await fetch(`${U}/rest/v1/wa_user_recovery?on_conflict=email`, {
        method: "POST", headers: { ...h, Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ email, phone, verified_at: now, set_by: "self", updated_at: now }),
      });
      if (!r.ok) throw new Error(`${t.name}: ${r.status} ${await r.text()}`);
    }
  }
}
console.log(`${tenants.length} self-serve business(es), ${todo} admin(s) ${APPLY ? "updated" : "to update"}.`);
