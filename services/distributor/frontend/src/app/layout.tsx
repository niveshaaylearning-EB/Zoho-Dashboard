import type { Metadata } from "next";
import { Geist_Mono, Jost } from "next/font/google";
import { Toaster } from "@/components/ui/sonner";
import "./globals.css";

// Type as on niveshaay.com: Jost for text; OV Soge (loaded in globals.css) for headings.
const jost = Jost({ variable: "--font-jost", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Niveshaay Distributor Intelligence",
  description: "Evidence-backed distributor discovery, verification and pipeline management",
};

// Light/dark follows the Niveshaay app around it: ?theme= on first load, then its messages;
// remembered so pages opened inside the frame keep it. Light (brand default) otherwise.
const themeScript = `try{var d=document.documentElement,set=function(t){d.classList.toggle('dark',t==='dark');try{localStorage.setItem('theme',t==='dark'?'dark':'light')}catch(e){}};var q=new URLSearchParams(location.search).get('theme'),s=null;try{s=localStorage.getItem('theme')}catch(e){}set(q||s||'light');addEventListener('message',function(e){if(e.data&&e.data.type==='niveshaay-theme')set(e.data.theme)})}catch(e){}`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning className={`${jost.variable} ${geistMono.variable}`}>
      <head>
        {/* Browser extensions sometimes rewrite head scripts before hydration; ignore those attribute diffs. */}
        <script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="antialiased">
        {children}
        <Toaster richColors position="top-right" />
      </body>
    </html>
  );
}
