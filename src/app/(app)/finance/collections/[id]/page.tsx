import Link from "next/link";
import { notFound } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { batchEvents, batchLines, collectionMappings, listBatches } from "@/lib/collections/queries";
import { BATCH_STATUS, METHODS, kesMinor } from "@/lib/collections/catalog";
import { periodFor } from "@/lib/accounting/queries";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, NoAccess, Table, Td, btnDanger, btnMint, fmtDate, fmtDateTime, inputCls, labelCls } from "@/components/ui";
import { cancelBatch, postBatch, returnBatch, submitBatch, verifyBatch } from "../../actions";

export const metadata = { title: "Collection batch · Finance" };

const ACTION_LABEL: Record<string, string> = {
  created: "Created", synced: "Updated from device", updated: "Updated", submitted: "Submitted", returned: "Returned for correction",
  verified: "Verified", posted: "Posted to the books", cancelled: "Cancelled",
};

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ctx = await requireContext();
  const p = ctx.principal;
  const data = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const [exists] = await tx`SELECT 1 FROM collection_batches WHERE id = ${id}`;
    if (!exists) return null;
    const [b] = await listBatches(tx, p, "finance.collection.view", { id });
    if (!b) return { b: null } as const;
    const [lines, events, mappings, period] = await Promise.all([
      batchLines(tx, id), batchEvents(tx, id), collectionMappings(tx, b.financial_entity_id), periodFor(tx, b.financial_entity_id, b.collection_date),
    ]);
    return { b, lines, events, mappings, period } as const;
  });
  if (!data) notFound();
  if (!data.b) return <NoAccess />;
  const { b, lines, events, mappings, period } = data;
  const at = { orgUnitId: b.org_unit_id };
  const mine = b.created_by === ctx.user.id || b.submitted_by === ctx.user.id;
  const keys = new Set(mappings.map((m) => m.mapping_key));
  const missing = [...new Set(lines.flatMap((l) => [`method:${l.method}`, `category:${l.code}`]))].filter((k) => !keys.has(k));
  const byMethod = Object.entries(lines.reduce<Record<string, bigint>>((a, l) => ({ ...a, [l.method]: (a[l.method] ?? 0n) + BigInt(l.amount_minor) }), {}));
  const st = BATCH_STATUS[b.status];

  return (
    <>
      <header className="mb-5 rounded-2xl border-2 border-ocean bg-gradient-to-br from-ocean-900 via-ocean to-ocean-700 px-6 py-5 text-white">
        <nav aria-label="Breadcrumb" className="text-xs font-extrabold uppercase tracking-[0.18em] text-mint">
          Finance <span className="mx-1 text-ice/50">›</span> <Link href="/finance/collections?tab=verification" className="hover:underline">Collections</Link>
        </nav>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-black tracking-tight">{b.number ?? "Draft batch"}</h1>
          <Badge tone={st.tone}>{st.label}</Badge>
        </div>
        <p className="mt-1 text-sm text-ice/85">{b.unit} · {b.service} · {fmtDate(b.collection_date)} · books: {b.entity}</p>
      </header>

      <div className="grid gap-5 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-5">
          {b.status === "returned" && b.returned_note && (
            <p role="status" className="rounded-xl border-2 border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"><strong>Returned for correction:</strong> {b.returned_note}</p>
          )}
          <Card title={`KES ${kesMinor(b.total_minor)}`}>
            <Table head={["#", "Category", "Received as", "Reference", "Amount (KES)"]} empty="No lines yet.">
              {lines.map((l) => (
                <tr key={l.id}>
                  <Td className="text-xs text-ink/50">{l.line_no}</Td>
                  <Td className="font-semibold">{l.name}{l.fund_code && <span className="ml-2 text-xs font-normal text-ink/60">{l.fund_code} fund</span>}</Td>
                  <Td>{METHODS[l.method]}</Td>
                  <Td className="font-mono text-xs">{l.reference}</Td>
                  <Td className="text-right tabular-nums">{kesMinor(l.amount_minor)}</Td>
                </tr>
              ))}
            </Table>
            <div className="mt-3 flex flex-wrap gap-4 text-sm text-ink/70">
              {byMethod.map(([m, v]) => <span key={m}><strong className="text-ocean">{METHODS[m]}:</strong> KES {kesMinor(v)}</span>)}
            </div>
            <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
              {b.counted_by && <><dt className="text-ink/60">Counted by</dt><dd>{b.counted_by}</dd></>}
              {b.notes && <><dt className="text-ink/60">Notes</dt><dd>{b.notes}</dd></>}
              {b.deposit_ref && <><dt className="text-ink/60">Checked against</dt><dd className="font-mono">{b.deposit_ref}</dd></>}
              {b.verification_note && <><dt className="text-ink/60">Verifier&apos;s note</dt><dd>{b.verification_note}</dd></>}
              {b.journal_id && <><dt className="text-ink/60">Journal</dt><dd><Link href={`/accounting/journals/${b.journal_id}`} className="font-bold text-ocean underline">{b.journal_number}</Link></dd></>}
            </dl>
          </Card>
          <Card title="History">
            <ol className="space-y-2 text-sm">
              {events.map((e, i) => (
                <li key={i} className="flex flex-wrap gap-x-2">
                  <span className="font-bold text-ocean">{ACTION_LABEL[e.action] ?? e.action}</span>
                  <span>by {e.by ?? "system"}</span>
                  <span className="text-xs text-ink/50">{fmtDateTime(e.at)}</span>
                  {e.note && <span className="w-full text-xs text-ink/70">{e.note}</span>}
                </li>
              ))}
            </ol>
          </Card>
        </div>

        <aside className="space-y-5">
          {["draft", "returned"].includes(b.status) && (can(p, "finance.collection.submit", at) || can(p, "finance.collection.edit_draft", at)) && (
            <Card title="Not yet with the parish">
              <p className="mb-3 text-sm text-ink/70">Edit it from the capture screen (open it from &quot;Drafts and returned batches&quot;), then submit.</p>
              {can(p, "finance.collection.submit", at) && lines.length > 0 && (
                <ActionForm action={submitBatch.bind(null, id)} submitLabel="Submit to the parish" submitClassName={btnMint} className="mb-3" />
              )}
              {can(p, "finance.collection.edit_draft", at) && (
                <ActionForm action={cancelBatch.bind(null, id)} submitLabel="Cancel batch" submitClassName={btnDanger} className=""
                  confirm="Cancel this batch? It is kept for the record but cannot be used." />
              )}
            </Card>
          )}

          {b.status === "submitted" && can(p, "finance.collection.verify", at) && (
            mine ? <Card title="Verification"><p className="text-sm text-ink/70">You captured or submitted this batch, so another person must verify it.</p></Card> : (
              <Card title="Verify">
                <p className="mb-3 text-sm text-ink/70">Compare the lines with the deposit slip, M-Pesa statement or cash receipt. If anything differs, return it with a note.</p>
                {period?.status === "closed" && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">{period.name} is closed in the parish books.</p>}
                <ActionForm action={verifyBatch.bind(null, id)} submitLabel="Verify batch" submitClassName={btnMint} className="space-y-3">
                  <div><label className={labelCls} htmlFor="v-ref">Deposit / statement reference</label>
                    <input id="v-ref" name="depositRef" required minLength={3} maxLength={80} className={inputCls} placeholder="e.g. Slip 004512, M-Pesa stmt 12 Nov" /></div>
                  <div><label className={labelCls} htmlFor="v-note">Note (optional)</label>
                    <input id="v-note" name="note" maxLength={300} className={inputCls} /></div>
                </ActionForm>
              </Card>
            )
          )}

          {b.status === "verified" && can(p, "finance.collection.post", at) && (
            <Card title="Post to the books">
              <p className="mb-3 text-sm text-ink/70">Creates and posts a journal in {b.entity}&apos;s books dated {fmtDate(b.collection_date)}: money received by method against each category&apos;s account and fund.</p>
              {!period && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">No accounting period covers this date yet.</p>}
              {period?.status === "closed" && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">{period.name} is closed.</p>}
              {missing.length > 0 && (
                <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
                  Posting mappings missing for {missing.join(", ")}.{" "}
                  <Link href={`/accounting/chart-of-accounts?tab=mappings&fe=${b.financial_entity_id}`} className="underline">Set them up</Link>
                </p>
              )}
              <ActionForm action={postBatch.bind(null, id)} submitLabel="Post to the books" submitClassName={btnMint} className="" />
            </Card>
          )}

          {["submitted", "verified"].includes(b.status) && can(p, "finance.collection.reject", at) && (
            <Card title="Return for correction">
              <ActionForm action={returnBatch.bind(null, id)} submitLabel="Return to the outstation" submitClassName={btnDanger} className="space-y-2">
                <label className={labelCls} htmlFor="r-note">What needs correcting</label>
                <textarea id="r-note" name="note" required minLength={5} maxLength={300} rows={2} className={inputCls} />
              </ActionForm>
            </Card>
          )}
          <Card title="Record">
            <ul className="space-y-1 text-xs text-ink/70">
              <li>Captured by {b.created_by_name}{b.captured_offline ? " (offline)" : ""}, {fmtDateTime(b.created_at)}</li>
              {b.submitted_at && <li>Submitted by {b.submitted_by_name}, {fmtDateTime(b.submitted_at)}</li>}
              {b.verified_at && <li>Verified by {b.verified_by_name}, {fmtDateTime(b.verified_at)}</li>}
              {b.posted_at && <li>Posted by {b.posted_by_name}, {fmtDateTime(b.posted_at)}</li>}
            </ul>
          </Card>
        </aside>
      </div>
    </>
  );
}
