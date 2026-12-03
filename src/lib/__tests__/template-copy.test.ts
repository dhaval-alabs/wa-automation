// Why other people's broadcasts never started (3 Dec): a broadcast needs a
// template approved on the SENDING number's own WhatsApp account, and 13 of the
// team's numbers had none; 5 more were not connected at all (registration never
// finished, or Meta no longer finds the number). The composer said only "No
// approved templates yet", refusals were not logged, and the fix was copying
// templates one at a time with a manual image upload.
//
// Now: each number's real state is checked and said plainly, a broken number is
// refused up front, refusals are logged, and approved templates are copied to
// other numbers in one go, sample image included.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { templateToInput, copyTemplatesTo, type CopyDeps } from "../templatecopy";
import { classifyNumber } from "../numberstate";
import type { WaTemplate } from "../whatsapp";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const tpl = (over: Partial<WaTemplate> & { components: unknown[] }): WaTemplate =>
  ({ name: "t", status: "APPROVED", language: "en", category: "MARKETING", ...over } as WaTemplate);

describe("turning an approved template back into one we can submit", () => {
  it("body with numbered values, footer, and every button type we support", () => {
    const r = templateToInput(tpl({ name: "invite", components: [
      { type: "BODY", text: "Hi {{1}}, join {{2}}", example: { body_text: [["Asha", "the class"]] } },
      { type: "FOOTER", text: "Reply STOP" },
      { type: "BUTTONS", buttons: [
        { type: "QUICK_REPLY", text: "Yes" },
        { type: "URL", text: "Open", url: "https://x.co/r/{{1}}", example: ["https://x.co/r/abc"] },
        { type: "PHONE_NUMBER", text: "Call", phone_number: "+911234567890" },
        { type: "COPY_CODE", example: ["SAVE10"] },
      ] },
    ] }));
    expect(r.problem).toBeUndefined();
    expect(r.input).toMatchObject({
      name: "invite", language: "en", category: "MARKETING", headerType: "NONE",
      bodyText: "Hi {{1}}, join {{2}}", exampleValues: ["Asha", "the class"], footerText: "Reply STOP",
      buttons: [
        { type: "QUICK_REPLY", text: "Yes" },
        { type: "URL", text: "Open", url: "https://x.co/r/{{1}}", example: "https://x.co/r/abc" },
        { type: "PHONE_NUMBER", text: "Call", phoneNumber: "+911234567890" },
        { type: "COPY_CODE", example: "SAVE10" },
      ],
    });
  });
  it("named values keep their order in the body", () => {
    const r = templateToInput(tpl({ components: [
      { type: "BODY", text: "Hi {{name}}, your {{course}}", example: { body_text_named_params: [{ param_name: "course", example: "Data" }, { param_name: "name", example: "Asha" }] } },
    ] }));
    expect(r.input!.exampleValues).toEqual(["Asha", "Data"]);
  });
  it("a text header keeps its sample; an image header brings its sample image's address", () => {
    expect(templateToInput(tpl({ components: [
      { type: "HEADER", format: "TEXT", text: "For {{1}}", example: { header_text: ["Asha"] } }, { type: "BODY", text: "x" },
    ] })).input).toMatchObject({ headerType: "TEXT", headerText: "For {{1}}", headerExample: "Asha" });
    const img = templateToInput(tpl({ components: [
      { type: "HEADER", format: "IMAGE", example: { header_handle: ["https://scontent.example/img.jpg"] } }, { type: "BODY", text: "x" },
    ] }));
    expect(img.input!.headerType).toBe("IMAGE");
    expect(img.mediaSampleUrl).toBe("https://scontent.example/img.jpg");
  });
  it("says why a template can't be copied, instead of submitting something different", () => {
    expect(templateToInput(tpl({ category: "AUTHENTICATION", components: [{ type: "BODY", text: "x" }] })).problem).toMatch(/one-time-code/i);
    expect(templateToInput(tpl({ components: [{ type: "BODY", text: "x" }, { type: "BUTTONS", buttons: [{ type: "FLOW", text: "Fill" }] }] })).problem).toMatch(/form/);
    expect(templateToInput(tpl({ components: [{ type: "BODY", text: "x" }, { type: "CAROUSEL", cards: [] }] })).problem).toMatch(/[Cc]arousel/);
    expect(templateToInput(tpl({ components: [{ type: "HEADER", format: "IMAGE", example: {} }, { type: "BODY", text: "x" }] })).problem).toMatch(/sample/);
  });
});

describe("copying to one number", () => {
  const source: WaTemplate[] = [
    tpl({ name: "invite", components: [{ type: "HEADER", format: "IMAGE", example: { header_handle: ["https://scontent.example/a.jpg"] } }, { type: "BODY", text: "Hi" }] }),
    tpl({ name: "already_there", components: [{ type: "BODY", text: "Hi" }] }),
    tpl({ name: "otp", category: "AUTHENTICATION", components: [{ type: "BODY", text: "x" }] }),
    tpl({ name: "pending_one", status: "PENDING", components: [{ type: "BODY", text: "x" }] }),
  ];
  const deps = (log: string[]): CopyDeps => ({
    sourceTemplates: async () => source,
    targetTemplateNames: async () => new Set(["already_there"]),
    downloadSample: async url => { log.push(`download ${url}`); return { bytes: new ArrayBuffer(8), mime: "image/jpeg" }; },
    uploadSample: async () => { log.push("upload"); return { handle: "h-1" }; },
    create: async input => { log.push(`create ${input.name} ${input.headerHandle ?? ""}`.trim()); return { status: "PENDING" }; },
  });
  it("submits each approved template once, with its image re-uploaded; skips what can't or needn't be copied", async () => {
    const log: string[] = [];
    const r = await copyTemplatesTo(["invite", "already_there", "otp", "pending_one", "missing"], deps(log));
    expect(log).toEqual(["download https://scontent.example/a.jpg", "upload", "create invite h-1"]);
    expect(r.map(x => [x.name, x.outcome])).toEqual([
      ["invite", "submitted"], ["already_there", "exists"], ["otp", "skipped"], ["pending_one", "skipped"], ["missing", "skipped"],
    ]);
  });
  it("one failure does not stop the rest, and its reason is kept", async () => {
    const log: string[] = [];
    const d = deps(log);
    d.create = async input => (input.name === "invite" ? { error: "Template name already in use" } : { status: "PENDING" });
    source.push(tpl({ name: "second", components: [{ type: "BODY", text: "Hi" }] }));
    const r = await copyTemplatesTo(["invite", "second"], d);
    expect(r).toEqual([{ name: "invite", outcome: "failed", detail: "Template name already in use" }, { name: "second", outcome: "submitted", detail: "PENDING" }]);
  });
});

describe("a number's real state", () => {
  it("connected, registration not finished, restricted, or gone", () => {
    expect(classifyNumber({ status: "CONNECTED", platform_type: "CLOUD_API" }).state).toBe("ok");
    expect(classifyNumber({ status: "PENDING", platform_type: "NOT_APPLICABLE" }).state).toBe("not_registered");
    expect(classifyNumber({ status: "BANNED", platform_type: "CLOUD_API" }).state).toBe("restricted");
    expect(classifyNumber({ error: { code: 100, message: "Unsupported get request. Object with ID '1' does not exist" } }).state).toBe("disconnected");
    expect(classifyNumber(null).state).toBe("unknown");
  });
  it("each state says what to do in plain words", () => {
    expect(classifyNumber({ status: "PENDING", platform_type: "NOT_APPLICABLE" }).message).toMatch(/registration/i);
    expect(classifyNumber({ error: { code: 100, message: "does not exist" } }).message).toMatch(/reconnect/i);
  });
});

describe("wiring", () => {
  it("a broadcast from a number that can't send is refused before anything is queued", () => {
    const b = read("src/lib/broadcast.ts");
    expect(b).toContain("const ns = await numberState(creds);");
    expect(b).toContain('if (ns.state !== "ok" && ns.state !== "unknown") throw new BroadcastError(ns.message, 400);');
  });
  it("every refused broadcast is logged with who, which number and why", () => {
    const r = read("src/app/api/admin/broadcast/route.ts");
    expect(r).toContain('logActivity(await currentUser(), "broadcast.refused"');
  });
  it("copying is for admins, and only to this business's own numbers", () => {
    const r = read("src/app/api/admin/templates/copy/route.ts");
    expect(r.match(/if \(!\(await requireRoleAdmin\(\)\)\)/g)?.length).toBe(2);
    expect(r).toContain("const [from, to] = await Promise.all([getChannel(fromId), getChannel(toId)]);");
    expect(r).toContain('if (!from || !to) return NextResponse.json({ error: "Pick numbers from this business." }, { status: 404 });');
  });
  it("the template list says what is wrong with the number; the composer offers the copy", () => {
    expect(read("src/app/api/admin/templates/route.ts")).toContain("number: channelId ? await numberState(channel).catch(() => null) : null,");
    const page = read("src/app/admin/page.tsx");
    expect(page).toContain("Copy templates to this number");
    expect(page).toContain("<TemplateCopyModal");
  });
});
