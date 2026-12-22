import type { NextConfig } from "next";

// An ordering system is dynamic on every request (stock, orders, payments),
// so the classic per-request rendering model is used instead of Cache Components.
// Hosts a reverse proxy or tunnel serves the site under, comma-separated
// (for example "shop.example.com"). Forms are only accepted from the site's
// own address and from these.
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? "").split(",").map((x) => x.trim()).filter(Boolean);

const nextConfig: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  experimental: { serverActions: { allowedOrigins } },
  // Photos change rarely: let phones keep them for a day and refresh them in the background after that.
  async headers() {
    return [{ source: "/img/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=2592000" }] }];
  },
};

export default nextConfig;
