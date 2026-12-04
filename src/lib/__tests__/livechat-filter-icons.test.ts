// Live Chat's filter area, made smaller (4 Dec): channels are one row of
// icons, the campaign picker lives in More filters, and the sidebar calls the
// website screen "Website" with a bot icon.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
const start = page.indexOf("function LiveChatTab(");
const chat = page.slice(start, page.indexOf("\nfunction ", start + 20));
const modal = chat.slice(chat.indexOf('title="More filters"'), chat.indexOf("</Modal>", chat.indexOf('title="More filters"')));
const outside = chat.slice(chat.indexOf('const quick = '), chat.indexOf('title="More filters"'));

describe("sidebar", () => {
  it("names the website screen Website, with a bot icon", () => {
    expect(page).toContain('{ key: "webchat", label: "Website", icon: <Bot ');
    expect(page).not.toContain('label: "Website Chat"');
  });
});

describe("Live Chat filters", () => {
  it("shows channels as icons, each named for screen readers and on hover", () => {
    expect(outside).toContain('aria-label="Channel"');
    for (const name of ["All channels", "WhatsApp", "Instagram", "Facebook", "Website"]) {
      expect(outside).toContain(`"${name}"`);
    }
    expect(outside).toContain("aria-label={label}");
    expect(outside).toContain("title={label}");
  });
  it("uses the real WhatsApp logo, not a generic chat bubble", () => {
    expect(page).toContain('from "@/components/brand-icons"');
    expect(outside).toContain('icon: <WhatsAppIcon ');
    expect(chat).not.toContain('<MessageCircle className="w-4 h-4 text-green-600" />');
    expect(chat).not.toContain('<MessageCircle className="w-2.5 h-2.5 text-green-600" />');
  });
  it("keeps the channel choice out of the More filters window", () => {
    expect(modal).not.toContain('<option value="whatsapp">');
  });
  it("puts the campaign picker inside More filters, and says when one is on", () => {
    expect(modal).toContain("<CampaignPicker ");
    expect(outside).not.toContain("<CampaignPicker ");
    expect(modal).toContain("Only people who replied");
    // A hidden filter must not read as missing chats: it is named outside.
    expect(outside).toContain("campaignFilter && (");
  });
  it("still offers the three quick views, now without Website", () => {
    expect(outside).toContain('["counsellors", "Team numbers"]');
    expect(outside).not.toContain('["website", "Website"]');
  });
});
