"use server";

import { createHash } from "node:crypto";
import { redirect, unstable_rethrow } from "next/navigation";
import { revalidatePath } from "next/cache";
import { settingsAction } from "@/lib/settings/run";
import { UserError, toResult } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { ForbiddenError, assertCan } from "@/lib/rbac/authz";
import { requireContext, type AppContext } from "@/lib/auth/session";
import { withTenant, type Tx } from "@/lib/db";
import { readBankFile, type BankFile } from "@/lib/accounting/bank-file";
import { clearMatches } from "@/lib/accounting/bank-match";
import { parseAmount } from "@/lib/accounting/quickbooks";
import { insertJournal } from "@/lib/accounting/journal-store";
import { canOnEntity, periodFor, type Entity } from "@/lib/accounting/queries";
import { money } from "@/lib/accounting/catalog";
import { BANK_APPROVE, BANK_CREATE, BANK_PATH, proof, statementActions, statementLines, statements, toMatchEntry, unmatchedEntries, type Statement } from "@/lib/accounting/bank";
import { isDate } from "@/lib/finance/calc";
import { todayIn } from "@/lib/fleet/queries";
import { nearestHolders, notify, resolveNotices } from "@/lib/notifications";
import { emailNotices } from "@/lib/notification-mail";
import type { ActionResult } from "@/components/ActionForm";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const text = (f: FormData, k: string, max = 300) => String(f.get(k) ?? "").trim().slice(0, max);
const PATHS = [BANK_PATH, "/home", "/approvals", "/accounting/journals"];
const MAX_BYTES = 2 * 1024 * 1024;
const notice = (id: string) => ({ href: `${BANK_PATH}/${id}`, entityType: "bank_statements", entityId: id });
const day = (iso: string) => iso.split("-").reverse().join("/");

/** One step on a statement: locked, in scope, and allowed for this person in its present state. */
function step(id: string, permission: string, allow: keyof ReturnType<typeof statementActions>, fn: (ctx: AppContext, tx: Tx, s: Statement) => Promise<string>) {
  return settingsAction(permission, PATHS, async (ctx, tx) => {
    if (!UUID.test(id)) throw new UserError("That statement does not exist.");
    await tx`SELECT 1 FROM bank_statements WHERE id = ${id} FOR UPDATE`;
    const [s] = await statements(tx, ctx.principal, { id });
    if (!s) throw new UserError("That statement does not exist.");
    if (!statementActions(ctx.principal, s)[allow]) {
      if (allow === "edit" && s.status !== "open") throw new UserError("This statement is no longer open for matching.");
      if (allow === "decide" && s.status === "submitted" && [s.created_by, s.submitted_by].includes(ctx.user.id)) throw new UserError("You loaded or prepared this statement. Someone else must sign it off.");
      if (allow === "decide" && s.status !== "submitted") throw new UserError("This statement is not waiting for sign-off.");
      throw new ForbiddenError(permission);
    }
    return fn(ctx, tx, s);
  });
}

// ---------------------------------------------------------------------------
// Load
// ---------------------------------------------------------------------------
async function readUpload(file: File): Promise<BankFile> {
  const bytes = Buffer.from(await file.arrayBuffer());
  let content: string;
  // Excel's plain CSV is Windows-1252, not UTF-8.
  try { content = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { content = new TextDecoder("windows-1252").decode(bytes); }
  try { return readBankFile(content); } catch (e) { throw new UserError(e instanceof Error ? e.message : "The file could not be read."); }
}

function typedBalance(form: FormData, key: string, label: string) {
  try { return parseAmount(text(form, key, 40)); } catch { throw new UserError(`${label}: enter an amount such as 12,500.00.`); }
}

export async function loadStatement(bankAccountId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  let id: string;
  try {
    const ctx = await requireContext();
    assertCan(ctx.principal, BANK_CREATE);
    const file = form.get("file"), from = text(form, "from"), to = text(form, "to");
    if (!UUID.test(bankAccountId)) throw new UserError("Choose a bank account.");
    if (!(file instanceof File) || !file.size) throw new UserError("Choose the statement file.");
    if (file.size > MAX_BYTES) throw new UserError("The file is larger than 2 MB. Load a shorter period.");
    if (!isDate(from) || !isDate(to) || from > to) throw new UserError("Enter the first and last day the statement covers.");
    if (to > todayIn(ctx.tenant.timezone)) throw new UserError("The statement cannot end in the future.");
    const f = await readUpload(file);

    // Balances come from the file; typed ones are used when it has none, and must agree when it does.
    const typedOpen = typedBalance(form, "opening", "Opening balance"), typedClose = typedBalance(form, "closing", "Closing balance");
    const opening = f.opening ?? typedOpen, closing = f.closing ?? typedClose;
    if (opening === null || closing === null) throw new UserError(`${f.balanceNote ?? "The file has no running balance."} Type the opening and closing balances from the statement.`);
    if ((typedOpen !== null && typedOpen !== opening) || (typedClose !== null && typedClose !== closing)) {
      throw new UserError(`The balances you typed do not agree with the file, which opens at ${money(opening)} and closes at ${money(closing)}.`);
    }
    const sum = f.lines.reduce((a, l) => a + l.amount, 0n);
    if (opening + sum !== closing) throw new UserError(`The lines do not add up: ${money(opening)} plus ${money(sum)} is ${money(opening + sum)}, not ${money(closing)}. A line may be missing.`);
    const outside = f.lines.find((l) => l.date < from || l.date > to);
    if (outside) throw new UserError(`The file has a line dated ${day(outside.date)}, outside ${day(from)} to ${day(to)}. Check the dates.`);

    id = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx) => {
      const [b] = await tx<(Entity & { account_last4: string; label: string })[]>`
        SELECT e.id, e.name, e.code, e.reporting_org_unit_id, e.accounting_basis, e.fy_start_month, b.account_last4, b.label
          FROM registration_bank_accounts b JOIN financial_entities e ON e.id = b.financial_entity_id WHERE b.id = ${bankAccountId} FOR UPDATE OF b`;
      if (!b) throw new UserError("That bank account does not exist.");
      if (!canOnEntity(ctx.principal, BANK_CREATE, b)) throw new ForbiddenError(BANK_CREATE);
      if (f.last4 && f.last4 !== b.account_last4) throw new UserError(`This file is for an account ending ${f.last4}, but ${b.label} ends ${b.account_last4}.`);
      const [last] = await tx<{ to_date: string; closing: string }[]>`
        SELECT to_date::text, closing_minor::text AS closing FROM bank_statements WHERE bank_account_id = ${bankAccountId} AND status <> 'withdrawn' ORDER BY to_date DESC LIMIT 1`;
      if (last && from <= last.to_date) throw new UserError(`Statements are already loaded up to ${day(last.to_date)}. Load the next one from the day after.`);
      if (last && BigInt(last.closing) !== opening) throw new UserError(`The last statement closed at ${money(last.closing)}, but this one opens at ${money(opening)}. A statement in between may be missing.`);
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO bank_statements (tenant_id, financial_entity_id, bank_account_id, from_date, to_date, opening_minor, closing_minor, file_name, file_sha256, created_by)
        VALUES (app_tenant_id(), ${b.id}, ${bankAccountId}, ${from}, ${to}, ${opening.toString()}, ${closing.toString()}, ${file.name.slice(0, 200)},
                ${createHash("sha256").update(Buffer.from(await file.arrayBuffer())).digest("hex")}, ${ctx.user.id}) RETURNING id`;
      const lines = f.lines.map((l, i) => ({ no: i + 1, date: l.date, description: l.description, reference: l.reference, amount: l.amount.toString() }));
      await tx`INSERT INTO bank_statement_lines (tenant_id, statement_id, line_no, line_date, description, reference, amount_minor)
               SELECT app_tenant_id(), ${row.id}, x.no, x.date, x.description, x.reference, x.amount
                 FROM jsonb_to_recordset(${tx.json(lines)}) AS x(no int, date date, description text, reference text, amount bigint)`;
      await audit(tx, { action: "accounting.bank_statement.load", entityType: "bank_statements", entityId: row.id, actorUserId: ctx.user.id,
        details: { bank_account: bankAccountId, from, to, lines: lines.length, opening_minor: opening.toString(), closing_minor: closing.toString() } });
      return row.id;
    });
    for (const p of PATHS) revalidatePath(p);
  } catch (e) {
    unstable_rethrow(e);
    return toResult(e);
  }
  redirect(`${BANK_PATH}/${id}`);
}

export async function withdrawStatement(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const reason = text(form, "reason");
  if (reason.length < 3) return { error: "Say why, for example the wrong file." };
  return step(id, BANK_CREATE, "edit", async (ctx, tx, s) => {
    const [later] = await tx`SELECT 1 FROM bank_statements WHERE bank_account_id = ${s.bank_account_id} AND status <> 'withdrawn' AND from_date > ${s.to_date}`;
    if (later) throw new UserError("Withdraw the later statement first.");
    await tx`UPDATE bank_matches SET removed_at = now(), removed_by = ${ctx.user.id} WHERE removed_at IS NULL AND statement_line_id IN (SELECT id FROM bank_statement_lines WHERE statement_id = ${id})`;
    await tx`UPDATE bank_statements SET status = 'withdrawn', withdrawn_at = now(), withdrawn_by = ${ctx.user.id}, withdrawn_reason = ${reason} WHERE id = ${id}`;
    await audit(tx, { action: "accounting.bank_statement.withdraw", entityType: "bank_statements", entityId: id, actorUserId: ctx.user.id, details: { reason } });
    return "Withdrawn. You can load the right file now.";
  });
}

// ---------------------------------------------------------------------------
// Match
// ---------------------------------------------------------------------------
const lineOf = async (tx: Tx, s: Statement, lineId: string) => {
  const l = UUID.test(lineId) ? (await statementLines(tx, s.id)).find((x) => x.id === lineId) : undefined;
  if (!l) throw new UserError("That line is not on this statement.");
  return l;
};
const addMatch = (tx: Tx, ctx: AppContext, line: string, entry: string) =>
  tx`INSERT INTO bank_matches (tenant_id, statement_line_id, journal_line_id, created_by) VALUES (app_tenant_id(), ${line}, ${entry}, ${ctx.user.id})`;

export async function matchClear(id: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return step(id, BANK_CREATE, "edit", async (ctx, tx, s) => {
    const lines = (await statementLines(tx, id)).filter((l) => !l.matches.length).map((l) => ({ id: l.id, date: l.line_date, description: l.description, reference: l.reference, amount: BigInt(l.amount_minor) }));
    const pairs = clearMatches(lines, (await unmatchedEntries(tx, s)).map(toMatchEntry));
    if (!pairs.length) throw new UserError("Nothing left that is clear enough to match together. Match the rest one by one.");
    for (const p of pairs) await addMatch(tx, ctx, p.line, p.entry);
    await audit(tx, { action: "accounting.bank_statement.match", entityType: "bank_statements", entityId: id, actorUserId: ctx.user.id, details: { matched: pairs.length, together: true } });
    return `${pairs.length} ${pairs.length === 1 ? "line" : "lines"} matched.`;
  });
}

export async function matchLine(id: string, lineId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const picked = [...new Set(form.getAll("entry").map(String))].filter((x) => UUID.test(x));
  if (!picked.length) return { error: "Tick the entry or entries that make up this amount." };
  return step(id, BANK_CREATE, "edit", async (ctx, tx, s) => {
    const l = await lineOf(tx, s, lineId);
    if (l.matches.length) throw new UserError("This line is already matched.");
    const free = new Map((await unmatchedEntries(tx, s)).map((e) => [e.id, e]));
    if (picked.some((x) => !free.has(x))) throw new UserError("One of those entries has just been matched to something else. Refresh and try again.");
    const sum = picked.reduce((a, x) => a + BigInt(free.get(x)!.amount_minor), 0n), amount = BigInt(l.amount_minor);
    if (sum !== amount) throw new UserError(`The ticked entries come to ${money(sum)}, but the bank shows ${money(amount)}.`);
    for (const x of picked) await addMatch(tx, ctx, lineId, x);
    await audit(tx, { action: "accounting.bank_statement.match", entityType: "bank_statements", entityId: id, actorUserId: ctx.user.id, details: { line: l.line_no, entries: picked } });
    return "Matched.";
  });
}

export async function unmatchLine(id: string, lineId: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return step(id, BANK_CREATE, "edit", async (ctx, tx, s) => {
    const l = await lineOf(tx, s, lineId);
    if (!l.matches.length) throw new UserError("This line is not matched.");
    await tx`UPDATE bank_matches SET removed_at = now(), removed_by = ${ctx.user.id} WHERE statement_line_id = ${lineId} AND removed_at IS NULL`;
    await audit(tx, { action: "accounting.bank_statement.unmatch", entityType: "bank_statements", entityId: id, actorUserId: ctx.user.id, details: { line: l.line_no, entries: l.matches.map((m) => m.entry) } });
    return "Match removed.";
  });
}

/** The bank has it and the books do not (charges, interest, an unrecorded deposit): prepare the journal. A second person approves it as usual. */
export async function addToBooks(id: string, lineId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const account = text(form, "account"), fund = text(form, "fund") || null, memo = text(form, "memo", 300), date = text(form, "date");
  if (!UUID.test(account)) return { error: "Choose the account it belongs to." };
  if (memo.length < 3) return { error: "Say what it was." };
  if (!isDate(date)) return { error: "Enter the date for the books." };
  return step(id, BANK_CREATE, "edit", async (ctx, tx, s) => {
    const e = { id: s.financial_entity_id, reporting_org_unit_id: s.reporting_org_unit_id };
    if (!canOnEntity(ctx.principal, "accounting.journal.create", e)) throw new ForbiddenError("accounting.journal.create");
    const l = await lineOf(tx, s, lineId);
    if (l.matches.length) throw new UserError("This line is already matched.");
    const [earlier] = await tx`SELECT 1 FROM journals WHERE source_record_id = ${lineId} AND source_module = 'manual' AND status <> 'discarded' AND reversed_by IS NULL`;
    if (earlier) throw new UserError("An entry has already been prepared for this line.");
    if (date < l.line_date) throw new UserError("Use the bank's date or a later one.");
    if (date > todayIn(ctx.tenant.timezone)) throw new UserError("The date cannot be in the future.");
    const period = await periodFor(tx, e.id, date);
    if (!period || period.status !== "open") throw new UserError(period ? `${period.name} is closed. Use a date in an open month.` : "No accounting period covers that date.");
    const [a] = await tx`SELECT 1 FROM ledger_accounts WHERE id = ${account} AND financial_entity_id = ${e.id} AND status = 'active' AND is_postable AND id <> ${s.ledger_account_id}`;
    if (!a) throw new UserError("Choose an active account in these books.");
    if (fund) {
      const [f] = UUID.test(fund) ? await tx`SELECT 1 FROM funds WHERE id = ${fund} AND financial_entity_id = ${e.id}` : [];
      if (!f) throw new UserError("That fund does not belong to these books.");
    }
    const v = BigInt(l.amount_minor), size = v < 0n ? -v : v, into = v > 0n;
    const line = (accountId: string, debit: boolean) => ({ accountId, debit: debit ? size : 0n, credit: debit ? 0n : size, fundId: fund, orgUnitId: null, description: l.description.slice(0, 300) || null });
    const journal = await insertJournal(tx, ctx.user.id, e.id, { date, source: "manual", sourceId: lineId, memo, evidence: `Bank statement ${day(s.from_date)} to ${day(s.to_date)}, line ${l.line_no}`,
      lines: [line(s.ledger_account_id, into), line(account, !into)], submit: true });
    await audit(tx, { action: "accounting.journal.create", entityType: "journals", entityId: journal, actorUserId: ctx.user.id, details: { bank_statement: id, line: l.line_no, amount_minor: l.amount_minor } });
    return "Sent for approval. Once it is approved, it can be matched here.";
  });
}

/** An entry from before the first statement that had not gone through the bank by then. */
export async function setOutstanding(id: string, entryId: string, outstanding: boolean, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return step(id, BANK_CREATE, "edit", async (ctx, tx, s) => {
    const e = (await unmatchedEntries(tx, s)).find((x) => x.id === entryId);
    if (!e?.early) throw new UserError("Only an entry from before the first statement can be marked.");
    if (e.open_at_start !== outstanding) {
      if (outstanding) await tx`INSERT INTO bank_opening_items (tenant_id, bank_account_id, journal_line_id, created_by) VALUES (app_tenant_id(), ${s.bank_account_id}, ${entryId}, ${ctx.user.id})`;
      else await tx`UPDATE bank_opening_items SET removed_at = now(), removed_by = ${ctx.user.id} WHERE journal_line_id = ${entryId} AND removed_at IS NULL`;
      await audit(tx, { action: "accounting.bank_statement.outstanding", entityType: "bank_statements", entityId: id, actorUserId: ctx.user.id, details: { entry: entryId, number: e.number, outstanding } });
    }
    return outstanding ? "Marked as not yet through the bank." : "Counted as through the bank.";
  });
}

// ---------------------------------------------------------------------------
// Sign-off
// ---------------------------------------------------------------------------
async function mustAgree(tx: Tx, s: Statement) {
  const left = s.lines - s.matched;
  if (left) throw new UserError(`${left} ${left === 1 ? "line is" : "lines are"} still to be matched.`);
  const p = await proof(tx, s);
  if (p.difference !== 0n) throw new UserError(`The books and the bank differ by ${money(p.difference)}.`);
  const [earlier] = await tx`SELECT 1 FROM bank_statements WHERE bank_account_id = ${s.bank_account_id} AND status IN ('open','submitted') AND to_date < ${s.from_date}`;
  if (earlier) throw new UserError("Finish the earlier statement for this account first.");
  return p;
}

export async function submitStatement(id: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return step(id, BANK_CREATE, "edit", async (ctx, tx, s) => {
    await mustAgree(tx, s);
    await tx`UPDATE bank_statements SET status = 'submitted', submitted_at = now(), submitted_by = ${ctx.user.id}, returned_note = NULL WHERE id = ${id}`;
    await audit(tx, { action: "accounting.bank_statement.submit", entityType: "bank_statements", entityId: id, actorUserId: ctx.user.id, details: { lines: s.lines } });
    const people = s.reporting_org_unit_id ? await nearestHolders(tx, BANK_APPROVE, s.reporting_org_unit_id, [ctx.user.id, s.created_by], s.financial_entity_id) : [];
    const sent = await notify(tx, people, { ...notice(id), title: "A bank statement needs your sign-off", needsAction: true });
    emailNotices(ctx.tenant.id, sent);
    return sent.length ? "Sent for sign-off." : "Ready for sign-off. Nobody else holds the role to sign it off yet; an administrator can give someone that role.";
  });
}

const reopen = (tx: Tx, id: string, note: string | null) => tx`UPDATE bank_statements SET status = 'open', submitted_at = NULL, submitted_by = NULL, returned_note = ${note} WHERE id = ${id}`;

export async function recallStatement(id: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return step(id, BANK_CREATE, "recall", async (ctx, tx) => {
    await reopen(tx, id, null);
    await resolveNotices(tx, "bank_statements", id);
    await audit(tx, { action: "accounting.bank_statement.recall", entityType: "bank_statements", entityId: id, actorUserId: ctx.user.id, details: {} });
    return "Open for matching again.";
  });
}

export async function returnStatement(id: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = text(form, "note");
  if (note.length < 3) return { error: "Say what needs correcting." };
  return step(id, BANK_APPROVE, "decide", async (ctx, tx, s) => {
    await reopen(tx, id, note);
    await resolveNotices(tx, "bank_statements", id);
    await audit(tx, { action: "accounting.bank_statement.return", entityType: "bank_statements", entityId: id, actorUserId: ctx.user.id, details: { note } });
    emailNotices(ctx.tenant.id, await notify(tx, [s.submitted_by!], { ...notice(id), title: "A bank statement was returned to you", body: note }));
    return "Returned to the person who prepared it.";
  });
}

export async function signOffStatement(id: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return step(id, BANK_APPROVE, "decide", async (ctx, tx, s) => {
    const p = await mustAgree(tx, s);
    await tx`UPDATE bank_statements SET status = 'reconciled', reconciled_at = now(), reconciled_by = ${ctx.user.id}, book_minor = ${p.book.toString()} WHERE id = ${id}`;
    await resolveNotices(tx, "bank_statements", id);
    await audit(tx, { action: "accounting.bank_statement.sign_off", entityType: "bank_statements", entityId: id, actorUserId: ctx.user.id, details: { closing_minor: s.closing_minor, book_minor: p.book.toString() } });
    emailNotices(ctx.tenant.id, await notify(tx, [s.submitted_by!], { ...notice(id), title: "Your bank statement was signed off" }));
    return "Signed off. The books and the bank agree.";
  });
}
