import type { NextConfig } from "next";

// An ordering system is dynamic on every request (stock, orders, payments),
// so the classic per-request rendering model is used instead of Cache Components.
const nextConfig: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
};

export default nextConfig;
