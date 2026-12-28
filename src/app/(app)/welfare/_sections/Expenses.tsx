import Link from "next/link";
import { requireContext } from "@/lib/auth/session";
import { withTenant, type Tx } from "@/lib/db";
import { can } from "@/lib/rbac/authz";
import { todayIn } from "@/lib/fleet/queries";
import { coverRegister, listExpenses, listSchemes, listStudies, type ExpenseRow } from "@/lib/welfare/queries";
import {
  CATEGORY_LABEL, CURRENCIES, EDUCATION_CATEGORIES, EXPENSE_STATUS, HEALTH_CATEGORIES, PAID_BY, approvalLimit, money,
} from "@/lib/welfare/catalog";
import { PartySelect } from "@/components/PartySelect";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Field, NoAccess, SectionIntro, Stat, Table, Td, fmtDate } from "@/components/ui";
import { Select, opts } from "@/app/(app)/fleet/_sections/fields";
import { requestExpense } from "../actions";

export const ctxTx = async () => {
  const ctx = await requireContext();
  const run = <T,>(fn: (tx: Tx) => Promise<T>) => withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, fn);
  const today = todayIn(ctx.tenant.timezone);
  return { ctx, run, today, year: today.slice(0, 4) };
};

export const ExpenseLink = ({ id, number }: { id: string; number: string }) =>
  <Link href={`/welfare/expenses/${id}`} className="font-black text-ocean underline-offset-2 hover:underline">{number}</Link>;
export const StudyLink = ({ id, children }: { id: string; children: React.ReactNode }) =>
  <Link href={`/welfare/studies/${id}`} className="font-black text-ocean underline-offset-2 hover:underline">{children}</Link>;

/** Amount in the bill's currency, with the KES equivalent when it differs. */
export function Amount({ e }: { e: Pick<ExpenseRow, "currency" | "amount_minor" | "amount_kes_minor"> }) {
  return (
    <span className="tabular-nums">
      {money(e.amount_minor, e.currency)}
      {e.currency !== "KES" && <span className="block text-xs text-ink/60">{money(e.amount_kes_minor)}</span>}
    </span>
  );
}

export function ExpenseTable({ rows, showPerson = true, empty }: { rows: ExpenseRow[]; showPerson?: boolean; empty: string }) {
  return (
    <Table head={["Number", ...(showPerson ? ["For"] : []), "What", "Payee", "Date", "Amount", "Paid by", "Status"]} empty={empty}>
      {rows.map((e) => (
        <tr key={e.id}>
          <Td><ExpenseLink id={e.id} number={e.number} /></Td>
          {showPerson && <Td className="font-semibold">{e.person}
            {e.institution_name && <div className="text-xs font-normal text-ink/60">{e.institution_name}</div>}
            {e.scheme && <div className="text-xs font-normal text-ink/60">{e.scheme}</div>}</Td>}
          <Td className="max-w-xs">{CATEGORY_LABEL[e.category]}<div className="text-xs text-ink/60">{e.description}</div></Td>
          <Td>{e.payee}</Td>
          <Td>{fmtDate(e.incurred_on)}</Td>
          <Td><Amount e={e} /></Td>
          <Td className="text-xs">{PAID_BY[e.paid_by]}</Td>
          <Td><Badge tone={EXPENSE_STATUS[e.status].tone}>{EXPENSE_STATUS[e.status].label}</Badge></Td>
        </tr>
      ))}
    </Table>
  );
}

const sumKes = (rows: ExpenseRow[]) => rows.reduce((a, e) => a + BigInt(e.amount_kes_minor), 0n);

/** Fees & expenses (education) or Medical bills (health): the queue, the form and recent history. */
export async function ExpensesSection({ domain }: { domain: "education" | "health" }) {
  const { ctx, run, today, year } = await ctxTx();
  const p = ctx.principal;
  const viewPerm = domain === "education" ? "welfare.study.view" : "welfare.health.view";
  if (!can(p, viewPerm)) return <NoAccess />;
  const canRequest = can(p, "welfare.expense.create");
  const data = await run(async (tx) => ({
    open: await listExpenses(tx, p, { domain, status: ["requested", "approved"] }),
    recent: await listExpenses(tx, p, { domain, status: ["paid", "recorded", "rejected", "cancelled"], limit: 40 }),
    yearRows: (await listExpenses(tx, p, { domain, status: ["paid", "recorded"], limit: 5000 })).filter((e) => e.incurred_on.startsWith(year)),
    studies: canRequest && domain === "education" ? await listStudies(tx, p, { open: true, year, today }) : [],
    people: canRequest && domain === "health" ? await coverRegister(tx, today) : [],
    schemes: canRequest && domain === "health" ? await listSchemes(tx, { today, year }) : [],
  }));
  const awaiting = data.open.filter((e) => e.status === "requested");
  const toPay = data.open.filter((e) => e.status === "approved");
  const mineToDecide = awaiting.filter((e) => e.requested_by !== ctx.user.id && can(p, "welfare.expense.approve", { orgUnitId: e.org_unit_id, financialEntityId: e.financial_entity_id }));
  const diocesePaid = data.yearRows.filter((e) => e.paid_by === "diocese");
  const othersPaid = data.yearRows.filter((e) => e.paid_by !== "diocese");
  const unposted = data.yearRows.filter((e) => e.status === "paid" && !e.journal_id);
  const limit = data.open[0] ? approvalLimit(p.grants, "welfare.expense.approve", { orgUnitId: data.open[0].org_unit_id, financialEntityId: data.open[0].financial_entity_id }) : undefined;
  const cats = domain === "education" ? EDUCATION_CATEGORIES : HEALTH_CATEGORIES;
  const payers: Record<string, string> = domain === "education" ? { diocese: PAID_BY.diocese, sponsor: PAID_BY.sponsor, self: PAID_BY.self }
    : { diocese: PAID_BY.diocese, scheme: PAID_BY.scheme, self: PAID_BY.self };

  return (
    <div className="space-y-5">
      <SectionIntro text={domain === "education"
        ? "School fees, upkeep, accommodation, travel and other costs of priests and seminarians in studies, in Kenya and abroad. What the Diocese pays is requested by one person, approved by another within their limit and paid by a third. What a sponsor pays directly is recorded too, so the Financial Administrator sees the full cost of each student."
        : "Hospital and other medical bills of priests and seminarians. Record only the bill, payee and amount: never a diagnosis. What the Diocese pays goes through approval and payment by different people; what a scheme or insurer pays is recorded for oversight."} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Awaiting approval" value={awaiting.length} hint={mineToDecide.length ? `${mineToDecide.length} for you to decide` : undefined} />
        <Stat label="Approved, to pay" value={toPay.length} hint={toPay.length ? money(sumKes(toPay)) : undefined} />
        <Stat label={`Paid by the Diocese, ${year}`} value={money(sumKes(diocesePaid))}
          hint={unposted.length ? `${unposted.length} paid, not yet posted to the books` : diocesePaid.length ? "All posted to the books" : undefined} />
        <Stat label={domain === "education" ? `Paid by sponsors, ${year}` : `Paid by schemes, ${year}`} value={money(sumKes(othersPaid))} />
      </div>
      <Card title="Open">
        {limit !== undefined && <p className="mb-3 text-xs text-ink/60">Your approval limit: {limit === null ? "no limit" : money(limit)}.</p>}
        <ExpenseTable rows={data.open} empty="Nothing awaiting approval or payment." />
      </Card>
      {canRequest && (
        <Card title={domain === "education" ? "Request or record an expense" : "Request or record a medical bill"}>
          {domain === "education" && data.studies.length === 0 ? <p className="text-sm text-ink/70">No open study programme. Add the student first.</p> : (
            <ActionForm action={requestExpense} submitLabel="Save" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <input type="hidden" name="domain" value={domain} />
              {domain === "education" ? (
                <Select label="Student" name="programmeId" id={`${domain}-programme`} required placeholder="Choose..." className="md:col-span-2"
                  options={data.studies.map((s) => ({ value: s.id, label: `${s.title ? s.title + " " : ""}${s.student} · ${s.institution_name}` }))} />
              ) : (
                <>
                  <Select label="Patient" name="personId" id={`${domain}-person`} required placeholder="Choose..."
                    options={data.people.map((x) => ({ value: x.person_id, label: `${x.title ? x.title + " " : ""}${x.name}` }))} />
                  <Select label="Scheme (if covered)" name="schemeId" id={`${domain}-scheme`} placeholder="None"
                    options={data.schemes.map((s) => ({ value: s.id, label: s.name }))} />
                </>
              )}
              <Select label="For" name="category" id={`${domain}-category`} required placeholder="Choose..." options={opts(cats)} />
              <Select label="Who pays" name="paidBy" id={`${domain}-paidBy`} options={opts(payers)} defaultValue="diocese" />
              <Field label="Description" name="description" id={`${domain}-desc`} required className="md:col-span-2"
                placeholder={domain === "education" ? "e.g. Tuition, second semester 2026/27" : "e.g. Inpatient bill, 3 nights (no diagnosis)"} />
              <PartySelect use="welfare_expenses" label="Payee" name="payee" id={`${domain}-payee`} required self={domain === "education" ? "Pay back the student" : "Pay back the patient"} />
              <Field label="Invoice / reference" name="invoiceRef" id={`${domain}-inv`} />
              <Field label="Date of the bill" name="incurredOn" id={`${domain}-date`} type="date" required defaultValue={today} />
              <Select label="Currency" name="currency" id={`${domain}-cur`} options={CURRENCIES.map((c) => ({ value: c, label: c }))} defaultValue="KES" />
              <Field label="Amount" name="amount" id={`${domain}-amount`} required inputMode="decimal" />
              <Field label="Exchange rate (KES per unit)" name="fxRate" id={`${domain}-fx`} inputMode="decimal"
                hint="Only for a foreign currency, e.g. 148.25 for EUR." />
            </ActionForm>
          )}
        </Card>
      )}
      <Card title="Recently closed">
        <ExpenseTable rows={data.recent} empty="Nothing yet." />
      </Card>
    </div>
  );
}
