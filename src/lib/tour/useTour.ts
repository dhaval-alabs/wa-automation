"use client";

// The product tour, wired to Driver.js.
//
// The decisions live in core.ts, which is pure and tested. This file is the
// browser half: when to start, how to type, and how to leave nothing behind.
//
// ── Why every timer is tracked ─────────────────────────────────────────────
//
// The typing effect schedules a chain of timeouts per step. Clicking Next
// twice quickly, or closing mid-animation, leaves the previous chain
// running — and it writes into a popup that has moved on, so the reader
// sees the last step's text appear letter by letter over the new one. Each
// animation therefore gets a token; a stale chain checks it and stops.

import { useCallback, useEffect, useRef, useState } from "react";
import { driver, type Driver } from "driver.js";
import "driver.js/dist/driver.css";
import { shouldAutoStart, tourKey, typingPlan } from "./core";
import { stepsForRole, type Role, type TourStep } from "./steps";

export interface TourIdentity {
  email: string | null;
  tenantId: string | null;
  role: Role | null;
  impersonating: boolean;
}

/** Does localStorage actually work? A private window answers no. */
function storageWorks(): boolean {
  try {
    const probe = "__mb_probe__";
    window.localStorage.setItem(probe, "1");
    window.localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

const reducedMotion = (): boolean => {
  try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
};

/** Escape anything that reaches Driver.js's HTML fields. */
const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The description markup.
 *
 * Two copies, deliberately. A screen reader gets the COMPLETE text at once
 * — nobody should wait 1.8 seconds for a sentence to be announced, and a
 * progressively-updating live region would announce it many times over.
 * The animated copy is aria-hidden and is the one that types.
 *
 * The wrapper reserves the finished height before the first character
 * lands, so the popup and its buttons do not grow under the pointer.
 */
function descriptionHtml(text: string): string {
  const safe = esc(text);
  return (
    `<span class="mb-tour-desc">` +
      `<span class="mb-tour-desc-sizer" aria-hidden="true">${safe}</span>` +
      `<span class="mb-tour-desc-sr">${safe}</span>` +
      `<span class="mb-tour-desc-type" aria-hidden="true"></span>` +
    `</span>`
  );
}

export function useTour(identity: TourIdentity, uiReady: boolean) {
  const driverRef = useRef<Driver | null>(null);
  const typingRef = useRef<{ token: number; timers: number[] }>({ token: 0, timers: [] });
  const startedRef = useRef(false);
  const [running, setRunning] = useState(false);

  /** Stop any in-flight typing. Called on every step change, close and unmount. */
  const cancelTyping = useCallback(() => {
    typingRef.current.token += 1;
    for (const t of typingRef.current.timers) window.clearTimeout(t);
    typingRef.current.timers = [];
  }, []);

  const typeInto = useCallback((popover: HTMLElement | undefined, text: string) => {
    cancelTyping();
    const node = popover?.querySelector<HTMLElement>(".mb-tour-desc-type");
    if (!node) return;

    const plan = typingPlan(text, { reducedMotion: reducedMotion() });
    if (plan.steps === 0) { node.textContent = text; return; }

    const token = typingRef.current.token;
    node.textContent = "";
    for (let i = 1; i <= plan.steps; i++) {
      const id = window.setTimeout(() => {
        // The chain from a previous step must not write into this one.
        if (typingRef.current.token !== token) return;
        node.textContent = plan.sliceAt(i);
      }, i * plan.intervalMs);
      typingRef.current.timers.push(id);
    }
  }, [cancelTyping]);

  const destroy = useCallback(() => {
    cancelTyping();
    try { driverRef.current?.destroy(); } catch { /* already gone */ }
    driverRef.current = null;
    setRunning(false);
  }, [cancelTyping]);

  const startTour = useCallback(() => {
    if (typeof window === "undefined") return;
    const steps = stepsForRole(identity.role)
      // A step whose control is not on the page is skipped, not shown
      // against the body — Driver.js centres an unfound target, which reads
      // as a popup pointing at nothing.
      .filter((s: TourStep) => document.querySelector(`[data-tour="${s.target}"]`));
    if (!steps.length) return;

    destroy();
    const d = driver({
      showProgress: true,
      progressText: "{{current}} of {{total}}",
      nextBtnText: "Next",
      prevBtnText: "Previous",
      doneBtnText: "Done",
      overlayOpacity: 0.55,
      stagePadding: 4,
      stageRadius: 12,
      popoverClass: "mb-tour",
      animate: !reducedMotion(),
      smoothScroll: true,
      allowClose: true,
      // Nothing in this tour may act on the account.
      disableActiveInteraction: true,
      steps: steps.map(s => ({
        element: `[data-tour="${s.target}"]`,
        popover: {
          title: esc(s.title),
          description: descriptionHtml(s.description),
          side: s.side ?? "bottom",
          align: s.align ?? "start",
          onPopoverRender: (popover: { wrapper: HTMLElement }) => {
            typeInto(popover.wrapper, s.description);
            // Focus the dialog itself rather than letting the close button
            // take the outline — the first thing a keyboard user meets
            // should be the content, not the exit.
            const w = popover.wrapper;
            w.setAttribute("tabindex", "-1");
            w.setAttribute("role", "dialog");
            w.setAttribute("aria-modal", "false");
            requestAnimationFrame(() => { try { w.focus({ preventScroll: true }); } catch { /* ignore */ } });
          },
        },
      })),
      onDestroyed: () => { cancelTyping(); setRunning(false); driverRef.current = null; },
    });

    driverRef.current = d;
    setRunning(true);
    d.drive();
  }, [identity.role, destroy, typeInto, cancelTyping]);

  // Automatic first run.
  useEffect(() => {
    if (startedRef.current) return;                 // Strict Mode double-invoke
    if (!identity.email || !identity.tenantId) return;

    const works = storageWorks();
    const key = tourKey(identity.email, identity.tenantId);
    let seen = false;
    try { seen = works && window.localStorage.getItem(key) === "1"; } catch { seen = false; }

    if (!shouldAutoStart({ seen, storageWorks: works, impersonating: identity.impersonating, uiReady })) return;

    startedRef.current = true;
    // Marked as shown when it STARTS. Closing it immediately is an answer,
    // and re-asking somebody who already said no is the worst outcome here.
    try { window.localStorage.setItem(key, "1"); } catch { /* blocked; we already declined to auto-start next time */ }
    // One frame, so the shell has painted before anything is measured.
    const id = window.setTimeout(startTour, 400);
    return () => window.clearTimeout(id);
  }, [identity.email, identity.tenantId, identity.impersonating, uiReady, startTour]);

  useEffect(() => destroy, [destroy]);

  return { startTour, running };
}
