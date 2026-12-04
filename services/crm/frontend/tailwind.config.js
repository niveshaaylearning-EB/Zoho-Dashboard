import tailwindAnimate from 'tailwindcss-animate';

/** @type {import('tailwindcss').Config} */
export default {
    darkMode: ["class"],
    content: [
        "./index.html",
        "./src/**/*.{js,ts,jsx,tsx}",
    ],
    theme: {
        extend: {
            colors: {
                // Niveshaay palette (apps/web/src/app/theme.css) under the names the screens use.
                white: "#FCF7EA",
                slate: { "50": "#F8F2E2", "100": "#F0E7CE", "200": "#E2D5B2", "300": "#C9BA92", "400": "#A3956F", "500": "#8B7C5A", "600": "#655A43", "700": "#4A4535", "800": "#2C3A23", "900": "#24301D", "950": "#1B2414" },
                gray: { "50": "#F8F2E2", "100": "#F0E7CE", "200": "#E2D5B2", "300": "#C9BA92", "400": "#A3956F", "500": "#8B7C5A", "600": "#655A43", "700": "#4A4535", "800": "#2C3A23", "900": "#24301D", "950": "#1B2414" },
                zinc: { "50": "#F8F2E2", "100": "#F0E7CE", "200": "#E2D5B2", "300": "#C9BA92", "400": "#A3956F", "500": "#8B7C5A", "600": "#655A43", "700": "#4A4535", "800": "#2C3A23", "900": "#24301D", "950": "#1B2414" },
                neutral: { "50": "#F8F2E2", "100": "#F0E7CE", "200": "#E2D5B2", "300": "#C9BA92", "400": "#A3956F", "500": "#8B7C5A", "600": "#655A43", "700": "#4A4535", "800": "#2C3A23", "900": "#24301D", "950": "#1B2414" },
                stone: { "50": "#F8F2E2", "100": "#F0E7CE", "200": "#E2D5B2", "300": "#C9BA92", "400": "#A3956F", "500": "#8B7C5A", "600": "#655A43", "700": "#4A4535", "800": "#2C3A23", "900": "#24301D", "950": "#1B2414" },
                indigo: { "50": "#F9ECE7", "100": "#F3DCD3", "200": "#E8BBAE", "300": "#D99482", "400": "#C66F5B", "500": "#AC4D3B", "600": "#9A4434", "700": "#7A3226", "800": "#5E271E", "900": "#3F1B15", "950": "#2A110D" },
                orange: { "50": "#F9ECE7", "100": "#F3DCD3", "200": "#E8BBAE", "300": "#D99482", "400": "#C66F5B", "500": "#AC4D3B", "600": "#9A4434", "700": "#7A3226", "800": "#5E271E", "900": "#3F1B15", "950": "#2A110D" },
                fuchsia: { "50": "#F9ECE7", "100": "#F3DCD3", "200": "#E8BBAE", "300": "#D99482", "400": "#C66F5B", "500": "#AC4D3B", "600": "#9A4434", "700": "#7A3226", "800": "#5E271E", "900": "#3F1B15", "950": "#2A110D" },
                violet: { "50": "#EEF3E8", "100": "#E4EBDC", "200": "#C3D8B4", "300": "#9DBE88", "400": "#6F9B54", "500": "#456233", "600": "#3A5429", "700": "#2F4423", "800": "#24351B", "900": "#1E2B16", "950": "#141D0E" },
                purple: { "50": "#EEF3E8", "100": "#E4EBDC", "200": "#C3D8B4", "300": "#9DBE88", "400": "#6F9B54", "500": "#456233", "600": "#3A5429", "700": "#2F4423", "800": "#24351B", "900": "#1E2B16", "950": "#141D0E" },
                emerald: { "50": "#EEF3E8", "100": "#E4EBDC", "200": "#C3D8B4", "300": "#9DBE88", "400": "#6F9B54", "500": "#456233", "600": "#3A5429", "700": "#2F4423", "800": "#24351B", "900": "#1E2B16", "950": "#141D0E" },
                green: { "50": "#EEF3E8", "100": "#E4EBDC", "200": "#C3D8B4", "300": "#9DBE88", "400": "#6F9B54", "500": "#456233", "600": "#3A5429", "700": "#2F4423", "800": "#24351B", "900": "#1E2B16", "950": "#141D0E" },
                teal: { "50": "#F1F4E6", "100": "#E3EACB", "200": "#CAD79F", "300": "#A9BE73", "400": "#8AA255", "500": "#6F8A3F", "600": "#587032", "700": "#455829", "800": "#344320", "900": "#263118", "950": "#18200F" },
                lime: { "50": "#F1F4E6", "100": "#E3EACB", "200": "#CAD79F", "300": "#A9BE73", "400": "#8AA255", "500": "#6F8A3F", "600": "#587032", "700": "#455829", "800": "#344320", "900": "#263118", "950": "#18200F" },
                amber: { "50": "#FCF6E4", "100": "#F7E9B8", "200": "#F0D88E", "300": "#EDC872", "400": "#E3B04F", "500": "#CF9A2E", "600": "#A87A16", "700": "#8C6410", "800": "#6B4C0E", "900": "#4D370C", "950": "#2E2107" },
                yellow: { "50": "#FCF6E4", "100": "#F7E9B8", "200": "#F0D88E", "300": "#EDC872", "400": "#E3B04F", "500": "#CF9A2E", "600": "#A87A16", "700": "#8C6410", "800": "#6B4C0E", "900": "#4D370C", "950": "#2E2107" },
                sky: { "50": "#EAF1FB", "100": "#D6E4F7", "200": "#ADC9EF", "300": "#7AA6E0", "400": "#3F7BCB", "500": "#014CAE", "600": "#013F91", "700": "#023274", "800": "#06275A", "900": "#0F2A52", "950": "#0A1B36" },
                blue: { "50": "#EAF1FB", "100": "#D6E4F7", "200": "#ADC9EF", "300": "#7AA6E0", "400": "#3F7BCB", "500": "#014CAE", "600": "#013F91", "700": "#023274", "800": "#06275A", "900": "#0F2A52", "950": "#0A1B36" },
                cyan: { "50": "#EAF1FB", "100": "#D6E4F7", "200": "#ADC9EF", "300": "#7AA6E0", "400": "#3F7BCB", "500": "#014CAE", "600": "#013F91", "700": "#023274", "800": "#06275A", "900": "#0F2A52", "950": "#0A1B36" },
                red: { "50": "#F7E2DC", "100": "#F1D0C7", "200": "#E8BBB0", "300": "#D9907F", "400": "#CC6F5D", "500": "#C0574A", "600": "#AC4D3B", "700": "#8A3B2D", "800": "#6B2E23", "900": "#4A2019", "950": "#2E130F" },
                rose: { "50": "#F7E2DC", "100": "#F1D0C7", "200": "#E8BBB0", "300": "#D9907F", "400": "#CC6F5D", "500": "#C0574A", "600": "#AC4D3B", "700": "#8A3B2D", "800": "#6B2E23", "900": "#4A2019", "950": "#2E130F" },
                pink: { "50": "#F7E2DC", "100": "#F1D0C7", "200": "#E8BBB0", "300": "#D9907F", "400": "#CC6F5D", "500": "#C0574A", "600": "#AC4D3B", "700": "#8A3B2D", "800": "#6B2E23", "900": "#4A2019", "950": "#2E130F" },
                border: "hsl(var(--border))",
                input: "hsl(var(--input))",
                ring: "hsl(var(--ring))",
                background: "hsl(var(--background))",
                foreground: "hsl(var(--foreground))",
                primary: {
                    DEFAULT: "#AC4D3B", // Niveshaay terra
                    foreground: "hsl(var(--primary-foreground))",
                },
                secondary: {
                    DEFAULT: "#456233", // Niveshaay green
                    foreground: "hsl(var(--secondary-foreground))",
                },
                destructive: {
                    DEFAULT: "hsl(var(--destructive))",
                    foreground: "hsl(var(--destructive-foreground))",
                },
                muted: {
                    DEFAULT: "hsl(var(--muted))",
                    foreground: "hsl(var(--muted-foreground))",
                },
                accent: {
                    DEFAULT: "hsl(var(--accent))",
                    foreground: "hsl(var(--accent-foreground))",
                },
                popover: {
                    DEFAULT: "hsl(var(--popover))",
                    foreground: "hsl(var(--popover-foreground))",
                },
                card: {
                    DEFAULT: "hsl(var(--card))",
                    foreground: "hsl(var(--card-foreground))",
                },
            },
            // Near-square corners, as the rest of the dashboard (pills and avatars stay round).
            borderRadius: {
                sm: "2px", DEFAULT: "2px", md: "3px", lg: "4px", xl: "4px", "2xl": "6px", "3xl": "8px",
            },
            fontFamily: {
                sans: ["Jost", "system-ui", "sans-serif"],
                heading: ['"OV Soge"', "Jost", "sans-serif"],
            },
            boxShadow: {
                soft: "0 1px 2px rgba(15, 23, 42, 0.04), 0 8px 24px -12px rgba(15, 23, 42, 0.12)",
                lift: "0 12px 32px -12px rgba(172, 77, 59, 0.22)",
            },
            keyframes: {
                "fade-up": { "0%": { opacity: "0", transform: "translateY(6px)" }, "100%": { opacity: "1", transform: "translateY(0)" } },
                "shimmer": { "0%": { backgroundPosition: "-200% 0" }, "100%": { backgroundPosition: "200% 0" } },
            },
            animation: {
                "fade-up": "fade-up .35s ease-out both",
                "shimmer": "shimmer 1.6s linear infinite",
            },
        },
    },
    plugins: [tailwindAnimate],
}
