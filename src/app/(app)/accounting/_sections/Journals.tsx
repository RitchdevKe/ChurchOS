import Link from "next/link";
import { accountsWithTotals, listJournals, postableAccounts } from "@/lib/accounting/queries";
import { ACCOUNT_TYPES, JOURNAL_STATUS, SOURCE_LABEL, TYPE_ORDER, money, normalBalance } from "@/lib/accounting/catalog";
import { Badge, Card, NoAccess, SectionIntro, Stat, Table, Td, btnPrimary, fmtDate, inputCls, labelCls } from "@/components/ui";
import { Amt, BooksPicker, NoBooks, booksCtx } from "./common";

const BASE = "/accounting/journals";
const STATUSES = ["submitted", "draft", "posted", "discarded"];

export const JournalLink = ({ id, number, fe }: { id: string; number: string | null; fe: string }) => (
  <Link href={`${BASE}/${id}?fe=${fe}`} className="font-black text-ocean underline-offset-2 hover:underline">{number ?? "Unnumbered"}</Link>
);

export async function JournalsSection({ fe, status }: { fe?: string; status?: string }) {
  const { ctx, run, entities, entity, may } = await booksCtx(fe);
  if (!entity) return entities.length ? <NoAccess /> : <NoBooks />;
  const filter = STATUSES.includes(status ?? "") ? status : undefined;
  const rows = await run((tx) => listJournals(tx, entity.id, { status: filter }));
  const counts = await run((tx) => tx<{ status: string; n: number }[]>`
    SELECT status, count(*)::int AS n FROM journals WHERE financial_entity_id = ${entity.id} GROUP BY status`);
  const n = (s: string) => counts.find((c) => c.status === s)?.n ?? 0;
  const canCreate = may("accounting.journal.create");
  const canApprove = may("accounting.journal.approve");
  const mineToApprove = rows.filter((r) => r.status === "submitted" && r.created_by !== ctx.user.id).length;
  return (
    <div className="space-y-5">
      <BooksPicker entities={entities} current={entity} base={BASE} tab="journals" />
      <SectionIntro text="Every entry in these books is a journal: debits equal credits, one person prepares it and another approves and posts it. A posted journal is never edited; a mistake is corrected by a reversal, which is approved the same way."
        actions={canCreate ? <Link href={`${BASE}/new?fe=${entity.id}`} className={btnPrimary}>New journal</Link> : undefined} />
      <div className="grid gap-4 sm:grid-cols-4">
        <Stat label="Awaiting approval" value={n("submitted")} hint={canApprove ? `${mineToApprove} you can approve` : undefined} />
        <Stat label="Drafts" value={n("draft")} />
        <Stat label="Posted" value={n("posted")} />
        <Stat label="Discarded" value={n("discarded")} hint="Kept for the record" />
      </div>
      <nav aria-label="Filter journals" className="flex flex-wrap gap-1.5">
        {[undefined, ...STATUSES].map((s) => (
          <Link key={s ?? "all"} href={`${BASE}?tab=journals&fe=${entity.id}${s ? `&status=${s}` : ""}`} aria-current={filter === s ? "true" : undefined}
            className={`rounded-full border-2 px-3 py-1 text-xs font-bold ${filter === s ? "border-ocean bg-ocean text-white" : "border-ocean/20 bg-white text-ocean hover:border-ocean/40"}`}>
            {s ? JOURNAL_STATUS[s].label : "All"}
          </Link>
        ))}
      </nav>
      <Card>
        <Table head={["Journal", "Date", "Description", "Source", "Amount (KES)", "Prepared by", "Status"]} empty="No journals here yet.">
          {rows.map((j) => (
            <tr key={j.id}>
              <Td><JournalLink id={j.id} number={j.number} fe={entity.id} />{j.period_name && <div className="text-xs text-ink/50">{j.period_name}</div>}</Td>
              <Td className="whitespace-nowrap">{fmtDate(j.journal_date)}</Td>
              <Td className="max-w-md">{j.memo}{j.returned_note && j.status === "draft" && <div className="text-xs font-semibold text-amber-800">Returned: {j.returned_note}</div>}</Td>
              <Td className="text-xs text-ink/70">{SOURCE_LABEL[j.source_module] ?? j.source_module}</Td>
              <Td className="text-right"><Amt v={j.total_minor} /></Td>
              <Td className="text-xs">{j.created_by_name}</Td>
              <Td>
                <Badge tone={JOURNAL_STATUS[j.status].tone}>{JOURNAL_STATUS[j.status].label}</Badge>
                {j.reversed_by && <div className="mt-0.5 text-xs text-ink/50">Reversed</div>}
              </Td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function LedgerSection({ fe, account, from, to }: { fe?: string; account?: string; from?: string; to?: string }) {
  const { run, entities, entity, today } = await booksCtx(fe);
  if (!entity) return entities.length ? <NoAccess /> : <NoBooks />;
  const isDate = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const end = isDate(to) ? to! : today;
  const start = isDate(from) ? from! : `${end.slice(0, 4)}-01-01`;
  const accounts = await run((tx) => postableAccounts(tx, entity.id));
  const acc = accounts.find((a) => a.id === account) ?? null;
  const data = acc ? await run(async (tx) => {
    const [opening] = await tx<{ dr: string; cr: string }[]>`
      SELECT coalesce(sum(l.debit_minor), 0)::text AS dr, coalesce(sum(l.credit_minor), 0)::text AS cr
        FROM journal_lines l JOIN journals j ON j.id = l.journal_id
       WHERE l.account_id = ${acc.id} AND j.status = 'posted' AND j.journal_date < ${start}::date`;
    const entries = await tx<{ journal_id: string; number: string; journal_date: string; memo: string; description: string | null; debit_minor: string; credit_minor: string; source_module: string }[]>`
      SELECT j.id AS journal_id, j.number, j.journal_date::text, j.memo, l.description, l.debit_minor::text, l.credit_minor::text, j.source_module
        FROM journal_lines l JOIN journals j ON j.id = l.journal_id
       WHERE l.account_id = ${acc.id} AND j.status = 'posted' AND j.journal_date BETWEEN ${start}::date AND ${end}::date
       ORDER BY j.journal_date, j.posted_at, l.line_no`;
    return { opening: normalBalance(acc.account_type, BigInt(opening.dr), BigInt(opening.cr)), entries };
  }) : null;
  let running = data?.opening ?? 0n;
  return (
    <div className="space-y-5">
      <BooksPicker entities={entities} current={entity} base={BASE} tab="ledger" />
      <Card>
        <form method="get" className="grid items-end gap-4 md:grid-cols-[2fr_1fr_1fr_auto]">
          <input type="hidden" name="tab" value="ledger" /><input type="hidden" name="fe" value={entity.id} />
          <div>
            <label className={labelCls} htmlFor="gl-account">Account</label>
            <select id="gl-account" name="account" defaultValue={acc?.id ?? ""} className={inputCls} required>
              <option value="">Choose an account...</option>
              {TYPE_ORDER.map((t) => (
                <optgroup key={t} label={ACCOUNT_TYPES[t].label}>
                  {accounts.filter((a) => a.account_type === t).map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
                </optgroup>
              ))}
            </select>
          </div>
          <div><label className={labelCls} htmlFor="gl-from">From</label><input id="gl-from" name="from" type="date" defaultValue={start} className={inputCls} /></div>
          <div><label className={labelCls} htmlFor="gl-to">To</label><input id="gl-to" name="to" type="date" defaultValue={end} className={inputCls} /></div>
          <button type="submit" className={btnPrimary}>Show</button>
        </form>
      </Card>
      {acc && data ? (
        <Card title={`${acc.code} ${acc.name}`}>
          <Table head={["Date", "Journal", "Description", "Debit", "Credit", `Balance (${ACCOUNT_TYPES[acc.account_type].normal === "debit" ? "Dr" : "Cr"})`]}>
            <tr className="bg-ice/50">
              <Td>{fmtDate(start)}</Td><Td /><Td className="font-semibold">Opening balance</Td><Td /><Td />
              <Td className="text-right font-bold"><Amt v={data.opening} /></Td>
            </tr>
            {data.entries.map((e, i) => {
              running += normalBalance(acc.account_type, BigInt(e.debit_minor), BigInt(e.credit_minor));
              return (
                <tr key={i}>
                  <Td className="whitespace-nowrap">{fmtDate(e.journal_date)}</Td>
                  <Td><JournalLink id={e.journal_id} number={e.number} fe={entity.id} /></Td>
                  <Td>{e.description ?? e.memo}<div className="text-xs text-ink/50">{SOURCE_LABEL[e.source_module]}</div></Td>
                  <Td className="text-right"><Amt v={e.debit_minor} blankZero /></Td>
                  <Td className="text-right"><Amt v={e.credit_minor} blankZero /></Td>
                  <Td className="text-right"><Amt v={running} /></Td>
                </tr>
              );
            })}
            <tr className="bg-ice/50 font-bold">
              <Td>{fmtDate(end)}</Td><Td /><Td>Closing balance</Td>
              <Td className="text-right"><Amt v={data.entries.reduce((a, e) => a + BigInt(e.debit_minor), 0n)} /></Td>
              <Td className="text-right"><Amt v={data.entries.reduce((a, e) => a + BigInt(e.credit_minor), 0n)} /></Td>
              <Td className="text-right"><Amt v={running} /></Td>
            </tr>
          </Table>
          <p className="mt-2 text-xs text-ink/60">Posted entries only. Brackets mean the balance is on the opposite side to the account&apos;s normal side.</p>
        </Card>
      ) : <Card><p className="text-sm text-ink/60">Choose an account to see its entries and running balance.</p></Card>}
    </div>
  );
}

// ---------------------------------------------------------------------------
export async function TrialBalanceSection({ fe, asOf }: { fe?: string; asOf?: string }) {
  const { run, entities, entity, today } = await booksCtx(fe);
  if (!entity) return entities.length ? <NoAccess /> : <NoBooks />;
  const date = asOf && /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? asOf : today;
  const rows = (await run((tx) => accountsWithTotals(tx, entity.id, date))).filter((r) => r.entries > 0);
  const lines = rows.map((r) => {
    const net = BigInt(r.debit_minor) - BigInt(r.credit_minor);
    return { ...r, dr: net > 0n ? net : 0n, cr: net < 0n ? -net : 0n };
  });
  const dr = lines.reduce((a, l) => a + l.dr, 0n), cr = lines.reduce((a, l) => a + l.cr, 0n);
  return (
    <div className="space-y-5">
      <BooksPicker entities={entities} current={entity} base={BASE} tab="trial-balance" />
      <Card>
        <form method="get" className="flex flex-wrap items-end gap-4">
          <input type="hidden" name="tab" value="trial-balance" /><input type="hidden" name="fe" value={entity.id} />
          <div><label className={labelCls} htmlFor="tb-asof">As at</label><input id="tb-asof" name="asOf" type="date" defaultValue={date} className={inputCls} /></div>
          <button type="submit" className={btnPrimary}>Show</button>
        </form>
      </Card>
      <Card title={`Trial balance · ${entity.name} · as at ${fmtDate(date)}`}>
        <Table head={["Code", "Account", "Type", "Debit (KES)", "Credit (KES)"]} empty="No posted entries up to this date.">
          {lines.map((l) => (
            <tr key={l.id}>
              <Td className="font-mono text-xs">{l.code}</Td>
              <Td><Link href={`${BASE}?tab=ledger&fe=${entity.id}&account=${l.id}&to=${date}`} className="text-ocean underline-offset-2 hover:underline">{l.name}</Link></Td>
              <Td className="text-xs text-ink/70">{ACCOUNT_TYPES[l.account_type].label}</Td>
              <Td className="text-right"><Amt v={l.dr} blankZero /></Td>
              <Td className="text-right"><Amt v={l.cr} blankZero /></Td>
            </tr>
          ))}
          {lines.length > 0 && (
            <tr className="bg-ice/60 font-black text-ocean">
              <Td /><Td>Total</Td><Td />
              <Td className="text-right"><Amt v={dr} /></Td><Td className="text-right"><Amt v={cr} /></Td>
            </tr>
          )}
        </Table>
        {lines.length > 0 && (
          <p className={`mt-3 text-sm font-bold ${dr === cr ? "text-ocean-900" : "text-red-800"}`}>
            {dr === cr ? "Debits equal credits." : `Out of balance by ${money(dr - cr)}. Report this to the Diocesan accountant.`}
          </p>
        )}
        <p className="mt-1 text-xs text-ink/60">Posted journals dated on or before {fmtDate(date)}. Drafts and journals awaiting approval are not included.</p>
      </Card>
    </div>
  );
}
