import Link from "next/link";
import { notFound } from "next/navigation";
import { accountsWithTotals, canOnEntity } from "@/lib/accounting/queries";
import { ACCOUNT_TYPES, SUBTYPES, normalBalance, subtypeLabel } from "@/lib/accounting/catalog";
import { ActionForm } from "@/components/ActionForm";
import { Card, Field, NoAccess, Stat, Table, Td, fmtDate } from "@/components/ui";
import { Select } from "@/app/(app)/fleet/_sections/fields";
import { updateAccount } from "../../actions";
import { Amt, booksCtx } from "../../_sections/common";

export const metadata = { title: "Account · Accounting" };

const SOURCE: Record<string, string> = {
  quickbooks_online: "QuickBooks Online", quickbooks_desktop: "QuickBooks Desktop", template: "Church chart template", manual: "Added in Church OS",
};

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { ctx, run, entities, today } = await booksCtx(undefined);
  const [head] = await run((tx) => tx<{ financial_entity_id: string }[]>`SELECT financial_entity_id FROM ledger_accounts WHERE id = ${id}`);
  if (!head) notFound();
  const entity = entities.find((e) => e.id === head.financial_entity_id);
  if (!entity) return <NoAccess />;
  const { all, recent } = await run(async (tx) => ({
    all: await accountsWithTotals(tx, entity.id, today),
    recent: await tx<{ journal_id: string; number: string; journal_date: string; memo: string; debit_minor: string; credit_minor: string }[]>`
      SELECT j.id AS journal_id, j.number, j.journal_date::text, coalesce(l.description, j.memo) AS memo, l.debit_minor::text, l.credit_minor::text
        FROM journal_lines l JOIN journals j ON j.id = l.journal_id
       WHERE l.account_id = ${id} AND j.status = 'posted' ORDER BY j.journal_date DESC, j.posted_at DESC LIMIT 15`,
  }));
  const a = all.find((x) => x.id === id)!;
  const parent = all.find((x) => x.id === a.parent_id);
  const subs = all.filter((x) => x.parent_id === id);
  const headers = all.filter((x) => !x.is_postable && x.account_type === a.account_type && x.id !== id && x.status === "active");
  const canEdit = canOnEntity(ctx.principal, "accounting.account.configure", entity);
  const bal = normalBalance(a.account_type, BigInt(a.debit_minor), BigInt(a.credit_minor));
  return (
    <>
      <header className="mb-5 rounded-2xl border-2 border-ocean bg-gradient-to-br from-ocean-900 via-ocean to-ocean-700 px-6 py-5 text-white">
        <nav aria-label="Breadcrumb" className="text-xs font-extrabold uppercase tracking-[0.18em] text-mint">
          Accounting <span className="mx-1 text-ice/50">›</span> <Link href={`/accounting/chart-of-accounts?fe=${entity.id}`} className="hover:underline">Chart of accounts</Link>
        </nav>
        <h1 className="mt-1 text-2xl font-black tracking-tight"><span className="font-mono">{a.code}</span> {a.name}</h1>
        <p className="mt-1 text-sm text-ice/85">{entity.name} · {ACCOUNT_TYPES[a.account_type].label} · {subtypeLabel(a.account_type, a.subtype)}
          {a.status === "archived" ? " · archived" : ""}</p>
      </header>
      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-3">
          <Stat label="Balance today" value={<Amt v={bal} />} hint={`KES, ${ACCOUNT_TYPES[a.account_type].normal} side${a.is_postable ? "" : " (own entries only)"}`} />
          <Stat label="Posted entries" value={a.entries} />
          <Stat label="Origin" value={<span className="text-lg">{SOURCE[a.external_source ?? "manual"]}</span>} hint={a.external_ref ? `QuickBooks: ${a.external_ref}` : undefined} />
        </div>
        <div className="grid gap-5 xl:grid-cols-2">
          <Card title="Recent entries" actions={a.is_postable ? (
            <Link href={`/accounting/journals?tab=ledger&fe=${entity.id}&account=${id}`} className="text-sm font-bold text-ocean underline">Full ledger</Link>) : undefined}>
            {a.is_postable ? (
              <Table head={["Date", "Journal", "Description", "Debit", "Credit"]} empty="No posted entries yet.">
                {recent.map((e, i) => (
                  <tr key={i}>
                    <Td className="whitespace-nowrap">{fmtDate(e.journal_date)}</Td>
                    <Td><Link href={`/accounting/journals/${e.journal_id}`} className="font-bold text-ocean underline-offset-2 hover:underline">{e.number}</Link></Td>
                    <Td>{e.memo}</Td>
                    <Td className="text-right"><Amt v={e.debit_minor} blankZero /></Td>
                    <Td className="text-right"><Amt v={e.credit_minor} blankZero /></Td>
                  </tr>
                ))}
              </Table>
            ) : (
              <p className="text-sm text-ink/70">A header groups other accounts and takes no entries. Sub-accounts: {subs.map((s) => `${s.code} ${s.name}`).join(", ") || "none yet"}.</p>
            )}
          </Card>
          <Card title={canEdit ? "Edit account" : "Details"}>
            <ActionForm action={updateAccount.bind(null, id)} submitLabel="Save changes" resetOnSuccess={false} readOnly={!canEdit} className="grid gap-4 md:grid-cols-2">
              <Field label="Name" name="name" id="ea-name" defaultValue={a.name} required className="md:col-span-2" disabled={!canEdit} />
              <Select label="Detail type" name="subtype" id="ea-subtype" defaultValue={a.subtype}
                options={Object.entries(SUBTYPES[a.account_type]).map(([value, label]) => ({ value, label }))} hint="The account type cannot change once it has entries." />
              <Select label="Sits under" name="parentId" id="ea-parent" defaultValue={a.parent_id ?? ""} placeholder="Top level"
                options={headers.map((h) => ({ value: h.id, label: `${h.code} ${h.name}` }))} />
              <Field label="Description" name="description" id="ea-desc" defaultValue={a.description ?? ""} className="md:col-span-2" disabled={!canEdit} />
              <Select label="Status" name="status" id="ea-status" defaultValue={a.status}
                options={[{ value: "active", label: "Active" }, { value: "archived", label: "Archived (no new entries)" }]}
                hint="Only an account with a zero balance can be archived." />
              {parent && <p className="self-end text-xs text-ink/60">Currently under {parent.code} {parent.name}.</p>}
            </ActionForm>
            <p className="mt-3 text-xs text-ink/60">The code stays fixed so reports and imports keep matching. Every change is in the audit log.</p>
          </Card>
        </div>
      </div>
    </>
  );
}
