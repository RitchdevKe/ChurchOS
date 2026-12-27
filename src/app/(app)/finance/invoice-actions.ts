"use server";

import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { settingsAction } from "@/lib/settings/run";
import { UserError, toResult } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { ForbiddenError, assertCan } from "@/lib/rbac/authz";
import { parseMoneyToMinor } from "@/lib/settings/guards";
import { requireContext, type AppContext } from "@/lib/auth/session";
import { withTenant, type Tx } from "@/lib/db";
import { nextDocumentNumber } from "@/lib/accounting/numbering";
import { canOnEntity, type Entity } from "@/lib/accounting/queries";
import { postSourceJournal } from "@/lib/accounting/post-source";
import type { JLine } from "@/lib/collections/posting";
import { todayIn } from "@/lib/fleet/queries";
import { kes } from "@/lib/fleet/catalog";
import { approvalLimit } from "@/lib/welfare/catalog";
import { nearestHolders, notify, resolveNotices, type Notice } from "@/lib/notifications";
import { emailNotices } from "@/lib/notification-mail";
import { isDate, prorate } from "@/lib/finance/calc";
import {
  CONTACT, PAY_APPROVE, PAY_METHODS, PAY_RECORD, RECEIPT_CREATE, SIDES, accountChoices, booksOf, controlAccount, invoiceActions, isSide, listInvoices, listPayments, methodFits, parties,
  paymentActions, type InvoiceRow, type PaymentRow, type Side,
} from "@/lib/finance/invoices";
import type { ActionResult } from "@/components/ActionForm";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const text = (f: FormData, k: string, max = 300) => String(f.get(k) ?? "").trim().slice(0, max);
const PATHS = ["/home", "/approvals", "/finance/receivables", "/finance/payables", "/finance/budgets", "/accounting/journals"];
const base = (side: Side) => SIDES[side].base;

function dateOf(form: FormData, key: string, label: string) {
  const d = text(form, key);
  if (!isDate(d)) throw new UserError(`${label}: enter a date.`);
  return d;
}
function moneyOf(raw: string, label: string) {
  let v: bigint | null;
  try { v = parseMoneyToMinor(raw); } catch (e) { throw new UserError(`${label}: ${(e as Error).message}`); }
  if (v === null || v <= 0n) throw new UserError(`${label}: enter an amount above zero.`);
  return v;
}

async function entityFor(ctx: AppContext, tx: Tx, id: string, permission: string): Promise<Entity> {
  const e = UUID.test(id) ? await booksOf(tx, id) : null;
  if (!e) throw new UserError("Choose the books.");
  if (!canOnEntity(ctx.principal, permission, e)) throw new ForbiddenError(permission);
  return e;
}
const unitOf = (e: { name: string; reporting_org_unit_id: string | null }) => {
  if (!e.reporting_org_unit_id) throw new UserError(`${e.name} has no reporting unit. An administrator sets it under People & records.`);
  return e.reporting_org_unit_id;
};
const booksId = (x: InvoiceRow | PaymentRow) => ({ id: x.financial_entity_id, name: x.entity, reporting_org_unit_id: x.reporting_org_unit_id });

/** Ask the nearest people who may decide. Titles are email subjects: a number, never a name or amount. */
async function ask(ctx: AppContext, tx: Tx, e: { id: string; name: string; reporting_org_unit_id: string | null }, permission: string, exclude: (string | null)[], n: Omit<Notice, "needsAction">) {
  const ids = await nearestHolders(tx, permission, unitOf(e), exclude.filter((x): x is string => !!x), e.id);
  const sent = await notify(tx, ids, { ...n, needsAction: true });
  emailNotices(ctx.tenant.id, sent);
  return sent.length;
}
const tell = async (ctx: AppContext, tx: Tx, userId: string, n: Notice) => { if (userId !== ctx.user.id) emailNotices(ctx.tenant.id, await notify(tx, [userId], n)); };
const aboutInvoice = (r: { id: string; side: Side }) => ({ href: `${base(r.side)}/${r.id}`, entityType: "invoices", entityId: r.id });
const aboutPayment = (id: string) => ({ href: `/finance/payments/${id}`, entityType: "invoice_payments", entityId: id });
const NOBODY = " Nobody else holds the role to approve it yet; an administrator can give someone that role.";

function checkLimit(ctx: AppContext, permission: string, x: { financial_entity_id: string; reporting_org_unit_id: string | null }, amount: bigint) {
  const limit = approvalLimit(ctx.principal.grants, permission, { orgUnitId: x.reporting_org_unit_id ?? "", financialEntityId: x.financial_entity_id });
  if (limit !== null && limit !== undefined && amount > limit) throw new UserError(`${kes(amount)} is above your approval limit of ${kes(limit)}. Someone with a higher limit must approve it.`);
}

/** Post the opposite of a journal, dated on the day of the void, so closed months stay as they were. */
async function mirror(ctx: AppContext, tx: Tx, e: { id: string; name: string }, journalId: string, date: string, module: string, recordId: string, memo: string) {
  const [j] = await tx<{ number: string; journal_date: string }[]>`SELECT number, journal_date::text FROM journals WHERE id = ${journalId}`;
  if (date < j.journal_date) throw new UserError("Date the void on or after the day it was entered in the books.");
  const lines = await tx<{ account_id: string; debit_minor: string; credit_minor: string; fund_id: string | null; org_unit_id: string | null; description: string | null }[]>`
    SELECT account_id, debit_minor::text, credit_minor::text, fund_id, org_unit_id, description FROM journal_lines WHERE journal_id = ${journalId} ORDER BY line_no`;
  return postSourceJournal(tx, { entityId: e.id, entityName: e.name, date, module, recordId, memo, evidence: j.number, userId: ctx.user.id,
    lines: lines.map((l) => ({ accountId: l.account_id, debit: BigInt(l.credit_minor), credit: BigInt(l.debit_minor), fundId: l.fund_id, orgUnitId: l.org_unit_id, description: l.description ?? "" })) });
}

// ---------------------------------------------------------------------------
// Invoices and bills
// ---------------------------------------------------------------------------
const Line = z.object({
  description: z.string().trim().min(2, "Describe each line.").max(200), accountId: z.string().uuid("Choose an account for each line."), fundId: z.string().uuid().or(z.literal("")),
  amount: z.string(), part: z.boolean(), periodFrom: z.string(), periodTo: z.string(), from: z.string(), to: z.string(),
});

export async function createInvoice(side: Side, entityId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  if (!isSide(side)) return { error: "Unknown document." };
  const s = SIDES[side];
  let id: string;
  try {
    const ctx = await requireContext();
    assertCan(ctx.principal, s.create);
    let raw: unknown;
    try { raw = JSON.parse(String(form.get("lines") ?? "")); } catch { throw new UserError("Add at least one line."); }
    const parsed = z.array(Line).min(1, "Add at least one line.").max(30, "Use at most 30 lines.").safeParse(raw);
    if (!parsed.success) throw new UserError(parsed.error.issues[0]?.message ?? "Check the lines.");
    const description = text(form, "description");
    if (description.length < 3) throw new UserError("Say what it is for.");
    const date = dateOf(form, "date", `${s.Doc} date`), due = dateOf(form, "due", "Due date");
    if (due < date) throw new UserError(`The due date cannot be before the ${s.doc} date.`);
    const ref = text(form, "ref", 80) || null, taxRef = text(form, "taxRef", 80) || null;
    if (side === "payable" && !ref) throw new UserError("Enter the invoice number printed on the supplier's invoice.");
    id = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
      const e = await entityFor(ctx, tx, entityId, s.create), unit = unitOf(e);
      if (date > todayIn(ctx.tenant.timezone)) throw new UserError(`The ${s.doc} date cannot be in the future.`);
      const partyId = text(form, "party");
      const [party] = UUID.test(partyId) ? await parties(tx, ctx.principal, side, partyId) : [];
      if (!party) throw new UserError(`Choose a registered ${s.party}.`);
      const [self] = await tx`SELECT 1 FROM registrations WHERE id = ${party.id} AND record_id = ${unit}`;
      if (self && side === "receivable") throw new UserError("These books belong to that unit. Choose who should pay.");
      const allowed = new Set((await accountChoices(tx, e.id, side)).lines.map((a) => a.id));
      const funds = new Set((await tx<{ id: string }[]>`SELECT id FROM funds WHERE financial_entity_id = ${e.id} AND status = 'active'`).map((f) => f.id));
      const lines = parsed.data.map((l, i) => {
        const n = `Line ${i + 1}`;
        if (!allowed.has(l.accountId)) throw new UserError(`${n}: choose an account from the list.`);
        if (l.fundId && !funds.has(l.fundId)) throw new UserError(`${n}: that fund belongs to other books.`);
        const full = moneyOf(l.amount, n);
        if (!l.part) return { ...l, amount: full, full: null as bigint | null };
        const p = prorate({ full, periodFrom: l.periodFrom, periodTo: l.periodTo, from: l.from, to: l.to });
        if ("error" in p) throw new UserError(`${n}: ${p.error}`);
        return { ...l, amount: p.amount, full };
      });
      const total = lines.reduce((a, l) => a + l.amount, 0n);
      if (ref && side === "payable") {
        const [dup] = await tx<{ number: string }[]>`SELECT number FROM invoices WHERE side = 'payable' AND party_id = ${party.id} AND lower(external_ref) = lower(${ref}) AND status IN ('submitted','approved')`;
        if (dup) throw new UserError(`Invoice ${ref} from ${party.name} is already entered as ${dup.number}.`);
      }
      const requestId = side === "payable" ? text(form, "requestId") : "";
      if (requestId) {
        const [r] = UUID.test(requestId) ? await tx<{ used: boolean }[]>`
          SELECT EXISTS (SELECT 1 FROM invoices i WHERE i.expense_request_id = r.id AND i.status IN ('submitted','approved')) AS used
            FROM expense_requests r JOIN expense_budgets b ON b.id = r.budget_id WHERE r.id = ${requestId} AND r.withdrawn_at IS NULL AND b.financial_entity_id = ${e.id}` : [];
        if (!r) throw new UserError("Choose a spending request from these books.");
        if (r.used) throw new UserError("That spending request already has a bill.");
      }
      const number = await nextDocumentNumber(tx, side === "receivable" ? "sales_invoice" : "supplier_bill", s.prefix, date, e.code.replace(/^FE-/, ""));
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO invoices (tenant_id, side, number, financial_entity_id, party_id, party_name, document_date, due_date, external_ref, tax_ref, description, total_minor, expense_request_id, created_by)
        VALUES (app_tenant_id(), ${side}, ${number}, ${e.id}, ${party.id}, ${party.name}, ${date}, ${due}, ${ref}, ${taxRef}, ${description}, ${total.toString()}, ${requestId || null}, ${ctx.user.id}) RETURNING id`;
      for (const [i, l] of lines.entries()) {
        const part = l.full !== null;
        await tx`INSERT INTO invoice_lines (tenant_id, financial_entity_id, invoice_id, line_no, description, account_id, fund_id, amount_minor, full_minor, period_from, period_to, charged_from, charged_to)
                 VALUES (app_tenant_id(), ${e.id}, ${row.id}, ${i + 1}, ${l.description}, ${l.accountId}, ${l.fundId || null}, ${l.amount.toString()}, ${l.full?.toString() ?? null},
                         ${part ? l.periodFrom : null}, ${part ? l.periodTo : null}, ${part ? l.from : null}, ${part ? l.to : null})`;
      }
      await audit(tx, { action: `${s.create.replace(".create", "")}.create`, entityType: "invoices", entityId: row.id, actorUserId: ctx.user.id, details: { number, total_minor: total.toString(), party: party.id } });
      await ask(ctx, tx, e, s.decide, [ctx.user.id], { ...aboutInvoice({ id: row.id, side }), title: `${s.Doc} ${number} needs your approval`, body: `${party.name}, ${kes(total)}` });
      return row.id;
    });
  } catch (e) {
    unstable_rethrow(e);
    return toResult(e);
  }
  redirect(`${s.base}/${id}`);
}

async function invoiceStep(id: string, permission: (r: Side) => string, action: keyof ReturnType<typeof invoiceActions>, fn: (ctx: AppContext, tx: Tx, r: InvoiceRow) => Promise<string>): Promise<ActionResult> {
  if (!UUID.test(id)) return { error: "That document does not exist." };
  try {
    const ctx = await requireContext();
    const side = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => (await tx<{ side: Side }[]>`SELECT side FROM invoices WHERE id = ${id}`)[0]?.side);
    if (!side) return { error: "That document does not exist." };
    return await settingsAction(permission(side), [...PATHS, `${base(side)}/${id}`], async (ctx, tx) => {
      await tx`SELECT 1 FROM invoices WHERE id = ${id} FOR UPDATE`;
      const [r] = await listInvoices(tx, ctx.principal, { id });
      if (!r) throw new UserError("That document does not exist.");
      if (!invoiceActions(ctx.principal, r)[action]) {
        if (action === "decide" && r.status === "submitted" && r.created_by === ctx.user.id) throw new UserError(`You entered this ${SIDES[side].doc}, so another person must approve it.`);
        if (action === "decide" && r.status !== "submitted") throw new UserError(`This ${SIDES[side].doc} has already been decided.`);
        if (action === "void" && r.paid + r.pending > 0n) throw new UserError("Void its payments first.");
        throw new ForbiddenError(permission(side));
      }
      return fn(ctx, tx, r);
    });
  } catch (e) { return toResult(e); }
}

/** Approving also enters it in the books: customers owe us (receivable), or we owe the supplier (payable). */
export async function approveInvoice(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  return invoiceStep(id, (s) => SIDES[s].decide, "decide", async (ctx, tx, r) => {
    const s = SIDES[r.side];
    checkLimit(ctx, s.decide, r, r.total);
    const control = await controlAccount(tx, r.financial_entity_id, r.side);
    if (!control) throw new UserError(`${r.entity} does not say which account holds ${r.side === "receivable" ? "what customers owe" : "what is owed to suppliers"}. The accountant sets it under Accounts > Chart of accounts > Posting mappings.`);
    const own = await tx<{ account_id: string; fund_id: string | null; amount: string; description: string }[]>`
      SELECT account_id, fund_id, amount_minor::text AS amount, description FROM invoice_lines WHERE invoice_id = ${id} ORDER BY line_no`;
    const out = r.side === "receivable", unit = r.reporting_org_unit_id!;
    const lines: JLine[] = own.map((l) => ({ accountId: l.account_id, debit: out ? 0n : BigInt(l.amount), credit: out ? BigInt(l.amount) : 0n, fundId: l.fund_id, orgUnitId: unit, description: l.description }));
    const ctl: JLine = { accountId: control, debit: out ? r.total : 0n, credit: out ? 0n : r.total, fundId: null, orgUnitId: unit, description: r.party_name };
    const j = await postSourceJournal(tx, { entityId: r.financial_entity_id, entityName: r.entity, date: r.document_date, module: s.module, recordId: id,
      memo: `${s.Doc} ${r.number}: ${r.party_name}, ${r.description}`, evidence: r.external_ref ?? r.number, lines: out ? [ctl, ...lines] : [...lines, ctl], userId: ctx.user.id });
    await tx`UPDATE invoices SET status = 'approved', decided_by = ${ctx.user.id}, decided_at = now(), decision_note = ${text(form, "note") || null}, control_account_id = ${control}, journal_id = ${j.id} WHERE id = ${id}`;
    await audit(tx, { action: s.decide, entityType: "invoices", entityId: id, actorUserId: ctx.user.id, details: { number: r.number, total_minor: r.total.toString(), journal: j.number } });
    await resolveNotices(tx, "invoices", id);
    await tell(ctx, tx, r.created_by, { ...aboutInvoice(r), title: `${s.Doc} ${r.number} was approved` });
    return `${s.Doc} approved and entered in the books as ${j.number}.`;
  });
}

export async function rejectInvoice(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = text(form, "note");
  if (note.length < 3) return { error: "Say why, so it can be corrected." };
  return invoiceStep(id, (s) => SIDES[s].decide, "decide", async (ctx, tx, r) => {
    await tx`UPDATE invoices SET status = 'rejected', decided_by = ${ctx.user.id}, decided_at = now(), decision_note = ${note} WHERE id = ${id}`;
    await audit(tx, { action: `finance.${r.side}.reject`, entityType: "invoices", entityId: id, actorUserId: ctx.user.id, details: { number: r.number, note } });
    await resolveNotices(tx, "invoices", id);
    await tell(ctx, tx, r.created_by, { ...aboutInvoice(r), title: `${SIDES[r.side].Doc} ${r.number} was rejected`, body: note });
    return "Rejected. The person who entered it has been told why.";
  });
}

export async function withdrawInvoice(id: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return invoiceStep(id, (s) => SIDES[s].create, "withdraw", async (ctx, tx, r) => {
    await tx`UPDATE invoices SET status = 'withdrawn' WHERE id = ${id}`;
    await audit(tx, { action: `finance.${r.side}.withdraw`, entityType: "invoices", entityId: id, actorUserId: ctx.user.id, details: { number: r.number } });
    await resolveNotices(tx, "invoices", id);
    return "Withdrawn.";
  });
}

export async function voidInvoice(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const reason = text(form, "reason");
  if (reason.length < 3) return { error: "Give the reason." };
  return invoiceStep(id, (s) => SIDES[s].decide, "void", async (ctx, tx, r) => {
    const s = SIDES[r.side];
    const j = await mirror(ctx, tx, booksId(r), r.journal_id!, dateOf(form, "date", "Date"), s.module, id, `${s.Doc} ${r.number} voided: ${reason}`);
    await tx`UPDATE invoices SET status = 'void', voided_by = ${ctx.user.id}, voided_at = now(), void_reason = ${reason}, void_journal_id = ${j.id} WHERE id = ${id}`;
    await audit(tx, { action: `finance.${r.side}.void`, entityType: "invoices", entityId: id, actorUserId: ctx.user.id, details: { number: r.number, reason, journal: j.number } });
    await tell(ctx, tx, r.created_by, { ...aboutInvoice(r), title: `${s.Doc} ${r.number} was voided`, body: reason });
    return `Voided. The books were corrected by ${j.number}.`;
  });
}

export async function addFollowUp(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  return invoiceStep(id, () => SIDES.receivable.create, "chase", async (ctx, tx, r) => {
    const on = dateOf(form, "on", "Date"), how = text(form, "how"), note = text(form, "note", 500), promised = text(form, "promised") || null;
    if (on > todayIn(ctx.tenant.timezone)) throw new UserError("Record contact once it has happened.");
    if (!(how in CONTACT)) throw new UserError("Choose how you contacted them.");
    if (note.length < 3) throw new UserError("Write what was said.");
    if (promised && (!isDate(promised) || promised < on)) throw new UserError("Check the date they promised to pay.");
    await tx`INSERT INTO invoice_followups (tenant_id, invoice_id, contacted_on, how, note, promised_on, created_by) VALUES (app_tenant_id(), ${id}, ${on}, ${how}, ${note}, ${promised}, ${ctx.user.id})`;
    await audit(tx, { action: "finance.receivable.follow_up", entityType: "invoices", entityId: id, actorUserId: ctx.user.id, details: { number: r.number, how, promised_on: promised } });
    return "Saved.";
  });
}

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------
/** Insert a payment and what it settles. The database refuses more than an invoice's balance. */
async function insertPayment(ctx: AppContext, tx: Tx, e: Entity, v: { side: Side; kind: "payment" | "write_off"; partyId: string; partyName: string; accountId: string; method: string | null; reference: string | null;
  note: string | null; parts: { id: string; amount: bigint }[]; date: string }) {
  const amount = v.parts.reduce((a, x) => a + x.amount, 0n);
  const number = await nextDocumentNumber(tx, v.side === "receivable" ? "customer_receipt" : "supplier_payment", SIDES[v.side].payPrefix, v.date, e.code.replace(/^FE-/, ""));
  const [row] = await tx<{ id: string }[]>`
    INSERT INTO invoice_payments (tenant_id, side, kind, number, financial_entity_id, party_id, party_name, amount_minor, account_id, method, reference, note, created_by)
    VALUES (app_tenant_id(), ${v.side}, ${v.kind}, ${number}, ${e.id}, ${v.partyId}, ${v.partyName}, ${amount.toString()}, ${v.accountId}, ${v.method}, ${v.reference}, ${v.note}, ${ctx.user.id}) RETURNING id`;
  for (const x of v.parts) await tx`INSERT INTO invoice_payment_lines (tenant_id, financial_entity_id, payment_id, invoice_id, amount_minor) VALUES (app_tenant_id(), ${e.id}, ${row.id}, ${x.id}, ${x.amount.toString()})`;
  return { id: row.id, number, amount };
}

/** Enter a payment in the books against the accounts its invoices were posted to. */
async function postPayment(ctx: AppContext, tx: Tx, y: PaymentRow, date: string, reference: string | null) {
  const controls = await tx<{ id: string; amount: string }[]>`
    SELECT i.control_account_id AS id, sum(l.amount_minor)::text AS amount FROM invoice_payment_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.payment_id = ${y.id} GROUP BY 1`;
  const amount = BigInt(y.amount_minor), unit = y.reporting_org_unit_id!, inward = y.side === "receivable";
  const money: JLine = { accountId: y.account_id, debit: inward ? amount : 0n, credit: inward ? 0n : amount, fundId: null, orgUnitId: unit, description: y.kind === "write_off" ? "Debt written off" : `Payment ${y.number}` };
  const owed: JLine[] = controls.map((c) => ({ accountId: c.id, debit: inward ? 0n : BigInt(c.amount), credit: inward ? BigInt(c.amount) : 0n, fundId: null, orgUnitId: unit, description: y.party_name }));
  return postSourceJournal(tx, { entityId: y.financial_entity_id, entityName: y.entity, date, module: SIDES[y.side].module, recordId: y.id,
    memo: `${y.kind === "write_off" ? "Write-off" : inward ? "Received" : "Paid"} ${y.number}: ${y.party_name}`, evidence: reference, lines: inward ? [money, ...owed] : [...owed, money], userId: ctx.user.id });
}
async function noDuplicate(tx: Tx, accountId: string, method: string, reference: string) {
  const [dup] = await tx<{ number: string }[]>`SELECT number FROM invoice_payments WHERE account_id = ${accountId} AND method = ${method} AND lower(reference) = lower(${reference}) AND status = 'paid' AND kind = 'payment'`;
  if (dup) throw new UserError(`Reference ${reference} is already recorded as ${dup.number}.`);
}
const load = async (ctx: AppContext, tx: Tx, id: string) => (await listPayments(tx, ctx.principal, { id }))[0];

/**
 * Receivable: money already received, recorded at once. Payable: a request to pay, which a third
 * person approves before anyone records it as paid. Amounts arrive as amt[<invoice id>].
 */
export async function createPayment(side: Side, entityId: string, partyId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  if (!isSide(side)) return { error: "Unknown payment." };
  const perm = side === "receivable" ? RECEIPT_CREATE : SIDES.payable.create;
  return settingsAction(perm, [...PATHS, "/finance/accounts", ...[...form.keys()].flatMap((k) => { const m = /^amt\[([0-9a-f-]{36})\]$/i.exec(k); return m ? [`${base(side)}/${m[1]}`] : []; })], async (ctx, tx) => {
    const e = await entityFor(ctx, tx, entityId, perm); unitOf(e);
    const today = todayIn(ctx.tenant.timezone), parts: { id: string; amount: bigint }[] = [];
    const open = new Map((await listInvoices(tx, ctx.principal, { side, entityId: e.id, partyId, status: "approved" })).map((r) => [r.id, r]));
    let name = "";
    for (const [k, v] of form.entries()) {
      const m = /^amt\[(.+)\]$/.exec(k);
      if (!m || !String(v).trim() || /^0*(\.0*)?$/.test(String(v).trim())) continue;
      const r = open.get(m[1]);
      if (!r) throw new UserError("Choose approved invoices from the list.");
      const amount = moneyOf(String(v), r.number), left = r.balance - r.pending;
      if (amount > left) throw new UserError(`${r.number}: that is more than the ${kes(left)} left to pay.`);
      name = r.party_name; parts.push({ id: r.id, amount });
    }
    if (!parts.length) throw new UserError("Enter an amount against at least one invoice.");
    const accountId = text(form, "account");
    const account = (await accountChoices(tx, e.id, side)).money.find((a) => a.id === accountId);
    if (!account) throw new UserError("Choose the bank, cash or M-Pesa account.");
    const method = text(form, "method");
    if (!(method in PAY_METHODS)) throw new UserError("Choose how it is paid.");
    if (!methodFits(method, account.subtype)) throw new UserError(`${PAY_METHODS[method]} does not match ${account.name}. Choose another account or method.`);
    const note = text(form, "note") || null;
    if (side === "payable") {
      const p = await insertPayment(ctx, tx, e, { side, kind: "payment", partyId, partyName: name, accountId, method, reference: null, note, parts, date: today });
      const y = await load(ctx, tx, p.id);
      await audit(tx, { action: "finance.payable.request_payment", entityType: "invoice_payments", entityId: p.id, actorUserId: ctx.user.id, details: { number: p.number, amount_minor: p.amount.toString() } });
      const told = await ask(ctx, tx, e, PAY_APPROVE, [ctx.user.id, ...y.involved], { ...aboutPayment(p.id), title: `Payment ${p.number} needs your approval`, body: `${name}, ${kes(p.amount)}` });
      return `Payment ${p.number} of ${kes(p.amount)} sent for approval.${told ? "" : NOBODY}`;
    }
    const paidOn = dateOf(form, "paidOn", "Date received"), reference = text(form, "reference", 80);
    if (paidOn > today) throw new UserError("Record money once it has arrived; the date cannot be in the future.");
    if (parts.some((x) => paidOn < open.get(x.id)!.document_date)) throw new UserError("The money cannot arrive before the invoice was made.");
    if (reference.length < 2) throw new UserError("Enter the receipt, cheque or transaction number.");
    await noDuplicate(tx, accountId, method, reference);
    const p = await insertPayment(ctx, tx, e, { side, kind: "payment", partyId, partyName: name, accountId, method, reference, note, parts, date: paidOn });
    const j = await postPayment(ctx, tx, await load(ctx, tx, p.id), paidOn, reference);
    await tx`UPDATE invoice_payments SET status = 'paid', paid_on = ${paidOn}, paid_by = ${ctx.user.id}, paid_at = now(), journal_id = ${j.id} WHERE id = ${p.id}`;
    await audit(tx, { action: RECEIPT_CREATE, entityType: "invoice_payments", entityId: p.id, actorUserId: ctx.user.id, details: { number: p.number, amount_minor: p.amount.toString(), reference, journal: j.number } });
    return `${kes(p.amount)} recorded as ${p.number} and entered in the books.`;
  });
}

export async function requestWriteOff(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  return invoiceStep(id, () => SIDES.receivable.create, "writeOff", async (ctx, tx, r) => {
    const amount = moneyOf(text(form, "amount"), "Amount"), left = r.balance - r.pending, note = text(form, "note");
    if (amount > left) throw new UserError(`That is more than the ${kes(left)} still owed.`);
    if (note.length < 3) throw new UserError("Say why this debt will not be paid.");
    const e = (await booksOf(tx, r.financial_entity_id))!, accountId = text(form, "account");
    if (!(await accountChoices(tx, e.id, "receivable")).expenses.some((a) => a.id === accountId)) throw new UserError("Choose the expense account.");
    const p = await insertPayment(ctx, tx, e, { side: "receivable", kind: "write_off", partyId: r.party_id, partyName: r.party_name, accountId, method: null, reference: null, note,
      parts: [{ id, amount }], date: todayIn(ctx.tenant.timezone) });
    await audit(tx, { action: "finance.receivable.request_write_off", entityType: "invoice_payments", entityId: p.id, actorUserId: ctx.user.id, details: { number: p.number, amount_minor: amount.toString(), note } });
    const told = await ask(ctx, tx, e, SIDES.receivable.decide, [ctx.user.id], { ...aboutPayment(p.id), title: `Write-off ${p.number} needs your approval`, body: `${r.party_name}, ${kes(amount)}` });
    return `Write-off sent for approval.${told ? "" : NOBODY}`;
  });
}

async function paymentStep(id: string, action: keyof ReturnType<typeof paymentActions>, fn: (ctx: AppContext, tx: Tx, y: PaymentRow) => Promise<string>): Promise<ActionResult> {
  if (!UUID.test(id)) return { error: "That payment does not exist." };
  try {
    const ctx = await requireContext();
    const x = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => load(ctx, tx, id));
    if (!x) return { error: "That payment does not exist." };
    const perm = action === "record" ? PAY_RECORD : action === "withdraw" ? SIDES[x.side].create : x.side === "payable" ? PAY_APPROVE : SIDES.receivable.decide;
    return await settingsAction(perm, [...PATHS, `/finance/payments/${id}`, ...x.invoices.map((i) => `${base(x.side)}/${i.id}`)], async (ctx, tx) => {
      await tx`SELECT 1 FROM invoice_payments WHERE id = ${id} FOR UPDATE`;
      const y = await load(ctx, tx, id);
      if (!paymentActions(ctx.principal, y)[action]) {
        if (action === "decide" && y.status === "requested" && y.involved.includes(ctx.user.id)) throw new UserError("You entered or approved the bill, so another person must approve its payment.");
        if (action === "decide" && y.status === "requested" && y.created_by === ctx.user.id) throw new UserError("You asked for this payment, so another person must approve it.");
        if (action === "record" && y.decided_by === ctx.user.id) throw new UserError("You approved this payment, so another person records it.");
        if (["rejected", "withdrawn", "void"].includes(y.status)) throw new UserError("This payment is already closed.");
        throw new ForbiddenError(perm);
      }
      return fn(ctx, tx, y);
    });
  } catch (e) { return toResult(e); }
}

export async function approvePayment(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  return paymentStep(id, "decide", async (ctx, tx, y) => {
    const perm = y.side === "payable" ? PAY_APPROVE : SIDES.receivable.decide, note = text(form, "note") || null;
    checkLimit(ctx, perm, y, BigInt(y.amount_minor));
    await resolveNotices(tx, "invoice_payments", id);
    if (y.kind === "write_off") {
      const today = todayIn(ctx.tenant.timezone), j = await postPayment(ctx, tx, y, today, y.invoices[0]?.number ?? null);
      await tx`UPDATE invoice_payments SET status = 'paid', decided_by = ${ctx.user.id}, decided_at = now(), decision_note = ${note}, paid_on = ${today}, paid_by = ${ctx.user.id}, paid_at = now(), journal_id = ${j.id} WHERE id = ${id}`;
      await audit(tx, { action: "finance.receivable.write_off", entityType: "invoice_payments", entityId: id, actorUserId: ctx.user.id, details: { number: y.number, amount_minor: y.amount_minor, journal: j.number } });
      await tell(ctx, tx, y.created_by, { ...aboutPayment(id), title: `Write-off ${y.number} was approved` });
      return `Debt written off in the books as ${j.number}.`;
    }
    await tx`UPDATE invoice_payments SET status = 'approved', decided_by = ${ctx.user.id}, decided_at = now(), decision_note = ${note} WHERE id = ${id}`;
    await audit(tx, { action: PAY_APPROVE, entityType: "invoice_payments", entityId: id, actorUserId: ctx.user.id, details: { number: y.number, amount_minor: y.amount_minor } });
    await ask(ctx, tx, booksId(y), PAY_RECORD, [ctx.user.id], { ...aboutPayment(id), title: `Payment ${y.number} is approved: pay it and record it` });
    return "Approved. Once the money has been sent, someone else records it.";
  });
}

export async function rejectPayment(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = text(form, "note");
  if (note.length < 3) return { error: "Say why." };
  return paymentStep(id, "decide", async (ctx, tx, y) => {
    await tx`UPDATE invoice_payments SET status = 'rejected', decided_by = ${ctx.user.id}, decided_at = now(), decision_note = ${note} WHERE id = ${id}`;
    await audit(tx, { action: `finance.${y.side}.reject_payment`, entityType: "invoice_payments", entityId: id, actorUserId: ctx.user.id, details: { number: y.number, note } });
    await resolveNotices(tx, "invoice_payments", id);
    await tell(ctx, tx, y.created_by, { ...aboutPayment(id), title: `Payment ${y.number} was rejected`, body: note });
    return "Rejected.";
  });
}

export async function withdrawPayment(id: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return paymentStep(id, "withdraw", async (ctx, tx, y) => {
    await tx`UPDATE invoice_payments SET status = 'withdrawn' WHERE id = ${id}`;
    await audit(tx, { action: `finance.${y.side}.withdraw_payment`, entityType: "invoice_payments", entityId: id, actorUserId: ctx.user.id, details: { number: y.number } });
    await resolveNotices(tx, "invoice_payments", id);
    return "Withdrawn.";
  });
}

/** An approved payment has been made at the bank: record it and enter it in the books. */
export async function recordPaid(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  return paymentStep(id, "record", async (ctx, tx, y) => {
    const paidOn = dateOf(form, "paidOn", "Date paid"), method = text(form, "method"), reference = text(form, "reference", 80);
    if (paidOn > todayIn(ctx.tenant.timezone)) throw new UserError("Record a payment once it has been made; the date cannot be in the future.");
    if (!(method in PAY_METHODS)) throw new UserError("Choose how it was paid.");
    const [account] = await tx<{ name: string; subtype: string }[]>`SELECT name, subtype FROM ledger_accounts WHERE id = ${y.account_id}`;
    if (!methodFits(method, account.subtype)) throw new UserError(`${PAY_METHODS[method]} does not match ${account.name}, the account that was approved.`);
    if (reference.length < 2) throw new UserError("Enter the cheque or transaction number.");
    await noDuplicate(tx, y.account_id, method, reference);
    const j = await postPayment(ctx, tx, y, paidOn, reference);
    await tx`UPDATE invoice_payments SET status = 'paid', method = ${method}, reference = ${reference}, paid_on = ${paidOn}, paid_by = ${ctx.user.id}, paid_at = now(), journal_id = ${j.id} WHERE id = ${id}`;
    await audit(tx, { action: PAY_RECORD, entityType: "invoice_payments", entityId: id, actorUserId: ctx.user.id, details: { number: y.number, amount_minor: y.amount_minor, reference, journal: j.number } });
    await resolveNotices(tx, "invoice_payments", id);
    await tell(ctx, tx, y.created_by, { ...aboutPayment(id), title: `Payment ${y.number} was paid` });
    return `Recorded and entered in the books as ${j.number}.`;
  });
}

export async function voidPayment(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const reason = text(form, "reason");
  if (reason.length < 3) return { error: "Give the reason." };
  return paymentStep(id, "void", async (ctx, tx, y) => {
    const j = await mirror(ctx, tx, booksId(y), y.journal_id!, dateOf(form, "date", "Date"), SIDES[y.side].module, id, `Payment ${y.number} voided: ${reason}`);
    await tx`UPDATE invoice_payments SET status = 'void', voided_by = ${ctx.user.id}, voided_at = now(), void_reason = ${reason}, void_journal_id = ${j.id} WHERE id = ${id}`;
    await audit(tx, { action: `finance.${y.side}.void_payment`, entityType: "invoice_payments", entityId: id, actorUserId: ctx.user.id, details: { number: y.number, reason, journal: j.number } });
    await tell(ctx, tx, y.created_by, { ...aboutPayment(id), title: `Payment ${y.number} was voided`, body: reason });
    return `Voided. The invoice is owing again, and ${j.number} corrects the books.`;
  });
}
