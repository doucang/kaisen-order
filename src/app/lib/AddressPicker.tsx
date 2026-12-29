"use client";
import { useEffect, useRef, useState } from "react";
import type { Lang } from "@/core/types";
import { loadMaps, MAPS_FAILED, mapsBroken, postcodeAt } from "./maps";

export interface Place { address: string; postcode: string; lat: number | null; lng: number | null; placeId: string }
export interface MapsConfig { key: string; mapId: string; center: { lat: number; lng: number } }
interface Texts { label: string; placeholder: string; myLocation: string; locating: string; locateFail: string; located: string; pickHint: string; locatedPlain: string; pinned: string }
interface Suggestion { id: string; main: string; secondary: string; pick: () => Promise<Partial<Place>> }

/**
 * The delivery address. With a Google Maps key the customer types a few
 * letters, picks from Google's list and can drag the pin to the door; the
 * postcode comes back with the place, so the delivery zone and fee follow.
 * Without a key, or if Google fails, it is an ordinary text field; when the
 * order needs a position anyway (needPin), the phone's own location gives one.
 */
export default function AddressPicker({ id, maps, lang, value, onChange, texts, needPin = false }: {
  id: string; maps: MapsConfig | null; lang: Lang; value: Place; onChange: (patch: Partial<Place>) => void; texts: Texts; needPin?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const [list, setList] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);
  // Set while a suggestion is being fetched and for a moment after: a phone keyboard that was still
  // composing (pinyin) commits its letters when the list is tapped, and that late input must not
  // undo the choice or reopen the list.
  const choosing = useRef(false);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const token = useRef<google.maps.places.AutocompleteSessionToken | null>(null);
  const mapEl = useRef<HTMLDivElement | null>(null);
  const map = useRef<google.maps.Map | null>(null);
  const marker = useRef<google.maps.marker.AdvancedMarkerElement | null>(null);
  const change = useRef(onChange);
  useEffect(() => { change.current = onChange; });
  const on = !!maps && !failed;

  useEffect(() => {
    const fail = () => setFailed(true);
    if (mapsBroken()) fail();
    window.addEventListener(MAPS_FAILED, fail);
    return () => window.removeEventListener(MAPS_FAILED, fail);
  }, []);

  const search = async (text: string) => {
    if (!maps) return;
    const mine = ++seq.current;
    try {
      const g = await loadMaps(maps.key, lang);
      const { AutocompleteSuggestion, AutocompleteSessionToken } = (await g.importLibrary("places")) as google.maps.PlacesLibrary;
      token.current ??= new AutocompleteSessionToken();
      const { suggestions } = await AutocompleteSuggestion.fetchAutocompleteSuggestions({
        // Always English: the address that is kept goes to the courier, and Malaysian addresses are written that way.
        // Text typed in Chinese still finds the place.
        input: text, includedRegionCodes: ["my"], region: "my", language: "en",
        sessionToken: token.current, locationBias: { center: maps.center, radius: 50_000 },
      });
      if (mine !== seq.current || choosing.current) return;
      setList(suggestions.flatMap((s) => {
        const p = s.placePrediction;
        if (!p) return [];
        return [{
          id: p.placeId, main: p.mainText?.text ?? p.text.text, secondary: p.secondaryText?.text ?? "",
          pick: async () => {
            // toPlace carries the session token, so the typing and this lookup are billed as one search.
            const place = p.toPlace();
            await place.fetchFields({ fields: ["displayName", "formattedAddress", "location", "addressComponents"] });
            token.current = null; // fetching the place closes Google's billing session
            const at = place.location ? { lat: place.location.lat(), lng: place.location.lng() } : null;
            const name = place.displayName ?? "";
            const full = place.formattedAddress ?? "";
            let postcode = place.addressComponents?.find((c) => c.types.includes("postal_code"))?.longText ?? "";
            if (!postcode && at) postcode = (await postcodeAt(g, at).catch(() => ({ postcode: "" }))).postcode;
            return {
              address: (name && !full.startsWith(name) ? `${name}, ${full}` : full || name).slice(0, 300),
              lat: at?.lat ?? null, lng: at?.lng ?? null, placeId: place.id, ...(postcode ? { postcode } : {}),
            };
          },
        }];
      }));
      setOpen(true);
    } catch (e) {
      console.warn("address lookup unavailable", e);
      if (mine === seq.current) setList([]);
      if (mapsBroken()) setFailed(true);
    }
  };

  const typed = (text: string) => {
    if (choosing.current) return;
    // Text changed by hand no longer matches a pin Google placed. A pin taken from the phone does not depend on the text.
    onChange(on ? { address: text, lat: null, lng: null, placeId: "" } : { address: text });
    setNote("");
    if (timer.current) clearTimeout(timer.current);
    if (!on) return;
    if (text.trim().length < 2) {
      seq.current++;
      setList([]);
      return;
    }
    timer.current = setTimeout(() => void search(text.trim()), 250);
  };

  const choose = async (s: Suggestion) => {
    // Drop any search still waiting or in flight, so it cannot bring the list back.
    if (timer.current) clearTimeout(timer.current);
    if (settle.current) clearTimeout(settle.current);
    seq.current++;
    choosing.current = true;
    setOpen(false);
    setList([]);
    setBusy(s.id);
    try {
      onChange(await s.pick());
      setNote(texts.located);
    } catch (e) {
      console.warn("place lookup failed", e);
      onChange({ address: [s.main, s.secondary].filter(Boolean).join(", ") });
    } finally {
      setBusy("");
      settle.current = setTimeout(() => { choosing.current = false; }, 400);
    }
  };

  const here = () => {
    if (!navigator.geolocation) return setNote(texts.locateFail);
    setBusy("here");
    setNote("");
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const at = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      if (!on || !maps) {
        onChange({ ...at, placeId: "" });
        setNote(texts.locatedPlain);
        return setBusy("");
      }
      try {
        const found = await postcodeAt(await loadMaps(maps.key, lang), at);
        onChange({ ...at, placeId: "", ...(found.postcode ? { postcode: found.postcode } : {}), ...(value.address.trim() ? {} : { address: found.address.slice(0, 300) }) });
        setNote(texts.located);
      } catch {
        setNote(texts.locateFail);
      } finally {
        setBusy("");
      }
    }, () => {
      setBusy("");
      setNote(texts.locateFail);
    }, { enableHighAccuracy: true, timeout: 10_000 });
  };

  // The map appears once there is a pin, and the pin can be dragged to the door.
  const { lat, lng } = value;
  useEffect(() => {
    if (!on || !maps || lat == null || lng == null || !mapEl.current) return;
    const at = { lat, lng };
    let gone = false;
    (async () => {
      try {
        const g = await loadMaps(maps.key, lang);
        const { Map } = (await g.importLibrary("maps")) as google.maps.MapsLibrary;
        const { AdvancedMarkerElement } = (await g.importLibrary("marker")) as google.maps.MarkerLibrary;
        if (gone || !mapEl.current) return;
        if (!map.current) {
          map.current = new Map(mapEl.current, {
            center: at, zoom: 17, mapId: maps.mapId || "DEMO_MAP_ID", disableDefaultUI: true, zoomControl: true,
            gestureHandling: "cooperative", clickableIcons: false,
          });
          marker.current = new AdvancedMarkerElement({ map: map.current, position: at, gmpDraggable: true });
          const moved = async (to: google.maps.LatLngLiteral) => {
            change.current({ lat: to.lat, lng: to.lng });
            const found = await postcodeAt(g, to).catch(() => null);
            if (found?.postcode) change.current({ postcode: found.postcode });
          };
          marker.current.addListener("dragend", () => {
            const p = marker.current?.position;
            if (!p) return;
            const at = p instanceof g.LatLng ? p.toJSON() : { lat: Number(p.lat), lng: Number(p.lng) };
            void moved({ lat: at.lat, lng: at.lng });
          });
          map.current.addListener("click", (e: google.maps.MapMouseEvent) => {
            if (e.latLng) void moved({ lat: e.latLng.lat(), lng: e.latLng.lng() });
          });
        } else {
          marker.current!.position = at;
          const c = map.current.getCenter();
          // Follow a new place, but leave the view alone while the pin is nudged.
          if (!c || Math.abs(c.lat() - lat) + Math.abs(c.lng() - lng) > 0.004) map.current.setCenter(at);
        }
      } catch (e) {
        console.warn("map unavailable", e);
      }
    })();
    return () => { gone = true; };
  }, [on, maps, lang, lat, lng]);
  const showMap = on && lat != null && lng != null;
  useEffect(() => {
    if (!showMap) {
      map.current = null;
      marker.current = null;
    }
  }, [showMap]);

  return (
    <div className="field addr">
      <label htmlFor={id}>{texts.label}</label>
      <input
        id={id} value={value.address} autoComplete={on ? "off" : "street-address"} placeholder={on ? texts.placeholder : undefined}
        role={on ? "combobox" : undefined} aria-expanded={on ? open && list.length > 0 : undefined} aria-controls={on ? id + "-list" : undefined}
        onChange={(e) => typed(e.target.value)}
        onFocus={(e) => {
          setOpen(true);
          // Leave room under the field for Google's list above the phone keyboard.
          if (on) e.currentTarget.scrollIntoView({ block: "start", behavior: "smooth" });
        }}
        onBlur={() => setTimeout(() => setOpen(false), 250)}
        onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
      />
      {on && open && list.length > 0 && (
        <div className="suggest" id={id + "-list"} role="listbox">
          {list.map((s) => (
            <button type="button" role="option" aria-selected="false" key={s.id} disabled={!!busy} onClick={() => void choose(s)}>
              <b>{s.main}</b>{s.secondary && <small>{s.secondary}</small>}
            </button>
          ))}
          <div className="by" translate="no">Google Maps</div>
        </div>
      )}
      {(on || needPin) && (
        <button type="button" className={!on && lat == null ? "btn block sea" : "link"} style={!on && lat == null ? { marginTop: 8 } : undefined} disabled={busy === "here"} onClick={here}>
          {busy === "here" ? texts.locating : texts.myLocation}
        </button>
      )}
      {showMap && <div className="pinmap" ref={mapEl} aria-label="map" />}
      {note ? <p className="note" role="status">{note}</p>
        : !on && needPin && lat != null ? <p className="note">{texts.pinned}</p>
        : on && value.address.trim().length >= 6 && lat == null && !open && <p className="note">{texts.pickHint}</p>}
    </div>
  );
}
