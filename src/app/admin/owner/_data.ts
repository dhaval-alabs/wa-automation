"use client";

// The console's two data sources, and the shapes they return.
//
// Two fetches on purpose, and they are not equivalent. /api/owner/stats is the
// register plus database counts — fast, and renders immediately.
// /api/owner/health makes live Graph calls for every number on the platform; it
// is slow and rate-limitable, so it arrives second and fills in. Meta having a
// bad day must never stop the rest of the console appearing.
//
// Shared by every screen so the sections cannot disagree about what is true.

import { useCallback, useEffect, useState } from "react";

export type Limit = { used: number; limit: number | null; exceeded: boolean; pctUsed: number | null };

export type Tenant = {
  id: string; name: string; slug: string; status: string; createdAt: string;
  plan: { tier: string; name: string; includedSeats: number; features: string[] } | null;
  planMissing: boolean;
  trialEndsAt: string | null; renewsAt: string | null; graceUntil: string | null; gstin: string | null;
  limits: { seats: Limit; numbers: Limit; messages: Limit } | null;
  charge: {
    basePaise: number | null; excessSeats: number; seatsPaise: number | null;
    subtotalPaise: number | null; gstPaise: number | null; totalPaise: number | null; unpriced: boolean;
  };
  stats: {
    channels: number; members: number; conversations: number; escalated: number;
    needsReply: number; messages30d: number; lastInboundAt: string | null; partial: boolean;
  };
};

export type Totals = {
  tenants: number; priced: number; unpriced: number; mrrPaise: number;
  byTier: Record<string, number>; trialsEndingSoon: number; inGrace: number;
};

export type Check = { key: string; label: string; ok: boolean; warn?: boolean; detail: string; tenantId: string };

// Checks that belong to the platform rather than to any one business.
export const PLATFORM_KEYS = new Set(["cron", "inbound", "lsq", "crmsync"]);

export interface OwnerData {
  tenants: Tenant[] | null;
  totals: Totals | null;
  plansAvailable: boolean;
  statsError: string | null;
  checks: Check[] | null;
  checkedAt: string | null;
  healthError: string | null;
  healthLoading: boolean;
  reload: () => void;
}

export function useOwnerData(): OwnerData {
  const [tenants, setTenants] = useState<Tenant[] | null>(null);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [plansAvailable, setPlansAvailable] = useState(true);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);

  const reload = useCallback(() => {
    setStatsError(null);
    fetch("/api/owner/stats", { cache: "no-store" }).then(r => r.json()).then(d => {
      if (d.error) setStatsError(d.error);
      else { setTenants(d.tenants ?? []); setTotals(d.totals ?? null); setPlansAvailable(d.plansAvailable !== false); }
    }).catch(() => setStatsError("Could not reach the server"));

    setHealthLoading(true); setHealthError(null);
    fetch("/api/owner/health", { cache: "no-store" }).then(r => r.json()).then(d => {
      if (d.error) setHealthError(d.error);
      else { setChecks(d.checks ?? []); setCheckedAt(d.checkedAt ?? null); }
    }).catch(() => setHealthError("Could not reach the server"))
      .finally(() => setHealthLoading(false));
  }, []);

  useEffect(() => { reload(); }, [reload]);

  return { tenants, totals, plansAvailable, statsError, checks, checkedAt, healthError, healthLoading, reload };
}

export const platformChecks = (checks: Check[] | null) =>
  (checks ?? []).filter(c => PLATFORM_KEYS.has(c.key));

export const tenantChecks = (checks: Check[] | null, tenantId: string) =>
  (checks ?? []).filter(c => c.tenantId === tenantId && !PLATFORM_KEYS.has(c.key));
