import Link from "next/link";
import { notFound } from "next/navigation";
import { requireContext } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { todayIn } from "@/lib/fleet/queries";
import { kes } from "@/lib/fleet/catalog";
import { canOnEntity } from "@/lib/accounting/queries";
import { RECEIPT_CREATE, SIDES, accountChoices, booksOf, isSide, listInvoices, partyLedger } from "@/lib/finance/invoices";
import { Card, NoAccess, PageHeader, Table, Td, fmtDate } from "@/components/ui";
import { PayForm } from "../_sections/PayForm";
import { PrintButton } from "../_sections/PrintButton";

export const metadata = { title: "Account statement · Finance" };
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** One customer's or supplier's account with one set of books: every invoice and payment, and the running balance. */
export default async function Page({ searchParams }: { searchParams: Promise<{ side?: string; fe?: string; party?: string }> }) {
  const [ctx, q] = await Promise.all([requireContext(), searchParams]);
  const side = q.side ?? "";
  if (!isSide(side) || !UUID.test(q.fe ?? "") || !UUID.test(q.party ?? "")) notFound();
  const s = SIDES[side], p = ctx.principal, today = todayIn(ctx.tenant.timezone);
  const d = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
    const e = await booksOf(tx, q.fe!);
    if (!e || !canOnEntity(p, s.view, e)) return null;
    const docs = await listInvoices(tx, p, { side, entityId: e.id, partyId: q.party });
    return { e, docs, ledger: await partyLedger(tx, e.id, side, q.party!), money: (await accountChoices(tx, e.id, side)).money };
  });
  if (!d) return <NoAccess />;
  if (!d.docs.length) notFound();
  const name = d.docs[0].party_name, balance = d.ledger.at(-1)?.balance ?? 0n, open = d.docs.filter((r) => r.balance - r.pending > 0n).sort((a, b) => a.due_date.localeCompare(b.due_date));
  const mayPay = canOnEntity(p, side === "payable" ? s.create : RECEIPT_CREATE, d.e);
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <PageHeader title={name} subtitle={`Account with ${d.e.name}, ${fmtDate(today)}`} crumbs={[{ label: `${s.Doc}s`, href: `${s.base}?tab=ageing&fe=${d.e.id}` }, { label: "Statement" }]} actions={<PrintButton />} />
      <Card><p className="text-sm text-ink/70">{side === "receivable" ? "Owes" : "Is owed"}</p><p className="text-3xl font-black tabular-nums text-ocean">{kes(balance)}</p></Card>
      {mayPay && open.length > 0 && <Card className="print:hidden" title={side === "receivable" ? "Record money received" : "Pay several bills together"}><PayForm side={side} entityId={d.e.id} partyId={q.party!} open={open} money={d.money} today={today} fill={false} /></Card>}
      <Card title="Statement">
        <Table head={["Date", "Details", "Amount", "Balance"]} empty="Nothing approved yet.">
          {d.ledger.map((l, i) => (
            <tr key={i}><Td className="whitespace-nowrap">{fmtDate(l.date)}</Td><Td><Link href={l.href} className="font-semibold text-ocean hover:underline">{l.text}</Link></Td>
              <Td className="whitespace-nowrap text-right tabular-nums">{l.amount < 0n ? "-" : ""}{kes(l.amount < 0n ? -l.amount : l.amount).replace("KES ", "")}</Td><Td className="whitespace-nowrap text-right font-bold tabular-nums">{kes(l.balance).replace("KES ", "")}</Td></tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}
