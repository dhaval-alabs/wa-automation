// Pure parsers for Meta WhatsApp inbound / echoed message payloads.
//
// Kept out of the webhook route so they can be tested without standing up the
// route's whole import graph (Supabase, Meta client, LLM, flow engine). No I/O
// here — anything that fetches or stores belongs in the route.

// Parses a WhatsApp form (Flows) submission into { field: answer } pairs.
export function formAnswers(m: Record<string, unknown>): Record<string, string> | null {
  const it = m.interactive as Record<string, unknown> | undefined;
  const nfm = it?.nfm_reply as Record<string, unknown> | undefined;
  if (!nfm?.response_json) return null;
  try {
    const resp = JSON.parse(nfm.response_json as string) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(resp)) {
      if (k === "flow_token" || v === null || v === undefined) continue;
      // Choice fields submit option ids like "1_Data_Science" — strip the index.
      const clean = (s: string) => s.replace(/^\d+_/, "").replaceAll("_", " ");
      out[k] = Array.isArray(v) ? v.map(x => clean(String(x))).join(", ") : clean(String(v));
    }
    return out;
  } catch { return null; }
}

// What the number can offer as a fallback when Meta withholds the content.
//
// `coex` = the number is also live on the WhatsApp Business phone app, so a
// message the API cannot show IS still readable — on the phone. That makes the
// difference between a dead-end warning and an instruction, so it is worth
// threading through. Never claim it for an API-only number: there is no app to
// open, and sending a counsellor to look for one is worse than saying nothing.
export interface MessageTextOpts { coex?: boolean }

// Extracts readable text from a Meta inbound / echoed message object.
//
// Anything that still returns a BARE "[<type> message]" is a media-only turn
// with no caption: llm.ts swaps that exact shape for "look at the attached
// file", and the Live Chat bubble hides a fully-bracketed body as a non-caption.
// Don't reshape those two without updating both call sites. Every other type
// now yields real content instead of an opaque placeholder — a counselor
// looking at "[unsupported message]" learns nothing about what the lead sent.
export function messageText(m: Record<string, unknown>, opts: MessageTextOpts = {}): string {
  const type = m.type as string;
  const node = (k: string) => m[k] as Record<string, unknown> | undefined;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  // A malformed payload must never throw: the webhook's caller only LOGS the
  // error, so a throw in here silently drops the customer's message.
  const arr = (v: unknown) => (Array.isArray(v) ? v : []) as Record<string, unknown>[];

  if (type === "text") return str(node("text")?.body);
  if (type === "button") return str(node("button")?.text);
  if (type === "interactive") {
    const it = node("interactive");
    const answers = formAnswers(m);
    if (answers) {
      const lines = Object.entries(answers).map(([k, v]) => `${k.replaceAll("_", " ")}: ${v}`);
      return `[form] ${lines.join(" · ") || "submitted"}`;
    }
    const br = (it?.button_reply ?? it?.list_reply) as Record<string, unknown> | undefined;
    return str(br?.title);
  }
  // A tap-react on one of our messages — Meta omits "emoji" when the customer
  // REMOVES their reaction, not just when they add one.
  if (type === "reaction") return str(node("reaction")?.emoji) || "(removed a reaction)";

  // Captioned media: the caption IS the message. Uncaptioned keeps the
  // placeholder so the AI is told to look at the re-hosted file instead.
  if (type === "image" || type === "video" || type === "sticker") {
    return str(node(type)?.caption) || `[${type} message]`;
  }
  // A document's FILENAME is real information and was being discarded —
  // "[document message]" told a counselor nothing about what arrived.
  if (type === "document") {
    const d = node("document");
    const name = str(d?.filename);
    return [str(d?.caption), name && `📄 ${name}`].filter(Boolean).join(" · ") || "[document message]";
  }
  // Replaced by the transcript (or "🎤 Voice note") in handleInbound; this is
  // what a coexistence echo of a counselor's own voice note shows.
  if (type === "audio") return "🎤 Voice note";

  if (type === "location") {
    const l = node("location");
    const lat = l?.latitude, lon = l?.longitude;
    const where = [str(l?.name), str(l?.address)].filter(Boolean).join(", ");
    const pin = lat != null && lon != null ? ` — https://maps.google.com/?q=${lat},${lon}` : "";
    return `📍 ${where || "Location shared"}${pin}`;
  }
  if (type === "contacts") {
    const list = arr(m.contacts).map(c => {
      const nm = str((c.name as Record<string, unknown> | undefined)?.formatted_name);
      const ph = str(arr(c.phones)[0]?.phone);
      return [nm, ph].filter(Boolean).join(" ");
    }).filter(Boolean).join("; ");
    return `👤 Contact shared${list ? `: ${list}` : ""}`;
  }
  if (type === "order") {
    const o = node("order");
    const n = arr(o?.product_items).length;
    return `🛒 Order — ${n} item(s)${str(o?.text) ? `: ${str(o?.text)}` : ""}`;
  }
  // WhatsApp's own notices ("X changed their phone number") already carry a
  // readable sentence; use it rather than "[system message]".
  if (type === "system") return str(node("system")?.body) || "(WhatsApp system notification)";
  if (type === "request_welcome") return "(opened the chat)";

  // An edit of an earlier message. Meta has not settled on one shape here and
  // the coexistence echo differs from inbound, so the known paths are tried
  // first and then the payload is SCANNED — guessing more field names is what
  // produced the shotgun list, and a counselor reading "(edited an earlier
  // message)" with no text learns nothing about what the customer now says.
  if (type === "edit") {
    const ed = node("edit") ?? node("edited") ?? node("text");
    const known = str(ed?.body) || str(ed?.text) || str(node("text")?.body);
    const body = known || findMessageBody(m);
    if (!body) {
      // Whatever shape this was, it is one we cannot read. Log it so the next
      // edit reveals the field instead of the fallback quietly winning forever.
      console.warn(JSON.stringify({ tag: "wa_edit_body_unreadable", keys: Object.keys(m) }));
      return "✏️ (edited an earlier message — content not provided by WhatsApp)";
    }
    return `✏️ (edited) ${body}`;
  }

  // The customer deleted a message for everyone. "[revoke message]" is Meta's
  // internal word leaking into a counselor's inbox; say what happened.
  if (type === "revoke" || type === "message_revoke" || type === "unsupported_revoke") {
    return "🚫 (this message was deleted)";
  }

  // Meta withheld the content itself — a poll, view-once media, a newer format.
  //
  // There is nothing to render: the webhook carries an errors[] entry and no
  // message body, so no amount of parsing produces the customer's words. What
  // WAS wrong was the bubble: "Unsupported message — Message type unknown" is
  // Meta's diagnostic text, and it left a counsellor unable to tell what
  // arrived or what to do next.
  //
  // So: scan the payload first (some of these do carry a caption), then say in
  // plain words what kind of thing it was, and — on a coexistence line — where
  // it can actually be read.
  if (type === "unsupported") {
    const scanned = findMessageBody(m);
    if (scanned) return scanned;

    const err = arr(m.errors)[0];
    const code = Number(err?.code) || 0;
    const why = [
      str(err?.title), str(err?.message),
      str((err?.error_data as Record<string, unknown> | undefined)?.details),
    ].filter(Boolean).join(" ").toLowerCase();

    // Only two shapes have ever actually arrived on this account, and they mean
    // different things: "unavailable" is a message WhatsApp could not fetch
    // (typically view-once, which is gone the moment it is opened), while
    // "unknown"/131051 is a format the Cloud API does not carry at all.
    const gone = /unavailable|expired|not found|deleted/.test(why);
    const what = gone
      ? "a message WhatsApp couldn't fetch — usually a view-once photo or video"
      : "a message type WhatsApp's API can't carry — usually a poll, a view-once photo, or a newer format";

    // Logged because the payload is the ONLY way to learn which formats real
    // customers send, and therefore which ones are worth supporting properly.
    // Without this the fallback quietly wins forever and nobody finds out.
    console.warn(JSON.stringify({ tag: "wa_unsupported_message", code, why: why || undefined, keys: Object.keys(m) }));

    return opts.coex
      ? `📱 The customer sent ${what}. Open this chat in the WhatsApp app on this number to see it.`
      : `📱 The customer sent ${what}. Ask them to resend it as a normal message.`;
  }

  // An inbound type nobody has documented yet. Scanning beats a placeholder:
  // if there is a body, caption or text anywhere in the payload it is the
  // customer's words, and showing them is always better than naming the type.
  const scanned = findMessageBody(m);
  if (scanned) return scanned;
  console.warn(JSON.stringify({ tag: "wa_unknown_message_type", type, keys: Object.keys(m) }));
  return `[${type} message]`;
}

// Last resort for a message whose text is somewhere we did not predict.
//
// Walks the payload for the first plausible human-readable body. Deliberately
// narrow about WHERE it will look — only `body` / `text` / `caption` string
// fields — and about what it will accept, so an id, a token or a mime type can
// never be shown to a counselor as if it were the customer's words.
//
// This exists because message edits arrive in a shape Meta keeps changing, and
// the alternative (adding another guessed field name each time) has already
// been tried. Anything this finds is real message content by construction; if it
// finds nothing, the caller says so plainly rather than inventing a placeholder.
export function findMessageBody(m: Record<string, unknown>, depth = 0): string {
  if (depth > 4 || !m || typeof m !== "object") return "";
  const CONTENT_KEYS = new Set(["body", "text", "caption"]);
  // Never mined for content: these hold ids, tokens and metadata that would
  // read as gibberish in a chat bubble.
  const SKIP = new Set(["context", "errors", "identity", "referral", "edit_history"]);
  for (const [k, v] of Object.entries(m)) {
    if (SKIP.has(k)) continue;
    if (typeof v === "string" && CONTENT_KEYS.has(k)) {
      const t = v.trim();
      // A wamid or a bare id is not a message. Require something with a space
      // or a non-id character before believing it is prose.
      if (t && !/^wamid\.[A-Za-z0-9_=-]+$/.test(t)) return t;
    }
  }
  for (const [k, v] of Object.entries(m)) {
    if (SKIP.has(k) || !v || typeof v !== "object" || Array.isArray(v)) continue;
    const found = findMessageBody(v as Record<string, unknown>, depth + 1);
    if (found) return found;
  }
  return "";
}
