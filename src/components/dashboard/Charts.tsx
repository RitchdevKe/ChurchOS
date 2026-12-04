"use client";

import { useState } from "react";
import { kes } from "@/lib/format";

/**
 * Dashboard charts in plain SVG. Palette validated with the dataviz checker
 * (light surface): categorical order is fixed, never cycled.
 */
export const SERIES = ["#2F72B8", "#1FA37F", "#C98A1E", "#7B5CC4", "#D9644A"] as const;


type BarDatum = { label: string; values: number[] };

/** Grouped bar chart, one shared axis, hover tooltip per group. */
export function GroupedBars({ data, series, height = 260 }: { data: BarDatum[]; series: string[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 720, H = height, padL = 48, padB = 28, padT = 12;
  const max = Math.max(1, ...data.flatMap((d) => d.values));
  const step = niceStep(max / 4);
  const top = Math.ceil(max / step) * step;
  const plotW = W - padL - 8, plotH = H - padB - padT;
  const groupW = plotW / data.length;
  const barW = Math.min(16, (groupW - 10) / series.length - 2);
  const y = (v: number) => padT + plotH - (v / top) * plotH;

  return (
    <div className="relative">
      <div className="mb-3 flex flex-wrap gap-4 text-xs font-semibold text-ink/70">
        {series.map((s, i) => (
          <span key={s} className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: SERIES[i] }} />{s}</span>
        ))}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Bar chart: ${series.join(" and ")} by month`}>
        {Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step).map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - 8} y1={y(t)} y2={y(t)} stroke="#CFE0F2" strokeDasharray={t === 0 ? undefined : "3 4"} />
            <text x={padL - 8} y={y(t) + 4} textAnchor="end" className="fill-ink/50 text-[11px]">{kes(t)}</text>
          </g>
        ))}
        {data.map((d, gi) => {
          const gx = padL + gi * groupW;
          const inner = series.length * (barW + 2) - 2;
          return (
            <g key={d.label} onMouseEnter={() => setHover(gi)} onMouseLeave={() => setHover(null)}>
              <rect x={gx} y={padT} width={groupW} height={plotH} fill={hover === gi ? "#E6F0FA" : "transparent"} />
              {d.values.map((v, si) => {
                const x = gx + (groupW - inner) / 2 + si * (barW + 2);
                const h = Math.max(0, y(0) - y(v));
                return v > 0 ? (
                  <path key={si} fill={SERIES[si]}
                    d={`M${x},${y(0)} V${y(v) + Math.min(4, h)} q0,-4 4,-4 h${barW - 8} q4,0 4,4 V${y(0)} Z`} />
                ) : null;
              })}
              <text x={gx + groupW / 2} y={H - 8} textAnchor="middle" className="fill-ink/60 text-[11px]">{d.label}</text>
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <div className="pointer-events-none absolute top-8 rounded-xl border border-ice-200 bg-white px-3 py-2 text-xs shadow-lg"
          style={{ left: `min(calc(${((hover + 0.5) / data.length) * 100}% + 8px), calc(100% - 170px))` }}>
          <div className="mb-1 font-extrabold text-ocean">{data[hover].label}</div>
          {series.map((s, i) => (
            <div key={s} className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 text-ink/70"><span className="h-2 w-2 rounded-sm" style={{ background: SERIES[i] }} />{s}</span>
              <span className="font-bold tabular-nums text-ink">{kes(data[hover].values[i], false)}</span>
            </div>
          ))}
        </div>
      )}
      <details className="mt-2 text-xs text-ink/60">
        <summary className="cursor-pointer font-semibold">View as table</summary>
        <table className="mt-2 w-full text-left tabular-nums">
          <thead><tr><th className="py-1">Month</th>{series.map((s) => <th key={s} className="py-1">{s}</th>)}</tr></thead>
          <tbody>{data.map((d) => <tr key={d.label}><td>{d.label}</td>{d.values.map((v, i) => <td key={i}>{kes(v, false)}</td>)}</tr>)}</tbody>
        </table>
      </details>
    </div>
  );
}

/** Donut with a centre total and a labelled legend (values + %), hover highlight. */
export function Donut({ data, centreLabel }: { data: { label: string; value: number }[]; centreLabel: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const total = data.reduce((a, d) => a + d.value, 0) || 1;
  const R = 70, r = 48, C = 90;
  let angle = -Math.PI / 2;
  const gap = 0.025; // surface gap between segments
  const arcs = data.map((d) => {
    const sweep = (d.value / total) * Math.PI * 2;
    const a0 = angle + gap / 2, a1 = angle + sweep - gap / 2;
    angle += sweep;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    // Rounded so server and browser produce identical paths (no hydration mismatch).
    const p = (rad: number, rr: number) => `${(C + rr * Math.cos(rad)).toFixed(2)},${(C + rr * Math.sin(rad)).toFixed(2)}`;
    return `M${p(a0, R)} A${R},${R} 0 ${large} 1 ${p(a1, R)} L${p(a1, r)} A${r},${r} 0 ${large} 0 ${p(a0, r)} Z`;
  });
  const shown = hover === null ? null : data[hover];

  return (
    <div className="flex flex-col items-center gap-4">
      <svg viewBox="0 0 180 180" className="h-44 w-44 shrink-0" role="img" aria-label={`Donut chart: ${centreLabel}`}>
        {arcs.map((d, i) => (
          <path key={i} d={d} fill={SERIES[i]} opacity={hover === null || hover === i ? 1 : 0.35}
            onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} />
        ))}
        <text x="90" y="82" textAnchor="middle" className="fill-ink/50 text-[9px] font-bold uppercase tracking-wider">{shown ? shown.label : centreLabel}</text>
        <text x="90" y="102" textAnchor="middle" className="fill-ocean text-[15px] font-extrabold">KES {kes(shown ? shown.value : total)}</text>
      </svg>
      <ul className="w-full space-y-2 text-sm">
        {data.map((d, i) => (
          <li key={d.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
            className={`flex items-center justify-between gap-3 rounded-lg px-2 py-1 ${hover === i ? "bg-ice" : ""}`}>
            <span className="flex items-center gap-2 font-semibold text-ink/80"><span className="h-2.5 w-2.5 rounded-full" style={{ background: SERIES[i] }} />{d.label}</span>
            <span className="whitespace-nowrap font-mono text-xs tabular-nums text-ink">{kes(d.value, false)} <span className="text-ink/50">({((d.value / total) * 100).toFixed(1)}%)</span></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function niceStep(raw: number) {
  const pow = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * pow;
}
