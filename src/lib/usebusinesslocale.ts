"use client";
// The business's time zone and country on screen (businesslocale.ts), fetched
// once per page load and shared by every component. India until it arrives,
// which is also what every business was before it could choose.
import { useEffect, useState } from "react";
import { LOCALE_DEFAULT, type BusinessLocale } from "./businesslocale";

let loaded: BusinessLocale | null = null;
let pending: Promise<BusinessLocale> | null = null;
const listeners = new Set<(l: BusinessLocale) => void>();

function load(): Promise<BusinessLocale> {
  pending ??= fetch("/api/admin/locale").then(r => (r.ok ? r.json() : null))
    .then(d => (loaded = (d?.locale as BusinessLocale) ?? LOCALE_DEFAULT))
    .catch(() => (loaded = LOCALE_DEFAULT));
  return pending;
}

/** After saving a new choice: every screen using the hook updates at once. */
export function announceBusinessLocale(l: BusinessLocale): void {
  loaded = l;
  pending = Promise.resolve(l);
  for (const f of listeners) f(l);
}

export function useBusinessLocale(): BusinessLocale {
  const [l, setL] = useState<BusinessLocale>(loaded ?? LOCALE_DEFAULT);
  useEffect(() => {
    let live = true;
    listeners.add(setL);
    if (!loaded) load().then(v => { if (live) setL(v); });
    return () => { live = false; listeners.delete(setL); };
  }, []);
  return l;
}
