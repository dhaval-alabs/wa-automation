// What the template dropdown offers (components/template-select.tsx). Pure.
//
// Templates live on a WhatsApp Business Account, so each number has its own
// list: the dropdown shows the APPROVED templates of the number the work sends
// from. A template already saved that this number does not have stays in the
// list, marked, so switching numbers never silently empties a saved choice.

export interface TemplateLite {
  name: string;
  language: string;
  status?: string;
  category?: string;
  components?: { type: string; format?: string; text?: string }[];
}

export interface TemplateChoice {
  key: string;              // "name|language"
  name: string;
  language: string;
  label: string;
  missing: boolean;         // saved, but not an approved template on this number
  template?: TemplateLite;
}

export function templateChoices(templates: TemplateLite[], current: { name: string; language?: string | null } | null): TemplateChoice[] {
  const seen = new Set<string>();
  const out: TemplateChoice[] = [];
  for (const t of [...templates].filter(t => (t.status ?? "APPROVED").toUpperCase() === "APPROVED").sort((a, b) => a.name.localeCompare(b.name) || a.language.localeCompare(b.language))) {
    const key = `${t.name}|${t.language}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const image = t.components?.some(c => c.type === "HEADER" && c.format === "IMAGE");
    out.push({ key, name: t.name, language: t.language, label: `${t.name} · ${t.language}${t.category ? ` · ${t.category.toLowerCase()}` : ""}${image ? " · 🖼 image" : ""}`, missing: false, template: t });
  }
  const name = current?.name?.trim();
  if (name) {
    const lang = current?.language?.trim() ?? "";
    const has = out.some(o => o.name === name && (!lang || o.language === lang));
    if (!has) out.unshift({ key: `${name}|${lang}`, name, language: lang, label: `${name}${lang ? ` · ${lang}` : ""} — not an approved template on this number`, missing: true });
  }
  return out;
}

/** The option a saved value selects: exact name + language, else the first of that name. */
export function choiceKeyFor(choices: TemplateChoice[], current: { name: string; language?: string | null } | null): string {
  const name = current?.name?.trim();
  if (!name) return "";
  const lang = current?.language?.trim() ?? "";
  return (choices.find(o => o.name === name && o.language === lang) ?? choices.find(o => o.name === name))?.key ?? "";
}
