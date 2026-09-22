// ESLint, added late and therefore configured deliberately.
//
// A linter switched on over an existing 12,000-line codebase reports hundreds
// of findings at once, and the usual outcome is that everybody learns to run
// the build with the lint step skipped. So this starts from Next's own rules
// and turns OFF the ones that would only produce noise here, each with the
// reason — rather than starting permissive and hoping somebody tightens it
// later, which nobody ever does.
//
// Anything left on is a rule this codebase actually passes, which means a new
// failure is a real finding rather than part of a backlog.

import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({ baseDirectory: dirname(fileURLToPath(import.meta.url)) });

const config = [
  {
    ignores: [
      ".next/**", ".next-build/**", "node_modules/**", "public/**",
      "supabase/**", "next-env.d.ts",
    ],
  },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    rules: {
      // The portal is an internal tool behind a login, not a public site, so
      // the image optimizer's bandwidth argument does not apply to it. Left as
      // a warning rather than off, because it WOULD apply to anything added
      // under the marketing pages.
      "@next/next/no-img-element": "warn",

      // `any` appears where Supabase rows and Meta payloads cross the boundary
      // into typed code. Those are genuinely unknown shapes and the mapping
      // functions are where they get narrowed; a blanket error here would be
      // answered with a blanket disable comment, which is worse.
      "@typescript-eslint/no-explicit-any": "warn",

      // An unused argument is often a signature being honoured (a handler that
      // takes a request it does not read). Unused *variables* still error.
      "@typescript-eslint/no-unused-vars": ["error", {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        caughtErrors: "none",
      }],
    },
  },
  {
    // Tests reach for require() deliberately: several of them re-import a
    // module mid-test, after changing the environment it reads at load time,
    // which a static import cannot express.
    files: ["src/**/__tests__/**"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
];

export default config;
