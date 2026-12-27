import type { Tx } from "@/lib/db";
import { can, entityFilter, type Principal } from "@/lib/rbac/authz";
import { canOnEntity, type Entity } from "@/lib/accounting/queries";
import type { Approval } from "@/lib/approvals";

export type Side = "receivable" | "payable";
type Tone = "mint" | "ocean" | "amber" | "grey";

/** Words, links and permissions for each side. */
export const SIDES = {
  receivable: { base: "/finance/receivables", doc: "invoice", Doc: "Invoice", party: "customer", Party: "Customer", prefix: "INV", payPrefix: "RCT", module: "receivables",
    view: "finance.receivable.view", create: "finance.receivable.create", decide: "finance.receivable.approve" },
  payable: { base: "/finance/payables", doc: "bill", Doc: "Bill", party: "supplier", Party: "Supplier", prefix: "BIL", payPrefix: "PAY", module: "payables",
    view: "finance.payable.view", create: "finance.payable.create", decide: "finance.payable.verify" },
} as const;
export const RECEIPT_CREATE = "finance.receipt.create", PAY_APPROVE = "finance.payable.approve", PAY_RECORD = "finance.payable.pay";
export const isSide = (s: string): s is Side => s === "receivable" || s === "payable";

export const PAY_METHODS: Record<string, string> = { bank_transfer: "Bank transfer", mpesa: "M-Pesa", cheque: "Cheque", cash: "Cash" };
/** Money sent by transfer or cheque reaches a bank; M-Pesa a paybill or a bank; cash is kept or banked. */
const LANDS: Record<string, string[]> = { bank_transfer: ["bank"], cheque: ["bank"], mpesa: ["mobile_money", "bank"], cash: ["cash", "bank"] };
export const methodFits = (method: string, subtype: string) => LANDS[method]?.includes(subtype) ?? false;
export const CONTACT: Record<string, string> = { call: "Phone call", message: "Message", email: "Email", letter: "Letter", visit: "Visit" };
export const PAY_STATUS: Record<string, { label: string; tone: Tone }> = {
  requested: { label: "Waiting for approval", tone: "amber" }, approved: { label: "Approved, not yet paid", tone: "ocean" }, paid: { label: "Paid", tone: "mint" },
  rejected: { label: "Rejected", tone: "grey" }, withdrawn: { label: "Withdrawn", tone: "grey" }, void: { label: "Void", tone: "grey" },
};

export type InvoiceRow = {
  id: string; side: Side; number: string; financial_entity_id: string; entity: string; reporting_org_unit_id: string | null; party_id: string; party_name: string;
  document_date: string; due_date: string; external_ref: string | null; tax_ref: string | null; description: string; expense_request_id: string | null; status: string;
  created_by: string; creator: string; created_at: Date; decided_by: string | null; decider: string | null; decided_at: Date | null; decision_note: string | null;
  journal_id: string | null; void_journal_id: string | null; voider: string | null; voided_at: Date | null; void_reason: string | null;
  total: bigint; paid: bigint; pending: bigint; balance: bigint;
};

/** Where an invoice stands, in words. */
export function invoiceState(r: Pick<InvoiceRow, "status" | "due_date" | "balance" | "paid" | "side">, today: string): { label: string; tone: Tone } {
  if (r.status === "submitted") return { label: "Waiting for approval", tone: "amber" };
  if (r.status !== "approved") return { label: { rejected: "Rejected", withdrawn: "Withdrawn", void: "Void" }[r.status] ?? r.status, tone: "grey" };
  if (r.balance === 0n) return { label: "Paid in full", tone: "mint" };
  if (r.due_date < today) return { label: "Overdue", tone: "amber" };
  return r.paid > 0n ? { label: "Part paid", tone: "ocean" } : { label: r.side === "payable" ? "To pay" : "Owing", tone: "ocean" };
}

type Opts = { side?: Side; id?: string; entityId?: string; partyId?: string; status?: string; limit?: number };
/** Invoices or bills in the person's scope. `balance` counts money recorded as paid; `pending` is asked for but not yet paid. */
export async function listInvoices(tx: Tx, p: Principal, o: Opts): Promise<InvoiceRow[]> {
  const r = entityFilter(p, SIDES.receivable.view), b = entityFilter(p, SIDES.payable.view);
  const rows = await tx<(Omit<InvoiceRow, "total" | "paid" | "pending" | "balance"> & { total: string; paid: string; pending: string })[]>`
    SELECT i.id, i.side, i.number, i.financial_entity_id, e.name AS entity, e.reporting_org_unit_id, i.party_id, i.party_name, i.document_date::text, i.due_date::text,
           i.external_ref, i.tax_ref, i.description, i.expense_request_id, i.status, i.created_by, c.display_name AS creator, i.created_at, i.decided_by, d.display_name AS decider,
           i.decided_at, i.decision_note, i.journal_id, i.void_journal_id, v.display_name AS voider, i.voided_at, i.void_reason, i.total_minor::text AS total,
           coalesce(x.paid, 0)::text AS paid, coalesce(x.pending, 0)::text AS pending
      FROM invoices i JOIN financial_entities e ON e.id = i.financial_entity_id JOIN users c ON c.id = i.created_by
      LEFT JOIN users d ON d.id = i.decided_by LEFT JOIN users v ON v.id = i.voided_by
      LEFT JOIN LATERAL (SELECT sum(l.amount_minor) FILTER (WHERE y.status = 'paid') AS paid, sum(l.amount_minor) FILTER (WHERE y.status IN ('requested','approved')) AS pending
                           FROM invoice_payment_lines l JOIN invoice_payments y ON y.id = l.payment_id WHERE l.invoice_id = i.id) x ON true
     WHERE ((i.side = 'receivable' AND (${r.all} OR e.reporting_org_unit_id = ANY(${r.units}::uuid[]) OR e.id = ANY(${r.entities}::uuid[])))
         OR (i.side = 'payable' AND (${b.all} OR e.reporting_org_unit_id = ANY(${b.units}::uuid[]) OR e.id = ANY(${b.entities}::uuid[]))))
       AND (${o.side ?? null}::text IS NULL OR i.side = ${o.side ?? null}::text)
       AND (${o.id ?? null}::uuid IS NULL OR i.id = ${o.id ?? null}::uuid)
       AND (${o.entityId ?? null}::uuid IS NULL OR e.id = ${o.entityId ?? null}::uuid)
       AND (${o.partyId ?? null}::uuid IS NULL OR i.party_id = ${o.partyId ?? null}::uuid)
       AND (${o.status ?? null}::text IS NULL OR i.status = ${o.status ?? null}::text)
     ORDER BY (i.status = 'submitted') DESC, i.document_date DESC, i.number DESC LIMIT ${o.limit ?? 1000}`;
  return rows.map((x) => {
    const total = BigInt(x.total), paid = BigInt(x.paid), pending = BigInt(x.pending);
    return { ...x, total, paid, pending, balance: x.status === "approved" ? total - paid : 0n };
  });
}

export type InvoiceLine = {
  id: string; line_no: number; description: string; account_id: string; account: string; account_type: string; fund_id: string | null; fund: string | null; amount_minor: string;
  full_minor: string | null; period_from: string | null; period_to: string | null; charged_from: string | null; charged_to: string | null;
};
export const invoiceLines = (tx: Tx, invoiceId: string) => tx<InvoiceLine[]>`
  SELECT l.id, l.line_no, l.description, l.account_id, a.code || ' ' || a.name AS account, a.account_type, l.fund_id, f.name AS fund, l.amount_minor::text, l.full_minor::text,
         l.period_from::text, l.period_to::text, l.charged_from::text, l.charged_to::text
    FROM invoice_lines l JOIN ledger_accounts a ON a.id = l.account_id LEFT JOIN funds f ON f.id = l.fund_id WHERE l.invoice_id = ${invoiceId} ORDER BY l.line_no`;

export type PaymentRow = {
  id: string; side: Side; kind: string; number: string; financial_entity_id: string; entity: string; reporting_org_unit_id: string | null; party_id: string; party_name: string;
  amount_minor: string; account_id: string; account: string; method: string | null; reference: string | null; paid_on: string | null; note: string | null; status: string;
  created_by: string; creator: string; created_at: Date; decided_by: string | null; decider: string | null; decided_at: Date | null; decision_note: string | null;
  paid_by: string | null; payer: string | null; journal_id: string | null; void_journal_id: string | null; voider: string | null; void_reason: string | null; voided_at: Date | null;
  invoices: { id: string; number: string; amount: string }[]; involved: string[];
};
/** Payments in scope. `involved`: everyone who entered or approved a bill it settles, who cannot also approve the payment. */
export async function listPayments(tx: Tx, p: Principal, o: { side?: Side; id?: string; partyId?: string; entityId?: string; invoiceId?: string; status?: string[]; limit?: number }) {
  const r = entityFilter(p, SIDES.receivable.view), b = entityFilter(p, SIDES.payable.view);
  return tx<PaymentRow[]>`
    SELECT y.id, y.side, y.kind, y.number, y.financial_entity_id, e.name AS entity, e.reporting_org_unit_id, y.party_id, y.party_name, y.amount_minor::text, y.account_id,
           a.code || ' ' || a.name AS account, y.method, y.reference, y.paid_on::text, y.note, y.status, y.created_by, c.display_name AS creator, y.created_at,
           y.decided_by, d.display_name AS decider, y.decided_at, y.decision_note, y.paid_by, w.display_name AS payer, y.journal_id, y.void_journal_id,
           v.display_name AS voider, y.void_reason, y.voided_at,
           (SELECT coalesce(json_agg(json_build_object('id', i.id, 'number', i.number, 'amount', l.amount_minor::text) ORDER BY i.number), '[]')
              FROM invoice_payment_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.payment_id = y.id) AS invoices,
           (SELECT coalesce(array_agg(DISTINCT z.u::text), '{}') FROM invoice_payment_lines l JOIN invoices i ON i.id = l.invoice_id,
              LATERAL (VALUES (i.created_by), (i.decided_by)) z(u) WHERE l.payment_id = y.id AND z.u IS NOT NULL) AS involved
      FROM invoice_payments y JOIN financial_entities e ON e.id = y.financial_entity_id JOIN ledger_accounts a ON a.id = y.account_id JOIN users c ON c.id = y.created_by
      LEFT JOIN users d ON d.id = y.decided_by LEFT JOIN users w ON w.id = y.paid_by LEFT JOIN users v ON v.id = y.voided_by
     WHERE ((y.side = 'receivable' AND (${r.all} OR e.reporting_org_unit_id = ANY(${r.units}::uuid[]) OR e.id = ANY(${r.entities}::uuid[])))
         OR (y.side = 'payable' AND (${b.all} OR e.reporting_org_unit_id = ANY(${b.units}::uuid[]) OR e.id = ANY(${b.entities}::uuid[]))))
       AND (${o.side ?? null}::text IS NULL OR y.side = ${o.side ?? null}::text)
       AND (${o.id ?? null}::uuid IS NULL OR y.id = ${o.id ?? null}::uuid)
       AND (${o.partyId ?? null}::uuid IS NULL OR y.party_id = ${o.partyId ?? null}::uuid)
       AND (${o.entityId ?? null}::uuid IS NULL OR e.id = ${o.entityId ?? null}::uuid)
       AND (${o.invoiceId ?? null}::uuid IS NULL OR EXISTS (SELECT 1 FROM invoice_payment_lines l WHERE l.payment_id = y.id AND l.invoice_id = ${o.invoiceId ?? null}::uuid))
       AND (${o.status ?? null}::text[] IS NULL OR y.status = ANY(${o.status ?? null}::text[]))
     ORDER BY (y.status IN ('requested','approved')) DESC, coalesce(y.paid_on, y.created_at::date) DESC, y.number DESC LIMIT ${o.limit ?? 300}`;
}

const books = (x: { financial_entity_id: string; reporting_org_unit_id: string | null }) => ({ id: x.financial_entity_id, reporting_org_unit_id: x.reporting_org_unit_id });

/** What this person can do with an invoice or bill now. */
export function invoiceActions(p: Principal, r: InvoiceRow) {
  const s = SIDES[r.side], may = (perm: string) => canOnEntity(p, perm, books(r)), mine = r.created_by === p.userId, open = r.status === "approved" && r.balance - r.pending > 0n;
  return {
    decide: r.status === "submitted" && !mine && may(s.decide),
    withdraw: r.status === "submitted" && mine,
    void: r.status === "approved" && !mine && r.paid + r.pending === 0n && may(s.decide),
    pay: open && may(r.side === "payable" ? SIDES.payable.create : RECEIPT_CREATE),
    writeOff: open && r.side === "receivable" && may(SIDES.receivable.create),
    chase: r.side === "receivable" && r.status === "approved" && r.balance > 0n && may(SIDES.receivable.create),
  };
}
export function paymentActions(p: Principal, y: PaymentRow) {
  const may = (perm: string) => canOnEntity(p, perm, books(y)), mine = y.created_by === p.userId, decider = y.side === "payable" ? PAY_APPROVE : SIDES.receivable.decide;
  return {
    decide: y.status === "requested" && !mine && may(decider) && (y.side === "receivable" || !y.involved.includes(p.userId)),
    withdraw: (y.status === "requested" || y.status === "approved") && mine,
    record: y.status === "approved" && y.decided_by !== p.userId && may(PAY_RECORD),
    void: y.status === "paid" && y.paid_by !== p.userId && may(decider),
  };
}

export type Party = { id: string; name: string; kind: string };
const PARTY_NAME = "coalesce(pe.title || ' ', '') || pe.full_name";
/** Who can be invoiced (registered people only for those who may see people), or the registered suppliers. */
export async function parties(tx: Tx, p: Principal, side: Side, id?: string): Promise<Party[]> {
  const people = side === "payable" || can(p, "registration.person.view");
  return tx<Party[]>`
    SELECT r.id, r.kind, coalesce(o.name, le.name, ins.name, ass.name, ${tx.unsafe(PARTY_NAME)}) AS name
      FROM registrations r
      LEFT JOIN org_units o ON r.kind = 'org_unit' AND o.id = r.record_id
      LEFT JOIN legal_entities le ON r.kind = 'legal_entity' AND le.id = r.record_id
      LEFT JOIN institutions ins ON r.kind = 'institution' AND ins.id = r.record_id
      LEFT JOIN associations ass ON r.kind = 'association' AND ass.id = r.record_id
      LEFT JOIN persons pe ON r.kind = 'person' AND pe.id = r.record_id
     WHERE r.status = 'active' AND r.kind IN ('org_unit','legal_entity','institution','association','person') AND (r.kind <> 'person' OR ${people})
       AND (${side === "receivable"} OR EXISTS (SELECT 1 FROM registration_partners x WHERE x.kind = 'supplier' AND r.record_id IN (x.person_id, x.legal_entity_id)))
       AND (${id ?? null}::uuid IS NULL OR r.id = ${id ?? null}::uuid)
     ORDER BY name`;
}
export const PARTY_KIND: Record<string, string> = { org_unit: "Parishes and units", legal_entity: "Organisations", institution: "Institutions", association: "Associations", person: "People" };

export type AccountOpt = { id: string; code: string; name: string; account_type: string; subtype: string };
/** Accounts of one set of books, by use: what lines may post to, where money is kept, and expenses for write-offs. */
export async function accountChoices(tx: Tx, entityId: string, side: Side) {
  const all = await tx<AccountOpt[]>`SELECT id, code, name, account_type, subtype FROM ledger_accounts
    WHERE financial_entity_id = ${entityId} AND status = 'active' AND is_postable ORDER BY code`;
  const control = await controlAccount(tx, entityId, side);
  return {
    lines: all.filter((a) => a.id !== control && (side === "receivable" ? a.account_type === "income" || (a.account_type === "liability" && a.subtype !== "payable")
      : a.account_type === "expense" || (a.account_type === "asset" && ["fixed_asset", "other_asset", "other_current_asset"].includes(a.subtype)))),
    money: all.filter((a) => a.account_type === "asset" && ["bank", "cash", "mobile_money"].includes(a.subtype)),
    expenses: all.filter((a) => a.account_type === "expense"), control,
  };
}
/** The account that holds what customers owe, or what is owed to suppliers (set under Posting mappings). */
export async function controlAccount(tx: Tx, entityId: string, side: Side): Promise<string | null> {
  const [m] = await tx<{ account_id: string }[]>`
    SELECT m.account_id FROM posting_mappings m JOIN ledger_accounts a ON a.id = m.account_id AND a.status = 'active' AND a.is_postable
     WHERE m.financial_entity_id = ${entityId} AND m.source_module = ${SIDES[side].module} AND m.mapping_key = 'control:account'`;
  return m?.account_id ?? null;
}

/** Does what is owed agree with the ledger? Compares open invoices with the control accounts they were posted to. */
export async function controlCheck(tx: Tx, entityId: string, side: Side) {
  const mapped = await controlAccount(tx, entityId, side);
  const [x] = await tx<{ ledger: string; open: string }[]>`
    WITH c AS (SELECT DISTINCT control_account_id AS id FROM invoices WHERE financial_entity_id = ${entityId} AND side = ${side} AND control_account_id IS NOT NULL
               UNION SELECT ${mapped}::uuid WHERE ${mapped}::uuid IS NOT NULL)
    SELECT (SELECT coalesce(sum(l.debit_minor - l.credit_minor), 0) FROM journal_lines l JOIN journals j ON j.id = l.journal_id AND j.status = 'posted'
             WHERE l.account_id IN (SELECT id FROM c))::text AS ledger,
           ((SELECT coalesce(sum(total_minor), 0) FROM invoices WHERE financial_entity_id = ${entityId} AND side = ${side} AND status = 'approved')
             - (SELECT coalesce(sum(amount_minor), 0) FROM invoice_payments WHERE financial_entity_id = ${entityId} AND side = ${side} AND status = 'paid'))::text AS open`;
  const ledger = side === "receivable" ? BigInt(x.ledger) : -BigInt(x.ledger);
  return { mapped: !!mapped, ledger, open: BigInt(x.open), difference: ledger - BigInt(x.open) };
}

export type LedgerEntry = { date: string; at: Date; text: string; href: string; amount: bigint; balance: bigint };
/** One customer's or supplier's account: invoices add to the balance, payments take from it, voids undo them on their own day. */
export async function partyLedger(tx: Tx, entityId: string, side: Side, partyId: string): Promise<LedgerEntry[]> {
  const s = SIDES[side];
  const rows = await tx<{ date: string; at: Date; text: string; href: string; amount: string }[]>`
    SELECT i.document_date::text AS date, i.created_at AS at, ${s.Doc} || ' ' || i.number || ': ' || i.description AS text, ${s.base} || '/' || i.id AS href, i.total_minor::text AS amount
      FROM invoices i WHERE i.financial_entity_id = ${entityId} AND i.side = ${side} AND i.party_id = ${partyId} AND i.status IN ('approved','void')
    UNION ALL
    SELECT (SELECT journal_date FROM journals WHERE id = i.void_journal_id)::text, i.voided_at, ${s.Doc} || ' ' || i.number || ' voided', ${s.base} || '/' || i.id, (-i.total_minor)::text
      FROM invoices i WHERE i.financial_entity_id = ${entityId} AND i.side = ${side} AND i.party_id = ${partyId} AND i.status = 'void'
    UNION ALL
    SELECT y.paid_on::text, y.paid_at, CASE y.kind WHEN 'write_off' THEN 'Written off ' || y.number ELSE 'Payment ' || y.number || ', ' || y.reference END, '/finance/payments/' || y.id, (-y.amount_minor)::text
      FROM invoice_payments y WHERE y.financial_entity_id = ${entityId} AND y.side = ${side} AND y.party_id = ${partyId} AND y.status IN ('paid','void')
    UNION ALL
    SELECT (SELECT journal_date FROM journals WHERE id = y.void_journal_id)::text, y.voided_at, 'Payment ' || y.number || ' voided', '/finance/payments/' || y.id, y.amount_minor::text
      FROM invoice_payments y WHERE y.financial_entity_id = ${entityId} AND y.side = ${side} AND y.party_id = ${partyId} AND y.status = 'void'
     ORDER BY 1, 2`;
  let balance = 0n;
  return rows.map((r) => { balance += BigInt(r.amount); return { ...r, amount: BigInt(r.amount), balance }; });
}

export type FollowUp = { id: string; contacted_on: string; how: string; note: string; promised_on: string | null; by: string };
export const followUps = (tx: Tx, invoiceId: string) => tx<FollowUp[]>`
  SELECT f.id, f.contacted_on::text, f.how, f.note, f.promised_on::text, u.display_name AS by FROM invoice_followups f JOIN users u ON u.id = f.created_by
   WHERE f.invoice_id = ${invoiceId} ORDER BY f.contacted_on DESC, f.created_at DESC`;

export async function booksOf(tx: Tx, id: string) {
  const [e] = await tx<Entity[]>`SELECT id, name, code, reporting_org_unit_id, accounting_basis, fy_start_month FROM financial_entities WHERE id = ${id} AND status = 'active'`;
  return e ?? null;
}

/** Invoices, bills, payments and yearly budgets this person can act on now. */
export async function financeApprovals(tx: Tx, p: Principal): Promise<Approval[]> {
  const docs = (await listInvoices(tx, p, { status: "submitted" })).filter((r) => invoiceActions(p, r).decide).map((r): Approval => ({
    id: r.id, kind: r.side === "payable" ? "Bill · first approval" : "Invoice", title: r.party_name, detail: `${r.description} · ${r.number}`, who: r.creator,
    since: new Date(r.created_at).toISOString(), amount: r.total.toString(), href: `${SIDES[r.side].base}/${r.id}` }));
  const pays = (await listPayments(tx, p, { status: ["requested", "approved"] })).flatMap((y): Approval[] => {
    const a = paymentActions(p, y);
    const kind = a.decide ? (y.kind === "write_off" ? "Write off a debt" : "Payment · final approval") : a.record ? "Payment · approved, record it" : null;
    return kind ? [{ id: y.id, kind, title: y.party_name, detail: `${y.entity} · ${y.number}`, who: y.creator, since: new Date(y.decided_at ?? y.created_at).toISOString(),
      amount: y.amount_minor, href: `/finance/payments/${y.id}` }] : [];
  });
  const f = entityFilter(p, "finance.budget.approve");
  const budgets = await tx<Approval[]>`
    SELECT b.id, 'Yearly budget' AS kind, a.code || ' ' || a.name AS title, e.name || ' · ' || b.fiscal_year AS detail, u.display_name AS who, b.created_at::text AS since,
           b.total_minor::text AS amount, '/finance/budgets?tab=annual&fe=' || e.id || '&year=' || b.fiscal_year AS href
      FROM annual_budgets b JOIN financial_entities e ON e.id = b.financial_entity_id JOIN ledger_accounts a ON a.id = b.account_id JOIN users u ON u.id = b.owner_id
     WHERE b.status = 'draft' AND b.owner_id <> ${p.userId}
       AND (${f.all} OR e.reporting_org_unit_id = ANY(${f.units}::uuid[]) OR e.id = ANY(${f.entities}::uuid[]))`;
  return [...docs, ...pays, ...budgets];
}
