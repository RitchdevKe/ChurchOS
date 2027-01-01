import Link from "next/link";
import { addDays } from "@/lib/finance/calc";
import { money } from "@/lib/accounting/catalog";
import {
  addMonths, balanceSections, balanceSheet, incomeSections, incomeStatement, readBalanceQuery, readIncomeQuery, yearOf,
  type Section, type StatementQuery,
} from "@/lib/accounting/statements";
import { PrintButton } from "@/app/(app)/finance/_sections/PrintButton";
import { Badge, Card, NoAccess, btnGhost, btnPrimary, fmtDate, inputCls, labelCls } from "@/components/ui";
import { Amt, BooksPicker, NoBooks, booksCtx } from "./common";

const BASE = "/accounting/statements";
const numCell = "py-1.5 pl-2 sm:pl-3 text-right align-top whitespace-nowrap";

/** One statement: sections, groups and accounts, each account leading to its ledger entries. */
function Sheet({ sections, heads, ledger, children }: {
  sections: Section[]; heads: [string, string | null]; ledger: (id: string) => string; children?: React.ReactNode;
}) {
  const two = heads[1] !== null, cols = two ? 3 : 2;
  return (
    <div className="overflow-x-auto">
    <table className={`w-full sm:text-sm ${two ? "text-xs" : "text-sm"}`}>
      <thead>
        <tr className="border-b-2 border-ocean text-xs font-bold text-ocean">
          <th scope="col" className="py-2 text-left">KES</th>
          <th scope="col" className="py-2 pl-3 text-right">{heads[0]}</th>
          {two && <th scope="col" className="py-2 pl-3 text-right">{heads[1]}</th>}
        </tr>
      </thead>
      {sections.map((s) => (
        <tbody key={s.title}>
          <tr><th scope="rowgroup" colSpan={cols} className="pb-1 pt-5 text-left text-base font-black text-ocean">{s.title}</th></tr>
          {s.groups.length === 0 && <tr><td colSpan={cols} className="py-1.5 text-ink/60">None</td></tr>}
          {s.groups.flatMap((g) => [
            <tr key={g.label}><td colSpan={cols} className="pt-2 text-xs font-bold text-ink/70">{g.label}</td></tr>,
            ...g.lines.map((l) => (
              <tr key={l.id ?? l.name} className="border-b border-ice-200">
                <td className="py-1.5 pl-3 align-top">
                  {l.id ? <Link href={ledger(l.id)} className="text-ocean underline-offset-2 hover:underline">{l.name}</Link> : l.name}
                </td>
                <td className={numCell}><Amt v={l.now} /></td>
                {two && <td className={`${numCell} text-ink/70`}><Amt v={l.before} /></td>}
              </tr>
            )),
            ...(s.groups.length > 1 && g.lines.length > 1 ? [
              <tr key={`${g.label}-total`} className="font-bold">
                <td className="py-1.5 pl-3 text-ink/80">Subtotal</td><td className={numCell}><Amt v={g.now} /></td>{two && <td className={numCell}><Amt v={g.before} /></td>}
              </tr>] : []),
          ])}
          {s.total && <TotalRow label={s.total.label} now={s.total.now} before={two ? s.total.before : null} />}
        </tbody>
      ))}
      {children && <tbody>{children}</tbody>}
    </table>
    </div>
  );
}

const TotalRow = ({ label, now, before, strong = false }: { label: string; now: bigint; before: bigint | null; strong?: boolean }) => (
  <tr className={strong ? "border-y-2 border-ocean bg-ice/60 font-black text-ocean" : "border-t-2 border-ocean/40 font-bold text-ocean"}>
    <th scope="row" className="py-2 pl-1 text-left">{label}</th><td className={numCell}><Amt v={now} /></td>{before !== null && <td className={numCell}><Amt v={before} /></td>}
  </tr>
);

const Heading = ({ church, books, title, when, open }: { church: string; books: string; title: string; when: string; open: boolean }) => (
  <header className="mb-3 text-center">
    <p className="text-xs font-bold text-ink/70">{church}</p>
    <h2 className="text-lg font-black text-ocean">{books}</h2>
    <p className="font-bold text-ocean">{title}</p>
    <p className="text-sm text-ink/70">{when}</p>
    {open && <p className="mt-1"><Badge tone="amber">Provisional: month not closed</Badge></p>}
  </header>
);

const Unposted = ({ n, fe }: { n: number; fe: string }) => n > 0 ? (
  <p className="rounded-xl border-2 border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
    {n} {n === 1 ? "journal is" : "journals are"} not posted yet, so {n === 1 ? "it is" : "they are"} not in these figures.{" "}
    <Link href={`/accounting/journals?fe=${fe}`} className="underline print:hidden">See journals</Link>
  </p>
) : null;

function Actions({ kind, fe, query, mayExport }: { kind: "income" | "balance"; fe: string; query: string; mayExport: boolean }) {
  return (
    <div className="flex flex-wrap gap-2 print:hidden">
      <PrintButton />
      {mayExport && <a href={`/api/accounting/statements?kind=${kind}&fe=${fe}&${query}`} className={btnGhost}>Download for Excel</a>}
    </div>
  );
}

const Chips = ({ items }: { items: { label: string; href: string; on: boolean }[] }) => (
  <nav aria-label="Dates" className="flex gap-1.5 overflow-x-auto">
    {items.map((i) => (
      <Link key={i.label} href={i.href} aria-current={i.on ? "true" : undefined}
        className={`inline-flex min-h-11 shrink-0 items-center rounded-full border-2 px-3.5 text-xs font-bold lg:min-h-8 ${i.on ? "border-ocean bg-ocean text-white" : "border-ocean/20 bg-white text-ocean hover:border-ocean/40"}`}>{i.label}</Link>
    ))}
  </nav>
);

export async function IncomeStatementSection({ fe, q }: { fe?: string; q: StatementQuery }) {
  const { ctx, run, entities, entity, may, today } = await booksCtx(fe);
  if (!entity) return entities.length ? <NoAccess /> : <NoBooks />;
  const { s, compare, year, last } = await run(async (tx) => {
    const a = await readIncomeQuery(tx, entity, q, today), thisYear = await yearOf(tx, entity, today);
    return { s: await incomeStatement(tx, entity.id, a.range, a.prior), compare: a.compare, year: thisYear, last: await yearOf(tx, entity, addDays(thisYear.from, -1)) };
  });
  const { from, to } = s.range, month = `${today.slice(0, 7)}-01`;
  const link = (r: { from: string; to: string }) => `${BASE}?tab=income&fe=${entity.id}&from=${r.from}&to=${r.to}&compare=${compare}`;
  const chips = [
    { label: "This month", from: month, to: today }, { label: "Last month", from: addMonths(month, -1), to: addDays(month, -1) },
    { label: "This year so far", from: year.from, to: today }, { label: "Last year", ...last },
  ].map((c) => ({ label: c.label, href: link(c), on: c.from === from && c.to === to }));
  const span = (r: { from: string; to: string }) => `${fmtDate(r.from)} to ${fmtDate(r.to)}`;
  const net = s.surplus.now;
  return (
    <div className="space-y-5">
      <div className="space-y-4 print:hidden">
        <BooksPicker entities={entities} current={entity} base={BASE} tab="income" extra={`&from=${from}&to=${to}&compare=${compare}`} />
        <Chips items={chips} />
        <Card>
          <form method="get" className="grid grid-cols-2 items-end gap-3 md:grid-cols-[1fr_1fr_1fr_auto]">
            <input type="hidden" name="tab" value="income" /><input type="hidden" name="fe" value={entity.id} />
            <div><label className={labelCls} htmlFor="is-from">From</label><input key={from} id="is-from" name="from" type="date" required defaultValue={from} className={inputCls} /></div>
            <div><label className={labelCls} htmlFor="is-to">To</label><input key={to} id="is-to" name="to" type="date" required defaultValue={to} className={inputCls} /></div>
            <div className="col-span-2 md:col-span-1"><label className={labelCls} htmlFor="is-cmp">Compare with</label>
              <select key={compare} id="is-cmp" name="compare" defaultValue={compare} className={inputCls}>
                <option value="last_year">Same dates last year</option><option value="previous">The period before</option><option value="none">Nothing</option>
              </select></div>
            <button type="submit" className={`${btnPrimary} col-span-2 md:col-span-1`}>Show</button>
          </form>
        </Card>
      </div>
      <Unposted n={s.unposted} fe={entity.id} />
      <Card>
        <Heading church={ctx.tenant.name} books={entity.name} title="Income statement" when={span(s.range)} open={s.open} />
        <Sheet sections={incomeSections(s)} heads={[s.hasPrior ? fmtDate(to) : "Amount", s.hasPrior ? fmtDate(s.prior!.to) : null]}
          ledger={(id) => `/accounting/journals?tab=ledger&fe=${entity.id}&account=${id}&from=${from}&to=${to}`}>
          <TotalRow strong label={net < 0n ? "Deficit (spent more than received)" : "Surplus"} now={net} before={s.hasPrior ? s.surplus.before : null} />
        </Sheet>
        <p className="mt-3 text-xs text-ink/70">
          {s.prior && (s.hasPrior ? `Compared with ${span(s.prior)}. ` : `Nothing was posted from ${span(s.prior)}, so there is no comparison. `)}
          Posted journals only. Amounts in brackets are negative.
        </p>
      </Card>
      {s.funds.length > 0 && (
        <Card title="By fund">
          <ul className="divide-y divide-ice-200 text-sm">
            {s.funds.map((f) => (
              <li key={f.id ?? "none"} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
                <span className="font-bold text-ocean">{f.name}{f.restriction && f.restriction !== "unrestricted" && <span className="ml-2"><Badge tone="amber">{f.restriction === "restricted" ? "Restricted" : "Designated"}</Badge></span>}</span>
                <span className="font-bold tabular-nums">{money(f.income - f.expense)}</span>
                <span className="w-full text-xs text-ink/70">Income {money(f.income)}, expenses {money(f.expense)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Actions kind="income" fe={entity.id} query={`from=${from}&to=${to}&compare=${compare}`} mayExport={may("accounting.journal.export")} />
    </div>
  );
}

export async function BalanceSheetSection({ fe, q }: { fe?: string; q: StatementQuery }) {
  const { ctx, run, entities, entity, may, today } = await booksCtx(fe);
  if (!entity) return entities.length ? <NoAccess /> : <NoBooks />;
  const { s, year } = await run(async (tx) => {
    const a = await readBalanceQuery(tx, entity, q, today);
    return { s: await balanceSheet(tx, entity, a.asOf, a.prior), year: await yearOf(tx, entity, today) };
  });
  const compare = s.prior ? "year_end" : "none", before = s.hasPrior;
  const chips = [{ label: "Today", d: today }, { label: "End of last month", d: addDays(`${today.slice(0, 7)}-01`, -1) }, { label: "End of last year", d: addDays(year.from, -1) }]
    .filter((c, i, all) => all.findIndex((x) => x.d === c.d) === i)
    .map((c) => ({ label: c.label, href: `${BASE}?tab=balance&fe=${entity.id}&asOf=${c.d}&compare=${compare}`, on: c.d === s.asOf }));
  return (
    <div className="space-y-5">
      <div className="space-y-4 print:hidden">
        <BooksPicker entities={entities} current={entity} base={BASE} tab="balance" extra={`&asOf=${s.asOf}&compare=${compare}`} />
        <Chips items={chips} />
        <Card>
          <form method="get" className="grid grid-cols-2 items-end gap-3 md:grid-cols-[1fr_1fr_auto]">
            <input type="hidden" name="tab" value="balance" /><input type="hidden" name="fe" value={entity.id} />
            <div><label className={labelCls} htmlFor="bs-asof">As at</label><input key={s.asOf} id="bs-asof" name="asOf" type="date" required defaultValue={s.asOf} className={inputCls} /></div>
            <div><label className={labelCls} htmlFor="bs-cmp">Compare with</label>
              <select key={compare} id="bs-cmp" name="compare" defaultValue={compare} className={inputCls}>
                <option value="year_end">End of the year before</option><option value="none">Nothing</option>
              </select></div>
            <button type="submit" className={`${btnPrimary} col-span-2 md:col-span-1`}>Show</button>
          </form>
        </Card>
      </div>
      <Unposted n={s.unposted} fe={entity.id} />
      <Card>
        <Heading church={ctx.tenant.name} books={entity.name} title="Balance sheet" when={`As at ${fmtDate(s.asOf)}`} open={s.open} />
        <Sheet sections={balanceSections(s)} heads={[fmtDate(s.asOf), before ? fmtDate(s.prior!) : null]}
          ledger={(id) => `/accounting/journals?tab=ledger&fe=${entity.id}&account=${id}&to=${s.asOf}`}>
          <TotalRow strong label="Liabilities and funds" now={s.totalLiabilities.now + s.totalFunds.now} before={before ? s.totalLiabilities.before + s.totalFunds.before : null} />
        </Sheet>
        <p className={`mt-3 text-sm font-bold ${s.balanced ? "text-ocean-900" : "text-red-800"}`}>
          {s.balanced ? "Balanced: assets equal liabilities plus funds."
            : `Out of balance by ${money(s.totalAssets.now - s.totalLiabilities.now - s.totalFunds.now)}. Report this to the Diocesan accountant.`}
        </p>
        <p className="mt-1 text-xs text-ink/70">
          {s.prior && !before && `Nothing was posted up to ${fmtDate(s.prior)}, so there is no comparison. `}Posted journals only. Amounts in brackets are negative.
        </p>
      </Card>
      <Actions kind="balance" fe={entity.id} query={`asOf=${s.asOf}&compare=${compare}`} mayExport={may("accounting.journal.export")} />
    </div>
  );
}
