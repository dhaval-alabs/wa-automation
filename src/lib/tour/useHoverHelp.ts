"use client";

// Contextual help after four seconds on a control.
//
// ── Why one listener and not many ──────────────────────────────────────────
//
// The admin shell renders thousands of controls and re-renders constantly.
// Attaching a listener per control means attaching them again on every
// render, and the duplicates are invisible until a bubble appears twice.
// So this listens ONCE on the document and finds the control by walking up
// from the event target — new controls work with no registration at all.
//
// ── What it refuses ────────────────────────────────────────────────────────
//
// Choosing the text is the risky half, and that lives in helptext.ts: no
// input values, nothing that smells like a secret, nothing already carrying
// a native tooltip. Here we only decide WHEN.

import { useEffect, useRef } from "react";
import { HELP_DELAY_MS, helpFor } from "./helptext";

const BUBBLE_ID = "mb-help-bubble";

export function useHoverHelp() {
  const timer = useRef<number | null>(null);
  const bubble = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof document === "undefined") return;

    const clearTimer = () => {
      if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; }
    };

    const hide = () => {
      clearTimer();
      bubble.current?.remove();
      bubble.current = null;
    };

    const show = (el: HTMLElement, text: string) => {
      hide();
      const b = document.createElement("div");
      b.id = BUBBLE_ID;
      b.className = "mb-help-bubble";
      b.setAttribute("role", "tooltip");
      // textContent, never innerHTML: the text can derive from a label on
      // the page, and a label is data.
      b.textContent = text;
      document.body.appendChild(b);
      bubble.current = b;

      // Positioned after insertion so the real size is known, and clamped
      // to the viewport so it is never half off-screen on a phone.
      const r = el.getBoundingClientRect();
      const bb = b.getBoundingClientRect();
      const gap = 8;
      let top = r.bottom + gap;
      if (top + bb.height > window.innerHeight - 8) top = Math.max(8, r.top - bb.height - gap);
      const left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - bb.width - 8));
      b.style.top = `${Math.round(top)}px`;
      b.style.left = `${Math.round(left)}px`;
      requestAnimationFrame(() => b.classList.add("is-in"));
    };

    const candidate = (t: EventTarget | null): HTMLElement | null => {
      if (!(t instanceof HTMLElement)) return null;
      // Nearest thing a person would call a control.
      return t.closest<HTMLElement>("button, a[href], [role='button'], [data-help], input, select, textarea");
    };

    const arm = (e: Event) => {
      // The tour owns the screen while it is running.
      if (document.querySelector(".driver-active, .driver-popover")) return;
      const el = candidate(e.target);
      if (!el || el.closest("#" + BUBBLE_ID)) return;
      const text = helpFor(el);
      if (!text) return;
      clearTimer();
      timer.current = window.setTimeout(() => show(el, text), HELP_DELAY_MS);
    };

    const leave = (e: Event) => {
      const to = (e as MouseEvent).relatedTarget;
      // Moving ONTO the bubble is reading it, not leaving.
      if (to instanceof HTMLElement && to.closest("#" + BUBBLE_ID)) return;
      hide();
    };

    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") hide(); else clearTimer(); };

    document.addEventListener("mouseover", arm, true);
    document.addEventListener("focusin", arm, true);
    document.addEventListener("mouseout", leave, true);
    document.addEventListener("focusout", hide, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("click", hide, true);
    document.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);

    return () => {
      hide();
      document.removeEventListener("mouseover", arm, true);
      document.removeEventListener("focusin", arm, true);
      document.removeEventListener("mouseout", leave, true);
      document.removeEventListener("focusout", hide, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("click", hide, true);
      document.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
    };
  }, []);
}
