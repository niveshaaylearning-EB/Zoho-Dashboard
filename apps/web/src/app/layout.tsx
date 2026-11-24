import type { Metadata } from "next";
import { Gilda_Display, Outfit } from "next/font/google";
import "./theme.css";
import "./globals.css";

// Brand fonts (brandbook.pdf): OV Soge (rounded geometric sans) for text and LT Serif (tall, elegant
// display serif) for headings. They're licensed fonts, so they're used where installed (see
// tailwind.config.ts); everyone else gets the closest free matches: Outfit and Gilda Display.
const outfit = Outfit({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const gilda = Gilda_Display({ subsets: ["latin"], weight: "400", variable: "--font-display", display: "swap" });

export const metadata: Metadata = {
  title: "Niveshaay · Control Center",
  description: "Niveshaay's internal dashboard",
};

// Apply the saved light/dark choice before the page paints, so it never flashes the wrong theme.
const themeScript = `try{if(localStorage.getItem("theme")==="dark")document.documentElement.classList.add("dark")}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${outfit.variable} ${gilda.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
