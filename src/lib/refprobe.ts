// Is the campaign code actually reaching us?
//
// The study Dhaval asked for on 7 Oct: run 7-14 October, report on the 15th.
// Half of all tracked clicks arrive without their code, and that number mixes
// two causes with different fixes — people who clicked and never wrote a
// message, and codes stripped in transit by a WhatsApp client. Only the second
// is ours to fix, and we cannot currently tell them apart.
//
// ── What is recorded, and what deliberately is not ──────────────────────────
//
// Counts and shapes only: whether the marker survived, how many payload
// characters followed it, whether stray zero-width characters appeared without
// a marker, and the session reference IF one resolved. The message body is
// never read, stored, hashed or sampled. There is nothing here from which any
// part of a customer's message could be reconstructed.
//
// This changes no attribution behaviour. It observes the same values the
// webhook has already computed.
//
// Kept in wa_settings rather than a new table so it needs no migration and can
// be read the moment it has data. Read-modify-write is not atomic, so a
// simultaneous pair of paid messages could lose one increment; at four paid
// contacts a day that is noise, and the alternative is a migration for a
// week-long study.
import { getSetting, setSetting } from "./store";

export const REF_PROBE_KEY = "ref_code_delivery";
const MAX_SAMPLES = 60;

export interface RefProbe {
  /** The three-ZWJ marker survived the trip. */
  mark: boolean;
  /** Payload characters after the marker. A short count means truncation. */
  bits: number;
  /** Zero-width characters with NO marker — something ate the marker only. */
  stray: number;
  /** The visible [ref:xxxx] fallback matched. */
  visible: boolean;
  /** The session reference, when one actually resolved. */
  ref?: string | null;
}

export interface RefProbeReport {
  startedAt: string;
  lastAt: string;
  /** Paid inbound messages observed. */
  seen: number;
  /** …of which carried a readable code, by either encoding. */
  present: number;
  missing: number;
  /** No marker, but the visible fallback was there. */
  visibleOnly: number;
  /** No marker, but zero-width characters were present: a partial strip. */
  partial: number;
  /** A session row actually resolved from the code. */
  resolved: number;
  /** bits-after-marker → how many times seen. Truncation shows up here. */
  bits: Record<string, number>;
  samples: (RefProbe & { at: string })[];
}

/**
 * Record one observation. Never throws: a measurement must not be able to
 * fail an inbound message.
 */
export async function recordRefProbe(p: RefProbe): Promise<void> {
  try {
    const prev = (await getSetting<RefProbeReport | null>(REF_PROBE_KEY, null)) ?? null;
    const now = new Date().toISOString();
    const bits = { ...(prev?.bits ?? {}) };
    if (p.mark) bits[String(p.bits)] = (bits[String(p.bits)] ?? 0) + 1;
    const found = p.mark || p.visible;
    const next: RefProbeReport = {
      startedAt: prev?.startedAt ?? now,
      lastAt: now,
      seen: (prev?.seen ?? 0) + 1,
      present: (prev?.present ?? 0) + (found ? 1 : 0),
      missing: (prev?.missing ?? 0) + (found ? 0 : 1),
      visibleOnly: (prev?.visibleOnly ?? 0) + (!p.mark && p.visible ? 1 : 0),
      partial: (prev?.partial ?? 0) + (!p.mark && p.stray > 0 ? 1 : 0),
      resolved: (prev?.resolved ?? 0) + (p.ref ? 1 : 0),
      bits,
      samples: [{ at: now, ...p }, ...(prev?.samples ?? [])].slice(0, MAX_SAMPLES),
    };
    await setSetting(REF_PROBE_KEY, next);
  } catch { /* measurement never breaks the caller */ }
}
