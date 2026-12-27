import { ActionForm } from "@/components/ActionForm";
import { Field, btnPrimary, fmtDate, inputCls, labelCls } from "@/components/ui";
import { Select, opts, toMoneyInput } from "@/app/(app)/fleet/_sections/fields";
import { PAY_METHODS, type AccountOpt, type InvoiceRow, type Side } from "@/lib/finance/invoices";
import { kes } from "@/lib/fleet/catalog";
import { createPayment } from "../invoice-actions";

/** Money in against invoices, or a request to pay bills. One payment can settle several documents of one party. */
export function PayForm({ side, entityId, partyId, open, money, today, fill = true }: {
  side: Side; entityId: string; partyId: string; open: InvoiceRow[]; money: AccountOpt[]; today: string; fill?: boolean;
}) {
  if (!money.length) return <p className="text-sm text-ink/70">These books have no bank, cash or M-Pesa account yet. The accountant adds one under Chart of accounts.</p>;
  const out = side === "payable";
  return (
    <ActionForm action={createPayment.bind(null, side, entityId, partyId)} submitLabel={out ? "Ask for approval to pay" : "Save payment"} submitClassName={`${btnPrimary} w-full sm:w-auto`} className="grid gap-3 sm:grid-cols-2">
      <ul className="divide-y divide-ice-200 rounded-xl border border-ice-200 sm:col-span-2">
        {open.map((r) => {
          const left = r.balance - r.pending;
          return (
            <li key={r.id} className="flex flex-wrap items-center gap-3 p-3">
              <label htmlFor={`amt-${r.id}`} className="min-w-40 flex-1">
                <span className="block font-bold text-ocean">{r.number}</span>
                <span className="block text-xs text-ink/70">{r.description}</span>
                <span className="block text-xs text-ink/70">Due {fmtDate(r.due_date)}, {kes(left)} left</span>
              </label>
              <input id={`amt-${r.id}`} name={`amt[${r.id}]`} inputMode="decimal" placeholder="0" defaultValue={fill ? toMoneyInput(left.toString()) : ""} className={`${inputCls} !w-36 text-right tabular-nums`} />
            </li>
          );
        })}
      </ul>
      <Select label={out ? "Pay from" : "Received into"} name="account" required options={money.map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }))} placeholder="Choose an account" />
      <Select label="Method" name="method" required options={opts(PAY_METHODS)} defaultValue="bank_transfer" />
      {!out && <>
        <Field label="Date received" name="paidOn" type="date" required defaultValue={today} max={today} />
        <Field label="Receipt or transaction no." name="reference" required minLength={2} maxLength={80} />
      </>}
      <div className="sm:col-span-2">
        <label className={labelCls} htmlFor="pay-note">Note (optional)</label>
        <input id="pay-note" name="note" maxLength={300} className={inputCls} />
      </div>
    </ActionForm>
  );
}
