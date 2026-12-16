// The profile photo editor (16 Dec 2026): after picking a photo you zoom, drag
// it into the round frame and turn it, and only that square is saved.
//
// The maths lives in lib/photocrop.ts so it can be checked here: the photo
// always fills the frame, zooming keeps the middle where it is, turning turns
// the position with it, and the saved picture is drawn exactly as shown.

import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "fs";
import { join } from "path";
import {
  CROP_BOX, CROP_OUT, ZOOM_MAX, SOURCE_MAX_BYTES,
  coverScale, clampCrop, rezoom, turn, drawCrop, cropStyle, photoProblem, type Crop,
} from "../photocrop";
import { PhotoCropper } from "../../components/photo-cropper";
import { ProfileForm, type MyProfile } from "../../components/profile-menu";

const visible = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const start: Crop = { zoom: 1, x: 0, y: 0, rot: 0 };

describe("fitting the photo to the frame", () => {
  it("at zoom 1 the short side fills the frame, whichever way it is turned", () => {
    expect(coverScale(1000, 500, 0, 280)).toBeCloseTo(0.56);
    expect(coverScale(1000, 500, 90, 280)).toBeCloseTo(0.56);
    expect(coverScale(600, 1200, 0, 280)).toBeCloseTo(280 / 600);
  });

  it("the photo can only move as far as it still fills the frame", () => {
    // 1000x500 at 0.56 is 560x280 on screen: 140px spare left and right, none up or down.
    const c = clampCrop({ ...start, x: 500, y: 50 }, 1000, 500, 280);
    expect(c.x).toBeCloseTo(140);
    expect(c.y).toBe(0);
    expect(clampCrop({ ...start, x: -500 }, 1000, 500, 280).x).toBeCloseTo(-140);
  });

  it("zoom stays between 1 and the maximum", () => {
    expect(clampCrop({ ...start, zoom: 0.4 }, 800, 800, 280).zoom).toBe(1);
    expect(clampCrop({ ...start, zoom: 99 }, 800, 800, 280).zoom).toBe(ZOOM_MAX);
  });

  it("whatever is asked for, no empty corner ever shows in the frame", () => {
    const sizes: [number, number][] = [[1000, 500], [500, 1000], [4032, 3024], [300, 300], [120, 2000]];
    for (const [w, h] of sizes) for (const rot of [0, 90, 180, 270] as const) for (const zoom of [0.5, 1, 1.7, 3, 9]) {
      for (const [x, y] of [[0, 0], [9999, -9999], [-123, 456], [50, 50]]) {
        const c = clampCrop({ zoom, x, y, rot }, w, h, CROP_BOX);
        const s = coverScale(w, h, rot, CROP_BOX) * c.zoom;
        const [tw, th] = rot % 180 === 0 ? [w, h] : [h, w];
        expect(Math.abs(c.x) + CROP_BOX / 2).toBeLessThanOrEqual(tw * s / 2 + 1e-6);
        expect(Math.abs(c.y) + CROP_BOX / 2).toBeLessThanOrEqual(th * s / 2 + 1e-6);
      }
    }
  });
});

describe("zooming and turning", () => {
  it("zooming keeps the same part of the photo in the middle", () => {
    const c = rezoom({ zoom: 2, x: 100, y: 0, rot: 0 }, 4, 1000, 500, 280);
    expect(c.zoom).toBe(4);
    expect(c.x).toBeCloseTo(200);
  });

  it("zooming back out pulls the photo back so it still fills the frame", () => {
    const c = rezoom({ zoom: 4, x: 900, y: 400, rot: 0 }, 1, 1000, 500, 280);
    expect(c).toMatchObject({ zoom: 1, y: 0 });
    expect(c.x).toBeCloseTo(140);
  });

  it("turning goes a quarter turn clockwise and the position turns with it", () => {
    const c = turn({ zoom: 2, x: 50, y: 0, rot: 0 }, 1000, 1000, 280);
    expect(c.rot).toBe(90);
    expect(c.x).toBeCloseTo(0);
    expect(c.y).toBeCloseTo(50);
    let r: Crop = start;
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) { r = turn(r, 800, 600, 280); seen.push(r.rot); }
    expect(seen).toEqual([90, 180, 270, 0]);
  });
});

describe("the saved picture", () => {
  it("is drawn exactly as the frame shows it, on white", () => {
    const calls: [string, ...unknown[]][] = [];
    const ctx = {
      set fillStyle(v: string) { calls.push(["fillStyle", v]); },
      set imageSmoothingQuality(v: string) { calls.push(["quality", v]); },
      fillRect: (...a: unknown[]) => calls.push(["fillRect", ...a]),
      translate: (...a: unknown[]) => calls.push(["translate", ...a]),
      rotate: (...a: unknown[]) => calls.push(["rotate", ...a]),
      scale: (...a: unknown[]) => calls.push(["scale", ...a]),
      drawImage: (...a: unknown[]) => calls.push(["drawImage", ...a]),
    };
    const img = { tag: "photo" };
    drawCrop(ctx as never, img as never, 1000, 500, { zoom: 2, x: 10, y: -20, rot: 90 }, 280, 512);
    const k = 512 / 280, s = (280 / 500) * 2;
    const names = calls.map(c => c[0]);
    expect(names.indexOf("fillRect")).toBeLessThan(names.indexOf("drawImage"));
    expect(calls).toContainEqual(["fillStyle", "#ffffff"]);
    expect(calls).toContainEqual(["fillRect", 0, 0, 512, 512]);
    const at = (n: string) => calls.find(c => c[0] === n)!.slice(1) as number[];
    expect(at("translate")[0]).toBeCloseTo(256 + 10 * k);
    expect(at("translate")[1]).toBeCloseTo(256 - 20 * k);
    expect(at("rotate")[0]).toBeCloseTo(Math.PI / 2);
    expect(at("scale")[0]).toBeCloseTo(s * k);
    expect(at("scale")[1]).toBeCloseTo(s * k);
    expect(calls.find(c => c[0] === "drawImage")!.slice(1)).toEqual([img, -500, -250, 1000, 500]);
  });

  it("is a square of a fixed size, far under the 2 MB the server accepts", () => {
    expect(CROP_OUT).toBe(512);
  });

  it("the frame and the small preview show the same crop, just smaller", () => {
    const c: Crop = { zoom: 2, x: 10, y: -20, rot: 90 };
    expect(cropStyle(c, 1000, 500, 280).transform).toBe("translate(-50%, -50%) translate(10px, -20px) rotate(90deg) scale(1.12)");
    expect(cropStyle(c, 1000, 500, 280, 56).transform).toBe("translate(-50%, -50%) translate(2px, -4px) rotate(90deg) scale(0.224)");
    // Tailwind caps images at their box: the photo must keep its own size.
    expect(cropStyle(c, 1000, 500, 280)).toMatchObject({ width: 1000, height: 500, maxWidth: "none" });
  });
});

describe("which photos can be picked", () => {
  it("a JPG, PNG or WebP up to 20 MB; the crop makes it small before upload", () => {
    expect(SOURCE_MAX_BYTES).toBe(20 * 1024 * 1024);
    expect(photoProblem({ type: "image/jpeg", size: 8 * 1024 * 1024 })).toBeNull();
    expect(photoProblem({ type: "image/webp", size: 1000 })).toBeNull();
    expect(photoProblem({ type: "image/gif", size: 1000 })).toMatch(/JPG, PNG or WebP/);
    expect(photoProblem({ type: "image/png", size: SOURCE_MAX_BYTES + 1 })).toMatch(/over 20 MB/);
  });
});

describe("the editor", () => {
  it("zoom, turn, start over, a preview, then cancel or use the photo", () => {
    const file = { name: "me.jpg", type: "image/jpeg", size: 1000 } as File;
    const out = renderToStaticMarkup(createElement(PhotoCropper, { file, busy: false, onCancel() {}, onDone() {} }));
    expect(out).toMatch(/<input[^>]*type="range"[^>]*>/);
    expect(out).toMatch(/aria-label="Zoom"/);
    expect(out).toMatch(/min="1"/);
    expect(out).toMatch(new RegExp(`max="${ZOOM_MAX}"`));
    const text = visible(out);
    for (const w of ["Turn", "Start over", "Cancel", "Use this photo", "How your team sees it"]) expect(text).toContain(w);
    expect(text).toMatch(/Drag to move/);
  });

  it("the profile panel opens the editor for a picked photo and uploads only the edited one", () => {
    const src = readFileSync(join(__dirname, "../../components/profile-menu.tsx"), "utf8");
    const pick = src.slice(src.indexOf("function pickPhoto"), src.indexOf("}", src.indexOf("setCropFile(f)")));
    expect(pick).toMatch(/photoProblem\(f\)/);
    expect(pick).toMatch(/setCropFile\(f\)/);
    expect(pick).not.toMatch(/uploadFile/);
    expect(src).toMatch(/<PhotoCropper[\s\S]{0,200}onDone=\{savePhoto\}/);
    expect(src).toMatch(/async function savePhoto\(edited: File\)[\s\S]{0,300}uploadFile\(edited, "asset"\)/);
  });

  it("the profile panel says you can adjust the photo", () => {
    const me: MyProfile = { email: "priya@biz.test", name: "Priya Sharma", title: "", avatarUrl: null, editable: true };
    const out = renderToStaticMarkup(createElement(ProfileForm, { profile: me, onSaved() {} }));
    expect(visible(out)).toMatch(/zoom, move and turn it/);
  });
});
