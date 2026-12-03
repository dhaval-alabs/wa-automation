// Copy approved templates from one WhatsApp number to another.
//
// A template belongs to one WhatsApp Business Account, and a broadcast can only
// use a template approved on the sending number's own account. Team members'
// numbers each have their own account, so each needs its own copy, reviewed by
// Meta again. Copying used to be one template at a time with the sample image
// uploaded again by hand; this rebuilds each template from Meta's own record,
// re-uploads its sample image to the target, and submits it.
//
// Never submits something different from the original: a template it can't
// rebuild exactly (one-time codes, forms, carousels, no sample image) is skipped
// with the reason.

import type { CreateTemplateInput, TemplateButton, WaTemplate } from "./whatsapp";
import { templatePlaceholders, isNamedFormat } from "./template-params";

type Comp = { type: string; format?: string; text?: string; example?: Record<string, unknown>; buttons?: Record<string, unknown>[]; cards?: unknown[] };

export interface Rebuilt { input?: CreateTemplateInput; mediaSampleUrl?: string; problem?: string }

const first = (v: unknown): string | undefined => (Array.isArray(v) ? (typeof v[0] === "string" ? v[0] : undefined) : typeof v === "string" ? v : undefined);

/** Pure: Meta's record of a template → what createTemplate needs to submit the same one. */
export function templateToInput(t: WaTemplate): Rebuilt {
  if (t.category === "AUTHENTICATION") return { problem: "One-time-code templates are set up differently on each number; create it there." };
  const comps = (t.components ?? []) as Comp[];
  if (comps.some(c => c.type === "CAROUSEL")) return { problem: "Carousel templates need their card images uploaded by hand; copy it from Templates." };
  const body = comps.find(c => c.type === "BODY");
  if (!body?.text) return { problem: "It has no message text." };

  const tokens = templatePlaceholders(body.text);
  let exampleValues: string[] | undefined;
  if (tokens.length) {
    if (isNamedFormat(tokens)) {
      const named = (body.example?.body_text_named_params as { param_name?: string; example?: string }[] | undefined) ?? [];
      exampleValues = tokens.map(tk => named.find(n => n.param_name === tk)?.example ?? "");
    } else {
      exampleValues = ((body.example?.body_text as string[][] | undefined)?.[0] ?? []).map(String);
    }
  }

  const input: CreateTemplateInput = {
    name: t.name, language: t.language,
    category: t.category === "UTILITY" ? "UTILITY" : "MARKETING",
    headerType: "NONE", bodyText: body.text, exampleValues,
  };
  let mediaSampleUrl: string | undefined;
  const header = comps.find(c => c.type === "HEADER");
  if (header?.format === "TEXT") {
    input.headerType = "TEXT";
    input.headerText = header.text ?? "";
    input.headerExample = first(header.example?.header_text);
  } else if (header?.format === "IMAGE" || header?.format === "VIDEO" || header?.format === "DOCUMENT") {
    mediaSampleUrl = first(header.example?.header_handle);
    if (!mediaSampleUrl || !/^https:\/\//.test(mediaSampleUrl)) return { problem: "Meta didn't return its sample image, so it can't be re-uploaded; copy it from Templates." };
    input.headerType = header.format;
  }
  const footer = comps.find(c => c.type === "FOOTER");
  if (footer?.text) input.footerText = footer.text;

  const buttons: TemplateButton[] = [];
  for (const b of comps.find(c => c.type === "BUTTONS")?.buttons ?? []) {
    const type = String(b.type ?? "");
    if (type === "QUICK_REPLY") buttons.push({ type, text: String(b.text ?? "") });
    else if (type === "URL") buttons.push({ type, text: String(b.text ?? ""), url: String(b.url ?? ""), ...(first(b.example) ? { example: first(b.example)! } : {}) });
    else if (type === "PHONE_NUMBER") buttons.push({ type, text: String(b.text ?? ""), phoneNumber: String(b.phone_number ?? "") });
    else if (type === "COPY_CODE") buttons.push({ type, example: first(b.example) ?? "" });
    else return { problem: `It has a ${type === "FLOW" ? "form" : type.toLowerCase().replace(/_/g, " ")} button, which is tied to its own number; copy it from Templates.` };
  }
  if (buttons.length) input.buttons = buttons;
  return { input, mediaSampleUrl };
}

export interface CopyDeps {
  sourceTemplates: () => Promise<WaTemplate[]>;
  targetTemplateNames: () => Promise<Set<string>>;
  downloadSample: (url: string) => Promise<{ bytes: ArrayBuffer; mime: string }>;
  uploadSample: (file: { bytes: ArrayBuffer; mime: string }) => Promise<{ handle?: string; error?: string }>;
  create: (input: CreateTemplateInput) => Promise<{ status?: string; error?: string }>;
}

export interface CopyResult { name: string; outcome: "submitted" | "exists" | "skipped" | "failed"; detail?: string }

/** Copy these templates to one number. One failure never stops the rest. */
export async function copyTemplatesTo(names: string[], deps: CopyDeps): Promise<CopyResult[]> {
  const [source, existing] = await Promise.all([deps.sourceTemplates(), deps.targetTemplateNames()]);
  const out: CopyResult[] = [];
  for (const name of [...new Set(names)]) {
    const t = source.find(x => x.name === name && x.status === "APPROVED");
    if (!t) { out.push({ name, outcome: "skipped", detail: "Not an approved template on the number you're copying from." }); continue; }
    if (existing.has(name)) { out.push({ name, outcome: "exists", detail: "Already on this number." }); continue; }
    const rebuilt = templateToInput(t);
    if (!rebuilt.input) { out.push({ name, outcome: "skipped", detail: rebuilt.problem }); continue; }
    try {
      if (rebuilt.mediaSampleUrl) {
        const up = await deps.uploadSample(await deps.downloadSample(rebuilt.mediaSampleUrl));
        if (!up.handle) { out.push({ name, outcome: "failed", detail: up.error ?? "The sample image could not be uploaded." }); continue; }
        rebuilt.input.headerHandle = up.handle;
      }
      const r = await deps.create(rebuilt.input);
      out.push(r.error ? { name, outcome: "failed", detail: r.error } : { name, outcome: "submitted", detail: r.status ?? "PENDING" });
    } catch (err) {
      out.push({ name, outcome: "failed", detail: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}
