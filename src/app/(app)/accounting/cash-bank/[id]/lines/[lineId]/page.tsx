import Link from "next/link";
import { notFound } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { canOnEntity, fundsAndUnits, postableAccounts } from "@/lib/accounting/queries";
import { ACCOUNT_TYPES, TYPE_ORDER } from "@/lib/accounting/catalog";
import { BANK_PATH, BANK_VIEW, statementActions, statementLines, statements, toMatchEntry, unmatchedEntries } from "@/lib/accounting/bank";
import { candidates } from "@/lib/accounting/bank-match";
import { todayIn } from "@/lib/fleet/queries";
import { ActionForm } from "@/components/ActionForm";
import { Card, Field, NoAccess, PageHeader, btnPrimary, fmtDate, inputCls, labelCls } from "@/components/ui";
import { Select } from "@/app/(app)/fleet/_sections/fields";
import { addToBooks, matchLine } from "../../../../bank-actions";
import { Flow } from "../../../../_sections/BankStatements";

export const metadata = { title: "Match a bank line · Accounting" };

export default async function Page({ params }: { params: Promise<{ id: string; lineId: string }> }) {
  const { id, lineId } = await params;
  if (![id, lineId].every((x) => /^[0-9a-f-]{36}$/i.test(x))) notFound();
  const ctx = await requireContext(), p = ctx.principal;
  if (!can(p, BANK_VIEW)) return <NoAccess />;
  const d = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const [s] = await statements(tx, p, { id });
    const l = s && (await statementLines(tx, id)).find((x) => x.id === lineId);
    if (!s || !l) return null;
    // The bank's own date, or the first open day after it when that month is closed.
    const [day] = await tx<{ d: string }[]>`SELECT greatest(start_date, ${l.line_date}::date)::text AS d FROM accounting_periods
       WHERE financial_entity_id = ${s.financial_entity_id} AND status = 'open' AND end_date >= ${l.line_date}::date ORDER BY start_date LIMIT 1`;
    return { s, l, bookDate: day?.d ?? l.line_date, entries: await unmatchedEntries(tx, s), accounts: await postableAccounts(tx, s.financial_entity_id), funds: (await fundsAndUnits(tx, s.financial_entity_id)).funds };
  });
  if (!d) notFound();
  const { s, l } = d, back = `${BANK_PATH}/${id}`, edit = statementActions(p, s).edit && !l.matches.length;
  const best = candidates({ id: l.id, date: l.line_date, description: l.description, reference: l.reference, amount: BigInt(l.amount_minor) }, d.entries.map(toMatchEntry)).map((e) => e.id);
  const out = BigInt(l.amount_minor) < 0n;
  // The likely ones first; the rest are there because one bank line can cover several entries.
  const rank = (x: string) => { const i = best.indexOf(x); return i < 0 ? best.length : i; };
  const list = [...d.entries].filter((e) => !e.early || e.open_at_start || best.includes(e.id)).sort((x, y) => rank(x.id) - rank(y.id)).slice(0, 60);
  const add = edit && !l.waiting_journal && canOnEntity(p, "accounting.journal.create", { id: s.financial_entity_id, reporting_org_unit_id: s.reporting_org_unit_id });
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <PageHeader title="Match a line" crumbs={[{ label: "Bank statements", href: BANK_PATH }, { label: `${fmtDate(s.from_date)} to ${fmtDate(s.to_date)}`, href: back }]} />
      <Card>
        <div className="flex justify-between gap-3 text-sm"><span className="min-w-0"><span className="block text-xs text-ink/65">{fmtDate(l.line_date)}</span><span className="block break-words font-semibold">{l.description || "No description"}</span>{l.reference && <span className="block break-all text-xs text-ink/65">Ref {l.reference}</span>}</span><Flow v={l.amount_minor} /></div>
        {!edit && <p className="mt-3 text-sm">{l.matches.length ? "This line is matched." : "This statement is not open for matching."} <Link href={back} className="font-bold text-ocean underline">Back to the statement</Link></p>}
      </Card>
      {edit && (
        <Card title="It is already in the books">
          {!list.length ? <p className="text-sm text-ink/70">Every entry on this account is already matched.</p> : (
            <ActionForm action={matchLine.bind(null, id, l.id)} submitLabel="Match" submitClassName={`${btnPrimary} w-full sm:w-auto`}>
              <p className="text-sm text-ink/80">Tick the entry. If the bank combined several, tick all that add up to the amount.</p>
              <ul className="max-h-96 divide-y divide-ice-200 overflow-y-auto rounded-xl border border-ice-200">
                {list.map((e) => (
                  <li key={e.id}><label className="flex cursor-pointer items-center gap-3 p-3 text-sm">
                    <input type="checkbox" name="entry" value={e.id} defaultChecked={best.length === 1 && best[0] === e.id} className="h-5 w-5 shrink-0" />
                    <span className="min-w-0 flex-1 break-words"><strong className="text-ocean">{e.number}</strong>, {fmtDate(e.date)}{best.includes(e.id) && <span className="ml-1 text-xs font-bold text-ocean">Same amount</span>}<span className="block text-xs text-ink/70">{e.memo}</span></span>
                    <Flow v={e.amount_minor} />
                  </label></li>
                ))}
              </ul>
            </ActionForm>
          )}
        </Card>
      )}
      {edit && l.waiting_journal && <Card><p className="text-sm"><Link href={`/accounting/journals/${l.waiting_journal}`} className="font-bold text-ocean underline">An entry for this line</Link> {l.waiting_status === "draft" ? "was returned and needs correcting." : "is waiting for approval."}</p></Card>}
      {add && (
        <Card title="It is missing from the books">
          <p className="mb-3 text-sm text-ink/80">For bank charges, interest or a deposit nobody recorded. Someone else approves the entry, then you match it here.</p>
          <ActionForm action={addToBooks.bind(null, id, l.id)} submitLabel="Send for approval" submitClassName={`${btnPrimary} w-full sm:w-auto`} className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2"><label className={labelCls} htmlFor="account">{out ? "What it was spent on" : "Where it came from"}</label>
              <select id="account" name="account" required defaultValue="" className={inputCls}>
                <option value="">Choose an account</option>
                {[...TYPE_ORDER].sort((x, y) => Number(y === (out ? "expense" : "income")) - Number(x === (out ? "expense" : "income"))).map((t) => {
                  const of = d.accounts.filter((x) => x.account_type === t && x.id !== s.ledger_account_id);
                  return of.length > 0 && <optgroup key={t} label={ACCOUNT_TYPES[t].label}>{of.map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}</optgroup>;
                })}
              </select></div>
            <Field label="What it was" name="memo" required minLength={3} maxLength={300} defaultValue={l.description.slice(0, 300)} className="sm:col-span-2" />
            <Field label="Date for the books" name="date" type="date" required defaultValue={d.bookDate} hint={d.bookDate > l.line_date ? "The bank's month is closed, so this uses the next open one." : undefined} min={l.line_date} max={todayIn(ctx.tenant.timezone)} />
            {d.funds.length > 0 && <Select label="Fund" name="fund" options={d.funds.map((f) => ({ value: f.id, label: f.name }))} placeholder="No particular fund" />}
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
