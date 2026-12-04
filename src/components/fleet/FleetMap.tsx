"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Map as LeafletMap, Marker } from "leaflet";
import "leaflet/dist/leaflet.css";
import type { MapVehicle } from "@/lib/fleet/map-data";

const TILE_URL = process.env.NEXT_PUBLIC_MAP_TILE_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION = process.env.NEXT_PUBLIC_MAP_ATTRIBUTION
  || '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
// Kenya, with a margin so border towns are not at the edge.
const KENYA_BOUNDS: [[number, number], [number, number]] = [[-5.2, 33.4], [5.6, 42.4]];
const OFFLINE_MS = 24 * 3600_000;

type State = "moving" | "parked" | "offline" | "alert";

function stateOf(v: MapVehicle, now: number): State {
  if (v.status === "stolen" || v.cover === "expired" || v.cover === "uninsured") return "alert";
  if (!v.at || now - Date.parse(v.at) > OFFLINE_MS) return "offline";
  return v.ignition && (v.speed ?? 0) > 3 ? "moving" : "parked";
}

const STATE_STYLE: Record<State, { label: string; fill: string; ring: string; text: string }> = {
  moving: { label: "Moving", fill: "#2FD3A0", ring: "#174A7C", text: "#0B2540" },
  parked: { label: "Parked", fill: "#174A7C", ring: "#2FD3A0", text: "#FFFFFF" },
  offline: { label: "No signal 24h+", fill: "#94A3B8", ring: "#FFFFFF", text: "#0B2540" },
  alert: { label: "Needs attention", fill: "#F59E0B", ring: "#174A7C", text: "#0B2540" },
};

const esc = (s: string | null | undefined) =>
  (s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function ago(iso: string | null, now: number) {
  if (!iso) return "never";
  const m = Math.round((now - Date.parse(iso)) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

const COVER_TEXT: Record<string, string> = {
  insured: "Insured", expiring: "Cover expiring soon", expired: "Cover expired", uninsured: "No cover on record", cancelled: "Cover cancelled",
};

export function FleetMap({ initial, renderedAt, poll = true, height = 560, focusId, showList = true }: {
  initial: MapVehicle[];
  /** Server render time (ISO). The first render uses it so server and browser agree ("5 min ago"). */
  renderedAt: string;
  poll?: boolean; height?: number; focusId?: string; showList?: boolean;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);
  const markers = useRef(new Map<string, Marker>());
  const L = useRef<typeof import("leaflet") | null>(null);
  const fitted = useRef(false);
  const [ready, setReady] = useState(false);
  const [vehicles, setVehicles] = useState(initial);
  const [updated, setUpdated] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.parse(renderedAt));

  const located = useMemo(() => vehicles.filter((v) => v.lat != null && v.lng != null), [vehicles]);
  const counts = useMemo(() => {
    const c: Record<State, number> = { moving: 0, parked: 0, offline: 0, alert: 0 };
    for (const v of vehicles) c[stateOf(v, now)]++;
    return c;
  }, [vehicles, now]);

  // Create the map once (Leaflet needs the browser, so it is loaded here).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const leaflet = await import("leaflet");
      if (cancelled || !el.current || map.current) return;
      L.current = leaflet;
      const m = leaflet.map(el.current, { maxBounds: [[-12, 25], [12, 50]], minZoom: 5, zoomControl: true, attributionControl: true });
      leaflet.tileLayer(TILE_URL, { attribution: ATTRIBUTION, maxZoom: 18 }).addTo(m);
      m.fitBounds(KENYA_BOUNDS);
      map.current = m;
      setReady(true);
      setNow(Date.now());
    })();
    return () => {
      cancelled = true;
      map.current?.remove();
      map.current = null;
      markers.current.clear();
      fitted.current = false;
    };
  }, []);

  // Draw / move markers whenever data changes.
  useEffect(() => {
    const leaflet = L.current, m = map.current;
    if (!leaflet || !m) return;
    const seen = new Set<string>();
    for (const v of located) {
      seen.add(v.id);
      const s = STATE_STYLE[stateOf(v, now)];
      const icon = leaflet.divIcon({
        className: "",
        iconSize: [34, 34], iconAnchor: [17, 17], popupAnchor: [0, -16],
        html: `<div style="width:34px;height:34px;border-radius:9999px;background:${s.fill};border:3px solid ${s.ring};
                 box-shadow:0 2px 6px rgba(11,37,64,.45);display:grid;place-items:center;color:${s.text};font:800 10px/1 system-ui"
                 aria-label="${esc(v.reg)}">${esc(v.reg.split(" ")[0]).slice(0, 3)}</div>`,
      });
      const popup = `
        <div style="min-width:210px;font:13px/1.35 system-ui;color:#0B2540">
          <div style="font-weight:900;font-size:15px;color:#174A7C">${esc(v.reg)}</div>
          <div style="font-weight:700">${esc(v.name)} · ${v.year}</div>
          <div style="margin:6px 0;display:grid;grid-template-columns:auto 1fr;gap:2px 8px">
            <span style="color:#4b6584">Custodian</span><span>${esc(v.custodian ?? "Not assigned")}${v.person ? ` · ${esc(v.person)}` : ""}</span>
            <span style="color:#4b6584">Status</span><span>${esc(s.label)}${v.speed != null && v.ignition ? ` · ${Math.round(v.speed)} km/h` : ""}</span>
            <span style="color:#4b6584">Insurance</span><span>${esc(COVER_TEXT[v.cover] ?? v.cover)}</span>
            <span style="color:#4b6584">Last fix</span><span>${esc(ago(v.at, now))}</span>
          </div>
          <a href="/fleet/vehicles/${encodeURIComponent(v.id)}" style="display:inline-block;margin-top:2px;background:#174A7C;color:#fff;
             padding:5px 10px;border-radius:8px;font-weight:800;text-decoration:none">Open vehicle details</a>
        </div>`;
      const existing = markers.current.get(v.id);
      if (existing) {
        existing.setLatLng([v.lat!, v.lng!]).setIcon(icon);
        existing.getPopup()?.setContent(popup);
      } else {
        const mk = leaflet.marker([v.lat!, v.lng!], { icon, title: `${v.reg} - ${v.name}`, keyboard: true }).bindPopup(popup).addTo(m);
        markers.current.set(v.id, mk);
      }
    }
    for (const [id, mk] of markers.current) if (!seen.has(id)) { mk.remove(); markers.current.delete(id); }
    // First draw: frame the vehicles (or a single focused one); Kenya when none has a position.
    if (!fitted.current) {
      fitted.current = true;
      const f = focusId ? located.find((v) => v.id === focusId) : undefined;
      if (f) m.setView([f.lat!, f.lng!], 13);
      else if (located.length > 0) m.fitBounds(leaflet.latLngBounds(located.map((v) => [v.lat!, v.lng!] as [number, number])), { padding: [40, 40], maxZoom: 11 });
    }
  }, [located, now, focusId, ready]);

  // Poll the latest positions.
  useEffect(() => {
    if (!poll) return;
    const t = setInterval(async () => {
      try {
        const r = await fetch("/api/fleet/live", { cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as { at: string; vehicles: MapVehicle[] };
        setVehicles(j.vehicles);
        setUpdated(j.at);
        setNow(Date.now());
        setError(null);
      } catch {
        setError("Could not refresh positions; showing the last known ones.");
      }
    }, 30_000);
    return () => clearInterval(t);
  }, [poll]);

  function fly(v: MapVehicle) {
    if (v.lat == null || v.lng == null || !map.current) return;
    map.current.setView([v.lat, v.lng], 14);
    markers.current.get(v.id)?.openPopup();
  }

  return (
    <div className={showList ? "grid gap-4 xl:grid-cols-[1fr_320px]" : ""}>
      <div>
        <div className="mb-2 flex flex-wrap items-center gap-3 text-xs font-bold text-ocean/80">
          {(Object.keys(STATE_STYLE) as State[]).map((k) => (
            <span key={k} className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-full border-2" style={{ background: STATE_STYLE[k].fill, borderColor: STATE_STYLE[k].ring }} />
              {STATE_STYLE[k].label} <span className="tabular-nums text-ink/60">({counts[k]})</span>
            </span>
          ))}
          {poll && <span className="ml-auto font-semibold text-ink/60">{updated ? `Updated ${new Date(updated).toLocaleTimeString("en-GB")}` : "Refreshes every 30 s"}</span>}
        </div>
        <div ref={el} style={{ height }} className="z-0 overflow-hidden rounded-2xl border-2 border-ocean/30" role="region"
          aria-label="Map of Kenya showing vehicle locations" />
        {error && <p role="status" className="mt-2 text-xs font-semibold text-amber-800">{error}</p>}
        {located.length < vehicles.length && (
          <p className="mt-2 text-xs text-ink/60">{vehicles.length - located.length} vehicle(s) have no position yet (no tracker linked, or nothing received).</p>
        )}
      </div>
      {showList && (
        <ul className="ocean-scroll max-h-[600px] space-y-2 overflow-y-auto pr-1" aria-label="Vehicles on the map">
          {vehicles.map((v) => {
            const st = stateOf(v, now);
            return (
              <li key={v.id}>
                <div className="rounded-xl border-2 border-ocean/10 bg-white p-3 hover:border-ocean/30">
                  <div className="flex items-center gap-2">
                    <span className="h-3 w-3 shrink-0 rounded-full border-2" style={{ background: STATE_STYLE[st].fill, borderColor: STATE_STYLE[st].ring }} />
                    <button type="button" onClick={() => fly(v)} disabled={v.lat == null}
                      className="font-black text-ocean hover:underline disabled:cursor-default disabled:no-underline">{v.reg}</button>
                    <span className="ml-auto text-[11px] font-semibold text-ink/60">{ago(v.at, now)}</span>
                  </div>
                  <p className="text-xs text-ink/70">{v.name} · {v.custodian ?? "Not assigned"}</p>
                  <a href={`/fleet/vehicles/${v.id}`} className="text-xs font-bold text-ocean underline-offset-2 hover:underline">Details</a>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
