/**
 * Lets staff put the back office on their phone's home screen. On an iPhone
 * that is also what allows it to receive notifications.
 */
export function GET() {
  return Response.json({
    id: "/admin", name: "店里后台", short_name: "店里后台", start_url: "/admin", scope: "/admin",
    display: "standalone", background_color: "#0f3a4a", theme_color: "#0f3a4a", lang: "zh",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  }, { headers: { "Content-Type": "application/manifest+json", "Cache-Control": "public, max-age=3600" } });
}
