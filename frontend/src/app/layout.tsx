import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans, JetBrains_Mono } from "next/font/google";
import { preconnect, prefetchDNS } from "react-dom";
import "./globals.css";

const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-jakarta", display: "swap" });
const jetbrains = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains", display: "swap" });

export const metadata: Metadata = {
  title: { template: "%s · AttendSure", default: "AttendSure – College of Nursing and Pharmacy Attendance" },
  description:
    "AttendSure is the College of Nursing and Pharmacy's secure event attendance system with QR check-in and a real-time dashboard.",
  keywords: ["attendance", "college of nursing and pharmacy", "QR code", "student", "check-in"],
  robots: { index: true, follow: true },
  // Icons come from the app/ file conventions: favicon.ico, icon.png, apple-icon.png.
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "AttendSure", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  themeColor: "#0B2E2F",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // Warm the connection to Supabase (auth, sign-in/out, realtime) before the first request needs it.
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (supabaseUrl) {
    preconnect(supabaseUrl, { crossOrigin: "anonymous" });
    prefetchDNS(supabaseUrl);
  }
  return (
    <html lang="en" suppressHydrationWarning className={`${jakarta.variable} ${jetbrains.variable}`}>
      {/* Extensions (password managers, Grammarly) inject attributes on <body>; ignore only those. */}
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
}
