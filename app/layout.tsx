import "./globals.css";

import { GeistSans } from "geist/font/sans";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Library LKKS",
  description: "Catalog books from photos of their covers.",
};

// `cover` lets the bottom menu reach the edge of a phone with a home bar.
export const viewport: Viewport = { themeColor: "#f6f8f6", viewportFit: "cover" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={GeistSans.variable}>
      <body className="min-h-dvh font-sans antialiased">{children}</body>
    </html>
  );
}
