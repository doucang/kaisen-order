import type { Lang } from "@/core/types";

/**
 * Google Maps in the browser, loaded on first use only so that customers who
 * collect in person never download it. Everything here is optional: with no
 * key, or when Google cannot be reached, the address stays a plain text field.
 */
let loading: Promise<typeof google.maps> | null = null;
let broken = false;

export const MAPS_FAILED = "kaisen-maps-failed";
export const mapsBroken = () => broken;

export function loadMaps(key: string, lang: Lang): Promise<typeof google.maps> {
  if (loading) return loading;
  loading = new Promise<typeof google.maps>((resolve, reject) => {
    const w = window as unknown as Record<string, unknown>;
    const fail = () => {
      broken = true;
      window.dispatchEvent(new Event(MAPS_FAILED));
    };
    // Google calls this when the key is wrong or not allowed on this website.
    w.gm_authFailure = fail;
    w.__kaisenMapsReady = () => resolve(google.maps);
    const s = document.createElement("script");
    s.src = "https://maps.googleapis.com/maps/api/js?" + new URLSearchParams({
      key, v: "weekly", loading: "async", region: "MY", language: lang === "zh" ? "zh-CN" : "en", callback: "__kaisenMapsReady",
    });
    s.async = true;
    s.onerror = () => {
      fail();
      reject(new Error("maps_load"));
    };
    document.head.appendChild(s);
  });
  return loading;
}

/** The postcode and address of a point, or "" when Google has none for it. In English, because the courier reads the address. */
export async function postcodeAt(maps: typeof google.maps, at: google.maps.LatLngLiteral): Promise<{ postcode: string; address: string }> {
  const { Geocoder } = (await maps.importLibrary("geocoding")) as google.maps.GeocodingLibrary;
  const { results } = await new Geocoder().geocode({ location: at, language: "en" });
  const postcode = results.flatMap((r) => r.address_components).find((c) => c.types.includes("postal_code"))?.long_name ?? "";
  return { postcode, address: results[0]?.formatted_address ?? "" };
}
