import type { Config } from "tailwindcss";

const c = (v: string) => `rgb(var(${v}) / <alpha-value>)`;

const config: Config = {
  darkMode: "class",
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      // Every colour is a CSS variable (src/app/theme.css) so the light/dark switch flips the whole
      // app at once. The palette and its roles follow niveshaay.com: cream #F2E5BF pages with
      // light-cream panels; ink #2C2E2B headings and warm-brown #8B7C5A secondary text; terracotta
      // #AC4D3B for main actions and active choices; green #456233 for structure, outlines and
      // figure tiles; sand #F0D88E feature panels; ink tag chips; cobalt #014CAE for charts;
      // gold #F0C257 highlights. Square corners. red/emerald/amber/green map to brand tones.
      colors: {
        ink: { '950': c("--c-ink-950"), '900': c("--c-ink-900"), '800': c("--c-ink-800"), '700': c("--c-ink-700"), '600': c("--c-ink-600"), '500': c("--c-ink-500"), '400': c("--c-ink-400"), '300': c("--c-ink-300"), '200': c("--c-ink-200"), '150': c("--c-ink-150"), '100': c("--c-ink-100"), '50': c("--c-ink-50") },
        surface: { DEFAULT: c("--c-surface") },
        cream: { '200': c("--c-cream-200"), '100': c("--c-cream-100"), '50': c("--c-cream-50") },
        accent: { '900': c("--c-accent-900"), '700': c("--c-accent-700"), '600': c("--c-accent-600"), '500': c("--c-accent-500"), '100': c("--c-accent-100") },
        block: { DEFAULT: c("--c-block"), 'strong': c("--c-block-strong"), 'hover': c("--c-block-hover") },
        "on-block": { DEFAULT: c("--c-on-block") },
        "on-accent": { DEFAULT: c("--c-on-accent") },
        terra: { '700': c("--c-terra-700"), '600': c("--c-terra-600"), '500': c("--c-terra-500"), '100': c("--c-terra-100") },
        "on-terra": { DEFAULT: c("--c-on-terra") },
        sand: { DEFAULT: c("--c-sand"), 'soft': c("--c-sand-soft") },
        "on-sand": { DEFAULT: c("--c-on-sand") },
        chip: { DEFAULT: c("--c-chip") },
        "on-chip": { DEFAULT: c("--c-on-chip") },
        olive: { '600': c("--c-olive-600"), '500': c("--c-olive-500"), '400': c("--c-olive-400"), '100': c("--c-olive-100") },
        gold: { '600': c("--c-gold-600"), '500': c("--c-gold-500"), '300': c("--c-gold-300"), '100': c("--c-gold-100") },
        navy: { '600': c("--c-navy-600"), '500': c("--c-navy-500"), '100': c("--c-navy-100") },
        cobalt: { '500': c("--c-cobalt-500"), '100': c("--c-cobalt-100") },
        sky: { '100': c("--c-sky-100") },
        tan: { DEFAULT: c("--c-tan") },
        red: { '50': c("--c-red-50"), '200': c("--c-red-200"), '500': c("--c-red-500"), '600': c("--c-red-600"), '700': c("--c-red-700") },
        emerald: { '50': c("--c-emerald-50"), '200': c("--c-emerald-200"), '600': c("--c-emerald-600"), '700': c("--c-emerald-700"), '900': c("--c-emerald-900") },
        green: { '700': c("--c-green-700") },
        amber: { '500': c("--c-amber-500"), '600': c("--c-amber-600") },
      },
      // The website is square-cornered throughout; only round things (dots, pills) stay round.
      borderRadius: { none: "0", sm: "0", DEFAULT: "0", md: "0", lg: "0", xl: "0", "2xl": "0", full: "9999px" },
      fontFamily: {
        // Exactly the website's type: Jost for text, OV Soge ("OV Sage" there) for headings and
        // buttons, LT Serif for large display titles. The two brand fonts load from niveshaay.com.
        sans: ["var(--font-sans)", "Jost", "system-ui", "sans-serif"],
        display: ['"OV Soge"', '"OV Sage"', "var(--font-sans)", "system-ui", "sans-serif"],
        serif: ['"LT Serif"', "var(--font-serif)", "Georgia", "serif"],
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
