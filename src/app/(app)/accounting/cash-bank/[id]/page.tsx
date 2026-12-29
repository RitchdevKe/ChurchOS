import Link from "next/link";
import { notFound } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { audit } from "@/lib/audit/log";
import { can } from "@/lib/rbac/authz";
import { BANK_PATH, BANK_VIEW, STATEMENT_STATUS, proof, statementActions, statementLines, statements, toMatchEntry, unmatchedEntries } from "@/lib/accounting/bank";
import { candidates, clearMatches } from "@/lib/accounting/bank-match";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, NoAccess, PageHeader, btnDanger, btnGhost, btnMint, btnPrimary, fmtDate, fmtDateTime, inputCls } from "@/components/ui";
import { matchClear, matchLine, recallStatement, returnStatement, setOutstanding, signOffStatement, submitStatement, unmatchLine, withdrawStatement } from "../../bank-actions";
import { Flow } from "../../_sections/BankStatements";
import { Amt } from "../../_sections/common";

export const metadata = { title: "Bank statement · Accounting" };
const PAGE = 40;

const Sum = ({ k, v, strong = false }: { k: string; v: bigint | string; strong?: boolean }) => (
  <div className={`flex justify-between gap-4 py-2 text-sm ${strong ? "font-extrabold text-ocean" : ""}`}><dt>{k}</dt><dd className="shrink-0"><Amt v={v} /></dd></div>
);

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ show?: string; page?: string }> }) {
  const { id } = await params, q = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ctx = await requireContext(), p = ctx.principal;
  if (!can(p, BANK_VIEW)) return <NoAccess />;
  const d = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const [s] = await statements(tx, p, { id });
    if (!s) return null;
    // A statement names the people who paid the church: record who opened it.
    await audit(tx, { action: BANK_VIEW, entityType: "bank_statements", entityId: id, actorUserId: ctx.user.id, details: {} });
    const live = s.status === "open" || s.status === "submitted";
    return { s, lines: await statementLines(tx, id), sums: await proof(tx, s), entries: live ? await unmatchedEntries(tx, s) : [] };
  });
  if (!d) notFound();
  const { s, lines, sums, entries } = d, a = statementActions(p, s), left = s.lines - s.matched, live = s.status === "open" || s.status === "submitted";
  const free = entries.map(toMatchEntry), byId = new Map(entries.map((e) => [e.id, e]));
  const todo = lines.filter((l) => !l.matches.length);
  const asLine = (l: (typeof lines)[number]) => ({ id: l.id, date: l.line_date, description: l.description, reference: l.reference, amount: BigInt(l.amount_minor) });
  const clear = a.edit ? clearMatches(todo.map(asLine), free) : [];
  const show = q.show === "all" || q.show === "matched" ? q.show : live && todo.length ? "todo" : "all";
  const picked = show === "todo" ? todo : show === "matched" ? lines.filter((l) => l.matches.length) : lines;
  const pages = Math.max(1, Math.ceil(picked.length / PAGE)), page = Math.min(pages, Math.max(1, Number(q.page) || 1));
  const waiting = entries.filter((e) => e.date <= s.to_date && (!e.early || e.open_at_start)), early = entries.filter((e) => e.early);
  const agreed = !left && sums.difference === 0n;
  const book = s.book_minor ?? sums.book;

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <PageHeader title={`${fmtDate(s.from_date)} to ${fmtDate(s.to_date)}`} subtitle={`${s.account}, ${s.bank_name}, ending ${s.account_last4}`}
        crumbs={[{ label: "Bank statements", href: `${BANK_PATH}?fe=${s.financial_entity_id}` }, { label: s.entity }]} actions={<Badge tone={STATEMENT_STATUS[s.status].tone}>{STATEMENT_STATUS[s.status].label}</Badge>} />

      {s.returned_note && s.status === "open" && <p role="status" className="rounded-xl border-2 border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"><strong>Returned for correction:</strong> {s.returned_note}</p>}
      {s.withdrawn_reason && <p className="rounded-xl bg-ice px-4 py-3 text-sm">Withdrawn: {s.withdrawn_reason}</p>}

      {a.decide && (
        <Card title="Your sign-off">
          <p className="mb-3 text-sm text-ink/80">{s.submitter} matched all {s.lines} lines, and the books agree with the bank. Check the matches below, then sign off. A signed-off statement cannot change.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <ActionForm action={signOffStatement.bind(null, id)} submitLabel="Sign off" submitClassName={`${btnPrimary} w-full`} />
            <ActionForm action={returnStatement.bind(null, id)} submitLabel="Return" submitClassName={`${btnDanger} w-full !text-sm`}><input name="note" required minLength={3} maxLength={300} placeholder="What needs correcting?" aria-label="What needs correcting" className={inputCls} /></ActionForm>
          </div>
        </Card>
      )}

      {s.status !== "withdrawn" && (
        <Card title="Do the books agree with the bank?">
          <dl className="divide-y divide-ice-200">
            <Sum k={`In the books on ${fmtDate(s.to_date)}`} v={book} />
            <Sum k="Less entries not yet through the bank" v={BigInt(book) + sums.later - sums.cleared} />
            {sums.later !== 0n && <Sum k="Plus bank lines dated later in the books" v={sums.later} />}
            <Sum k="So the bank should show" v={sums.cleared} strong />
            <Sum k="The bank shows" v={s.closing_minor} strong />
            <Sum k="Difference" v={sums.difference} strong />
          </dl>
          <p className={`mt-3 rounded-lg px-3 py-2 text-sm font-semibold ${agreed ? "bg-mint/20 text-ocean-900" : "bg-amber-50 text-amber-900"}`}>
            {agreed ? "They agree, and every line is matched." : left ? `${left} of ${s.lines} lines still to match.` : "Every line is matched, but the balances differ."}
            {sums.earlier !== 0n && <> <Amt v={sums.earlier} /> of the difference is on an earlier statement that is not finished.</>}
            {sums.gap !== 0n && <> <Amt v={sums.gap} /> of the difference comes from before the first statement. {a.edit && "See “Before the first statement” below."}</>}
          </p>
          {a.edit && agreed && <div className="mt-4"><ActionForm action={submitStatement.bind(null, id)} submitLabel="Send for sign-off" submitClassName={`${btnPrimary} w-full sm:w-auto`} /></div>}
          {a.recall && <div className="mt-4"><ActionForm action={recallStatement.bind(null, id)} submitLabel="Take back to change" submitClassName={btnGhost} /></div>}
          {s.reconciled_at && <p className="mt-3 text-xs text-ink/70">Prepared by {s.submitter}. Signed off by {s.reconciler}, {fmtDateTime(s.reconciled_at, ctx.tenant.timezone)}.</p>}
        </Card>
      )}

      {clear.length > 0 && (
        <Card title="Ready to match">
          <p className="mb-3 text-sm text-ink/80">{clear.length === 1 ? "1 line has" : `${clear.length} lines have`} one clear entry in the books: the same amount, with the same reference or a close date.</p>
          <details className="mb-3 text-sm"><summary className="cursor-pointer py-2 font-bold text-ocean">Check them first</summary>
            <ul className="mt-1 divide-y divide-ice-200">
              {clear.map((c) => { const l = todo.find((x) => x.id === c.line)!, e = byId.get(c.entry)!; return (
                <li key={c.line} className="flex justify-between gap-3 py-2"><span className="min-w-0"><span className="block break-words">{fmtDate(l.line_date)}: {l.description}</span><span className="block break-words text-xs text-ink/70">{e.number}, {fmtDate(e.date)}: {e.memo}</span></span><Flow v={l.amount_minor} /></li>
              ); })}
            </ul>
          </details>
          <ActionForm action={matchClear.bind(null, id)} submitLabel={clear.length === 1 ? "Match this line" : `Match these ${clear.length} lines`} submitClassName={`${btnPrimary} w-full sm:w-auto`} />
        </Card>
      )}

      <Card title="Lines on the statement">
        <nav aria-label="Show" className="mb-3 flex flex-wrap gap-1.5">
          {([["todo", `To match (${todo.length})`], ["matched", `Matched (${s.matched})`], ["all", `All (${s.lines})`]] as const).map(([k, label]) => (
            <Link key={k} href={`${BANK_PATH}/${id}?show=${k}`} scroll={false} aria-current={show === k ? "true" : undefined}
              className={`flex min-h-11 items-center rounded-full border-2 px-3.5 text-xs font-bold sm:min-h-8 ${show === k ? "border-ocean bg-ocean text-white" : "border-ocean/20 bg-white text-ocean"}`}>{label}</Link>
          ))}
        </nav>
        {!picked.length && <p className="py-4 text-sm text-ink/70">Nothing here.</p>}
        <ul className="divide-y divide-ice-200">
          {picked.slice((page - 1) * PAGE, page * PAGE).map((l) => {
            const best = a.edit && !l.matches.length ? candidates(asLine(l), free)[0] : undefined, e = best && byId.get(best.id);
            return (
              <li key={l.id} className="py-4">
                <div className="flex justify-between gap-3 text-sm">
                  <span className="min-w-0"><span className="block text-xs text-ink/65">{fmtDate(l.line_date)}</span><span className="block break-words font-semibold">{l.description || "No description"}</span>{l.reference && <span className="block break-all text-xs text-ink/65">Ref {l.reference}</span>}</span>
                  <Flow v={l.amount_minor} />
                </div>
                {l.matches.map((m) => <p key={m.entry} className="mt-2 rounded-lg bg-mint/15 px-3 py-2 text-sm">Matched to <Link href={`/accounting/journals/${m.journal}`} className="font-bold text-ocean underline">{m.number}</Link>, {fmtDate(m.date)}: {m.memo}</p>)}
                {l.waiting_journal && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900"><Link href={`/accounting/journals/${l.waiting_journal}`} className="font-bold underline">An entry for this</Link> {l.waiting_status === "draft" ? "was returned and needs correcting." : "is waiting for approval."}</p>}
                {a.edit && (l.matches.length ? (
                  <div className="mt-2"><ActionForm action={unmatchLine.bind(null, id, l.id)} submitLabel="Remove match" submitClassName={`${btnGhost} min-h-11 !text-xs sm:min-h-0`} /></div>
                ) : (
                  <div className="mt-2 flex flex-wrap items-start gap-2">
                    {e && <ActionForm action={matchLine.bind(null, id, l.id)} submitLabel={`Match to ${e.number}, ${fmtDate(e.date)}`} submitClassName={btnMint}><input type="hidden" name="entry" value={e.id} /><p className="break-words text-xs text-ink/70">{e.memo}</p></ActionForm>}
                    <Link href={`${BANK_PATH}/${id}/lines/${l.id}`} className={`${btnGhost} min-h-11 !text-xs sm:min-h-0`}>{e ? "Something else" : "Find or add an entry"}</Link>
                  </div>
                ))}
              </li>
            );
          })}
        </ul>
        {pages > 1 && (
          <nav aria-label="Pages" className="mt-3 flex items-center justify-between gap-2 text-sm">
            {page > 1 ? <Link href={`${BANK_PATH}/${id}?show=${show}&page=${page - 1}`} className={btnGhost}>Back</Link> : <span />}
            <span>Page {page} of {pages}</span>
            {page < pages ? <Link href={`${BANK_PATH}/${id}?show=${show}&page=${page + 1}`} className={btnGhost}>Next</Link> : <span />}
          </nav>
        )}
      </Card>

      {waiting.length > 0 && (
        <Card title="In the books, not on a statement">
          <p className="mb-2 text-sm text-ink/80">Cheques not yet cashed and deposits still on their way belong here. Anything old needs checking.</p>
          <ul className="divide-y divide-ice-200">
            {waiting.slice(0, 100).map((e) => <li key={e.id} className="flex justify-between gap-3 py-3 text-sm"><span className="min-w-0 break-words"><Link href={`/accounting/journals/${e.journal}`} className="font-bold text-ocean underline">{e.number}</Link>, {fmtDate(e.date)}<span className="block text-xs text-ink/70">{e.memo}</span></span><Flow v={e.amount_minor} /></li>)}
          </ul>
          {waiting.length > 100 && <p className="text-xs text-ink/65">Showing the latest 100 of {waiting.length}.</p>}
        </Card>
      )}

      {a.edit && early.length > 0 && (sums.gap !== 0n || early.some((e) => e.open_at_start)) && (
        <Card title="Before the first statement">
          <p className="mb-2 text-sm text-ink/80">Entries from before the first statement are taken as already through the bank. Mark any that were not, such as a cheque cashed later. If a difference is still left, the opening balance in the books needs correcting.</p>
          <ul className="divide-y divide-ice-200">
            {early.slice(0, 100).map((e) => (
              <li key={e.id} className="py-3 text-sm">
                <div className="flex justify-between gap-3"><span className="min-w-0 break-words"><strong className="text-ocean">{e.number}</strong>, {fmtDate(e.date)}<span className="block text-xs text-ink/70">{e.memo}</span></span><Flow v={e.amount_minor} /></div>
                <div className="mt-2"><ActionForm action={setOutstanding.bind(null, id, e.id, !e.open_at_start)} submitLabel={e.open_at_start ? "It was through the bank" : "Not through the bank yet"} submitClassName={`${btnGhost} min-h-11 !text-xs sm:min-h-0`} /></div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {a.edit && (
        <details className="rounded-2xl border border-ice-200 bg-white p-4 text-sm">
          <summary className="cursor-pointer font-bold text-ocean">Loaded the wrong file?</summary>
          <p className="my-3 text-ink/80">Withdrawing removes its matches so you can load the right file. The books do not change, and a record of this file is kept.</p>
          <ActionForm action={withdrawStatement.bind(null, id)} submitLabel="Withdraw statement" submitClassName={btnDanger} confirm="Withdraw this statement and remove its matches?"><input name="reason" required minLength={3} maxLength={300} placeholder="Why?" aria-label="Reason" className={inputCls} /></ActionForm>
        </details>
      )}
      <p className="text-xs text-ink/65">Loaded from {s.file_name} by {s.creator}, {fmtDateTime(s.created_at, ctx.tenant.timezone)}.</p>
    </div>
  );
}
