import type { Config } from "tailwindcss";

export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: { brand: { dark: "#003368", green: "#00DF83", greenDark: "#00875A" } },
    },
  },
  plugins: [],
} satisfies Config;
