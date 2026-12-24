import type { Metadata } from "next";
import { Jost, Prata } from "next/font/google";
import "./brand-fonts.css";
import "./theme.css";
import "./globals.css";
import "../motion/motion.css";
import { Assistant } from "@/components/Assistant";
import { MotionRuntime } from "@/motion/MotionRuntime";
import { uiVersionScript } from "@/motion/uiVersionScript";

// Type as on niveshaay.com: Jost for text, OV Soge for headings/buttons/numbers and LT Serif for
// big display titles (both loaded in brand-fonts.css); Prata stands in for LT Serif if needed.
const jost = Jost({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const prata = Prata({ subsets: ["latin"], weight: "400", variable: "--font-serif", display: "swap" });

export const metadata: Metadata = {
  title: "Niveshaay · Control Center",
  description: "Niveshaay's internal dashboard",
};

// Apply the saved light/dark choice before the page paints, so it never flashes the wrong theme.
const themeScript = `try{if(localStorage.getItem("theme")==="dark")document.documentElement.classList.add("dark")}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${jost.variable} ${prata.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        {/* Older or newer version of the dashboard (home page switch), also before the first paint. */}
        <script dangerouslySetInnerHTML={{ __html: uiVersionScript }} />
      </head>
      <body>
        {children}
        {/* The dashboard assistant's "Ask" button: only for a signed-in person (it asks the API first). */}
        <Assistant />
        <MotionRuntime />
      </body>
    </html>
  );
}
