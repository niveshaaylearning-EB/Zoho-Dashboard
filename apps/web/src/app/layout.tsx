import type { Metadata } from "next";
import { Fraunces, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

// Brand fonts (brandbook.pdf, Aug 2026): Fraunces is the closest Google Fonts match to the
// brandbook's rounded display serif used for headlines; Plus Jakarta Sans matches its rounded
// geometric body sans. Both load as CSS vars and are wired into tailwind's font-sans/font-display.
const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const fraunces = Fraunces({ subsets: ["latin"], variable: "--font-display", display: "swap" });

export const metadata: Metadata = {
  title: "Niveshaay · Communication Control Center",
  description: "Internal control center for client communications via Zoho Marketing Automation",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${jakarta.variable} ${fraunces.variable}`}>
      <body>{children}</body>
    </html>
  );
}
