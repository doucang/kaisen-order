import type { MetadataRoute } from "next";

/** The menu may be found by search engines; the back office and customers' order pages may not. */
export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: "*", allow: "/", disallow: ["/admin", "/api/", "/*/o/", "/delivery/"] }] };
}
