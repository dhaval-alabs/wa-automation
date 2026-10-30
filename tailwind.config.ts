import type { Config } from "tailwindcss";

export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // ── Emerald Fintech theme ──
        brand: {
          50: "#F0FDF4",
          100: "#DCFCE7",
          500: "#22C55E",
          600: "#16A34A",
          700: "#15803D",
          900: "#14532D",
          // Legacy aliases (kept so existing class names adopt the new palette):
          // `brand-dark` was the old blue #003368 → now near-black ink (headings,
          // borders, dark accents). `brand-green`/`greenDark` → emerald.
          dark: "#171717",
          green: "#16A34A",
          greenDark: "#15803D",
        },
        ink: {
          400: "#A3A3A3",
          600: "#525252",
          900: "#171717",
          950: "#0A0A0A",
        },
        canvas: "#F4F5F7",
        line: "#E5E7EB",
      },
      borderRadius: {
        card: "16px",
        control: "10px",
      },
      fontFamily: {
        sans: ["Inter", "system-ui", "-apple-system", "Segoe UI", "sans-serif"],
      },
      boxShadow: {
        float: "0 8px 24px rgba(0,0,0,0.12)",
      },
      // Large type tightens as it grows (letters read too far apart otherwise);
      // body sizes are left alone. Values from Inter's own dynamic metrics,
      // -0.0223 + 0.185·e^(-0.1745·px). A tracking-* utility still wins.
      fontSize: {
        xl: ["1.25rem", { lineHeight: "1.75rem", letterSpacing: "-0.017em" }],
        "2xl": ["1.5rem", { lineHeight: "2rem", letterSpacing: "-0.019em" }],
        "3xl": ["1.875rem", { lineHeight: "2.25rem", letterSpacing: "-0.021em" }],
        "4xl": ["2.25rem", { lineHeight: "2.5rem", letterSpacing: "-0.022em" }],
        "5xl": ["3rem", { lineHeight: "1", letterSpacing: "-0.022em" }],
      },
      // `scale` joins every transition utility, so the global press-in
      // (globals.css) eases on buttons that already declare transition-colors
      // instead of snapping.
      transitionProperty: {
        DEFAULT: "color, background-color, border-color, text-decoration-color, fill, stroke, opacity, box-shadow, transform, filter, backdrop-filter, scale",
        colors: "color, background-color, border-color, text-decoration-color, fill, stroke, scale",
        opacity: "opacity, scale",
        shadow: "box-shadow, scale",
        transform: "transform, scale",
      },
    },
  },
  plugins: [],
} satisfies Config;
