// Money formatting. Deliberately has NO database import.
//
// `rupees` lived in ownerplans.ts, which imports the Supabase client. The owner
// board is a client component, so importing it from there pulled the entire
// server data layer into the browser bundle — and once that layer reached for
// node:async_hooks for the tenant context, the build broke outright.
//
// A formatter has no business being in a module that talks to Postgres. Keeping
// it here means the boundary is structural rather than remembered.

// Paise to a rupee string. The ONLY place a divide-by-100 happens.
export function rupees(paise: number | null): string {
  if (paise === null) return "—";
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const whole = Math.floor(abs / 100);
  const pence = abs % 100;
  return `${neg ? "-" : ""}₹${whole.toLocaleString("en-IN")}${pence ? `.${String(pence).padStart(2, "0")}` : ""}`;
}
