import Link from "next/link";
import { fundsAndUnits, postableAccounts, periodFor } from "@/lib/accounting/queries";
import { JournalEditor } from "@/components/accounting/JournalEditor";
import { Card, NoAccess } from "@/components/ui";
import { saveJournal } from "../../actions";
import { booksCtx } from "../../_sections/common";

export const metadata = { title: "New journal · Accounting" };

export default async function Page({ searchParams }: { searchParams: Promise<{ fe?: string }> }) {
  const { fe } = await searchParams;
  const { run, entity, today } = await booksCtx(fe, "accounting.journal.create");
  if (!entity) return <NoAccess />;
  const { accounts, funds, units, period } = await run(async (tx) => ({
    accounts: await postableAccounts(tx, entity.id),
    ...(await fundsAndUnits(tx, entity.id)),
    period: await periodFor(tx, entity.id, today),
  }));
  return (
    <>
      <header className="mb-5 rounded-2xl border-2 border-ocean bg-gradient-to-br from-ocean-900 via-ocean to-ocean-700 px-6 py-5 text-white">
        <nav aria-label="Breadcrumb" className="text-xs font-extrabold uppercase tracking-[0.18em] text-mint">
          Accounting <span className="mx-1 text-ice/50">›</span> <Link href={`/accounting/journals?fe=${entity.id}`} className="hover:underline">Journals &amp; ledger</Link>
        </nav>
        <h1 className="mt-1 text-2xl font-black tracking-tight">New journal</h1>
        <p className="mt-1 text-sm text-ice/85">{entity.name}{period ? ` · ${period.name} is ${period.status}` : " · no period covers today yet"}</p>
      </header>
      {accounts.length === 0 ? (
        <Card><p className="text-sm text-ink/70">These books have no detail accounts yet. Set up the{" "}
          <Link href={`/accounting/chart-of-accounts?fe=${entity.id}`} className="font-bold text-ocean underline">chart of accounts</Link> first.</p></Card>
      ) : (
        <Card>
          <JournalEditor action={saveJournal.bind(null, entity.id, null)} defaults={{ journalDate: today }}
            accounts={accounts.map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }))}
            funds={funds.map((f) => ({ value: f.id, label: f.name }))} units={units.map((u) => ({ value: u.id, label: u.name }))} />
        </Card>
      )}
    </>
  );
}
