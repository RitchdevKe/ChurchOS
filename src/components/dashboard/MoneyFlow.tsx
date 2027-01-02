"use client";

import { useState } from "react";
import { kes } from "@/lib/format";

/** Blue and green, checked for colour-blind readers. Always shown with words. */
const SERIES = ["#2F72B8", "#1FA37F"] as const;

export type FlowMonth = { label: string; name: string; income: number; expense: number };

/** Money in and out by month. Built from page elements, not a scaled picture, so its words stay readable on a phone. */
export function MoneyFlow({ data, start }: { data: FlowMonth[]; /** Month shown first. */ start: number }) {
  const [at, setAt] = useState(start);
  const max = Math.max(1, ...data.flatMap((d) => [d.income, d.expense])), m = data[at], net = m.income - m.expense;
  const bar = (v: number, colour: string) => <span className="w-full max-w-6 rounded-t" style={{ height: v > 0 ? `max(3px, ${(v / max) * 100}%)` : 0, background: colour }} />;
  return (
    <div>
      <div aria-live="polite" className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div>
          <p className="text-xs font-bold text-ink/70">{m.name}</p>
          <p className="text-xl font-black tabular-nums text-ocean">{net < 0 ? "-" : "+"}{kes(Math.abs(net), false)}</p>
        </div>
        <dl className="flex gap-5 text-sm">
          {([["Money in", m.income, SERIES[0]], ["Money out", m.expense, SERIES[1]]] as const).map(([l, v, c]) => (
            <div key={l}><dt className="flex items-center gap-1.5 text-xs font-semibold text-ink/70"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: c }} />{l}</dt>
              <dd className="font-bold tabular-nums">{kes(v, false)}</dd></div>
          ))}
        </dl>
      </div>
      <div className="mt-4 flex h-44 gap-1" role="group" aria-label="Choose a month">
        {data.map((d, i) => (
          <button key={d.name} type="button" onClick={() => setAt(i)} onMouseEnter={() => setAt(i)} onFocus={() => setAt(i)} aria-pressed={i === at}
            aria-label={`${d.name}: in ${kes(d.income, false)}, out ${kes(d.expense, false)}`}
            className={`flex min-w-0 flex-1 flex-col rounded-lg px-1 pt-2 ${i === at ? "bg-ice" : "hover:bg-ice/60"}`}>
            <span className="flex min-h-0 w-full flex-1 items-end justify-center gap-0.5 border-b border-ice-200">{bar(d.income, SERIES[0])}{bar(d.expense, SERIES[1])}</span>
            <span className={`py-1.5 text-center text-xs ${i === at ? "font-extrabold text-ocean" : "font-semibold text-ink/70"}`}>{d.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
