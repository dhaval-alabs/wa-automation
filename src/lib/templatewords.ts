// A WhatsApp template's facts as a person reads them (Templates, 4 Dec).
//
// Meta names categories, statuses and languages in codes (MARKETING,
// IN_APPEAL, en_US). The screen says what they mean; the code is still what
// is stored and sent.

const CATEGORY: Record<string, string> = {
  MARKETING: "Promotional",
  UTILITY: "Update",
  AUTHENTICATION: "Login code",
};

const STATUS: Record<string, string> = {
  APPROVED: "Approved",
  PENDING: "Waiting for review",
  REJECTED: "Rejected",
  PAUSED: "Paused",
  DISABLED: "Turned off",
  IN_APPEAL: "Appealed",
};

const LANGUAGE: Record<string, string> = {
  en_US: "English (US)",
  en_GB: "English (UK)",
};

function sentence(code: string): string {
  const s = (code ?? "").replace(/_+/g, " ").trim().toLowerCase();
  return s ? s[0].toUpperCase() + s.slice(1) : "";
}

export function templateCategoryWords(category: string): string {
  return CATEGORY[category] ?? sentence(category);
}

export function templateStatusWords(status: string): string {
  return STATUS[status] ?? sentence(status);
}

export function languageWords(code: string): string {
  const c = (code ?? "").trim();
  if (!c) return "";
  if (LANGUAGE[c]) return LANGUAGE[c];
  try {
    return new Intl.DisplayNames(["en"], { type: "language", languageDisplay: "standard" }).of(c.replace(/_/g, "-")) ?? c;
  } catch {
    return c;
  }
}

// Search matches the name people read ("order update") as well as the exact
// one ("order_update"), and the status or type in words or in Meta's code.
export function templateMatches(t: { name: string; status: string; category: string }, query: string): boolean {
  const q = (query ?? "").trim().toLowerCase();
  if (!q) return true;
  const hay = [
    t.name, t.name.replace(/_+/g, " "),
    t.status, templateStatusWords(t.status),
    t.category, templateCategoryWords(t.category),
  ].join(" ").toLowerCase();
  return hay.includes(q) || hay.includes(q.replace(/\s+/g, "_"));
}
