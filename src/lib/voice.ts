// Voice AI (inbound) — transcribe customer voice notes so the bot understands and
// answers them like typed messages. Uses the platform Gemini key (same one that
// powers replies), which understands audio natively — no extra service or key.
//
// Best-effort and never throws into the message path: a failed transcription just
// returns null so the webhook can ask the customer to type instead.
//
// (Voice REPLIES — the bot speaking back — need a text-to-speech provider such as
// OpenAI and aren't built here yet; this is the inbound half.)

import { GoogleGenAI } from "@google/genai";
import { errorMessage } from "./errors";
import { resolveModel } from "./model-allowlist";

// Hard-coded, so it cannot drift the way env/database values can — but it still
// goes through the allowlist so that list is the single, complete answer to
// "which models can this app spend money on?".
const TRANSCRIBE_MODEL = resolveModel("gemini-2.5-flash", "chat", "gemini-2.5-flash", "code:voice.transcribe");

let client: GoogleGenAI | null = null;
function genai(): GoogleGenAI {
  if (!client) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("GEMINI_API_KEY not configured");
    client = new GoogleGenAI({ apiKey });
  }
  return client;
}

export interface InboundAudio { data: Buffer; mimeType: string }

// "audio/ogg; codecs=opus" → "audio/ogg" (Gemini wants the bare mime type).
function baseMime(m: string): string { return (m || "").split(";")[0].trim().toLowerCase(); }

// Maps an inbound media MIME type to the type Gemini can natively SEE in a chat
// turn — images, PDFs, and (short) videos. Audio is handled via transcription,
// not vision; non-PDF documents (docx, xlsx…) aren't supported as inline data,
// so they return null and fall back to text. Returns the cleaned MIME or null.
export function visionInlineMime(mime?: string | null): string | null {
  const m = baseMime(mime || "");
  if (!m) return null;
  if (m === "image/jpg") return "image/jpeg";
  if (m.startsWith("image/")) return m;
  if (m.startsWith("video/")) return m;
  if (m === "application/pdf") return m;
  return null;
}

// Transcribe an inbound voice note to text. Returns null on any failure.
export async function transcribeAudio(audio: InboundAudio): Promise<string | null> {
  try {
    const res = await (await genai()).models.generateContent({
      model: TRANSCRIBE_MODEL,
      contents: [{ role: "user", parts: [
        { inlineData: { mimeType: baseMime(audio.mimeType), data: audio.data.toString("base64") } },
        { text: "Transcribe this voice message verbatim. Return ONLY the transcript text, no quotes or commentary. If there is no intelligible speech, return an empty string." },
      ] }],
      config: { temperature: 0, maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 0 } },
    });
    return ((res.text ?? "").trim()) || null;
  } catch (err) {
    console.error("[voice] transcription failed:", errorMessage(err));
    return null;
  }
}

// Download a remote media file (Instagram delivers a CDN URL, not bytes). Returns
// the raw bytes so the caller can transcribe (audio) and/or re-host it for display
// (IG CDN URLs are short-lived, so we never store them directly). Used for voice
// notes AND inbound images/videos.
export async function downloadRemoteMedia(url: string): Promise<InboundAudio | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > 25 * 1024 * 1024) return null;
    return { data, mimeType: res.headers.get("content-type") || "application/octet-stream" };
  } catch (err) {
    console.error("[voice] remote download failed:", errorMessage(err));
    return null;
  }
}

// Transcribe a remote audio file by URL.
export async function transcribeRemoteAudio(url: string): Promise<string | null> {
  const audio = await downloadRemoteMedia(url);
  return audio ? transcribeAudio(audio) : null;
}
