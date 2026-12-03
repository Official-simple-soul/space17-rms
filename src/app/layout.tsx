import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { Backdrop } from "@/components/layout/backdrop";
import { THEME_SCRIPT } from "@/components/theme/theme";
import { Spotlight } from "@/components/ui/spotlight";
import { Toaster } from "@/components/ui/toaster";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });

export const metadata: Metadata = {
  title: { default: "space17 RMS", template: "%s · space17 RMS" },
  description: "Requests, approvals and departmental reports in one place.",
  robots: { index: false, follow: false },
  applicationName: "space17 RMS",
  // The name and look on an iPhone home screen. The icon is app/apple-icon.png.
  appleWebApp: { capable: true, title: "space17 RMS", statusBarStyle: "default" },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  // Lets the installed app use the whole screen; the layout keeps clear of the notch and home bar.
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f4f4" },
    { media: "(prefers-color-scheme: dark)", color: "#0e0d0e" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // The theme script adds "dark" to <html> before React loads.
    <html lang="en" className={inter.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      {/* Browser extensions (such as ColorZilla) add attributes to <body> before React loads. */}
      <body className="relative isolate min-h-dvh antialiased" suppressHydrationWarning>
        <Backdrop />
        {children}
        <Spotlight />
        <Toaster />
      </body>
    </html>
  );
}
