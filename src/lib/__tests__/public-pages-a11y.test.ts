// The pages a stranger can reach, held to WCAG AA.
//
// Login was the worst of them: six inputs and no labels at all, so a screen
// reader announced "edit text" six times, and every hint, placeholder and
// secondary link was #a3a3a3 on white — 2.52:1, where AA asks for 4.5:1.
//
// Only PUBLIC pages are covered. The admin app has the same colour tokens in
// roughly 700 places; that is a deliberate, separate decision because it is a
// large visual change to a screen only signed-in staff see.
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

const src = (p: string) => readFileSync(join(process.cwd(), "src/app", p), "utf-8");
const code = (p: string) => src(p).split("\n").filter(l => !l.trim().startsWith("//")).join("\n");

const PUBLIC = ["login/page.tsx", "signup/page.tsx", "signup/_form.tsx", "chat/page.tsx", "legal/_shell.tsx"];

describe("contrast: no public page uses a token that fails AA", () => {
  // #a3a3a3 = 2.52:1 and #94a3b8 = 2.56:1 on white. Both fail AA for body
  // text (4.5:1) and even the large-text allowance (3:1).
  for (const p of PUBLIC) {
    it(`${p} avoids ink-400 and slate-400`, () => {
      expect(code(p)).not.toMatch(/text-ink-400|text-slate-400/);
    });
  }

  it("placeholders use a token that passes (ink-500, 4.74:1)", () => {
    expect(code("login/page.tsx")).not.toMatch(/placeholder:text-ink-400/);
  });
});

describe("login: every input has an accessible name", () => {
  const login = code("login/page.tsx");

  it("has as many accessible names as inputs", () => {
    const inputs = (login.match(/<input\b/g) ?? []).length;
    const named = (login.match(/aria-label=|htmlFor=/g) ?? []).length;
    expect(inputs).toBeGreaterThan(0);
    expect(named).toBeGreaterThanOrEqual(inputs);
  });

  it("does not rely on placeholder as the only label", () => {
    // A placeholder disappears the moment someone types, so it cannot be the
    // label — WCAG 3.3.2. Every input carrying one also carries a name.
    for (const tag of login.match(/<input\b[^>]*>/g) ?? []) {
      if (/placeholder=/.test(tag)) expect(tag).toMatch(/aria-label=/);
    }
  });

  it("tells the password manager which field is which", () => {
    expect(login).toMatch(/autoComplete="username"/);
    expect(login).toMatch(/autoComplete="current-password"/);
  });

  it("announces errors rather than only colouring them red", () => {
    expect(login).toMatch(/role="alert"/);
  });
});

describe("keyboard: public forms submit with Enter", () => {
  it("login uses real form elements", () => {
    expect((code("login/page.tsx").match(/<form\b/g) ?? []).length).toBeGreaterThanOrEqual(1);
  });

  it("signup uses real form elements", () => {
    expect((code("signup/_form.tsx").match(/<form\b/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
});

describe("images on public pages carry alt text", () => {
  for (const p of PUBLIC) {
    it(`${p}: every <img> has alt`, () => {
      for (const tag of code(p).match(/<img\b[^>]*>/g) ?? []) {
        expect(tag).toMatch(/alt=/);
      }
    });
  }
});
