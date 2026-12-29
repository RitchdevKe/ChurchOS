import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ActionForm";
import { Card, Field, NoAccess, PageHeader, btnPrimary, fmtDate } from "@/components/ui";
import { BANK_CREATE, BANK_PATH, bankAccounts } from "@/lib/accounting/bank";
import { loadStatement } from "../../bank-actions";
import { Amt, booksCtx } from "../../_sections/common";

export const metadata = { title: "Load a bank statement · Accounting" };

export default async function Page({ searchParams }: { searchParams: Promise<{ account?: string; fe?: string }> }) {
  const { account, fe } = await searchParams;
  const { run, entity, today } = await booksCtx(fe, BANK_CREATE);
  if (!entity) return <NoAccess />;
  const a = (await run((tx) => bankAccounts(tx, entity.id, today))).find((x) => x.id === account);
  if (!a) notFound();
  const next = a.last_to ? new Date(Date.parse(a.last_to) + 86400_000).toISOString().slice(0, 10) : undefined;
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Load a statement" crumbs={[{ label: "Bank statements", href: `${BANK_PATH}?fe=${entity.id}` }, { label: a.label }]} />
      <Card>
        <p className="mb-4 text-sm text-ink/80">Download the statement for {a.label} (ending {a.account_last4}) from internet banking as CSV. If the bank gives you an Excel file, open it and use Save As, CSV.</p>
        {a.last_to && <p className="mb-4 rounded-lg bg-ice px-3 py-2 text-sm text-ocean">The last statement ended on {fmtDate(a.last_to)} at <strong><Amt v={a.last_closing} /></strong>. This one should start the next day, with the same balance.</p>}
        <ActionForm action={loadStatement.bind(null, a.id)} submitLabel="Load statement" submitClassName={`${btnPrimary} w-full sm:w-auto`} className="grid gap-4 sm:grid-cols-2" resetOnSuccess={false}>
          <Field label="Statement file (CSV)" name="file" type="file" accept=".csv,.txt,text/csv" required className="sm:col-span-2" />
          <Field label="First day" name="from" type="date" required defaultValue={next} max={today} />
          <Field label="Last day" name="to" type="date" required max={today} />
          <Field label="Opening balance" name="opening" inputMode="decimal" hint="Only if the file has no balance column." />
          <Field label="Closing balance" name="closing" inputMode="decimal" hint="Only if the file has no balance column." />
        </ActionForm>
      </Card>
    </div>
  );
}
