"use client";

// The profile photo editor (16 Dec 2026), shown inside "Your profile" after a
// photo is picked. Zoom with the slider, the mouse wheel or two fingers; drag
// to move; turn a quarter at a time. The round guide is what your team sees.
// "Use this photo" draws the frame onto a small square JPG and hands that back;
// the original never leaves the browser. The maths is in lib/photocrop.ts.

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Loader2, RotateCw, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { CROP_BOX, CROP_OUT, ZOOM_MAX, clampCrop, cropStyle, drawCrop, rezoom, turn, type Crop } from "@/lib/photocrop";

const START: Crop = { zoom: 1, x: 0, y: 0, rot: 0 };
const PREVIEW = 48;
const BTN = "inline-flex items-center gap-1.5 px-3 h-8 rounded-control border border-line text-xs font-bold text-ink-700 hover:bg-canvas disabled:opacity-60";

type Props = {
  file: File;
  busy: boolean;
  note?: { ok: boolean; text: string } | null;
  onCancel: () => void;
  onDone: (edited: File) => void;
};

export function PhotoCropper({ file, busy, note, onCancel, onDone }: Props) {
  const [src, setSrc] = useState<string | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [crop, setCrop] = useState<Crop>(START);
  const [problem, setProblem] = useState<string | null>(null);
  const photo = useRef<HTMLImageElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; zoom: number } | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url); setSize(null); setCrop(START); setProblem(null);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // The wheel zooms. React's onWheel can't stop the page scrolling, so it is a
  // real listener.
  useEffect(() => {
    const el = frame.current;
    if (!el || !size) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setCrop(c => rezoom(c, c.zoom * Math.exp(-e.deltaY * 0.0015), size.w, size.h));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [size]);

  const ready = !!size && !busy;
  const spread = () => {
    const [a, b] = [...pointers.current.values()];
    return Math.hypot(a.x - b.x, a.y - b.y) || 1;
  };

  function down(e: PointerEvent<HTMLDivElement>) {
    if (!ready) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) pinch.current = { d: spread(), zoom: crop.zoom };
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const prev = pointers.current.get(e.pointerId);
    if (!prev || !size) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size >= 2 && pinch.current) {
      const p = pinch.current;
      setCrop(c => rezoom(c, p.zoom * (spread() / p.d), size.w, size.h));
    } else if (pointers.current.size === 1) {
      const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
      setCrop(c => clampCrop({ ...c, x: c.x + dx, y: c.y + dy }, size.w, size.h));
    }
  }
  function up(e: PointerEvent<HTMLDivElement>) {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  }
  function key(e: KeyboardEvent<HTMLDivElement>) {
    if (!ready) return;
    const step = e.shiftKey ? 24 : 8;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key]) {
      e.preventDefault();
      const [dx, dy] = moves[e.key];
      setCrop(c => clampCrop({ ...c, x: c.x + dx, y: c.y + dy }, size.w, size.h));
    } else if (e.key === "+" || e.key === "=" || e.key === "-") {
      e.preventDefault();
      setCrop(c => rezoom(c, c.zoom + (e.key === "-" ? -0.1 : 0.1), size.w, size.h));
    }
  }

  function use() {
    const img = photo.current;
    if (!img || !size) return;
    const canvas = document.createElement("canvas");
    canvas.width = CROP_OUT; canvas.height = CROP_OUT;
    const ctx = canvas.getContext("2d");
    if (!ctx) { setProblem("Your browser couldn't edit this photo. Try another browser."); return; }
    drawCrop(ctx, img, size.w, size.h, crop);
    canvas.toBlob(blob => {
      if (!blob) { setProblem("Your browser couldn't edit this photo. Try another browser."); return; }
      onDone(new File([blob], "profile.jpg", { type: "image/jpeg" }));
    }, "image/jpeg", 0.9);
  }

  const shown = size ? cropStyle(crop, size.w, size.h) : null;
  const small = size ? cropStyle(crop, size.w, size.h, CROP_BOX, PREVIEW) : null;
  const message = problem ? { ok: false, text: problem } : note;

  return (
    <div className="space-y-4">
      <p className="text-xs text-ink-600">Drag to move. Zoom with the slider, the mouse wheel or two fingers. The circle is what your team sees.</p>

      <div ref={frame} tabIndex={ready ? 0 : -1} role="group"
        aria-label="Photo position. Use the arrow keys to move it, and plus or minus to zoom."
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}
        style={{ width: CROP_BOX, height: CROP_BOX, touchAction: "none" }}
        className={`relative mx-auto overflow-hidden rounded-card bg-ink-900 select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${ready ? "cursor-grab active:cursor-grabbing" : ""}`}>
        {src && (
          // eslint-disable-next-line @next/next/no-img-element -- a local photo being edited, drawn at its own size
          <img ref={photo} src={src} alt="" draggable={false}
            onLoad={e => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onError={() => setProblem("This photo can't be opened. Choose a JPG, PNG or WebP photo.")}
            style={shown ?? { opacity: 0 }}
            className="absolute left-1/2 top-1/2 origin-center pointer-events-none" />
        )}
        <div aria-hidden="true" className="absolute inset-0 rounded-full pointer-events-none border-2 border-white/80"
          style={{ boxShadow: "0 0 0 9999px rgba(15, 23, 42, 0.55)" }} />
        {!size && !problem && (
          <p className="absolute inset-0 flex items-center justify-center text-xs font-semibold text-white">Opening your photo…</p>
        )}
      </div>

      <div className="flex items-center gap-2.5 max-w-[280px] mx-auto">
        <ZoomOut className="w-4 h-4 text-ink-400 shrink-0" aria-hidden="true" />
        <input type="range" aria-label="Zoom" min={1} max={ZOOM_MAX} step={0.01} value={crop.zoom} disabled={!ready}
          onChange={e => size && setCrop(c => rezoom(c, Number(e.target.value), size.w, size.h))}
          className="flex-1 accent-brand-700" />
        <ZoomIn className="w-4 h-4 text-ink-400 shrink-0" aria-hidden="true" />
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2">
        <button type="button" disabled={!ready} onClick={() => size && setCrop(c => turn(c, size.w, size.h))} className={BTN}>
          <RotateCw className="w-3.5 h-3.5" aria-hidden="true" /> Turn
        </button>
        <button type="button" disabled={!ready} onClick={() => setCrop(START)} className={BTN}>
          <Undo2 className="w-3.5 h-3.5" aria-hidden="true" /> Start over
        </button>
      </div>

      <div className="flex items-center justify-center gap-3">
        <span className="relative overflow-hidden rounded-full bg-ink-900 shrink-0" style={{ width: PREVIEW, height: PREVIEW }}>
          {src && small && (
            // eslint-disable-next-line @next/next/no-img-element -- the same local photo, as a small preview
            <img src={src} alt="" draggable={false} style={small} className="absolute left-1/2 top-1/2 origin-center pointer-events-none" />
          )}
        </span>
        <span className="text-xs text-ink-600">How your team sees it</span>
      </div>

      {message && <p role="status" className={`text-xs rounded-control px-3 py-2 ${message.ok ? "text-brand-700 bg-brand-50" : "text-red-700 bg-red-50"}`}>{message.text}</p>}

      <div className="flex items-center gap-2 pt-1">
        <button type="button" onClick={use} disabled={!ready}
          className="px-4 py-2 rounded-control bg-brand-700 hover:bg-brand-600 text-white text-[13px] font-semibold inline-flex items-center gap-2 disabled:opacity-60">
          {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />} Use this photo
        </button>
        <button type="button" onClick={onCancel} disabled={busy}
          className="px-4 py-2 rounded-control text-[13px] font-semibold text-ink-600 hover:bg-canvas disabled:opacity-60">
          Cancel
        </button>
      </div>
    </div>
  );
}
