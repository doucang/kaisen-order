import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "浦月 Urazuki",
  description: "Fresh Japanese seafood: order for today or pre-order the next arrival.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#1f3a5f" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="zh">
      <body>{children}</body>
    </html>
  );
}
