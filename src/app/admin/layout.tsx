import type { Metadata, Viewport } from "next";

export const metadata: Metadata = {
  title: "店里后台",
  manifest: "/admin/manifest.webmanifest",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "店里后台" },
  icons: { apple: "/apple-touch-icon.png" },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0f3a4a" };

export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return children;
}
