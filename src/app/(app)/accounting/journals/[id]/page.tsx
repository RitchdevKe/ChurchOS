import Link from "next/link";
import { notFound } from "next/navigation";
import { fundsAndUnits, journalLines, listJournals, postableAccounts, canOnEntity } from "@/lib/accounting/queries";
import { JOURNAL_STATUS, SOURCE_LABEL } from "@/lib/accounting/catalog";
import { JournalEditor } from "@/components/accounting/JournalEditor";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, NoAccess, Table, Td, btnDanger, btnMint, fmtDate, fmtDateTime, inputCls, labelCls } from "@/components/ui";
import { toMoneyInput } from "@/app/(app)/fleet/_sections/fields";
import { approveJournal, discardJournal, returnJournal, reverseJournal, saveJournal, submitJournal } from "../../actions";
import { Amt, booksCtx } from "../../_sections/common";

export const metadata = { title: "Journal · Accounting" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { ctx, run, entities, today } = await booksCtx(undefined);
  const [head] = await run((tx) => tx<{ financial_entity_id: string }[]>`SELECT financial_entity_id FROM journals WHERE id = ${id}`);
  if (!head) notFound();
  const entity = entities.find((e) => e.id === head.financial_entity_id);
  if (!entity) return <NoAccess />;
  const may = (perm: string) => canOnEntity(ctx.principal, perm, entity);
  const data = await run(async (tx) => {
    const [j] = await listJournals(tx, entity.id, { id });
    const lines = await journalLines(tx, id);
    const related = await tx<{ id: string; number: string | null; status: string; reversal_of: string | null }[]>`
      SELECT id, number, status, reversal_of FROM journals WHERE id = ${j.reversal_of ?? id} OR reversal_of = ${id} OR id = ${j.reversed_by ?? id}`;
    const isMineDraft = j.status === "draft" && j.created_by === ctx.user.id && j.source_module === "manual";
    const editor = isMineDraft && may("accounting.journal.create")
      ? { accounts: await postableAccounts(tx, entity.id), ...(await fundsAndUnits(tx, entity.id)) } : null;
    const [bank] = j.source_module === "manual" && j.source_record_id ? await tx<{ statement_id: string }[]>`SELECT statement_id FROM bank_statement_lines WHERE id = ${j.source_record_id}` : [];
    return { j, lines, related: related.filter((r) => r.id !== id), editor, bank };
  });
  const { j, lines, related, editor, bank } = data;
  const dr = lines.reduce((a, l) => a + BigInt(l.debit_minor), 0n), cr = lines.reduce((a, l) => a + BigInt(l.credit_minor), 0n);
  const mine = j.created_by === ctx.user.id;
  const st = JOURNAL_STATUS[j.status];
  const original = related.find((r) => r.id === j.reversal_of);
  const reversal = related.find((r) => r.reversal_of === id && r.status !== "discarded");

  return (
    <>
      <header className="mb-5 rounded-2xl border-2 border-ocean bg-gradient-to-br from-ocean-900 via-ocean to-ocean-700 px-6 py-5 text-white">
        <nav aria-label="Breadcrumb" className="text-xs font-extrabold uppercase tracking-[0.18em] text-mint">
          Accounting <span className="mx-1 text-ice/50">›</span> <Link href={`/accounting/journals?fe=${entity.id}`} className="hover:underline">Journals &amp; ledger</Link>
        </nav>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-black tracking-tight">{j.number ?? "Journal (not yet numbered)"}</h1>
          <Badge tone={st.tone}>{st.label}</Badge>
        </div>
        <p className="mt-1 text-sm text-ice/85">{entity.name} · {SOURCE_LABEL[j.source_module]} · dated {fmtDate(j.journal_date)}{j.period_name ? ` · ${j.period_name}` : ""}</p>
      </header>

      <div className="grid gap-5 xl:grid-cols-[1fr_20rem]">
        <div className="min-w-0 space-y-5">
          {j.returned_note && j.status === "draft" && (
            <p role="status" className="rounded-xl border-2 border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"><strong>Returned for correction:</strong> {j.returned_note}</p>
          )}
          {editor ? (
            <Card title="Edit draft">
              <JournalEditor action={saveJournal.bind(null, entity.id, id)}
                defaults={{ journalDate: j.journal_date, memo: j.memo, evidenceRef: j.evidence_ref ?? "" }}
                accounts={editor.accounts.map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }))}
                funds={editor.funds.map((f) => ({ value: f.id, label: f.name }))} units={editor.units.map((u) => ({ value: u.id, label: u.name }))}
                initial={lines.map((l) => ({ accountId: l.account_id, debit: toMoneyInput(l.debit_minor === "0" ? null : l.debit_minor),
                  credit: toMoneyInput(l.credit_minor === "0" ? null : l.credit_minor), fundId: l.fund_id ?? "", orgUnitId: l.org_unit_id ?? "", description: l.description ?? "" }))} />
            </Card>
          ) : (
            <Card title={j.memo}>
              <Table head={["#", "Account", "Description", "Fund / unit", "Debit (KES)", "Credit (KES)"]} empty="No lines.">
                {lines.map((l) => (
                  <tr key={l.id}>
                    <Td className="text-xs text-ink/50">{l.line_no}</Td>
                    <Td><span className="font-mono text-xs">{l.code}</span> {l.name}</Td>
                    <Td className="text-ink/70">{l.description}</Td>
                    <Td className="text-xs text-ink/70">{[l.fund, l.org_unit].filter(Boolean).join(" · ")}</Td>
                    <Td className="text-right"><Amt v={l.debit_minor} blankZero /></Td>
                    <Td className="text-right"><Amt v={l.credit_minor} blankZero /></Td>
                  </tr>
                ))}
                {lines.length > 0 && (
                  <tr className="bg-ice/60 font-black text-ocean">
                    <Td /><Td>Total</Td><Td /><Td />
                    <Td className="text-right"><Amt v={dr} /></Td><Td className="text-right"><Amt v={cr} /></Td>
                  </tr>
                )}
              </Table>
              {dr !== cr && <p className="mt-2 text-sm font-bold text-amber-800">Not balanced yet: it cannot be submitted until debits equal credits.</p>}
              {j.evidence_ref && <p className="mt-2 text-xs text-ink/60">Evidence: {j.evidence_ref}</p>}
            </Card>
          )}
        </div>

        <aside className="space-y-5">
          <Card title="Trail">
            <ol className="space-y-2 text-sm">
              <li><span className="font-bold text-ocean">Prepared</span> by {j.created_by_name ?? "system"}<div className="text-xs text-ink/50">{fmtDateTime(j.created_at)}</div></li>
              {j.submitted_at && <li><span className="font-bold text-ocean">Submitted</span> by {j.submitted_by_name}<div className="text-xs text-ink/50">{fmtDateTime(j.submitted_at)}</div></li>}
              {j.posted_at && <li><span className="font-bold text-ocean">Approved and posted</span> by {j.posted_by_name}<div className="text-xs text-ink/50">{fmtDateTime(j.posted_at)}</div></li>}
              {bank && <li>From <Link href={`/accounting/cash-bank/${bank.statement_id}`} className="font-bold text-ocean underline">a bank statement</Link></li>}
              {j.source_module === "collections" && j.source_record_id && <li>From <Link href={`/finance/collections/${j.source_record_id}`} className="font-bold text-ocean underline">the collection batch</Link></li>}
              {j.source_module === "welfare" && j.source_record_id && <li>From <Link href={`/welfare/expenses/${j.source_record_id}`} className="font-bold text-ocean underline">the welfare expense</Link></li>}
              {j.source_module === "fleet_leasing" && j.source_record_id && <li>From <Link href={`/fleet/leases/${j.source_record_id}`} className="font-bold text-ocean underline">the vehicle lease</Link></li>}
              {(j.source_module === "receivables" || j.source_module === "payables") && j.source_record_id && <li>From <Link href={`/finance/source/${j.source_record_id}`} className="font-bold text-ocean underline">the {j.source_module === "receivables" ? "invoice or receipt" : "bill or payment"}</Link></li>}
              {j.source_module === "fleet_insurance" && <li>From <Link href="/fleet/insurance" className="font-bold text-ocean underline">a vehicle insurance payment</Link></li>}
              {original && <li>Reverses <Link href={`/accounting/journals/${original.id}`} className="font-bold text-ocean underline">{original.number}</Link></li>}
              {reversal && <li>{reversal.status === "posted" ? "Reversed by" : "Reversal pending:"} <Link href={`/accounting/journals/${reversal.id}`} className="font-bold text-ocean underline">{reversal.number ?? "awaiting approval"}</Link></li>}
            </ol>
          </Card>

          {j.status === "submitted" && (
            mine ? (
              <Card title="Awaiting approval"><p className="text-sm text-ink/70">You prepared this journal, so another authorised person must approve it.</p></Card>
            ) : may("accounting.journal.approve") ? (
              <Card title="Review">
                <p className="mb-3 text-sm text-ink/70">Check the lines and the evidence. Approving posts it into the period of {fmtDate(j.journal_date)} and gives it a number; it cannot be edited afterwards.</p>
                <ActionForm action={approveJournal.bind(null, id)} submitLabel="Approve and post" submitClassName={btnMint} className=""
                  confirm="Approve and post this journal? Posted entries can only be corrected by reversal." />
                <ActionForm action={returnJournal.bind(null, id)} submitLabel="Return for correction" submitClassName={btnDanger} className="mt-4 space-y-2">
                  <label className={labelCls} htmlFor="ret-note">What needs correcting</label>
                  <textarea id="ret-note" name="note" required minLength={3} maxLength={300} rows={2} className={inputCls} />
                </ActionForm>
              </Card>
            ) : <Card title="Awaiting approval"><p className="text-sm text-ink/70">Waiting for an authorised approver.</p></Card>
          )}

          {j.status === "draft" && mine && may("accounting.journal.create") && (
            <Card title="Draft">
              {j.source_module !== "manual" && (
                <ActionForm action={submitJournal.bind(null, id)} submitLabel="Submit for approval" submitClassName={btnMint} className="mb-3" />
              )}
              <ActionForm action={discardJournal.bind(null, id)} submitLabel="Discard draft" submitClassName={btnDanger} className=""
                confirm="Discard this draft? It is kept for the record but can no longer be used." />
            </Card>
          )}

          {j.status === "posted" && !j.reversed_by && !reversal && j.source_module !== "reversal" && may("accounting.journal.reverse") && (
            <Card title="Correct by reversal">
              <p className="mb-3 text-sm text-ink/70">Creates a mirror journal (debits and credits swapped) that also needs approval. Then post the correct entry.</p>
              <ActionForm action={reverseJournal.bind(null, id)} submitLabel="Prepare reversal" submitClassName={btnDanger} className="space-y-3">
                <div><label className={labelCls} htmlFor="rev-date">Reversal date</label>
                  <input id="rev-date" name="reversalDate" type="date" required defaultValue={today} min={j.journal_date} className={inputCls} /></div>
                <div><label className={labelCls} htmlFor="rev-reason">Reason</label>
                  <input id="rev-reason" name="reason" required minLength={5} maxLength={300} className={inputCls} /></div>
              </ActionForm>
            </Card>
          )}
        </aside>
      </div>
    </>
  );
}
