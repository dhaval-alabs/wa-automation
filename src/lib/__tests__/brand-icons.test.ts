// The WhatsApp mark is the real logo (Simple Icons, CC0), in WhatsApp green,
// and hidden from screen readers: the button around it carries the name.
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { WhatsAppIcon } from "@/components/brand-icons";

describe("WhatsAppIcon", () => {
  const html = renderToStaticMarkup(createElement(WhatsAppIcon, { className: "w-4 h-4" }));
  it("draws the WhatsApp logo in its green", () => {
    expect(html).toContain('fill="#25D366"');
    expect(html).toContain('viewBox="0 0 24 24"');
    expect(html).toMatch(/<path d="M17\.472 14\.382/);
  });
  it("passes the size through and stays out of the accessibility tree", () => {
    expect(html).toContain('class="w-4 h-4"');
    expect(html).toContain('aria-hidden="true"');
  });
});
