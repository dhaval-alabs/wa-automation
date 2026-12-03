// A step must point at something that exists, and only at something this
// person can reach.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { TOUR_STEPS, stepsForRole } from "../tour/steps";

const SHELL = fs.readFileSync(path.resolve(__dirname, "../../app/admin/page.tsx"), "utf8");
const JOBS_SRC = fs.readFileSync(path.resolve(__dirname, "../portal-jobs.ts"), "utf8");

describe("every step has a real target", () => {
  it("each one resolves to a control the shell renders", () => {
    // A missing target is not cosmetic: Driver.js centres the popup over
    // the page when it cannot find the element, which reads as a broken
    // product rather than a missing step.
    //
    // Menu buttons are tagged from a template literal — data-tour={`nav-
    // ${j.key}`} — one per job in portal-jobs.ts. Checking the KEY is the
    // stronger test anyway: it fails if somebody renames a job.
    const navKeys = new Set(
      [...JOBS_SRC.matchAll(/\{ key: "([a-z]+)", label:/g)].map(m => m[1]),
    );
    const missing = TOUR_STEPS.filter(s => {
      if (s.target.startsWith("nav-")) return !navKeys.has(s.target.slice(4));
      return !SHELL.includes(`data-tour="${s.target}"`);
    }).map(s => s.target);
    expect(missing, `no such control in the shell: ${missing.join(", ")}`).toEqual([]);
  });

  it("the nav really is tagged, however the attribute is built", () => {
    expect(SHELL).toMatch(/data-tour=\{`nav-\$\{j\.key\}`\}/);
  });

  it("has a title and a description worth reading", () => {
    for (const s of TOUR_STEPS) {
      expect(s.title.trim().length, s.target).toBeGreaterThan(3);
      expect(s.description.trim().length, s.target).toBeGreaterThan(20);
    }
  });

  it("carries no markup into Driver.js's HTML fields", () => {
    for (const s of TOUR_STEPS) {
      expect(s.title + s.description, s.target).not.toMatch(/[<>]/);
    }
  });
});

describe("who sees what", () => {
  it("an admin sees every step", () => {
    expect(stepsForRole("admin").length).toBe(TOUR_STEPS.length);
  });

  it("a member is not shown Settings", () => {
    const targets = stepsForRole("member").map(s => s.target);
    expect(targets).not.toContain("nav-settings");
    expect(targets).toContain("nav-chats");
  });

  it("an unknown role still gets the unrestricted steps", () => {
    const targets = stepsForRole(null).map(s => s.target);
    expect(targets.length).toBeGreaterThan(0);
    expect(targets).not.toContain("nav-settings");
  });
});
