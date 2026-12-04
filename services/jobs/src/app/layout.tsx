import type { Metadata } from "next";
import { Geist_Mono, Jost } from "next/font/google";
import { Providers } from "@/components/providers";
import { hubWebOrigin } from "@/lib/hub-auth";
import "./globals.css";

// Niveshaay's typeface (as in the rest of the app).
const brandSans = Jost({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "Career Command Centre", template: "%s · Career Command Centre" },
  description: "Personal AI-assisted job discovery and application tracker",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en-IN" suppressHydrationWarning className={`${brandSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full">
        <Providers hubOrigin={hubWebOrigin()}>{children}</Providers>
      </body>
    </html>
  );
}
