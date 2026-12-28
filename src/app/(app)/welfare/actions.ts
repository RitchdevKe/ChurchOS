"use server";

import { z } from "zod";
import { settingsAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { chosenParty } from "@/lib/registration-registers";
import { audit } from "@/lib/audit/log";
import { assertCan, can } from "@/lib/rbac/authz";
import { parseMoneyToMinor } from "@/lib/settings/guards";
import { nextDocumentNumber } from "@/lib/accounting/numbering";
import { todayIn } from "@/lib/fleet/queries";
import { booksFor, rootUnit } from "@/lib/welfare/queries";
import { canOnEntity } from "@/lib/accounting/queries";
import { mappingsFor, postSourceJournal } from "@/lib/accounting/post-source";
import { describeSourceKey, welfareJournal } from "@/lib/accounting/source-posting";
import { dateIn } from "@/lib/fleet/ops";
import {
  CATEGORY_LABEL, EDUCATION_CATEGORIES, FUNDING, HEALTH_CATEGORIES, LEVELS, PAID_BY, PAYMENT_METHODS, REPORT_KINDS, SCHEME_KINDS, STUDENT_TYPES,
  approvalLimit, money, parseRate,
} from "@/lib/welfare/catalog";
import type { AppContext } from "@/lib/auth/session";
import type { ActionResult } from "@/components/ActionForm";
import type { Tx } from "@/lib/db";

const date = (label: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `${label} is required.`);
const optText = (max: number) => z.string().trim().max(max).default("").transform((s) => s || null);
const optUuid = z.string().uuid().optional().or(z.literal("").transform(() => undefined));
const oneOf = (r: Record<string, unknown>, msg: string) => z.string().refine((v) => v in r, msg);
const code = (len: number, msg: string) => z.string().trim().toUpperCase().refine((v) => new RegExp(`^[A-Z]{${len}}$`).test(v), msg);
const first = (r: { success: boolean; error?: { issues: { message: string }[] } }) =>
  (!r.success ? { error: r.error?.issues[0]?.message ?? "Check the form." } : null);

const EDU = ["/welfare"];
const HEALTH = ["/welfare/health-insurance"];
const ALL = [...EDU, ...HEALTH];

/** Database rules phrased for people. The transaction is rolled back either way. */
function translate(e: unknown): unknown {
  const msg = e instanceof Error ? e.message : String(e);
  if (/welfare_expenses_maker_checker/.test(msg)) return new UserError("You requested this expense, so another person must approve it.");
  if (/welfare_expenses_payer_separate/.test(msg)) return new UserError("The payment must be recorded by someone who neither requested nor approved the expense.");
  if (/study_programmes_one_open/.test(msg)) return new UserError("This person already has an open study programme. Complete or withdraw it first.");
  if (/study_programmes_sponsor/.test(msg)) return new UserError("Name the sponsor for a scholarship.");
  if (/medical_cover_overlap/.test(msg)) return new UserError("This person is already covered by that scheme for part of that time.");
  if (/medical_schemes_tenant_id_name_key/.test(msg)) return new UserError("A scheme with that name already exists.");
  return e;
}
function run(permission: string, paths: string[], fn: (ctx: AppContext, tx: Tx) => Promise<string>): Promise<ActionResult> {
  return settingsAction(permission, paths, async (ctx, tx) => {
    try { return await fn(ctx, tx); } catch (e) { throw translate(e); }
  });
}
const amount = (label: string, v: string | undefined, required = true) => {
  let m: bigint | null;
  try { m = parseMoneyToMinor(v ?? ""); } catch { throw new UserError(`${label} must be an amount with at most 2 decimals.`); }
  if (m === null || m === 0n) { if (required) throw new UserError(`${label} is required.`); return null; }
  return m;
};

// ---------------------------------------------------------------------------
// Education: study programmes and reports
// ---------------------------------------------------------------------------
export async function addStudy(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    personId: z.string().uuid("Choose the priest or seminarian."),
    studentType: oneOf(STUDENT_TYPES, "Say whether this is a priest or a seminarian."),
    institution: z.string({ error: "Choose the school." }).min(1, "Choose the school."),
    country: code(2, "Choose the country."), city: optText(100),
    level: oneOf(LEVELS, "Choose the level of study."), field: z.string().trim().min(2, "Say what is being studied.").max(200),
    startOn: date("The start date"), expectedEndOn: date("The expected end date"),
    funding: oneOf(FUNDING, "Say who funds the studies."), sponsorName: optText(200), sponsorReference: optText(100), sponsorCovers: optText(300),
    currency: code(3, "Choose the currency."), annualBudget: z.string().optional(),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("welfare.study.create", EDU, async (ctx, tx) => {
    if (v.expectedEndOn <= v.startOn) throw new UserError("The expected end must be after the start.");
    if (v.funding !== "diocese" && !v.sponsorName) throw new UserError("Name the sponsor for a scholarship.");
    const budget = amount("The annual budget", v.annualBudget, false);
    const unit = await rootUnit(tx);
    assertCan(ctx.principal, "welfare.study.create", { orgUnitId: unit.id });
    const [person] = await tx<{ full_name: string; category: string; status: string }[]>`SELECT full_name, category, status FROM persons WHERE id = ${v.personId}`;
    if (!person || person.status !== "active") throw new UserError("Choose a person registered as active.");
    if (v.studentType === "priest" && person.category !== "clergy") throw new UserError(`${person.full_name} is not registered as clergy; register them as a priest first, or choose seminarian.`);
    const today = todayIn(ctx.tenant.timezone);
    const status = v.startOn > today ? "planned" : "active";
    const school = await chosenParty(tx, "study_programmes", v.institution);
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO study_programmes (tenant_id, party_id, person_id, student_type, org_unit_id, institution_name, country, city, level, field, start_on,
                                    expected_end_on, status, funding, sponsor_name, sponsor_reference, sponsor_covers, currency,
                                    annual_budget_minor, created_by, updated_by)
      VALUES (app_tenant_id(), ${school.id}, ${v.personId}, ${v.studentType}, ${unit.id}, ${school.name}, ${v.country}, ${v.city}, ${v.level}, ${v.field},
              ${v.startOn}, ${v.expectedEndOn}, ${status}, ${v.funding}, ${v.funding === "diocese" ? null : v.sponsorName},
              ${v.funding === "diocese" ? null : v.sponsorReference}, ${v.funding === "diocese" ? null : v.sponsorCovers}, ${v.currency},
              ${budget === null ? null : String(budget)}, ${ctx.user.id}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "welfare.study.create", entityType: "study_programmes", entityId: row.id, actorUserId: ctx.user.id,
      details: { person_id: v.personId, student_type: v.studentType, institution: school.name, country: v.country, funding: v.funding } });
    return `${person.full_name} recorded as studying at ${school.name}.`;
  });
}

export async function setStudyStatus(programmeId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    status: z.enum(["active", "suspended", "completed", "withdrawn"], { message: "Choose the new status." }),
    note: optText(300), endedOn: z.string().optional(),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("welfare.study.create", EDU, async (ctx, tx) => {
    const [s] = await tx<{ status: string; org_unit_id: string; start_on: string }[]>`
      SELECT status, org_unit_id, start_on::text FROM study_programmes WHERE id = ${programmeId} FOR UPDATE`;
    if (!s) throw new UserError("That study programme does not exist.");
    assertCan(ctx.principal, "welfare.study.create", { orgUnitId: s.org_unit_id });
    if (s.status === v.status) throw new UserError("The programme already has that status.");
    const ends = v.status === "completed" || v.status === "withdrawn";
    const endedOn = ends ? (v.endedOn && /^\d{4}-\d{2}-\d{2}$/.test(v.endedOn) ? v.endedOn : null) : null;
    if (ends && !endedOn) throw new UserError("Give the date the studies ended.");
    if (endedOn && endedOn < s.start_on) throw new UserError("The end date cannot be before the start.");
    if ((v.status === "suspended" || v.status === "withdrawn") && !v.note) throw new UserError("Say why.");
    await tx`UPDATE study_programmes SET status = ${v.status}, status_note = ${v.note}, ended_on = ${endedOn}, updated_at = now(),
               updated_by = ${ctx.user.id} WHERE id = ${programmeId}`;
    await audit(tx, { action: "welfare.study.status", entityType: "study_programmes", entityId: programmeId, actorUserId: ctx.user.id,
      details: { from: s.status, to: v.status, ended_on: endedOn, note: v.note } });
    return "Status updated.";
  });
}

export async function addReport(programmeId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    kind: oneOf(REPORT_KINDS, "Choose the kind of report."), periodLabel: z.string().trim().min(2, "Say which term or year it covers.").max(60),
    dueOn: date("The due date"),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("welfare.study.create", EDU, async (ctx, tx) => {
    const [s] = await tx<{ org_unit_id: string; status: string }[]>`SELECT org_unit_id, status FROM study_programmes WHERE id = ${programmeId}`;
    if (!s) throw new UserError("That study programme does not exist.");
    assertCan(ctx.principal, "welfare.study.create", { orgUnitId: s.org_unit_id });
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO study_reports (tenant_id, programme_id, kind, period_label, due_on, created_by)
      VALUES (app_tenant_id(), ${programmeId}, ${v.kind}, ${v.periodLabel}, ${v.dueOn}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "welfare.report.expect", entityType: "study_reports", entityId: row.id, actorUserId: ctx.user.id,
      details: { programme_id: programmeId, kind: v.kind, due_on: v.dueOn } });
    return `${REPORT_KINDS[v.kind]} for ${v.periodLabel} expected by ${v.dueOn}.`;
  });
}

export async function receiveReport(reportId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({ submittedOn: date("The date received"), note: optText(300) }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("welfare.study.create", EDU, async (ctx, tx) => {
    const [rep] = await tx<{ org_unit_id: string; submitted_on: string | null }[]>`
      SELECT s.org_unit_id, r.submitted_on::text FROM study_reports r JOIN study_programmes s ON s.id = r.programme_id WHERE r.id = ${reportId}`;
    if (!rep) throw new UserError("That report does not exist.");
    assertCan(ctx.principal, "welfare.study.create", { orgUnitId: rep.org_unit_id });
    if (rep.submitted_on) throw new UserError("That report is already marked as received.");
    if (v.submittedOn > todayIn(ctx.tenant.timezone)) throw new UserError("The date received cannot be in the future.");
    await tx`UPDATE study_reports SET submitted_on = ${v.submittedOn}, submitted_by = ${ctx.user.id}, note = coalesce(${v.note}, note) WHERE id = ${reportId}`;
    await audit(tx, { action: "welfare.report.receive", entityType: "study_reports", entityId: reportId, actorUserId: ctx.user.id,
      details: { submitted_on: v.submittedOn } });
    return "Report marked as received.";
  });
}

// ---------------------------------------------------------------------------
// Welfare expenses: request -> approve (within limit) -> pay, by different people
// ---------------------------------------------------------------------------
async function expenseEvent(tx: Tx, id: string, from: string | null, to: string, actor: string, note: string | null = null) {
  await tx`INSERT INTO welfare_expense_events (tenant_id, expense_id, from_status, to_status, note, actor_user_id)
           VALUES (app_tenant_id(), ${id}, ${from}, ${to}, ${note}, ${actor})`;
}

export async function requestExpense(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    domain: z.enum(["education", "health"]), category: z.string(),
    personId: optUuid, programmeId: optUuid, schemeId: optUuid,
    description: z.string().trim().min(3, "Describe the expense.").max(300), payee: z.string({ error: "Choose a registered organisation." }).min(1, "Choose a registered organisation."),
    invoiceRef: optText(60), incurredOn: date("The date of the bill"),
    currency: code(3, "Choose the currency."), amount: z.string(), fxRate: z.string().optional(),
    paidBy: oneOf(PAID_BY, "Say who pays."),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("welfare.expense.create", ALL, async (ctx, tx) => {
    const cats = v.domain === "education" ? EDUCATION_CATEGORIES : HEALTH_CATEGORIES;
    if (!(v.category in cats)) throw new UserError("Choose what the expense is for.");
    if (v.paidBy === "scheme" && v.domain !== "health") throw new UserError("Only medical bills are paid by a scheme.");
    const amt = amount("The amount", v.amount)!;
    let fx = "1";
    if (v.currency !== "KES") {
      const rate = parseRate(v.fxRate ?? "");
      if (!rate) throw new UserError(`Give the exchange rate: how many KES for one ${v.currency}.`);
      fx = rate;
    }
    const today = todayIn(ctx.tenant.timezone);
    if (v.incurredOn > today && v.paidBy !== "diocese") throw new UserError("A bill already paid by others cannot be dated in the future.");

    let personId: string, unitId: string, programmeId: string | null = null, schemeId: string | null = null;
    if (v.domain === "education") {
      if (!v.programmeId) throw new UserError("Choose the student's programme.");
      const [s] = await tx<{ person_id: string; org_unit_id: string; status: string; funding: string }[]>`
        SELECT person_id, org_unit_id, status, funding FROM study_programmes WHERE id = ${v.programmeId}`;
      if (!s) throw new UserError("That study programme does not exist.");
      if (s.status === "withdrawn") throw new UserError("That programme was withdrawn; no new expenses.");
      if (v.paidBy === "sponsor" && s.funding === "diocese") throw new UserError("That programme has no sponsor; the Diocese funds it.");
      if (!can(ctx.principal, "welfare.study.view", { orgUnitId: s.org_unit_id })) throw new UserError("That programme is outside your scope.");
      personId = s.person_id; unitId = s.org_unit_id; programmeId = v.programmeId;
    } else {
      if (!v.personId) throw new UserError("Choose the patient.");
      const [pe] = await tx<{ status: string }[]>`SELECT status FROM persons WHERE id = ${v.personId}`;
      if (!pe) throw new UserError("That person does not exist.");
      if (!can(ctx.principal, "welfare.health.view")) throw new UserError("You cannot see medical records.");
      personId = v.personId; unitId = (await rootUnit(tx)).id;
      if (v.schemeId) {
        const [c] = await tx`SELECT 1 FROM medical_cover WHERE person_id = ${personId} AND scheme_id = ${v.schemeId}
                              AND valid_from <= ${v.incurredOn}::date AND (valid_to IS NULL OR valid_to > ${v.incurredOn}::date)`;
        if (!c) throw new UserError("The person was not covered by that scheme on the date of the bill.");
        schemeId = v.schemeId;
      } else if (v.paidBy === "scheme") throw new UserError("Choose the scheme that pays.");
    }
    assertCan(ctx.principal, "welfare.expense.create", { orgUnitId: unitId });
    const books = await booksFor(tx, unitId, today);
    if (!books) throw new UserError("The Diocese has no books (financial entity) linked to pay from. Link one in Registration first.");
    const root = await rootUnit(tx);
    const number = await nextDocumentNumber(tx, "welfare_expense", "WEL", today, root.code);
    const status = v.paidBy === "diocese" ? "requested" : "recorded";
    const payee = await chosenParty(tx, "welfare_expenses", v.payee, personId);
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO welfare_expenses (tenant_id, party_id, number, domain, category, person_id, programme_id, scheme_id, org_unit_id, financial_entity_id, description, payee,
                                    invoice_ref, incurred_on, currency, amount_minor, fx_rate, paid_by, status, requested_by)
      VALUES (app_tenant_id(), ${payee.id}, ${number}, ${v.domain}, ${v.category}, ${personId}, ${programmeId}, ${schemeId}, ${unitId}, ${books.id}, ${v.description},
              ${payee.name}, ${v.invoiceRef}, ${v.incurredOn}, ${v.currency}, ${String(amt)}, ${fx}, ${v.paidBy}, ${status}, ${ctx.user.id})
      RETURNING id`;
    await expenseEvent(tx, row.id, null, status, ctx.user.id);
    await audit(tx, { action: `welfare.expense.${status === "requested" ? "request" : "record"}`, entityType: "welfare_expenses", entityId: row.id,
      actorUserId: ctx.user.id, details: { number, domain: v.domain, category: v.category, currency: v.currency, amount_minor: String(amt), fx_rate: fx, paid_by: v.paidBy } });
    return status === "requested"
      ? `Expense ${number} requested. Another authorised person approves it, then it is paid.`
      : `Expense ${number} recorded (paid by ${PAID_BY[v.paidBy].replace(/^The /, "the ")}).`;
  });
}

type ExpCore = { id: string; number: string; status: string; org_unit_id: string; financial_entity_id: string; requested_by: string; decided_by: string | null;
  amount_kes_minor: string; currency: string; amount_minor: string; domain: string };
async function lockExpense(tx: Tx, id: string) {
  const [e] = await tx<ExpCore[]>`SELECT id, number, status, org_unit_id, financial_entity_id, requested_by, decided_by, amount_kes_minor::text, currency,
    amount_minor::text, domain FROM welfare_expenses WHERE id = ${id} FOR UPDATE`;
  if (!e) throw new UserError("That expense does not exist.");
  return e;
}
const target = (e: ExpCore) => ({ orgUnitId: e.org_unit_id, financialEntityId: e.financial_entity_id });

export async function approveExpense(expenseId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = String(form.get("note") ?? "").trim().slice(0, 300) || null;
  return run("welfare.expense.approve", ALL, async (ctx, tx) => {
    const e = await lockExpense(tx, expenseId);
    assertCan(ctx.principal, "welfare.expense.approve", target(e));
    if (e.status !== "requested") throw new UserError(`Expense ${e.number} is not awaiting approval.`);
    if (e.requested_by === ctx.user.id) throw new UserError("You requested this expense, so another person must approve it.");
    const limit = approvalLimit(ctx.principal.grants, "welfare.expense.approve", target(e));
    if (limit !== null && limit !== undefined && BigInt(e.amount_kes_minor) > limit) {
      throw new UserError(`${money(e.amount_kes_minor)} is above your approval limit of ${money(limit)}. Someone with a higher limit (the Bishop) must approve it.`);
    }
    await tx`UPDATE welfare_expenses SET status = 'approved', decided_by = ${ctx.user.id}, decided_at = now(), decision_note = ${note} WHERE id = ${expenseId}`;
    await expenseEvent(tx, expenseId, "requested", "approved", ctx.user.id, note);
    await audit(tx, { action: "welfare.expense.approve", entityType: "welfare_expenses", entityId: expenseId, actorUserId: ctx.user.id,
      details: { number: e.number, amount_kes_minor: e.amount_kes_minor, limit_minor: limit === undefined || limit === null ? null : String(limit) } });
    return `Expense ${e.number} approved. A third person records the payment.`;
  });
}

export async function rejectExpense(expenseId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = String(form.get("note") ?? "").trim().slice(0, 300);
  if (note.length < 3) return { error: "Say why it is rejected." };
  return run("welfare.expense.approve", ALL, async (ctx, tx) => {
    const e = await lockExpense(tx, expenseId);
    assertCan(ctx.principal, "welfare.expense.approve", target(e));
    if (e.status !== "requested") throw new UserError(`Expense ${e.number} is not awaiting approval.`);
    if (e.requested_by === ctx.user.id) throw new UserError("You requested this expense; cancel it instead.");
    await tx`UPDATE welfare_expenses SET status = 'rejected', decided_by = ${ctx.user.id}, decided_at = now(), decision_note = ${note} WHERE id = ${expenseId}`;
    await expenseEvent(tx, expenseId, "requested", "rejected", ctx.user.id, note);
    await audit(tx, { action: "welfare.expense.reject", entityType: "welfare_expenses", entityId: expenseId, actorUserId: ctx.user.id,
      details: { number: e.number, note } });
    return `Expense ${e.number} rejected.`;
  });
}

export async function payExpense(expenseId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    method: oneOf(PAYMENT_METHODS, "Choose how it was paid."),
    reference: z.string().trim().min(3, "Give the payment reference (bank, wire or M-Pesa code).").max(60),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("welfare.expense.pay", ALL, async (ctx, tx) => {
    const e = await lockExpense(tx, expenseId);
    assertCan(ctx.principal, "welfare.expense.pay", target(e));
    if (e.status !== "approved") throw new UserError(`Expense ${e.number} must be approved before it is paid.`);
    if (e.requested_by === ctx.user.id || e.decided_by === ctx.user.id)
      throw new UserError("The payment must be recorded by someone who neither requested nor approved the expense.");
    await tx`UPDATE welfare_expenses SET status = 'paid', paid_by_user = ${ctx.user.id}, paid_at = now(), payment_method = ${v.method},
               payment_ref = ${v.reference} WHERE id = ${expenseId}`;
    await expenseEvent(tx, expenseId, "approved", "paid", ctx.user.id, `${PAYMENT_METHODS[v.method]} ${v.reference}`);
    await audit(tx, { action: "welfare.expense.pay", entityType: "welfare_expenses", entityId: expenseId, actorUserId: ctx.user.id,
      details: { number: e.number, method: v.method, reference: v.reference, amount_kes_minor: e.amount_kes_minor } });
    return `Expense ${e.number} marked as paid.`;
  });
}

export async function cancelExpense(expenseId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = String(form.get("note") ?? "").trim().slice(0, 300);
  if (note.length < 3) return { error: "Give a reason." };
  return run("welfare.expense.create", ALL, async (ctx, tx) => {
    const e = await lockExpense(tx, expenseId);
    if (e.requested_by !== ctx.user.id && !can(ctx.principal, "welfare.expense.approve", target(e)))
      throw new UserError("Only the requester or an approver can cancel this expense.");
    if (!["requested", "approved"].includes(e.status)) throw new UserError(`A ${e.status} expense cannot be cancelled.`);
    await tx`UPDATE welfare_expenses SET status = 'cancelled', cancelled_by = ${ctx.user.id}, cancelled_at = now() WHERE id = ${expenseId}`;
    await expenseEvent(tx, expenseId, e.status, "cancelled", ctx.user.id, note);
    await audit(tx, { action: "welfare.expense.cancel", entityType: "welfare_expenses", entityId: expenseId, actorUserId: ctx.user.id,
      details: { number: e.number, note } });
    return `Expense ${e.number} cancelled.`;
  });
}

// ---------------------------------------------------------------------------
// Health insurance: schemes and cover
// ---------------------------------------------------------------------------
export async function addScheme(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    name: z.string().trim().min(2, "Name the scheme.").max(120), kind: oneOf(SCHEME_KINDS, "Choose the kind of scheme."),
    provider: z.string({ error: "Choose a registered organisation." }).min(1, "Choose a registered organisation."), policyNo: optText(60),
    inpatient: z.string().optional(), outpatient: z.string().optional(), premium: z.string().optional(),
    currency: code(3, "Choose the currency."), validFrom: date("The start date"), validTo: z.string().optional(), notes: optText(300),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("welfare.health.create", HEALTH, async (ctx, tx) => {
    const validTo = v.validTo && /^\d{4}-\d{2}-\d{2}$/.test(v.validTo) ? v.validTo : null;
    if (validTo && validTo <= v.validFrom) throw new UserError("The end date must be after the start.");
    const inp = amount("The inpatient limit", v.inpatient, false), outp = amount("The outpatient limit", v.outpatient, false);
    const prem = amount("The annual premium", v.premium, false);
    const provider = await chosenParty(tx, "medical_schemes", v.provider);
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO medical_schemes (tenant_id, party_id, name, kind, provider, policy_no, inpatient_limit_minor, outpatient_limit_minor, annual_premium_minor,
                                   currency, valid_from, valid_to, notes, created_by, updated_by)
      VALUES (app_tenant_id(), ${provider.id}, ${v.name}, ${v.kind}, ${provider.name}, ${v.policyNo}, ${inp === null ? null : String(inp)},
              ${outp === null ? null : String(outp)}, ${prem === null ? null : String(prem)}, ${v.currency}, ${v.validFrom}, ${validTo},
              ${v.notes}, ${ctx.user.id}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "welfare.scheme.create", entityType: "medical_schemes", entityId: row.id, actorUserId: ctx.user.id,
      details: { name: v.name, kind: v.kind, provider: provider.name } });
    return `Scheme ${v.name} added.`;
  });
}

export async function addCover(_: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({
    personId: z.string().uuid("Choose the person."), schemeId: z.string().uuid("Choose the scheme."),
    memberNo: optText(60), validFrom: date("The date cover starts"),
  }).safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("welfare.health.create", HEALTH, async (ctx, tx) => {
    const [m] = await tx<{ name: string; valid_from: string; valid_to: string | null }[]>`
      SELECT name, valid_from::text, valid_to::text FROM medical_schemes WHERE id = ${v.schemeId}`;
    if (!m) throw new UserError("That scheme does not exist.");
    if (v.validFrom < m.valid_from || (m.valid_to && v.validFrom >= m.valid_to)) throw new UserError(`${m.name} is not in force on ${v.validFrom}.`);
    const [pe] = await tx<{ full_name: string; status: string }[]>`SELECT full_name, status FROM persons WHERE id = ${v.personId}`;
    if (!pe || pe.status !== "active") throw new UserError("Choose a person registered as active.");
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO medical_cover (tenant_id, scheme_id, person_id, member_no, valid_from, valid_to, end_reason, created_by)
      VALUES (app_tenant_id(), ${v.schemeId}, ${v.personId}, ${v.memberNo}, ${v.validFrom}, ${m.valid_to}, ${m.valid_to ? "Scheme ends" : null}, ${ctx.user.id})
      RETURNING id`;
    await audit(tx, { action: "welfare.cover.add", entityType: "medical_cover", entityId: row.id, actorUserId: ctx.user.id,
      details: { person_id: v.personId, scheme_id: v.schemeId, valid_from: v.validFrom } });
    return `${pe.full_name} covered by ${m.name} from ${v.validFrom}.`;
  });
}

export async function endCover(coverId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const r = z.object({ validTo: date("The date cover ends"), reason: z.string().trim().min(3, "Say why the cover ends.").max(200) })
    .safeParse(Object.fromEntries(form));
  if (first(r)) return first(r)!;
  const v = r.data!;
  return run("welfare.health.create", HEALTH, async (ctx, tx) => {
    const [c] = await tx<{ valid_from: string; valid_to: string | null }[]>`SELECT valid_from::text, valid_to::text FROM medical_cover WHERE id = ${coverId} FOR UPDATE`;
    if (!c) throw new UserError("That cover does not exist.");
    if (c.valid_to) throw new UserError("That cover has already ended.");
    if (v.validTo <= c.valid_from) throw new UserError("Cover must end after it started.");
    await tx`UPDATE medical_cover SET valid_to = ${v.validTo}, end_reason = ${v.reason} WHERE id = ${coverId}`;
    await audit(tx, { action: "welfare.cover.end", entityType: "medical_cover", entityId: coverId, actorUserId: ctx.user.id,
      details: { valid_to: v.validTo, reason: v.reason } });
    return "Cover ended.";
  });
}


// ---------------------------------------------------------------------------
// Posting a paid expense to the books
// ---------------------------------------------------------------------------
/** Post a paid expense: debit its category's account, credit how it was paid, in KES. Once only. */
export async function postWelfareExpense(expenseId: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return run("accounting.journal.post", [...ALL, `/welfare/expenses/${expenseId}`, "/accounting/journals"], async (ctx, tx) => {
    const [e] = await tx<{ number: string; status: string; category: string; payment_method: string | null; payment_ref: string | null;
      amount_kes_minor: string; org_unit_id: string; financial_entity_id: string; paid_at: Date | null; journal_id: string | null; person: string;
      fe_name: string; fe_unit: string | null }[]>`
      SELECT x.number, x.status, x.category, x.payment_method, x.payment_ref, x.amount_kes_minor::text, x.org_unit_id, x.financial_entity_id,
             x.paid_at, x.journal_id, trim(coalesce(p.title || ' ', '') || p.full_name) AS person, fe.name AS fe_name, fe.reporting_org_unit_id AS fe_unit
        FROM welfare_expenses x JOIN persons p ON p.id = x.person_id JOIN financial_entities fe ON fe.id = x.financial_entity_id
       WHERE x.id = ${expenseId} FOR UPDATE OF x`;
    if (!e) throw new UserError("That expense does not exist.");
    if (!canOnEntity(ctx.principal, "accounting.journal.post", { id: e.financial_entity_id, reporting_org_unit_id: e.fe_unit }))
      throw new UserError(`You cannot post journals in ${e.fe_name}.`);
    if (e.status !== "paid") throw new UserError("Only a paid expense is posted. What a sponsor or scheme paid directly is not the Diocese's money.");
    if (e.journal_id) throw new UserError(`Expense ${e.number} is already posted.`);
    const built = welfareJournal({ category: e.category, categoryLabel: CATEGORY_LABEL[e.category] ?? e.category, method: e.payment_method!,
      amountKes: BigInt(e.amount_kes_minor), person: e.person, orgUnitId: e.org_unit_id }, await mappingsFor(tx, e.financial_entity_id, "welfare"));
    if ("missing" in built) {
      throw new UserError(`${e.fe_name} does not say where to post ${built.missing.map((k) => describeSourceKey(k, { ...CATEGORY_LABEL, ...PAYMENT_METHODS })).join(" and ")}. Set it under Accounting > Chart of accounts > Posting mappings.`);
    }
    const j = await postSourceJournal(tx, { entityId: e.financial_entity_id, entityName: e.fe_name, date: dateIn(e.paid_at!, ctx.tenant.timezone),
      module: "welfare", recordId: expenseId, memo: `Welfare ${e.number}: ${CATEGORY_LABEL[e.category] ?? e.category}, ${e.person}`, evidence: e.payment_ref,
      lines: built.lines, userId: ctx.user.id });
    await tx`UPDATE welfare_expenses SET journal_id = ${j.id}, posted_at = now(), posted_by = ${ctx.user.id} WHERE id = ${expenseId}`;
    await expenseEvent(tx, expenseId, "paid", "paid", ctx.user.id, `Posted to the books as journal ${j.number}`);
    await audit(tx, { action: "welfare.expense.post", entityType: "welfare_expenses", entityId: expenseId, actorUserId: ctx.user.id,
      details: { number: e.number, journal: j.number, amount_kes_minor: e.amount_kes_minor } });
    return `Expense ${e.number} posted as journal ${j.number}.`;
  });
}
