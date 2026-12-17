// The words that stop marketing, undo a stop, or give consent — in English,
// Arabic and Hindi — for every channel (WhatsApp, Instagram, Messenger).
//
// Why more than English: withdrawing consent must be as easy as giving it
// (DPDP s.6(4)), and Saudi PDPL / UAE / Oman PDPL want an easy opt-out from
// marketing. A Gulf customer who writes "إيقاف" or an Indian customer who
// writes "बंद करो" means STOP exactly as much as one who writes "stop".
//
// The WHOLE message must be one of these, never a word inside a sentence: a
// person who is opted out is ignored on that number, so "please stop calling
// me, I'll come tomorrow" must stay a normal message. Only light clean-up is
// done first: spaces, a trailing full stop or "!", Arabic diacritics, tatweel
// and the alef/hamza spellings people mix freely. A "?" is left alone: a
// question is not an instruction.
//
// The confirmations answer in the language the person used. The Arabic and
// Hindi wording should be checked by a native speaker before a big rollout.

export type OptLang = "en" | "ar" | "hi";

const EN_STOP = /^(stop|unsubscribe|cancel|opt[\s-]?out)$/i;
const EN_START = /^(start|unstop|subscribe|opt[\s-]?in)$/i;
const EN_OPTIN = /^(opt[\s-]?in|subscribe)$/i;

// Arabic, as written after normalise() (every alef with hamza/madda → ا).
const AR_STOP = ["ايقاف", "اوقف", "توقف", "قف", "الغاء", "الغاء الاشتراك", "ايقاف الاشتراك", "ايقاف الرسائل", "لا ترسل", "لا ترسل رسائل"];
const AR_START = ["ابدا", "استئناف", "اشتراك", "اشترك", "تفعيل"];
const AR_OPTIN = ["اشتراك", "اشترك"];

// Hindi in Devanagari, and the same said in Latin letters (Hinglish).
const HI_STOP = [
  "बंद", "बन्द", "बंद करो", "बंद करें", "बंद कर दो", "बंद कीजिए", "बन्द करो", "बन्द करें",
  "रोको", "रोकें", "रोक दो", "मत भेजो", "मत भेजें", "संदेश मत भेजो", "संदेश मत भेजें", "मैसेज मत भेजो", "मैसेज मत भेजें",
  "सदस्यता रद्द करें", "सदस्यता रद्द करो", "अनसब्सक्राइब",
];
const HI_LATIN_STOP = ["band karo", "bandh karo", "band kar do", "bandh kar do", "band karein", "band kare", "band kijiye", "mat bhejo", "message mat bhejo", "msg mat bhejo", "messages mat bhejo", "rok do"];
const HI_START = ["शुरू", "शुरू करो", "शुरू करें", "चालू करो", "चालू करें", "सब्सक्राइब", "सदस्यता लें"];
const HI_LATIN_START = ["shuru karo", "chalu karo", "start karo"];
const HI_OPTIN = ["सब्सक्राइब", "सदस्यता लें"];

/** The message as the word lists are written: trimmed, one space, no trailing . ! । ۔, Arabic spellings unified, lower case. */
export function normalise(text: string): string {
  return (text ?? "")
    .normalize("NFC")
    .replace(/[ً-ٰٟـ]/g, "")      // Arabic short vowels, shadda, tatweel
    .replace(/[آأإٱ]/g, "ا")  // آ أ إ ٱ → ا
    .replace(/[‌‍‎‏]/g, "")        // joiners and direction marks
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!।۔]+$/u, "")                // . ! । ۔ at the end
    .trim()
    .toLowerCase();
}

const has = (list: string[], t: string) => list.includes(t);

/** The language the message is written in, for the reply. Latin letters → English. */
export function optLang(text: string): OptLang {
  if (/[؀-ۿ]/.test(text)) return "ar";
  if (/[ऀ-ॿ]/.test(text)) return "hi";
  return "en";
}

/** The whole message asks to stop marketing. */
export function isOptOutWord(text: string): boolean {
  const t = normalise(text);
  return EN_STOP.test(t) || has(AR_STOP, t) || has(HI_STOP, t) || has(HI_LATIN_STOP, t);
}

/** The whole message asks to start again after a stop. */
export function isRestartWord(text: string): boolean {
  const t = normalise(text);
  return EN_START.test(t) || has(AR_START, t) || has(HI_START, t) || has(HI_LATIN_START, t);
}

/**
 * The whole message says "yes, message me" — the "Opt-In" button on a template
 * (in any of the three languages), or the same words typed. Consent is
 * recorded from it, so the list is narrow on purpose: "start" only undoes a
 * stop, and "yes" or "ok" answer all sorts of questions.
 */
export function isOptInReply(text: string): boolean {
  const t = normalise(text);
  return EN_OPTIN.test(t) || has(AR_OPTIN, t) || has(HI_OPTIN, t);
}

const REPLIES: Record<"stopped" | "restarted" | "optedIn", Record<OptLang, string>> = {
  stopped: {
    en: "You've been unsubscribed and won't receive further messages. Reply START to opt back in.",
    ar: "تم إلغاء اشتراكك ولن تصلك رسائل أخرى منا. أرسل «ابدأ» أو START للاشتراك من جديد.",
    hi: "आपकी सदस्यता बंद कर दी गई है, अब आपको हमारे संदेश नहीं मिलेंगे। फिर से जुड़ने के लिए «शुरू» या START लिखें।",
  },
  restarted: {
    en: "Welcome back! You're subscribed again and will receive our updates. Reply STOP anytime to opt out.",
    ar: "أهلاً بعودتك! تم تفعيل اشتراكك من جديد وستصلك تحديثاتنا. أرسل «إيقاف» أو STOP في أي وقت لإلغاء الاشتراك.",
    hi: "आपका फिर से स्वागत है! आपकी सदस्यता फिर से शुरू हो गई है। कभी भी रोकने के लिए «बंद» या STOP लिखें।",
  },
  optedIn: {
    en: "Thank you! You're subscribed and will receive our updates on WhatsApp. Reply STOP anytime to opt out.",
    ar: "شكراً لك! تم اشتراكك وستصلك تحديثاتنا على واتساب. أرسل «إيقاف» أو STOP في أي وقت لإلغاء الاشتراك.",
    hi: "धन्यवाद! आपने सदस्यता ले ली है, अब आपको WhatsApp पर हमारे अपडेट मिलेंगे। कभी भी रोकने के लिए «बंद» या STOP लिखें।",
  },
};

/** The confirmation for what just happened, in the language the person wrote in. */
export function optReply(kind: keyof typeof REPLIES, text: string): string {
  return REPLIES[kind][optLang(text)];
}
