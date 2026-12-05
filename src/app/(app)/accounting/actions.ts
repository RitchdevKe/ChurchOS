"use server";

import { z } from "zod";
import { redirect } from "next/navigation";
import { settingsAction as accountingAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { ForbiddenError, type Principal } from "@/lib/rbac/authz";
import { canOnEntity, periodFor, type Entity } from "@/lib/accounting/queries";
import { ACCOUNT_TYPES, CHURCH_CHART, SUBTYPES, type AccountType } from "@/lib/accounting/catalog";
import { checkLines, fiscalYearPeriods, linesFromForm, reverseLines, type Line } from "@/lib/accounting/journal";
import { readQuickBooks, mapQuickBooksType, type QbAccount } from "@/lib/accounting/quickbooks";
import type { ActionResult } from "@/components/ActionForm";
import type { Tx } from "@/lib/db";

const PATHS = ["/accounting/chart-of-accounts", "/accounting/journals", "/accounting/close"];
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A valid date is required.");
const first = (e: z.ZodError) => e.issues[0]?.message ?? "Check the form.";

/** Load the books and check the permission covers them (scope), or refuse. */
async function entity(tx: Tx, p: Principal, entityId: string, permission: string): Promise<Entity> {
  const [e] = await tx<Entity[]>`SELECT id, name, code, reporting_org_unit_id, accounting_basis, fy_start_month FROM financial_entities WHERE id = ${entityId}`;
  if (!e) throw new UserError("Those books do not exist.");
  if (!canOnEntity(p, permission, e)) throw new ForbiddenError(permission);
  return e;
}

async function journalEntity(tx: Tx, journalId: string) {
  const [j] = await tx<{ id: string; financial_entity_id: string; status: string; created_by: string; source_module: string; journal_date: string;
    memo: string; number: string | null; reversal_of: string | null; reversed_by: string | null }[]>`
    SELECT id, financial_entity_id, status, created_by, source_module, journal_date::text, memo, number, reversal_of, reversed_by
      FROM journals WHERE id = ${journalId} FOR UPDATE`;
  if (!j) throw new UserError("That journal does not exist.");
  return j;
}

// ---------------------------------------------------------------------------
// Chart of accounts
// ---------------------------------------------------------------------------
export async function applyChartTemplate(entityId: string, _: ActionResult, _form: FormData): Promise<ActionResult> {
  return accountingAction("accounting.account.configure", PATHS, async (ctx, tx) => {
    const e = await entity(tx, ctx.principal, entityId, "accounting.account.configure");
    const [has] = await tx`SELECT 1 FROM ledger_accounts WHERE financial_entity_id = ${entityId} LIMIT 1`;
    if (has) throw new UserError("These books already have accounts. Add accounts one by one, or import from QuickBooks.");
    const ids = new Map<string, string>();
    for (const a of CHURCH_CHART) {
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO ledger_accounts (tenant_id, financial_entity_id, code, name, account_type, subtype, parent_id, is_postable, external_source, created_by, updated_by)
        VALUES (app_tenant_id(), ${entityId}, ${a.code}, ${a.name}, ${a.type}, ${a.subtype}, ${a.parent ? ids.get(a.parent)! : null}, ${!a.header},
                'template', ${ctx.user.id}, ${ctx.user.id}) RETURNING id`;
      ids.set(a.code, row.id);
    }
    await audit(tx, { action: "accounting.chart.template", entityType: "financial_entities", entityId, actorUserId: ctx.user.id,
      details: { accounts: CHURCH_CHART.length } });
    return `${CHURCH_CHART.length} accounts created for ${e.name}. Rename or add accounts to match your books.`;
  });
}

const AccountFields = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9.\-]{0,19}$/, "A code is up to 20 letters, digits, dots or hyphens."),
  name: z.string().trim().min(2, "A name is required.").max(160),
  accountType: z.enum(["asset", "liability", "net_assets", "income", "expense"]),
  subtype: z.string(),
  parentId: z.string().uuid().optional().or(z.literal("").transform(() => undefined)),
  isHeader: z.string().optional(),
  description: z.string().trim().max(300).default("").transform((s) => s || null),
});

/** The form sends "type:subtype" as one choice (kind). */
function withKind(form: FormData) {
  const raw: Record<string, unknown> = Object.fromEntries(form);
  if (typeof raw.kind === "string" && raw.kind.includes(":")) [raw.accountType, raw.subtype] = raw.kind.split(":");
  return raw;
}

async function checkParent(tx: Tx, entityId: string, parentId: string | undefined, type: AccountType, selfId?: string) {
  if (!parentId) return;
  const [par] = await tx<{ account_type: string; is_postable: boolean; financial_entity_id: string }[]>`
    SELECT account_type, is_postable, financial_entity_id FROM ledger_accounts WHERE id = ${parentId}`;
  if (!par || par.financial_entity_id !== entityId) throw new UserError("The parent account must be in the same books.");
  if (par.account_type !== type) throw new UserError("A sub-account must have the same type as its parent.");
  if (par.is_postable) throw new UserError("The parent must be a header account (one that groups others).");
  if (selfId) {
    // No cycles: walk up from the new parent.
    const [loop] = await tx`
      WITH RECURSIVE up AS (SELECT id, parent_id FROM ledger_accounts WHERE id = ${parentId}
                            UNION ALL SELECT a.id, a.parent_id FROM ledger_accounts a JOIN up ON a.id = up.parent_id)
      SELECT 1 FROM up WHERE id = ${selfId}`;
    if (loop) throw new UserError("An account cannot sit under one of its own sub-accounts.");
  }
}

export async function createAccount(entityId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = AccountFields.safeParse(withKind(form));
  if (!parsed.success) return { error: first(parsed.error) };
  const v = parsed.data;
  if (!SUBTYPES[v.accountType][v.subtype]) return { error: "Choose a detail type that matches the account type." };
  return accountingAction("accounting.account.configure", PATHS, async (ctx, tx) => {
    await entity(tx, ctx.principal, entityId, "accounting.account.configure");
    await checkParent(tx, entityId, v.parentId, v.accountType);
    const [dup] = await tx<{ code: string }[]>`SELECT code FROM ledger_accounts WHERE financial_entity_id = ${entityId}
      AND (code = ${v.code} OR lower(name) = lower(${v.name}))`;
    if (dup) throw new UserError(`Account ${dup.code} already uses that code or name in these books.`);
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO ledger_accounts (tenant_id, financial_entity_id, code, name, account_type, subtype, parent_id, is_postable, description, external_source, created_by, updated_by)
      VALUES (app_tenant_id(), ${entityId}, ${v.code}, ${v.name}, ${v.accountType}, ${v.subtype}, ${v.parentId ?? null}, ${!v.isHeader},
              ${v.description}, 'manual', ${ctx.user.id}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "accounting.account.create", entityType: "ledger_accounts", entityId: row.id, actorUserId: ctx.user.id,
      details: { code: v.code, name: v.name, type: v.accountType } });
    return `Account ${v.code} ${v.name} added.`;
  });
}

export async function updateAccount(accountId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = AccountFields.omit({ code: true, accountType: true, isHeader: true }).extend({
    status: z.enum(["active", "archived"]),
  }).safeParse(withKind(form));
  if (!parsed.success) return { error: first(parsed.error) };
  const v = parsed.data;
  return accountingAction("accounting.account.configure", PATHS, async (ctx, tx) => {
    const [a] = await tx<{ financial_entity_id: string; code: string; account_type: AccountType; name: string; status: string }[]>`
      SELECT financial_entity_id, code, account_type, name, status FROM ledger_accounts WHERE id = ${accountId} FOR UPDATE`;
    if (!a) throw new UserError("That account does not exist.");
    await entity(tx, ctx.principal, a.financial_entity_id, "accounting.account.configure");
    if (!SUBTYPES[a.account_type][v.subtype]) throw new UserError("Choose a detail type that matches the account type.");
    await checkParent(tx, a.financial_entity_id, v.parentId, a.account_type, accountId);
    const [dup] = await tx`SELECT 1 FROM ledger_accounts WHERE financial_entity_id = ${a.financial_entity_id} AND lower(name) = lower(${v.name}) AND id <> ${accountId}`;
    if (dup) throw new UserError("Another account in these books already has that name.");
    if (v.status === "archived") {
      const [bal] = await tx<{ net: string }[]>`
        SELECT coalesce(sum(l.debit_minor - l.credit_minor), 0)::text AS net FROM journal_lines l JOIN journals j ON j.id = l.journal_id
         WHERE l.account_id = ${accountId} AND j.status = 'posted'`;
      if (BigInt(bal.net) !== 0n) throw new UserError("An account with a balance cannot be archived. Move the balance with a journal first.");
      const [kids] = await tx`SELECT 1 FROM ledger_accounts WHERE parent_id = ${accountId} AND status = 'active'`;
      if (kids) throw new UserError("Archive or move its sub-accounts first.");
    }
    await tx`UPDATE ledger_accounts SET name = ${v.name}, subtype = ${v.subtype}, parent_id = ${v.parentId ?? null}, description = ${v.description},
               status = ${v.status}, updated_at = now(), updated_by = ${ctx.user.id} WHERE id = ${accountId}`;
    await audit(tx, { action: "accounting.account.update", entityType: "ledger_accounts", entityId: accountId, actorUserId: ctx.user.id,
      details: { name_from: a.name, name_to: v.name, status_from: a.status, status_to: v.status } });
    return `Account ${a.code} updated.`;
  });
}

// ---------------------------------------------------------------------------
// QuickBooks import
// ---------------------------------------------------------------------------
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

export async function importQuickBooks(entityId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const file = form.get("file");
  const source = form.get("source") === "quickbooks_desktop" ? "quickbooks_desktop" : "quickbooks_online";
  const openingDate = String(form.get("openingDate") ?? "").trim();
  if (!(file instanceof File) || file.size === 0) return { error: "Choose the CSV file exported from QuickBooks." };
  if (file.size > MAX_IMPORT_BYTES) return { error: "The file is larger than 2 MB. Export only the Account List or Trial Balance." };
  if (!/\.csv$/i.test(file.name)) return { error: "Export the report from QuickBooks as CSV (in Excel: Save As > CSV)." };
  if (openingDate && !/^\d{4}-\d{2}-\d{2}$/.test(openingDate)) return { error: "Check the opening balance date." };
  let parsed;
  try { parsed = readQuickBooks(await file.text()); } catch (e) { return { error: e instanceof Error ? e.message : "The file could not be read." }; }
  if (parsed.accounts.length === 0) return { error: "No accounts were found in the file." };

  return accountingAction("accounting.account.configure", PATHS, async (ctx, tx) => {
    const e = await entity(tx, ctx.principal, entityId, "accounting.account.configure");
    const existing = await tx<{ id: string; code: string; name: string; external_ref: string | null; account_type: AccountType; is_postable: boolean }[]>`
      SELECT id, code, name, external_ref, account_type, is_postable FROM ledger_accounts WHERE financial_entity_id = ${entityId}`;
    const byRef = new Map(existing.filter((a) => a.external_ref).map((a) => [a.external_ref!.toLowerCase(), a]));
    const byName = new Map(existing.map((a) => [a.name.toLowerCase(), a]));
    const codes = new Set(existing.map((a) => a.code));
    const nextCode = (t: AccountType) => {
      let c = ACCOUNT_TYPES[t].range + 10;
      while (codes.has(String(c))) c += 10;
      codes.add(String(c));
      return String(c);
    };

    // A trial balance carries no types: accounts must already exist (import the Account List first).
    let created = 0, matched = 0;
    const resolved = new Map<string, { id: string; type: AccountType }>();
    const parents = new Set(parsed.accounts.map((a) => a.parentFullName).filter(Boolean) as string[]);
    // Parents first so sub-accounts can point at them.
    const ordered = [...parsed.accounts].sort((a, b) => a.fullName.split(":").length - b.fullName.split(":").length);
    const missing: string[] = [];
    for (const qa of ordered) {
      const hit = byRef.get(qa.fullName.toLowerCase()) ?? byName.get(qa.name.toLowerCase());
      if (hit) { resolved.set(qa.fullName, { id: hit.id, type: hit.account_type }); matched++; continue; }
      if (parsed.kind === "trial_balance") { missing.push(qa.fullName); continue; }
      const map = mapQuickBooksType(qa.qbType, qa.detailType, qa.fullName) ?? { type: "asset" as AccountType, subtype: "other_asset" };
      const parent = qa.parentFullName ? resolved.get(qa.parentFullName) : undefined;
      let code = qa.number && /^[A-Za-z0-9][A-Za-z0-9.\-]{0,19}$/.test(qa.number) && !codes.has(qa.number) ? qa.number : nextCode(map.type);
      codes.add(code);
      // QuickBooks lets a parent hold a balance; here a parent with sub-accounts becomes a header,
      // and its own balance goes to a "(general)" sub-account so nothing is lost.
      const isParent = parents.has(qa.fullName);
      let name = qa.name;
      if (byName.has(name.toLowerCase())) name = `${qa.name} (${qa.parentFullName ?? "QB"})`.slice(0, 160);
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO ledger_accounts (tenant_id, financial_entity_id, code, name, account_type, subtype, parent_id, is_postable, description,
                                     external_source, external_ref, created_by, updated_by)
        VALUES (app_tenant_id(), ${entityId}, ${code}, ${name}, ${map.type}, ${map.subtype},
                ${parent && parent.type === map.type ? parent.id : null}, ${!isParent}, ${qa.description || null}, ${source}, ${qa.fullName},
                ${ctx.user.id}, ${ctx.user.id}) RETURNING id`;
      byName.set(name.toLowerCase(), { id: row.id, code, name, external_ref: qa.fullName, account_type: map.type, is_postable: !isParent });
      resolved.set(qa.fullName, { id: row.id, type: map.type });
      created++;
      if (isParent && qa.balance) {
        code = nextCode(map.type);
        const [gen] = await tx<{ id: string }[]>`
          INSERT INTO ledger_accounts (tenant_id, financial_entity_id, code, name, account_type, subtype, parent_id, is_postable, external_source, external_ref, created_by, updated_by)
          VALUES (app_tenant_id(), ${entityId}, ${code}, ${`${name} (general)`.slice(0, 160)}, ${map.type}, ${map.subtype}, ${row.id}, true, ${source},
                  ${`${qa.fullName} (own balance)`}, ${ctx.user.id}, ${ctx.user.id}) RETURNING id`;
        resolved.set(`${qa.fullName}#own`, { id: gen.id, type: map.type });
        created++;
      }
    }
    if (missing.length) {
      throw new UserError(`These trial balance accounts are not in the chart yet: ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` and ${missing.length - 5} more` : ""}. Import the Account List first.`);
    }

    // Opening balances: a DRAFT journal a second person reviews and posts.
    let openingNote = "";
    const withBalance = parsed.accounts.filter((a) => a.balance && a.balance !== 0n);
    if (openingDate && withBalance.length) {
      const lines: Line[] = [];
      for (const qa of withBalance) {
        const r = resolved.get(`${qa.fullName}#own`) ?? resolved.get(qa.fullName)!;
        const b = qa.balance!;
        lines.push({ accountId: r.id, debit: b > 0n ? b : 0n, credit: b < 0n ? -b : 0n, fundId: null, orgUnitId: null, description: `QuickBooks: ${qa.fullName}` });
      }
      const diff = lines.reduce((a, l) => a + l.debit - l.credit, 0n);
      if (diff !== 0n) {
        // Like QuickBooks, an unbalanced opening goes to Opening balance equity, shown for review.
        let obe = [...byName.values()].find((a) => a.account_type === "net_assets" && /opening balance/i.test(a.name));
        if (!obe) {
          const code = nextCode("net_assets");
          const [row] = await tx<{ id: string }[]>`
            INSERT INTO ledger_accounts (tenant_id, financial_entity_id, code, name, account_type, subtype, is_postable, external_source, created_by, updated_by)
            VALUES (app_tenant_id(), ${entityId}, ${code}, 'Opening balance equity', 'net_assets', 'opening_balance', true, ${source}, ${ctx.user.id}, ${ctx.user.id})
            RETURNING id`;
          obe = { id: row.id, code, name: "Opening balance equity", external_ref: null, account_type: "net_assets", is_postable: true };
          created++;
        }
        lines.push({ accountId: obe.id, debit: diff < 0n ? -diff : 0n, credit: diff > 0n ? diff : 0n, fundId: null, orgUnitId: null,
          description: "Difference to opening balance equity (review)" });
      }
      const jid = await insertJournal(tx, ctx.user.id, entityId, {
        date: openingDate, source: "opening_balance", memo: `Opening balances imported from ${source === "quickbooks_desktop" ? "QuickBooks Desktop" : "QuickBooks Online"} (${file.name})`,
        evidence: file.name, lines, submit: true,
      });
      openingNote = ` Opening balances are waiting for a second person to approve (journal of ${lines.length} lines).`;
      await audit(tx, { action: "accounting.import.opening", entityType: "journals", entityId: jid, actorUserId: ctx.user.id,
        details: { lines: lines.length, difference_minor: diff.toString(), file: file.name } });
    }
    await audit(tx, { action: "accounting.import.quickbooks", entityType: "financial_entities", entityId, actorUserId: ctx.user.id,
      details: { file: file.name, kind: parsed.kind, created, matched, warnings: parsed.warnings.length } });
    const warn = parsed.warnings.length ? ` ${parsed.warnings.length} warning(s): ${parsed.warnings.slice(0, 2).join(" ")}` : "";
    return `${e.name}: ${created} account(s) created, ${matched} already present.${openingNote}${warn}`;
  });
}

// ---------------------------------------------------------------------------
// Journals
// ---------------------------------------------------------------------------
async function insertJournal(tx: Tx, userId: string, entityId: string, j: {
  date: string; source: string; memo: string; evidence: string | null; lines: Line[]; submit: boolean; reversalOf?: string;
}) {
  const [row] = await tx<{ id: string }[]>`
    INSERT INTO journals (tenant_id, financial_entity_id, journal_date, source_module, memo, evidence_ref, status, reversal_of, created_by)
    VALUES (app_tenant_id(), ${entityId}, ${j.date}, ${j.source}, ${j.memo}, ${j.evidence}, 'draft', ${j.reversalOf ?? null}, ${userId})
    RETURNING id`;
  // Lines go in while it is a draft (the database refuses them later), then it is submitted.
  await writeLines(tx, entityId, row.id, j.lines);
  if (j.submit) await tx`UPDATE journals SET status = 'submitted', submitted_at = now(), submitted_by = ${userId} WHERE id = ${row.id}`;
  return row.id;
}

async function writeLines(tx: Tx, entityId: string, journalId: string, lines: Line[]) {
  await tx`DELETE FROM journal_lines WHERE journal_id = ${journalId}`;
  for (const [i, l] of lines.entries()) {
    await tx`INSERT INTO journal_lines (tenant_id, financial_entity_id, journal_id, line_no, account_id, debit_minor, credit_minor, fund_id, org_unit_id, description)
             VALUES (app_tenant_id(), ${entityId}, ${journalId}, ${i + 1}, ${l.accountId}, ${l.debit.toString()}, ${l.credit.toString()}, ${l.fundId}, ${l.orgUnitId}, ${l.description})`;
  }
}

/** Lines must use active detail accounts, and funds / units of these books. */
async function checkLineRefs(tx: Tx, entityId: string, lines: Line[]) {
  const ids = [...new Set(lines.map((l) => l.accountId))];
  const ok = await tx<{ id: string }[]>`SELECT id FROM ledger_accounts WHERE id = ANY(${ids}::uuid[]) AND financial_entity_id = ${entityId}
    AND status = 'active' AND is_postable`;
  if (ok.length !== ids.length) throw new UserError("Every line must use an active detail account of these books.");
  const funds = [...new Set(lines.map((l) => l.fundId).filter(Boolean) as string[])];
  if (funds.length) {
    const f = await tx`SELECT id FROM funds WHERE id = ANY(${funds}::uuid[]) AND financial_entity_id = ${entityId}`;
    if (f.length !== funds.length) throw new UserError("A fund on a line belongs to other books.");
  }
}

export async function saveJournal(entityId: string, journalId: string | null, _: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = z.object({
    journalDate: date,
    memo: z.string().trim().min(3, "A description of the journal is required.").max(500),
    evidenceRef: z.string().trim().max(80).default("").transform((s) => s || null),
    intent: z.enum(["draft", "submit"]).default("draft"),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: first(parsed.error) };
  const v = parsed.data;
  const checked = checkLines(linesFromForm(form), { requireBalanced: v.intent === "submit" });
  if ("error" in checked) return { error: checked.error };
  let newId: string | null = null;
  const res = await accountingAction("accounting.journal.create", PATHS, async (ctx, tx) => {
    await entity(tx, ctx.principal, entityId, "accounting.journal.create");
    await checkLineRefs(tx, entityId, checked.lines);
    const period = await periodFor(tx, entityId, v.journalDate);
    if (!period) throw new UserError(`No accounting period covers ${v.journalDate}. Open the financial year under Close & statements > Periods.`);
    if (period.status !== "open" && v.intent === "submit") throw new UserError(`${period.name} is closed. Date the journal in an open period.`);
    if (journalId) {
      const j = await journalEntity(tx, journalId);
      if (j.financial_entity_id !== entityId) throw new UserError("That journal belongs to other books.");
      if (j.status !== "draft") throw new UserError("Only a draft can be edited. Return it to draft first.");
      if (j.source_module !== "manual") throw new UserError("Only manual journals are edited here.");
      if (j.created_by !== ctx.user.id) throw new UserError("Only the person who prepared a draft can change it.");
      await tx`UPDATE journals SET journal_date = ${v.journalDate}, memo = ${v.memo}, evidence_ref = ${v.evidenceRef}, returned_note = NULL WHERE id = ${journalId}`;
      await writeLines(tx, entityId, journalId, checked.lines);
      if (v.intent === "submit") await tx`UPDATE journals SET status = 'submitted', submitted_at = now(), submitted_by = ${ctx.user.id} WHERE id = ${journalId}`;
      newId = journalId;
    } else {
      newId = await insertJournal(tx, ctx.user.id, entityId, { date: v.journalDate, source: "manual", memo: v.memo, evidence: v.evidenceRef,
        lines: checked.lines, submit: v.intent === "submit" });
    }
    await audit(tx, { action: v.intent === "submit" ? "accounting.journal.submit" : "accounting.journal.save", entityType: "journals", entityId: newId,
      actorUserId: ctx.user.id, details: { total_minor: checked.debit.toString(), lines: checked.lines.length, date: v.journalDate } });
    return v.intent === "submit" ? "Journal submitted. A second person must approve it before it posts." : "Draft saved.";
  });
  if (res?.ok && newId && !journalId) redirect(`/accounting/journals/${newId}`);
  return res;
}

export async function submitJournal(journalId: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return accountingAction("accounting.journal.create", PATHS, async (ctx, tx) => {
    const j = await journalEntity(tx, journalId);
    await entity(tx, ctx.principal, j.financial_entity_id, "accounting.journal.create");
    if (j.status !== "draft") throw new UserError("Only a draft can be submitted.");
    const lines = await tx<{ debit_minor: string; credit_minor: string }[]>`SELECT debit_minor::text, credit_minor::text FROM journal_lines WHERE journal_id = ${journalId}`;
    const dr = lines.reduce((a, l) => a + BigInt(l.debit_minor), 0n), cr = lines.reduce((a, l) => a + BigInt(l.credit_minor), 0n);
    if (lines.length < 2 || dr !== cr || dr === 0n) throw new UserError("The journal must balance (and have at least two lines) before it is submitted.");
    await tx`UPDATE journals SET status = 'submitted', submitted_at = now(), submitted_by = ${ctx.user.id}, returned_note = NULL WHERE id = ${journalId}`;
    await audit(tx, { action: "accounting.journal.submit", entityType: "journals", entityId: journalId, actorUserId: ctx.user.id });
    return "Journal submitted for approval.";
  });
}

async function nextNumber(tx: Tx, entityId: string, journalDate: string) {
  const year = Number(journalDate.slice(0, 4));
  const [rule] = await tx<{ params: { prefix?: string; padding?: number } }[]>`
    SELECT params FROM policy_rules WHERE kind = 'numbering' AND code = 'journal' AND status = 'approved'
       AND valid_from <= ${journalDate}::date AND (valid_to IS NULL OR valid_to > ${journalDate}::date)
     ORDER BY version DESC LIMIT 1`;
  const prefix = (rule?.params.prefix ?? "JNL").replace(/[^A-Z0-9]/gi, "").slice(0, 8) || "JNL";
  const pad = Math.min(Math.max(rule?.params.padding ?? 5, 3), 8);
  const [seq] = await tx<{ last_value: number }[]>`
    INSERT INTO journal_sequences (tenant_id, financial_entity_id, year, last_value) VALUES (app_tenant_id(), ${entityId}, ${year}, 1)
    ON CONFLICT (tenant_id, financial_entity_id, year) DO UPDATE SET last_value = journal_sequences.last_value + 1
    RETURNING last_value`;
  return `${prefix}-${year}-${String(seq.last_value).padStart(pad, "0")}`;
}

/** The checker approves and posts. The database refuses it if they prepared it. */
export async function approveJournal(journalId: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return accountingAction("accounting.journal.approve", PATHS, async (ctx, tx) => {
    const j = await journalEntity(tx, journalId);
    await entity(tx, ctx.principal, j.financial_entity_id, "accounting.journal.approve");
    if (j.status !== "submitted") throw new UserError("Only a submitted journal can be approved.");
    if (j.created_by === ctx.user.id) throw new UserError("You prepared this journal. A second person must approve it (maker-checker).");
    if (j.reversal_of) {
      const [orig] = await tx<{ reversed_by: string | null }[]>`SELECT reversed_by FROM journals WHERE id = ${j.reversal_of}`;
      if (orig?.reversed_by) throw new UserError("The original journal has already been reversed.");
    }
    const period = await periodFor(tx, j.financial_entity_id, j.journal_date);
    if (!period) throw new UserError(`No accounting period covers ${j.journal_date}.`);
    if (period.status !== "open") throw new UserError(`${period.name} is closed. Return the journal so it can be re-dated, or reopen the period.`);
    const number = await nextNumber(tx, j.financial_entity_id, j.journal_date);
    await tx`UPDATE journals SET status = 'posted', posted_at = now(), posted_by = ${ctx.user.id}, period_id = ${period.id}, number = ${number}
             WHERE id = ${journalId}`;
    await audit(tx, { action: "accounting.journal.post", entityType: "journals", entityId: journalId, actorUserId: ctx.user.id,
      details: { number, period: period.name, source: j.source_module } });
    return `Approved and posted as ${number}.`;
  });
}

export async function returnJournal(journalId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = String(form.get("note") ?? "").trim();
  if (note.length < 3) return { error: "Say what needs correcting." };
  return accountingAction("accounting.journal.approve", PATHS, async (ctx, tx) => {
    const j = await journalEntity(tx, journalId);
    await entity(tx, ctx.principal, j.financial_entity_id, "accounting.journal.approve");
    if (j.status !== "submitted") throw new UserError("Only a submitted journal can be returned.");
    await tx`UPDATE journals SET status = 'draft', returned_note = ${note.slice(0, 300)}, submitted_at = NULL, submitted_by = NULL WHERE id = ${journalId}`;
    await audit(tx, { action: "accounting.journal.return", entityType: "journals", entityId: journalId, actorUserId: ctx.user.id, details: { note } });
    return "Returned to the preparer for correction.";
  });
}

export async function discardJournal(journalId: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return accountingAction("accounting.journal.create", PATHS, async (ctx, tx) => {
    const j = await journalEntity(tx, journalId);
    await entity(tx, ctx.principal, j.financial_entity_id, "accounting.journal.create");
    if (j.status !== "draft") throw new UserError("Only a draft can be discarded. A posted journal is corrected by reversal.");
    if (j.created_by !== ctx.user.id) throw new UserError("Only the person who prepared a draft can discard it.");
    await tx`UPDATE journals SET status = 'discarded' WHERE id = ${journalId}`;
    await audit(tx, { action: "accounting.journal.discard", entityType: "journals", entityId: journalId, actorUserId: ctx.user.id });
    return "Draft discarded (kept for the record).";
  });
}

/** A reversal is a new journal with debits and credits swapped; it needs approval like any other. */
export async function reverseJournal(journalId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = z.object({ reversalDate: date, reason: z.string().trim().min(5, "Give the reason for the reversal.").max(300) })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: first(parsed.error) };
  const v = parsed.data;
  return accountingAction("accounting.journal.reverse", PATHS, async (ctx, tx) => {
    const j = await journalEntity(tx, journalId);
    await entity(tx, ctx.principal, j.financial_entity_id, "accounting.journal.reverse");
    if (j.status !== "posted") throw new UserError("Only a posted journal can be reversed.");
    if (j.reversed_by) throw new UserError("This journal has already been reversed.");
    if (j.source_module === "reversal") throw new UserError("A reversal is not reversed again; post a new journal instead.");
    if (v.reversalDate < j.journal_date) throw new UserError("A reversal cannot be dated before the original journal.");
    const [pending] = await tx`SELECT 1 FROM journals WHERE reversal_of = ${journalId} AND status IN ('draft','submitted')`;
    if (pending) throw new UserError("A reversal of this journal is already waiting for approval.");
    const period = await periodFor(tx, j.financial_entity_id, v.reversalDate);
    if (!period || period.status !== "open") throw new UserError("Date the reversal in an open period.");
    const lines = await tx<{ account_id: string; debit_minor: string; credit_minor: string; fund_id: string | null; org_unit_id: string | null; description: string | null }[]>`
      SELECT account_id, debit_minor::text, credit_minor::text, fund_id, org_unit_id, description FROM journal_lines WHERE journal_id = ${journalId} ORDER BY line_no`;
    const rev = reverseLines(lines.map((l) => ({ accountId: l.account_id, debit: BigInt(l.debit_minor), credit: BigInt(l.credit_minor),
      fundId: l.fund_id, orgUnitId: l.org_unit_id, description: l.description })));
    const id = await insertJournal(tx, ctx.user.id, j.financial_entity_id, { date: v.reversalDate, source: "reversal",
      memo: `Reversal of ${j.number}: ${v.reason}`.slice(0, 500), evidence: j.number, lines: rev, submit: true, reversalOf: journalId });
    await audit(tx, { action: "accounting.journal.reverse", entityType: "journals", entityId: id, actorUserId: ctx.user.id,
      details: { original: journalId, number: j.number, reason: v.reason } });
    return `Reversal of ${j.number} prepared. A second person must approve it.`;
  });
}

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------
export async function openFiscalYear(entityId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const fy = Number(form.get("fiscalYear"));
  const startMonth = Number(form.get("startMonth"));
  if (!Number.isInteger(fy) || fy < 2000 || fy > 2100) return { error: "Choose a financial year." };
  if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) return { error: "Choose the month the financial year starts." };
  return accountingAction("accounting.period.configure", PATHS, async (ctx, tx) => {
    const e = await entity(tx, ctx.principal, entityId, "accounting.period.configure");
    const periods = fiscalYearPeriods(fy, startMonth);
    const [clash] = await tx<{ name: string }[]>`SELECT name FROM accounting_periods WHERE financial_entity_id = ${entityId}
      AND daterange(start_date, end_date, '[]') && daterange(${periods[0].start}::date, ${periods[11].end}::date, '[]') LIMIT 1`;
    if (clash) throw new UserError(`These books already have periods in that year (e.g. ${clash.name}).`);
    for (const p of periods) {
      await tx`INSERT INTO accounting_periods (tenant_id, financial_entity_id, name, fiscal_year, start_date, end_date, created_by)
               VALUES (app_tenant_id(), ${entityId}, ${p.name}, ${fy}, ${p.start}, ${p.end}, ${ctx.user.id})`;
    }
    if (e.fy_start_month !== startMonth) await tx`UPDATE financial_entities SET fy_start_month = ${startMonth} WHERE id = ${entityId}`;
    await audit(tx, { action: "accounting.period.open_year", entityType: "financial_entities", entityId, actorUserId: ctx.user.id,
      details: { fiscal_year: fy, start: periods[0].start, end: periods[11].end } });
    return `Financial year ${fy} opened: ${periods[0].name} to ${periods[11].name}.`;
  });
}

export async function closePeriod(periodId: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return accountingAction("accounting.period.configure", PATHS, async (ctx, tx) => {
    const [p] = await tx<{ financial_entity_id: string; name: string; status: string; start_date: string; end_date: string }[]>`
      SELECT financial_entity_id, name, status, start_date::text, end_date::text FROM accounting_periods WHERE id = ${periodId} FOR UPDATE`;
    if (!p) throw new UserError("That period does not exist.");
    await entity(tx, ctx.principal, p.financial_entity_id, "accounting.period.configure");
    if (p.status === "closed") throw new UserError(`${p.name} is already closed.`);
    const [earlier] = await tx<{ name: string }[]>`SELECT name FROM accounting_periods WHERE financial_entity_id = ${p.financial_entity_id}
      AND end_date < ${p.start_date}::date AND status = 'open' ORDER BY start_date LIMIT 1`;
    if (earlier) throw new UserError(`Close ${earlier.name} first: periods close in order.`);
    const [waiting] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM journals WHERE financial_entity_id = ${p.financial_entity_id}
      AND status = 'submitted' AND journal_date BETWEEN ${p.start_date}::date AND ${p.end_date}::date`;
    if (waiting.n > 0) throw new UserError(`${waiting.n} journal(s) dated in ${p.name} are awaiting approval. Approve or return them first.`);
    await tx`UPDATE accounting_periods SET status = 'closed', closed_at = now(), closed_by = ${ctx.user.id} WHERE id = ${periodId}`;
    await tx`INSERT INTO period_events (tenant_id, period_id, action, actor_id) VALUES (app_tenant_id(), ${periodId}, 'closed', ${ctx.user.id})`;
    await audit(tx, { action: "accounting.period.close", entityType: "accounting_periods", entityId: periodId, actorUserId: ctx.user.id, details: { period: p.name } });
    return `${p.name} closed. Nothing more can post into it.`;
  });
}

export async function reopenPeriod(periodId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const reason = String(form.get("reason") ?? "").trim();
  if (reason.length < 5) return { error: "Reopening a closed period needs a reason." };
  return accountingAction("accounting.period.administer", PATHS, async (ctx, tx) => {
    const [p] = await tx<{ financial_entity_id: string; name: string; status: string; end_date: string }[]>`
      SELECT financial_entity_id, name, status, end_date::text FROM accounting_periods WHERE id = ${periodId} FOR UPDATE`;
    if (!p) throw new UserError("That period does not exist.");
    await entity(tx, ctx.principal, p.financial_entity_id, "accounting.period.administer");
    if (p.status !== "closed") throw new UserError(`${p.name} is not closed.`);
    const [later] = await tx<{ name: string }[]>`SELECT name FROM accounting_periods WHERE financial_entity_id = ${p.financial_entity_id}
      AND start_date > ${p.end_date}::date AND status = 'closed' ORDER BY start_date DESC LIMIT 1`;
    if (later) throw new UserError(`Reopen ${later.name} first: periods reopen from the latest.`);
    await tx`UPDATE accounting_periods SET status = 'open', closed_at = NULL, closed_by = NULL WHERE id = ${periodId}`;
    await tx`INSERT INTO period_events (tenant_id, period_id, action, reason, actor_id) VALUES (app_tenant_id(), ${periodId}, 'reopened', ${reason}, ${ctx.user.id})`;
    await audit(tx, { action: "accounting.period.reopen", entityType: "accounting_periods", entityId: periodId, actorUserId: ctx.user.id,
      details: { period: p.name, reason } });
    return `${p.name} reopened. The reason is recorded.`;
  });
}

export type { QbAccount };
