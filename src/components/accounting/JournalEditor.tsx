"use client";

import { useState } from "react";
import { ActionForm, type ActionResult } from "@/components/ActionForm";
import { btnGhost, inputCls, labelCls } from "@/components/ui";

type Opt = { value: string; label: string };
export type EditorLine = { accountId: string; debit: string; credit: string; fundId: string; orgUnitId: string; description: string };

const blank = (): EditorLine => ({ accountId: "", debit: "", credit: "", fundId: "", orgUnitId: "", description: "" });
const MAX = 40;

/** Amount text -> cents, or null if not a valid amount (mirrors the server check). */
function cents(s: string): number | null {
  const t = s.replace(/,/g, "").trim();
  if (!t) return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [w, f = ""] = t.split(".");
  return Number(w) * 100 + Number(f.padEnd(2, "0"));
}
const show = (c: number) => (c / 100).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Journal entry form: date, description, evidence and up to 40 lines, with
 * running debit and credit totals. The server re-checks everything; the
 * database refuses to post an unbalanced journal.
 */
export function JournalEditor({ action, accounts, funds, units, initial, defaults, canSubmit = true }: {
  action: (prev: ActionResult, form: FormData) => Promise<ActionResult>;
  accounts: Opt[]; funds: Opt[]; units: Opt[];
  initial?: EditorLine[];
  defaults: { journalDate: string; memo?: string; evidenceRef?: string };
  canSubmit?: boolean;
}) {
  const [lines, setLines] = useState<EditorLine[]>(initial?.length ? initial : [blank(), blank()]);
  const set = (i: number, patch: Partial<EditorLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const dr = lines.reduce((a, l) => a + (cents(l.debit) ?? 0), 0);
  const cr = lines.reduce((a, l) => a + (cents(l.credit) ?? 0), 0);
  const bad = lines.some((l) => cents(l.debit) === null || cents(l.credit) === null);
  const diff = dr - cr;
  const balanced = diff === 0 && dr > 0 && !bad;
  const showDims = funds.length > 0 || units.length > 0;

  return (
    <ActionForm action={action} submitLabel="Save draft" resetOnSuccess={false} className="space-y-4"
      footer={canSubmit && (
        <button type="submit" name="intent" value="submit" disabled={!balanced}
          className="inline-flex items-center justify-center rounded-lg bg-mint px-4 py-2 text-sm font-bold text-ocean-950 hover:bg-mint-600 disabled:opacity-40"
          title={balanced ? "Send for approval" : "Debits must equal credits"}>
          Save and submit for approval
        </button>
      )}>
      <div className="grid gap-4 md:grid-cols-4">
        <div>
          <label className={labelCls} htmlFor="j-date">Date</label>
          <input id="j-date" name="journalDate" type="date" required defaultValue={defaults.journalDate} className={inputCls} />
        </div>
        <div className="md:col-span-2">
          <label className={labelCls} htmlFor="j-memo">Description</label>
          <input id="j-memo" name="memo" required minLength={3} maxLength={500} defaultValue={defaults.memo} className={inputCls}
            placeholder="e.g. Reclassify December fuel to motor vehicle running" />
        </div>
        <div>
          <label className={labelCls} htmlFor="j-evidence">Evidence reference</label>
          <input id="j-evidence" name="evidenceRef" maxLength={80} defaultValue={defaults.evidenceRef} className={inputCls} placeholder="Voucher / memo no." />
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-ice-200">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead className="bg-ocean text-xs uppercase tracking-wider text-white">
            <tr>
              <th scope="col" className="w-8 px-2 py-2">#</th>
              <th scope="col" className="px-2 py-2">Account</th>
              <th scope="col" className="w-36 px-2 py-2 text-right">Debit</th>
              <th scope="col" className="w-36 px-2 py-2 text-right">Credit</th>
              {showDims && <th scope="col" className="px-2 py-2">Fund / unit</th>}
              <th scope="col" className="px-2 py-2">Line note</th>
              <th scope="col" className="w-8 px-2 py-2"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ice-200 bg-white">
            {lines.map((l, i) => (
              <tr key={i}>
                <td className="px-2 py-1.5 text-xs text-ink/50">{i + 1}</td>
                <td className="px-2 py-1.5">
                  <select aria-label={`Line ${i + 1} account`} name={`lines[${i}][accountId]`} value={l.accountId}
                    onChange={(e) => set(i, { accountId: e.target.value })} className={inputCls}>
                    <option value="">Choose account...</option>
                    {accounts.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
                  </select>
                </td>
                <td className="px-2 py-1.5">
                  <input aria-label={`Line ${i + 1} debit`} name={`lines[${i}][debit]`} inputMode="decimal" value={l.debit}
                    onChange={(e) => set(i, { debit: e.target.value, credit: e.target.value ? "" : l.credit })}
                    className={`${inputCls} text-right tabular-nums ${cents(l.debit) === null ? "border-red-400" : ""}`} />
                </td>
                <td className="px-2 py-1.5">
                  <input aria-label={`Line ${i + 1} credit`} name={`lines[${i}][credit]`} inputMode="decimal" value={l.credit}
                    onChange={(e) => set(i, { credit: e.target.value, debit: e.target.value ? "" : l.debit })}
                    className={`${inputCls} text-right tabular-nums ${cents(l.credit) === null ? "border-red-400" : ""}`} />
                </td>
                {showDims && (
                  <td className="space-y-1 px-2 py-1.5">
                    {funds.length > 0 && (
                      <select aria-label={`Line ${i + 1} fund`} name={`lines[${i}][fundId]`} value={l.fundId} onChange={(e) => set(i, { fundId: e.target.value })} className={inputCls}>
                        <option value="">No fund</option>
                        {funds.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                      </select>
                    )}
                    {units.length > 0 && (
                      <select aria-label={`Line ${i + 1} unit`} name={`lines[${i}][orgUnitId]`} value={l.orgUnitId} onChange={(e) => set(i, { orgUnitId: e.target.value })} className={inputCls}>
                        <option value="">No unit</option>
                        {units.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
                      </select>
                    )}
                  </td>
                )}
                <td className="px-2 py-1.5">
                  <input aria-label={`Line ${i + 1} note`} name={`lines[${i}][description]`} maxLength={300} value={l.description}
                    onChange={(e) => set(i, { description: e.target.value })} className={inputCls} />
                </td>
                <td className="px-2 py-1.5">
                  {lines.length > 2 && (
                    <button type="button" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label={`Remove line ${i + 1}`}
                      className="rounded px-1.5 text-lg leading-none text-ink/40 hover:bg-red-50 hover:text-red-700">×</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-ice/60 text-sm font-bold text-ocean">
            <tr>
              <td />
              <td className="px-2 py-2">
                {lines.length < MAX && (
                  <button type="button" onClick={() => setLines((ls) => [...ls, blank()])} className={`${btnGhost} px-3 py-1 text-xs`}>+ Add line</button>
                )}
              </td>
              <td className="px-2 py-2 text-right tabular-nums">{show(dr)}</td>
              <td className="px-2 py-2 text-right tabular-nums">{show(cr)}</td>
              <td colSpan={showDims ? 3 : 2} className="px-2 py-2" aria-live="polite">
                {bad ? <span className="text-red-700">Check the amounts marked in red.</span>
                  : balanced ? <span className="text-ocean-900">Balanced</span>
                  : dr + cr === 0 ? <span className="font-semibold text-ink/50">Enter amounts</span>
                  : <span className="text-amber-800">Out of balance by {show(Math.abs(diff))} ({diff > 0 ? "more debits" : "more credits"})</span>}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-xs text-ink/60">A draft may be saved unbalanced. It must balance to be submitted, and a different person approves and posts it.</p>
    </ActionForm>
  );
}
