import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Church OS", template: "%s · Church OS" },
  description: "Diocese-centred finance, administration and operations platform",
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = { themeColor: "#174A7C", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-KE">
      <body className="min-h-screen font-sans antialiased">{children}</body>
    </html>
  );
}
