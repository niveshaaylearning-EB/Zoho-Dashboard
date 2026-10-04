import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: {
          950: "#0A0B0E",
          900: "#15171C",
          800: "#22242B",
          700: "#33363F",
          600: "#484B57",
          500: "#666A76",
          400: "#8A8D98",
          300: "#B2B4BD",
          200: "#DDDEE3",
          150: "#E8E9ED",
          100: "#F0F0F3",
          50: "#F9F9FB",
        },
        // Brand palette (brandbook.pdf, Aug 2026) — terracotta as the primary accent, with
        // cream page backgrounds and olive/gold/navy as secondary accents for status/chart
        // variety. `ink` stays grayscale for body text/borders — dense data tables need that
        // neutral contrast more than they need brand color on every line.
        accent: {
          600: "#8A3B2D",
          500: "#AC4B3B",
          100: "#F5E1DC",
        },
        cream: {
          200: "#F0E2BA",
          100: "#F7EDD2",
          50: "#FCF6E7",
        },
        olive: {
          600: "#374F29",
          500: "#446132",
          100: "#E4EBDC",
        },
        gold: {
          600: "#C99A2E",
          500: "#F0C156",
          100: "#FBF0D9",
        },
        navy: {
          600: "#0F2A52",
          500: "#133667",
          100: "#DEE7F2",
        },
      },
      fontFamily: {
        sans: ["var(--font-sans)", "-apple-system", "BlinkMacSystemFont", "sans-serif"],
        display: ["var(--font-display)", "Georgia", "serif"],
      },
      fontSize: {
        xs: ["0.75rem", { lineHeight: "1.1rem" }],
        sm: ["0.8125rem", { lineHeight: "1.25rem" }],
        base: ["0.875rem", { lineHeight: "1.4rem" }],
      },
      boxShadow: {
        subtle: "0 1px 2px 0 rgb(10 11 14 / 0.04)",
      },
    },
  },
  plugins: [],
};

export default config;
