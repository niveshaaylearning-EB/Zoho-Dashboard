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
        accent: {
          600: "#2A3EB1",
          500: "#3548D4",
          100: "#E9EBFB",
        },
      },
      fontFamily: {
        sans: ["var(--font-inter)", "-apple-system", "BlinkMacSystemFont", "sans-serif"],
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
