import type { Config } from "tailwindcss";

const c = (v: string) => `rgb(var(${v}) / <alpha-value>)`;

const config: Config = {
  darkMode: "class",
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      // Every colour is a CSS variable (src/app/theme.css) so the light/dark switch flips the whole
      // app at once. Palette from brandbook.pdf: peach cream #FFEFD8, cream #F0E2BA, sand #F0D88E,
      // gold #F0C257, terracotta #AD4C3C, deep brown #3A0B01, olive #456233, green #6F9B54,
      // sky #CFE3ED, cobalt #014CAE, navy #133767, ink #1E1E1E. red/emerald/amber/green are
      // remapped to brand-toned versions so status colours also suit both themes.
      colors: {
        ink: { '950': c("--c-ink-950"), '900': c("--c-ink-900"), '800': c("--c-ink-800"), '700': c("--c-ink-700"), '600': c("--c-ink-600"), '500': c("--c-ink-500"), '400': c("--c-ink-400"), '300': c("--c-ink-300"), '200': c("--c-ink-200"), '150': c("--c-ink-150"), '100': c("--c-ink-100"), '50': c("--c-ink-50") },
        surface: { DEFAULT: c("--c-surface") },
        cream: { '200': c("--c-cream-200"), '100': c("--c-cream-100"), '50': c("--c-cream-50") },
        accent: { '900': c("--c-accent-900"), '700': c("--c-accent-700"), '600': c("--c-accent-600"), '500': c("--c-accent-500"), '100': c("--c-accent-100") },
        olive: { '600': c("--c-olive-600"), '500': c("--c-olive-500"), '400': c("--c-olive-400"), '100': c("--c-olive-100") },
        gold: { '600': c("--c-gold-600"), '500': c("--c-gold-500"), '300': c("--c-gold-300"), '100': c("--c-gold-100") },
        navy: { '600': c("--c-navy-600"), '500': c("--c-navy-500"), '100': c("--c-navy-100") },
        cobalt: { '500': c("--c-cobalt-500"), '100': c("--c-cobalt-100") },
        sky: { '100': c("--c-sky-100") },
        red: { '50': c("--c-red-50"), '200': c("--c-red-200"), '500': c("--c-red-500"), '600': c("--c-red-600"), '700': c("--c-red-700") },
        emerald: { '50': c("--c-emerald-50"), '200': c("--c-emerald-200"), '600': c("--c-emerald-600"), '700': c("--c-emerald-700"), '900': c("--c-emerald-900") },
        green: { '700': c("--c-green-700") },
        amber: { '500': c("--c-amber-500"), '600': c("--c-amber-600") },
      },
      fontFamily: {
        // Brand fonts first (used wherever they're installed); then the closest free matches.
        sans: ['"OV Soge"', "var(--font-sans)", "-apple-system", "BlinkMacSystemFont", "sans-serif"],
        display: ['"LT Serif"', "var(--font-display)", "Georgia", "serif"],
      },
      fontSize: {
        xs: ["0.75rem", { lineHeight: "1.1rem" }],
        sm: ["0.8125rem", { lineHeight: "1.25rem" }],
        base: ["0.875rem", { lineHeight: "1.4rem" }],
      },
      boxShadow: {
        subtle: "0 1px 2px 0 rgb(30 30 30 / 0.05)",
      },
    },
  },
  plugins: [],
};

export default config;
