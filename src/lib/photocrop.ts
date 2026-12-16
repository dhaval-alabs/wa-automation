// The profile photo editor's maths (16 Dec 2026). Pure and client-safe.
//
// The editor shows the photo inside a square frame (CROP_BOX px on screen) with
// a round guide. The person zooms, drags and turns it; what is inside the frame
// is drawn onto a CROP_OUT px square and only that is uploaded. So a large phone
// photo becomes a small JPG, and the face can be put in the middle.
//
// A crop is the zoom (1 = the short side just fills the frame), a quarter-turn,
// and how far the middle of the photo sits from the middle of the frame, in
// on-screen pixels.

import { PHOTO_TYPES } from "./profile";

export const CROP_BOX = 280;
export const CROP_OUT = 512;
export const ZOOM_MAX = 4;
export const SOURCE_MAX_BYTES = 20 * 1024 * 1024;

export type Turn = 0 | 90 | 180 | 270;
export interface Crop { zoom: number; x: number; y: number; rot: Turn }

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const turned = (w: number, h: number, rot: Turn) => (rot % 180 === 0 ? { w, h } : { w: h, h: w });

/** The on-screen scale at zoom 1: the photo's short side, as turned, fills the frame. */
export function coverScale(w: number, h: number, rot: Turn, box = CROP_BOX): number {
  const t = turned(w, h, rot);
  return box / Math.min(t.w, t.h);
}

/** The same crop, pulled back so the photo still fills the whole frame. */
export function clampCrop(c: Crop, w: number, h: number, box = CROP_BOX): Crop {
  const zoom = clamp(c.zoom, 1, ZOOM_MAX);
  const s = coverScale(w, h, c.rot, box) * zoom;
  const t = turned(w, h, c.rot);
  const mx = Math.max(0, (t.w * s - box) / 2);
  const my = Math.max(0, (t.h * s - box) / 2);
  return { zoom, rot: c.rot, x: clamp(c.x, -mx, mx), y: clamp(c.y, -my, my) };
}

/** A new zoom that keeps the same part of the photo in the middle of the frame. */
export function rezoom(c: Crop, zoom: number, w: number, h: number, box = CROP_BOX): Crop {
  const z = clamp(zoom, 1, ZOOM_MAX);
  const k = z / c.zoom;
  return clampCrop({ ...c, zoom: z, x: c.x * k, y: c.y * k }, w, h, box);
}

/** A quarter turn clockwise; the photo's position turns with it. */
export function turn(c: Crop, w: number, h: number, box = CROP_BOX): Crop {
  const rot = ((c.rot + 90) % 360) as Turn;
  return clampCrop({ ...c, rot, x: -c.y, y: c.x }, w, h, box);
}

type Ctx = Pick<CanvasRenderingContext2D, "fillRect" | "translate" | "rotate" | "scale" | "drawImage" | "fillStyle" | "imageSmoothingQuality">;

/** Draw what the frame shows onto an `out` px square, on white (a see-through PNG would turn black as a JPG). */
export function drawCrop(ctx: Ctx, img: CanvasImageSource, w: number, h: number, c: Crop, box = CROP_BOX, out = CROP_OUT): void {
  const k = out / box;
  const s = coverScale(w, h, c.rot, box) * c.zoom;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, out, out);
  ctx.imageSmoothingQuality = "high";
  ctx.translate(out / 2 + c.x * k, out / 2 + c.y * k);
  ctx.rotate((c.rot * Math.PI) / 180);
  ctx.scale(s * k, s * k);
  ctx.drawImage(img, -w / 2, -h / 2, w, h);
}

const r4 = (n: number) => Math.round(n * 10000) / 10000;

/**
 * The style that places the photo, at its own size, in a frame `view` px wide
 * (the editor's frame, or a small preview of the same crop). The element sits
 * with its top-left corner in the middle of the frame (left/top 50%).
 */
export function cropStyle(c: Crop, w: number, h: number, box = CROP_BOX, view = box) {
  const v = view / box;
  const s = coverScale(w, h, c.rot, box) * c.zoom * v;
  return {
    width: w, height: h, maxWidth: "none",
    transform: `translate(-50%, -50%) translate(${r4(c.x * v)}px, ${r4(c.y * v)}px) rotate(${c.rot}deg) scale(${r4(s)})`,
  };
}

/** Why this file can't be used as a photo, or null when it can. */
export function photoProblem(f: { type: string; size: number }): string | null {
  if (!PHOTO_TYPES.includes(f.type)) return "Choose a JPG, PNG or WebP photo.";
  if (f.size > SOURCE_MAX_BYTES) return "That photo is over 20 MB. Choose a smaller one.";
  return null;
}
