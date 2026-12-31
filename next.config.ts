import type { NextConfig } from "next";

// An ordering system is dynamic on every request (stock, orders, payments),
// so the classic per-request rendering model is used instead of Cache Components.
// Hosts a reverse proxy or tunnel serves the site under, comma-separated
// (for example "shop.example.com"). Forms are only accepted from the site's
// own address and from these.
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? "").split(",").map((x) => x.trim()).filter(Boolean);

const nextConfig: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ["@electric-sql/pglite", "pg", "web-push"],
  experimental: { serverActions: { allowedOrigins } },
  // Photos change rarely: let phones keep them for a day and refresh them in the background after that.
  async headers() {
    const hidden = { key: "X-Robots-Tag", value: "noindex, nofollow" };
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // Nobody else's page may show this site inside a frame and trick a tap out of staff or customers.
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Strict-Transport-Security", value: "max-age=15552000" },
        ],
      },
      // The back office, the programmatic addresses and each customer's order page stay out of search engines.
      { source: "/admin/:path*", headers: [hidden] },
      { source: "/api/:path*", headers: [hidden] },
      { source: "/:store/o/:path*", headers: [hidden] },
      // A phone must always pick up the current notification code.
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache" }, { key: "Service-Worker-Allowed", value: "/admin" }] },
      { source: "/img/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=2592000" }] },
    ];
  },
};

export default nextConfig;
