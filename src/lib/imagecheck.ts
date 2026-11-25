// Is this file an image WhatsApp will accept as a template header?
//
// Meta takes JPEG or PNG, at most 5 MB, for an IMAGE header. Anything else
// (WebP, GIF, HEIC, a renamed PDF) makes the send fail at Meta, so it is
// refused here, at upload, with a reason a person can act on. The type is read
// from the file's first bytes, never from its name or the server's header.
//
// WhatsApp shows a header image at about 1.91:1. A square or tall creative is
// not refused, but cropped on the phone, so it gets a warning with the size.

export const MAX_HEADER_IMAGE_BYTES = 5 * 1024 * 1024;
const IDEAL_RATIO = 1.91;

export interface ImageFacts {
  mime: "image/jpeg" | "image/png";
  width: number | null;
  height: number | null;
  bytes: number;
}

export type ImageVerdict =
  | { ok: true; facts: ImageFacts; warning?: string }
  | { ok: false; reason: string };

function sniff(b: Uint8Array): ImageFacts["mime"] | "webp" | "gif" | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "image/png";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "webp";
  if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "gif";
  return null;
}

function pngSize(b: Uint8Array): [number, number] | null {
  if (b.length < 24) return null;
  const w = ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0;
  const h = ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0;
  return w && h ? [w, h] : null;
}

// Walk the JPEG segments to the first frame header (SOF0–SOF15, except the
// DHT/JPG/DAC markers that share the range).
function jpegSize(b: Uint8Array): [number, number] | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }                         // fill byte
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }   // no length
    const len = (b[i + 2] << 8) | b[i + 3];
    const isSof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
    if (isSof) {
      const h = (b[i + 5] << 8) | b[i + 6];
      const w = (b[i + 7] << 8) | b[i + 8];
      return w && h ? [w, h] : null;
    }
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

export function checkHeaderImage(b: Uint8Array): ImageVerdict {
  if (!b.length) return { ok: false, reason: "The file is empty." };
  const kind = sniff(b);
  if (kind === "webp" || kind === "gif") {
    return { ok: false, reason: `This is a ${kind.toUpperCase()} image. WhatsApp only accepts JPEG or PNG for a template image: export it as JPEG or PNG and upload again.` };
  }
  if (!kind) return { ok: false, reason: "This is not a JPEG or PNG image. WhatsApp only accepts JPEG or PNG for a template image." };
  if (b.length > MAX_HEADER_IMAGE_BYTES) {
    return { ok: false, reason: `The image is ${(b.length / 1024 / 1024).toFixed(1)} MB. WhatsApp allows at most 5 MB: export it smaller and upload again.` };
  }
  const size = kind === "image/png" ? pngSize(b) : jpegSize(b);
  const facts: ImageFacts = { mime: kind, width: size?.[0] ?? null, height: size?.[1] ?? null, bytes: b.length };
  if (size) {
    const ratio = size[0] / size[1];
    if (ratio < 1.6 || ratio > 2.3) {
      return {
        ok: true, facts,
        warning: `This image is ${size[0]}×${size[1]}. WhatsApp shows template images at about 1.91:1 (for example 1200×628), so the ${ratio > 2.3 ? "sides" : "top and bottom"} will be cropped on the phone.`,
      };
    }
  }
  return { ok: true, facts };
}

export function idealRatio(): number { return IDEAL_RATIO; }
