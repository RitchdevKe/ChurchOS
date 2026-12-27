"use client";

import { useState } from "react";
import { ActionForm, type ActionResult } from "@/components/ActionForm";
import { btnGhost, btnPrimary, inputCls, labelCls } from "@/components/ui";
import { addDays, isDate, prorate } from "@/lib/finance/calc";

type Opt = { value: string; label: string };
type Line = { key: number; description: string; accountId: string; fundId: string; amount: string; part: boolean; periodFrom: string; periodTo: string; from: string; to: string };
const blank = (key: number): Line => ({ key, description: "", accountId: "", fundId: "", amount: "", part: false, periodFrom: "", periodTo: "", from: "", to: "" });

/** Amount text to cents, or null when it is not an amount (mirrors the server's check). */
const cents = (s: string): bigint | null => {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s.replace(/,/g, "").trim());
  return m ? BigInt(m[1]) * 100n + BigInt((m[2] ?? "").padEnd(2, "0")) : null;
};
const show = (v: bigint) => (Number(v) / 100).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function charge(l: Line): { amount: bigint | null; text?: string } {
  const full = cents(l.amount);
  if (full === null || !l.part) return { amount: full };
  const p = prorate({ full, periodFrom: l.periodFrom, periodTo: l.periodTo, from: l.from, to: l.to });
  return "error" in p ? { amount: null, text: p.error } : { amount: p.amount, text: `${p.days} of ${p.of} days: KES ${show(p.amount)}` };
}

/** New invoice (to a customer) or bill (from a supplier). The server works every amount out again. */
export function InvoiceForm({ action, payable, parties, accounts, funds, requests, today, defaults }: {
  action: (prev: ActionResult, form: FormData) => Promise<ActionResult>; payable: boolean;
  parties: { group: string; options: Opt[] }[]; accounts: Opt[]; funds: Opt[]; requests: Opt[]; today: string; defaults?: { party?: string; requestId?: string };
}) {
  const [lines, setLines] = useState<Line[]>([blank(0)]);
  const [date, setDate] = useState(today), [due, setDue] = useState(addDays(today, 30));
  const set = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const total = lines.reduce((a, l) => a + (charge(l).amount ?? 0n), 0n);
  const one = lines.length === 1;
  return (
    <ActionForm action={action} submitLabel="Send for approval" submitClassName={`${btnPrimary} w-full sm:w-auto`} resetOnSuccess={false} className="space-y-5">
      <input type="hidden" name="lines" value={JSON.stringify(lines.map(({ key: _k, ...l }) => l))} />
      <div className="grid gap-4 rounded-2xl border border-ice-200 bg-white p-4 shadow-sm sm:grid-cols-2 sm:p-5">
        <div className="sm:col-span-2">
          <label className={labelCls} htmlFor="party">{payable ? "Supplier" : "Who should pay"}</label>
          <select id="party" name="party" required defaultValue={defaults?.party ?? ""} className={inputCls}>
            <option value="">Choose...</option>
            {parties.map((g) => <optgroup key={g.group} label={g.group}>{g.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>)}
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className={labelCls} htmlFor="description">What it is for</label>
          <input id="description" name="description" required minLength={3} maxLength={300} className={inputCls} placeholder={payable ? "e.g. December office stationery" : "e.g. Hall hire, January 2027"} />
        </div>
        <div>
          <label className={labelCls} htmlFor="date">{payable ? "Date on the supplier's invoice" : "Invoice date"}</label>
          <input id="date" name="date" type="date" required max={today} value={date} className={inputCls}
            onChange={(e) => { setDate(e.target.value); if (isDate(e.target.value)) setDue(addDays(e.target.value, 30)); }} />
        </div>
        <div>
          <label className={labelCls} htmlFor="due">Pay by</label>
          <input id="due" name="due" type="date" required min={date} value={due} onChange={(e) => setDue(e.target.value)} className={inputCls} />
        </div>
        {payable && (
          <div>
            <label className={labelCls} htmlFor="ref">Supplier&apos;s invoice number</label>
            <input id="ref" name="ref" required maxLength={80} className={inputCls} />
          </div>
        )}
        <div>
          <label className={labelCls} htmlFor="taxRef">eTIMS number (optional)</label>
          <input id="taxRef" name="taxRef" maxLength={80} className={inputCls} />
        </div>
        {requests.length > 0 && (
          <div className="sm:col-span-2">
            <label className={labelCls} htmlFor="requestId">Spending request it settles (optional)</label>
            <select id="requestId" name="requestId" defaultValue={defaults?.requestId ?? ""} className={inputCls}>
              <option value="">None</option>
              {requests.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
        )}
      </div>

      <ol className="space-y-3">
        {lines.map((l, i) => {
          const c = charge(l), id = (n: string) => `${n}-${l.key}`;
          return (
            <li key={l.key} className="rounded-2xl border border-ice-200 bg-white p-4 shadow-sm sm:p-5">
              <div className="mb-2 flex min-h-8 items-center justify-between">
                <h2 className="font-extrabold text-ocean">{one ? "Amount" : `Line ${i + 1}`}</h2>
                {!one && <button type="button" className="min-h-11 px-2 text-sm font-bold text-red-800 sm:min-h-0" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>Remove</button>}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className={labelCls} htmlFor={id("d")}>Item</label>
                  <input id={id("d")} required minLength={2} maxLength={200} value={l.description} onChange={(e) => set(l.key, { description: e.target.value })} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls} htmlFor={id("a")}>{payable ? "Expense account" : "Income account"}</label>
                  <select id={id("a")} required value={l.accountId} onChange={(e) => set(l.key, { accountId: e.target.value })} className={inputCls}>
                    <option value="">Choose...</option>
                    {accounts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </div>
                <div>
                  <label className={labelCls} htmlFor={id("m")}>{l.part ? "Amount for the full period (KES)" : "Amount (KES)"}</label>
                  <input id={id("m")} required inputMode="decimal" value={l.amount} onChange={(e) => set(l.key, { amount: e.target.value })} className={`${inputCls} tabular-nums`} />
                </div>
                {funds.length > 0 && (
                  <div>
                    <label className={labelCls} htmlFor={id("f")}>Fund</label>
                    <select id={id("f")} value={l.fundId} onChange={(e) => set(l.key, { fundId: e.target.value })} className={inputCls}>
                      <option value="">General</option>
                      {funds.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </div>
                )}
                <label className="flex min-h-11 items-center gap-2 text-sm font-semibold sm:col-span-2">
                  <input type="checkbox" checked={l.part} onChange={(e) => set(l.key, { part: e.target.checked })} className="h-5 w-5" /> Charge only part of a period
                </label>
                {l.part && (
                  <>
                    {([["periodFrom", "Full period starts"], ["periodTo", "Full period ends"], ["from", "Charge from"], ["to", "Charge to"]] as const).map(([k, label]) => (
                      <div key={k}>
                        <label className={labelCls} htmlFor={id(k)}>{label}</label>
                        <input id={id(k)} type="date" required value={l[k]} onChange={(e) => set(l.key, { [k]: e.target.value })} className={inputCls} />
                      </div>
                    ))}
                    <p aria-live="polite" className="text-sm font-bold text-ocean sm:col-span-2">{c.text}</p>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" disabled={lines.length >= 30} className={btnGhost} onClick={() => setLines((ls) => [...ls, blank(Math.max(...ls.map((x) => x.key)) + 1)])}>Add another line</button>
        <p aria-live="polite" className="text-lg font-black tabular-nums text-ocean">Total KES {show(total)}</p>
      </div>
    </ActionForm>
  );
}
