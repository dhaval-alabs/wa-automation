// Top bar clean-up and your profile (16 Dec 2026).
//
// The green "New broadcast" in the top bar only opened the Broadcast screen,
// but there it sat above the form and people took it for the button that
// sends. "Take a tour" didn't need the top bar either. Now the top bar has the
// alerts bell and your photo with a small menu (Your profile, Sign-in security,
// Log out); the tour is a small row at the bottom of the menu, under API keys.
// Team members' photos show in Settings > Team and in Live Chat.
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UserAvatar, ProfileMenu, ProfileMenuPanel, ProfileForm, type MyProfile } from "../../components/profile-menu";
import { TOUR_STEPS } from "../tour/steps";

const page = readFileSync(`${process.cwd()}/src/app/admin/page.tsx`, "utf8");
const visible = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const me: MyProfile = { email: "priya@biz.test", name: "Priya Sharma", title: "Sales lead", avatarUrl: null, editable: true };

describe("UserAvatar", () => {
  it("the first letter until there is a photo", () => {
    const out = html(createElement(UserAvatar, { url: null, name: "priya", size: 28 }));
    expect(out).not.toContain("<img");
    expect(visible(out)).toBe("P");
  });
  it("the photo when there is one", () => {
    const out = html(createElement(UserAvatar, { url: "https://media.mindbird.ai/t/x/y/me.jpg", name: "Priya", size: 28 }));
    expect(out).toMatch(/<img[^>]*src="https:\/\/media\.mindbird\.ai\/t\/x\/y\/me\.jpg"/);
  });
});

describe("the account menu", () => {
  it("closed: your photo and first name, nothing else", () => {
    const out = html(createElement(ProfileMenu, { profile: me, roleLabel: "Admin", onProfile() {}, onSecurity() {}, onLogout() {} }));
    expect(visible(out)).toBe("P Priya");
    expect(out).toContain('aria-expanded="false"');
    expect(out).not.toContain('role="menu"');
  });
  it("open: who you are, then Your profile, Sign-in security and Log out", () => {
    const out = html(createElement(ProfileMenuPanel, { profile: me, roleLabel: "Super admin", onProfile() {}, onSecurity() {}, onLogout() {} }));
    const text = visible(out);
    expect(text).toContain("Priya Sharma");
    expect(text).toContain("Super admin");
    expect([...out.matchAll(/role="menuitem"[^>]*>([\s\S]*?)<\/button>/g)].map(m => visible(m[1]))).toEqual(["Your profile", "Sign-in security", "Log out"]);
  });
});

describe("your profile", () => {
  it("photo, name and job title to edit; the email is shown, not editable", () => {
    const out = html(createElement(ProfileForm, { profile: me, onSaved() {} }));
    expect(out).toMatch(/<input[^>]*value="Priya Sharma"/);
    expect(out).toMatch(/<input[^>]*value="Sales lead"/);
    expect(out).toMatch(/type="file"[^>]*accept="image\/jpeg,image\/png,image\/webp"|accept="image\/jpeg,image\/png,image\/webp"[^>]*type="file"/);
    expect(visible(out)).toContain("priya@biz.test");
    expect(out).not.toMatch(/<input[^>]*value="priya@biz.test"/);
    expect(visible(out)).toMatch(/Upload photo/);
  });
  it("the server-only owner account: read-only, with the reason", () => {
    const out = html(createElement(ProfileForm, { profile: { ...me, editable: false, note: "This account is set up on the server, so it has no profile to edit here." }, onSaved() {} }));
    expect(visible(out)).toContain("set up on the server");
    expect(out).toMatch(/<input[^>]*disabled=""[^>]*value="Priya Sharma"|<input[^>]*value="Priya Sharma"[^>]*disabled=""/);
  });
});

describe("the portal shell", () => {
  const header = page.slice(page.indexOf("{/* Topbar */}"), page.indexOf("</header>", page.indexOf("{/* Topbar */}")));
  const footer = page.slice(page.indexOf('<div className="p-3 border-t border-line space-y-1">'), page.indexOf("</aside>"));
  it("the top bar has no New broadcast and no Take a tour; it has your account menu", () => {
    expect(header).not.toMatch(/New broadcast|Take a tour|startTour|setTab\("broadcast"\)/);
    expect(header).toMatch(/<ProfileMenu[\s\S]*onProfile=\{\(\) => setProfileOpen\(true\)\}[\s\S]*onSecurity=\{\(\) => setTab\("security"\)\}[\s\S]*onLogout=\{logout\}/);
  });
  it("the tour is a small row under API keys; Log out moved into the menu", () => {
    expect(footer).toMatch(/API keys[\s\S]*data-tour="sidebar-tour"/);
    expect(footer).toMatch(/onClick=\{startTour\}/);
    expect(footer).not.toMatch(/onClick=\{logout\}/);
  });
  it("Your profile opens in a side panel", () => {
    expect(page).toMatch(/<Drawer open=\{profileOpen\}[\s\S]{0,300}<ProfileForm/);
    expect(page).toContain('fetch("/api/admin/profile")');
  });
  it("the tour points at the menu's Broadcast and the new tour row, not the top bar", () => {
    const targets = TOUR_STEPS.map(s => s.target);
    expect(targets.filter(t => t.startsWith("topbar-"))).toEqual([]);
    expect(targets).toEqual(expect.arrayContaining(["nav-broadcast", "sidebar-tour"]));
  });
});

describe("team members' photos", () => {
  it("Settings > Team shows each person's photo", () => {
    expect(page).toMatch(/<UserAvatar url=\{u\.avatarUrl\}/);
  });
  it("Live Chat shows the assigned person's photo in the chat list and in the chat", () => {
    expect(page).toMatch(/c\.assignedTo && <span[^\n]*<UserAvatar url=\{teamPhotos\[c\.assignedTo\]/);
    expect(page).toMatch(/<UserAvatar url=\{team\.find\(m => m\.name === conv\.assignedTo\)\?\.avatarUrl/);
  });
});

// The people list Live Chat reads carries each person's photo.
const M = vi.hoisted(() => ({ users: [] as Record<string, unknown>[] }));
vi.mock("@/lib/auth", () => ({ requireAdmin: async () => true, currentUser: async () => ({ email: "a@b.test", tenantId: "t1" }) }));
vi.mock("@/lib/routescope", () => ({ scoped: <F,>(h: F) => h }));
vi.mock("@/lib/team", () => ({ listUsers: async () => M.users }));
vi.mock("@/lib/tenant", () => ({ ownerTenantId: () => "owner-t" }));
describe("the team members list", () => {
  it("includes each person's photo", async () => {
    M.users = [{ name: "Devaki", email: "d@b.test", title: "", role: "member", channelId: null, active: true, tenantId: "t1", avatarUrl: "https://media.mindbird.ai/t/t1/s/d.jpg" }];
    const { GET } = await import("../../app/api/admin/team/members/route");
    const r = await (await GET()).json();
    expect(r.members[0]).toMatchObject({ name: "Devaki", avatarUrl: "https://media.mindbird.ai/t/t1/s/d.jpg" });
  });
});
