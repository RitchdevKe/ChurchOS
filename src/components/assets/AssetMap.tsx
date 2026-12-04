"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Map as LeafletMap, LayerGroup } from "leaflet";
import "leaflet/dist/leaflet.css";

export type MapAsset = {
  id: string; href: string; name: string; type: "property" | "school" | "health" | "other";
  subtitle: string; lat: number; lng: number; alert: boolean;
};

const TILE_URL = process.env.NEXT_PUBLIC_MAP_TILE_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION = process.env.NEXT_PUBLIC_MAP_ATTRIBUTION
  || '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
const KENYA_BOUNDS: [[number, number], [number, number]] = [[-5.2, 33.4], [5.6, 42.4]];

// Shape + colour, so the type is never told by colour alone.
const TYPE_STYLE: Record<MapAsset["type"], { label: string; fill: string; text: string; glyph: string; radius: string }> = {
  property: { label: "Property", fill: "#174A7C", text: "#FFFFFF", glyph: "P", radius: "6px" },
  school: { label: "School", fill: "#2FD3A0", text: "#0B2540", glyph: "S", radius: "9999px" },
  health: { label: "Health facility", fill: "#FFFFFF", text: "#174A7C", glyph: "+", radius: "9999px" },
  other: { label: "Other institution", fill: "#B9D3EE", text: "#0B2540", glyph: "I", radius: "9999px" },
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function AssetMap({ assets, height = 560 }: { assets: MapAsset[]; height?: number }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);
  const layer = useRef<LayerGroup | null>(null);
  const L = useRef<typeof import("leaflet") | null>(null);
  const [ready, setReady] = useState(false);
  const [hidden, setHidden] = useState<Set<MapAsset["type"]>>(new Set());

  const shown = useMemo(() => assets.filter((a) => !hidden.has(a.type)), [assets, hidden]);
  const counts = useMemo(() => {
    const c = { property: 0, school: 0, health: 0, other: 0 };
    for (const a of assets) c[a.type]++;
    return c;
  }, [assets]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const leaflet = await import("leaflet");
      if (cancelled || !el.current || map.current) return;
      L.current = leaflet;
      const m = leaflet.map(el.current, { maxBounds: [[-12, 25], [12, 50]], minZoom: 5 });
      leaflet.tileLayer(TILE_URL, { attribution: ATTRIBUTION, maxZoom: 18 }).addTo(m);
      m.fitBounds(KENYA_BOUNDS);
      layer.current = leaflet.layerGroup().addTo(m);
      map.current = m;
      if (assets.length) {
        m.fitBounds(leaflet.latLngBounds(assets.map((a) => [a.lat, a.lng] as [number, number])), { padding: [40, 40], maxZoom: 12 });
      }
      setReady(true);
    })();
    return () => { cancelled = true; map.current?.remove(); map.current = null; layer.current = null; };
    // Fit once on mount; filtering does not re-frame the map.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const leaflet = L.current, g = layer.current;
    if (!leaflet || !g) return;
    g.clearLayers();
    for (const a of shown) {
      const s = TYPE_STYLE[a.type];
      const ring = a.alert ? "#F59E0B" : "#174A7C";
      const icon = leaflet.divIcon({
        className: "", iconSize: [30, 30], iconAnchor: [15, 15], popupAnchor: [0, -14],
        html: `<div style="width:30px;height:30px;border-radius:${s.radius};background:${s.fill};border:3px solid ${ring};
                 box-shadow:0 2px 6px rgba(11,37,64,.4);display:grid;place-items:center;color:${s.text};font:900 13px/1 system-ui">${s.glyph}</div>`,
      });
      const popup = `
        <div style="min-width:200px;font:13px/1.35 system-ui;color:#0B2540">
          <div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:#4b6584">${esc(s.label)}</div>
          <div style="font-weight:900;font-size:15px;color:#174A7C">${esc(a.name)}</div>
          <div>${esc(a.subtitle)}</div>
          ${a.alert ? '<div style="margin-top:4px;font-weight:800;color:#92400E">Needs attention: expired document or title gap</div>' : ""}
          <a href="${esc(a.href)}" style="display:inline-block;margin-top:6px;background:#174A7C;color:#fff;padding:5px 10px;border-radius:8px;
             font-weight:800;text-decoration:none">Open details</a>
        </div>`;
      leaflet.marker([a.lat, a.lng], { icon, title: a.name, keyboard: true }).bindPopup(popup).addTo(g);
    }
  }, [shown, ready]);

  const toggle = (t: MapAsset["type"]) => setHidden((h) => { const n = new Set(h); if (n.has(t)) n.delete(t); else n.add(t); return n; });

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs font-bold text-ocean/80" role="group" aria-label="Show on map">
        {(Object.keys(TYPE_STYLE) as MapAsset["type"][]).map((t) => {
          const s = TYPE_STYLE[t];
          const on = !hidden.has(t);
          return (
            <button key={t} type="button" onClick={() => toggle(t)} aria-pressed={on}
              className={`inline-flex items-center gap-1.5 rounded-lg border-2 px-2 py-1 ${on ? "border-ocean/30 bg-white" : "border-transparent bg-ice opacity-60"}`}>
              <span className="grid h-4 w-4 place-items-center border-2 border-ocean text-[9px] font-black"
                style={{ background: s.fill, color: s.text, borderRadius: s.radius === "6px" ? "3px" : "9999px" }}>{s.glyph}</span>
              {s.label} <span className="tabular-nums text-ink/60">({counts[t]})</span>
            </button>
          );
        })}
        <span className="inline-flex items-center gap-1.5 text-ink/70">
          <span className="h-4 w-4 rounded-full border-[3px] border-amber-500 bg-white" /> Needs attention
        </span>
      </div>
      <div ref={el} style={{ height }} className="z-0 overflow-hidden rounded-2xl border-2 border-ocean/30" role="region"
        aria-label="Map of Kenya showing properties and institutions" />
    </div>
  );
}
