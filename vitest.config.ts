import { defineConfig } from "vitest/config";
import { fileURLToPath } from "url";

export default defineConfig({
  // tsconfig keeps JSX for Next to compile; tests that render a component
  // (rule-editor-render.test.ts) need it turned into React calls here.
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    // Mirror the tsconfig "@/*" → "src/*" path alias so tests import like the app.
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Pin the clock the SUITE runs on.
    //
    // The time-rule tests (seqwindow, callbackslot, rnrnudge, driplog…) build
    // their fixtures with `new Date(y, m, d, h)` and assert with getHours() —
    // both machine-local. They were written on an IST laptop and read as
    // business-local time throughout, which is what they mean. Left unpinned
    // they quietly assert something different on every machine, and on a UTC
    // one they fail against code that is behaving correctly.
    //
    // Production correctness does NOT rest on this. businessclock.ts resolves
    // Asia/Kolkata through Intl and never consults TZ, and
    // businessclock.test.ts proves the UTC-server behaviour using explicit
    // instants. This line only stops the fixtures from drifting.
    //
    // LSQ_CAPTURE_RESOLVE_MS: after Lead.Capture the code polls for up to a
    // minute for the new lead to become readable, because trusting the id the
    // capture returns is what broke mx_Type_Filter for six days. Zero here so
    // the tests that stub "no lead" finish at once; capture-id.test.ts raises
    // it to prove the polling works.
    env: { TZ: "Asia/Kolkata", LSQ_CAPTURE_RESOLVE_MS: "0" },
  },
});
