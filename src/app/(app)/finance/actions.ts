"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireContext } from "@/lib/auth/session";
import { withTenant, type Tx } from "@/lib/db";
import { can, ForbiddenError, type Principal } from "@/lib/rbac/authz";
import { settingsAction } from "@/lib/settings/run";
import { UserError, toResult } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { todayIn } from "@/lib/fleet/queries";
import { periodFor, canOnEntity, type Entity } from "@/lib/accounting/queries";
import { nextDocumentNumber, nextJournalNumber } from "@/lib/accounting/numbering";
import { collectionJournal, describeKey } from "@/lib/collections/posting";
import { entityForUnit } from "@/lib/collections/queries";
import { METHODS, toMinor, kesMinor, type DeviceBatch, type SyncResult } from "@/lib/collections/catalog";
import type { ActionResult } from "@/components/ActionForm";

const PATHS = ["/finance/collections", "/accounting/journals", "/dashboard"];
const MAX_LINES = 40;

type Batch = { id: string; status: string; org_unit_id: string; financial_entity_id: string; created_by: string; submitted_by: string | null;
  number: string | null; collection_date: string; service: string; total_minor: string; unit_code: string; unit: string; deposit_ref: string | null };

async function loadBatch(tx: Tx, id: string): Promise<Batch> {
  const [b] = await tx<Batch[]>`
    SELECT b.id, b.status, b.org_unit_id, b.financial_entity_id, b.created_by, b.submitted_by, b.number, b.collection_date::text, b.service,
           b.total_minor::text, u.code AS unit_code, u.name AS unit, b.deposit_ref
      FROM collection_batches b JOIN org_units u ON u.id = b.org_unit_id WHERE b.id = ${id} FOR UPDATE OF b`;
  if (!b) throw new UserError("That collection batch does not exist.");
  return b;
}
const need = (p: Principal, perm: string, orgUnitId: string) => { if (!can(p, perm, { orgUnitId })) throw new ForbiddenError(perm); };
const event = (tx: Tx, batchId: string, action: string, from: string | null, to: string, actor: string, note: string | null = null) =>
  tx`INSERT INTO collection_batch_events (tenant_id, batch_id, action, from_status, to_status, note, actor_id)
     VALUES (app_tenant_id(), ${batchId}, ${action}, ${from}, ${to}, ${note}, ${actor})`;

async function submitInTx(tx: Tx, b: Batch, userId: string) {
  const number = b.number ?? await nextDocumentNumber(tx, "collection_batch", "COL", b.collection_date, b.unit_code);
  await tx`UPDATE collection_batches SET status = 'submitted', number = ${number}, submitted_at = now(), submitted_by = ${userId},
             returned_note = NULL, updated_at = now() WHERE id = ${b.id}`;
  await event(tx, b.id, "submitted", b.status, "submitted", userId);
  return number;
}

// ---------------------------------------------------------------------------
// Capture and sync (the capture screen calls this for every batch on the device)
// ---------------------------------------------------------------------------
const Payload = z.object({
  clientRef: z.string().uuid(),
  orgUnitId: z.string().uuid("Choose where it was collected."),
  collectionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the collection date."),
  service: z.string().trim().min(2, "Say which Mass or service (e.g. Sunday 2nd Mass).").max(80),
  countedBy: z.string().trim().max(160),
  notes: z.string().trim().max(500),
  lines: z.array(z.object({ categoryId: z.string(), method: z.string(), amount: z.string(), reference: z.string().max(80) })).max(MAX_LINES),
  savedAt: z.string(),
  capturedOffline: z.boolean(),
});

/**
 * Save (create or update) a batch from the device by its client reference,
 * optionally submitting it. Idempotent: sending the same copy twice changes
 * nothing. Never overwrites a batch that has moved on at the parish
 * (submitted, verified, posted): that is reported as a conflict instead.
 */
export async function syncBatch(input: DeviceBatch, opts: { submit?: boolean; allowDuplicate?: boolean } = {}): Promise<SyncResult> {
  const parsed = Payload.safeParse(input);
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message ?? "Check the batch." };
  const v = parsed.data;
  const lines = v.lines.filter((l) => l.categoryId || l.amount.trim());
  for (const [i, l] of lines.entries()) {
    if (!l.categoryId) return { status: "error", message: `Line ${i + 1}: choose a category.` };
    if (!METHODS[l.method]) return { status: "error", message: `Line ${i + 1}: choose how it was received.` };
    const m = toMinor(l.amount);
    if (m === null || m <= 0n) return { status: "error", message: `Line ${i + 1}: enter an amount in KES (e.g. 1,250 or 1250.50).` };
  }
  if (opts.submit && lines.length === 0) return { status: "error", message: "Add at least one line before submitting." };
  try {
    const ctx = await requireContext();
    const today = todayIn(ctx.tenant.timezone);
    if (v.collectionDate > today) return { status: "error", message: "The collection date cannot be in the future." };
    const result = await withTenant({ tenantId: ctx.tenant.id, userId: ctx.user.id }, async (tx): Promise<SyncResult> => {
      const p = ctx.principal;
      need(p, "finance.collection.create", v.orgUnitId);
      if (opts.submit) need(p, "finance.collection.submit", v.orgUnitId);
      const fe = await entityForUnit(tx, v.orgUnitId, v.collectionDate);
      if (!fe) throw new UserError("That unit did not report to any books on the collection date. Ask the parish office.");
      const cats = await tx<{ id: string }[]>`SELECT id FROM collection_categories WHERE id = ANY(${lines.map((l) => l.categoryId)}::uuid[]) AND status = 'active'`;
      if (new Set(lines.map((l) => l.categoryId)).size !== cats.length) throw new UserError("A category on this batch is no longer in use. Choose another.");
      const total = lines.reduce((a, l) => a + toMinor(l.amount)!, 0n);

      const [existing] = await tx<{ id: string; status: string; number: string | null; created_by: string; org_unit_id: string }[]>`
        SELECT id, status, number, created_by, org_unit_id FROM collection_batches WHERE client_ref = ${v.clientRef} FOR UPDATE`;
      let id: string, from: string | null = null;
      if (existing) {
        if (!["draft", "returned"].includes(existing.status)) {
          return { status: "conflict", serverId: existing.id, serverStatus: existing.status, number: existing.number,
            message: `Already ${existing.status} at the parish${existing.number ? ` as ${existing.number}` : ""}; this device copy was not applied.` };
        }
        need(p, "finance.collection.edit_draft", existing.org_unit_id);
        if (existing.created_by !== ctx.user.id && !can(p, "finance.collection.edit_draft", { orgUnitId: v.orgUnitId })) throw new ForbiddenError("finance.collection.edit_draft");
        id = existing.id; from = existing.status;
        await tx`UPDATE collection_batches SET org_unit_id = ${v.orgUnitId}, financial_entity_id = ${fe.id}, collection_date = ${v.collectionDate},
                   service = ${v.service}, counted_by = ${v.countedBy || null}, notes = ${v.notes || null}, total_minor = ${total.toString()},
                   device_saved_at = ${v.savedAt}, updated_at = now() WHERE id = ${id}`;
        await tx`DELETE FROM collection_lines WHERE batch_id = ${id}`;
      } else {
        if (!opts.allowDuplicate) {
          const [dup] = await tx<{ number: string | null; status: string; total_minor: string }[]>`
            SELECT number, status, total_minor::text FROM collection_batches WHERE org_unit_id = ${v.orgUnitId} AND collection_date = ${v.collectionDate}
               AND lower(service) = lower(${v.service}) AND status <> 'cancelled' LIMIT 1`;
          if (dup) return { status: "duplicate", message: "A batch for the same place, date and service already exists.",
            existing: { number: dup.number, status: dup.status, total: dup.total_minor } };
        }
        const [row] = await tx<{ id: string }[]>`
          INSERT INTO collection_batches (tenant_id, client_ref, org_unit_id, financial_entity_id, collection_date, service, counted_by, notes,
                                          total_minor, captured_offline, device_saved_at, created_by)
          VALUES (app_tenant_id(), ${v.clientRef}, ${v.orgUnitId}, ${fe.id}, ${v.collectionDate}, ${v.service}, ${v.countedBy || null}, ${v.notes || null},
                  ${total.toString()}, ${v.capturedOffline}, ${v.savedAt}, ${ctx.user.id}) RETURNING id`;
        id = row.id;
        await event(tx, id, "created", null, "draft", ctx.user.id, v.capturedOffline ? "Captured offline and synced" : null);
      }
      for (const [i, l] of lines.entries()) {
        await tx`INSERT INTO collection_lines (tenant_id, batch_id, line_no, category_id, method, amount_minor, reference)
                 VALUES (app_tenant_id(), ${id}, ${i + 1}, ${l.categoryId}, ${l.method}, ${toMinor(l.amount)!.toString()}, ${l.reference.trim() || null})`;
      }
      if (existing) await event(tx, id, "synced", from, from!, ctx.user.id);
      let number: string | null = existing?.number ?? null;
      if (opts.submit) {
        const b = await loadBatch(tx, id);
        number = await submitInTx(tx, b, ctx.user.id);
      }
      await audit(tx, { action: opts.submit ? "finance.collection.submit" : "finance.collection.save", entityType: "collection_batches", entityId: id,
        actorUserId: ctx.user.id, details: { total_minor: total.toString(), lines: lines.length, offline: v.capturedOffline } });
      return opts.submit
        ? { status: "submitted", serverId: id, number, serverStatus: "submitted", message: `Submitted as ${number} (KES ${kesMinor(total)}). The parish verifies it next.` }
        : { status: "synced", serverId: id, number, serverStatus: from ?? "draft", message: "Saved to the server as a draft." };
    });
    for (const path of PATHS) revalidatePath(path);
    return result;
  } catch (e) {
    const r = toResult(e);
    return { status: "error", message: r?.error ?? "Not saved." };
  }
}

// ---------------------------------------------------------------------------
// Parish workflow (online only)
// ---------------------------------------------------------------------------
export async function submitBatch(batchId: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return settingsAction("finance.collection.submit", PATHS, async (ctx, tx) => {
    const b = await loadBatch(tx, batchId);
    need(ctx.principal, "finance.collection.submit", b.org_unit_id);
    if (!["draft", "returned"].includes(b.status)) throw new UserError("Only a draft or returned batch can be submitted.");
    const [n] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM collection_lines WHERE batch_id = ${batchId}`;
    if (n.n === 0) throw new UserError("Add at least one line before submitting.");
    const number = await submitInTx(tx, b, ctx.user.id);
    await audit(tx, { action: "finance.collection.submit", entityType: "collection_batches", entityId: batchId, actorUserId: ctx.user.id });
    return `Submitted as ${number}.`;
  });
}

export async function verifyBatch(batchId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const depositRef = String(form.get("depositRef") ?? "").trim();
  const note = String(form.get("note") ?? "").trim();
  if (depositRef.length < 3) return { error: "Enter the deposit slip, M-Pesa statement or cash receipt reference you checked." };
  return settingsAction("finance.collection.verify", PATHS, async (ctx, tx) => {
    const b = await loadBatch(tx, batchId);
    need(ctx.principal, "finance.collection.verify", b.org_unit_id);
    if (b.status !== "submitted") throw new UserError("Only a submitted batch can be verified.");
    if (b.created_by === ctx.user.id || b.submitted_by === ctx.user.id) {
      throw new UserError("You captured or submitted this batch, so another person must verify it (maker-checker).");
    }
    const period = await periodFor(tx, b.financial_entity_id, b.collection_date);
    if (period && period.status !== "open") throw new UserError(`${period.name} is closed in the parish books. Ask the accountant to reopen it, or return the batch.`);
    await tx`UPDATE collection_batches SET status = 'verified', verified_at = now(), verified_by = ${ctx.user.id}, deposit_ref = ${depositRef.slice(0, 80)},
               verification_note = ${note.slice(0, 300) || null}, updated_at = now() WHERE id = ${batchId}`;
    await event(tx, batchId, "verified", "submitted", "verified", ctx.user.id, `Checked against ${depositRef}${note ? `: ${note}` : ""}`);
    await audit(tx, { action: "finance.collection.verify", entityType: "collection_batches", entityId: batchId, actorUserId: ctx.user.id,
      details: { deposit_ref: depositRef, total_minor: b.total_minor } });
    return `${b.number} verified. It can now be posted to the books.`;
  });
}

export async function returnBatch(batchId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const note = String(form.get("note") ?? "").trim();
  if (note.length < 5) return { error: "Say what needs correcting, so the outstation can fix it." };
  return settingsAction("finance.collection.reject", PATHS, async (ctx, tx) => {
    const b = await loadBatch(tx, batchId);
    need(ctx.principal, "finance.collection.reject", b.org_unit_id);
    if (!["submitted", "verified"].includes(b.status)) throw new UserError("Only a submitted or verified batch can be returned.");
    await tx`UPDATE collection_batches SET status = 'returned', returned_note = ${note.slice(0, 300)}, verified_at = NULL, verified_by = NULL,
               deposit_ref = NULL, verification_note = NULL, updated_at = now() WHERE id = ${batchId}`;
    await event(tx, batchId, "returned", b.status, "returned", ctx.user.id, note);
    await audit(tx, { action: "finance.collection.return", entityType: "collection_batches", entityId: batchId, actorUserId: ctx.user.id, details: { note } });
    return `${b.number} returned for correction.`;
  });
}

export async function cancelBatch(batchId: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return settingsAction("finance.collection.edit_draft", PATHS, async (ctx, tx) => {
    const b = await loadBatch(tx, batchId);
    need(ctx.principal, "finance.collection.edit_draft", b.org_unit_id);
    if (!["draft", "returned"].includes(b.status)) throw new UserError("Only a draft or returned batch can be cancelled.");
    await tx`UPDATE collection_batches SET status = 'cancelled', updated_at = now() WHERE id = ${batchId}`;
    await event(tx, batchId, "cancelled", b.status, "cancelled", ctx.user.id);
    await audit(tx, { action: "finance.collection.cancel", entityType: "collection_batches", entityId: batchId, actorUserId: ctx.user.id });
    return "Batch cancelled (kept for the record).";
  });
}

/** Post a verified batch: a balanced journal in the parish books through the posting mappings. */
export async function postBatch(batchId: string, _: ActionResult, _f: FormData): Promise<ActionResult> {
  return settingsAction("finance.collection.post", PATHS, async (ctx, tx) => {
    const b = await loadBatch(tx, batchId);
    need(ctx.principal, "finance.collection.post", b.org_unit_id);
    if (b.status !== "verified") throw new UserError("Only a verified batch can be posted.");
    const period = await periodFor(tx, b.financial_entity_id, b.collection_date);
    if (!period) throw new UserError(`The parish books have no accounting period for ${b.collection_date}. The accountant opens the financial year under Accounting > Close & statements.`);
    if (period.status !== "open") throw new UserError(`${period.name} is closed in the parish books.`);
    const lines = await tx<{ code: string; name: string; fund_code: string | null; method: string; amount_minor: string }[]>`
      SELECT c.code, c.name, c.fund_code, l.method, l.amount_minor::text FROM collection_lines l JOIN collection_categories c ON c.id = l.category_id
       WHERE l.batch_id = ${batchId} ORDER BY l.line_no`;
    const mappings = await tx<{ key: string; accountId: string; fundId: string | null }[]>`
      SELECT m.mapping_key AS key, m.account_id AS "accountId", m.fund_id AS "fundId" FROM posting_mappings m
        JOIN ledger_accounts a ON a.id = m.account_id AND a.status = 'active' AND a.is_postable
       WHERE m.financial_entity_id = ${b.financial_entity_id} AND m.source_module = 'collections'`;
    const funds = await tx<{ id: string; code: string }[]>`SELECT id, code FROM funds WHERE financial_entity_id = ${b.financial_entity_id} AND status = 'active'`;
    const built = collectionJournal(lines.map((l) => ({ categoryCode: l.code, categoryName: l.name, categoryFundCode: l.fund_code, method: l.method,
      amount: BigInt(l.amount_minor) })), mappings, funds, b.org_unit_id);
    if ("missing" in built) {
      throw new UserError(`The parish books do not say where to post ${built.missing.map(describeKey).join(", ")}. Set them under Accounting > Chart of accounts > Posting mappings.`);
    }
    const [j] = await tx<{ id: string }[]>`
      INSERT INTO journals (tenant_id, financial_entity_id, journal_date, source_module, source_record_id, memo, evidence_ref, status, created_by)
      VALUES (app_tenant_id(), ${b.financial_entity_id}, ${b.collection_date}, 'collections', ${batchId},
              ${`Collection ${b.number}: ${b.unit}, ${b.service}`.slice(0, 500)}, ${b.deposit_ref}, 'draft', ${ctx.user.id}) RETURNING id`;
    for (const [i, l] of built.lines.entries()) {
      await tx`INSERT INTO journal_lines (tenant_id, financial_entity_id, journal_id, line_no, account_id, debit_minor, credit_minor, fund_id, org_unit_id, description)
               VALUES (app_tenant_id(), ${b.financial_entity_id}, ${j.id}, ${i + 1}, ${l.accountId}, ${l.debit.toString()}, ${l.credit.toString()},
                       ${l.fundId}, ${l.orgUnitId}, ${l.description})`;
    }
    const number = await nextJournalNumber(tx, b.financial_entity_id, b.collection_date);
    await tx`UPDATE journals SET status = 'submitted', submitted_at = now(), submitted_by = ${ctx.user.id} WHERE id = ${j.id}`;
    await tx`UPDATE journals SET status = 'posted', posted_at = now(), posted_by = ${ctx.user.id}, period_id = ${period.id}, number = ${number} WHERE id = ${j.id}`;
    await tx`UPDATE collection_batches SET status = 'posted', journal_id = ${j.id}, posted_at = now(), posted_by = ${ctx.user.id}, updated_at = now() WHERE id = ${batchId}`;
    await event(tx, batchId, "posted", "verified", "posted", ctx.user.id, `Journal ${number}`);
    await audit(tx, { action: "finance.collection.post", entityType: "collection_batches", entityId: batchId, actorUserId: ctx.user.id,
      details: { journal: number, total_minor: built.total.toString() } });
    return `${b.number} posted to the books as journal ${number}.`;
  });
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
export async function saveCollectionMappings(entityId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  return settingsAction("accounting.account.configure", ["/accounting/chart-of-accounts", "/finance/collections"], async (ctx, tx) => {
    const [e] = await tx<Entity[]>`SELECT id, name, code, reporting_org_unit_id, accounting_basis, fy_start_month FROM financial_entities WHERE id = ${entityId}`;
    if (!e) throw new UserError("Those books do not exist.");
    if (!canOnEntity(ctx.principal, "accounting.account.configure", e)) throw new ForbiddenError("accounting.account.configure");
    const accounts = new Map((await tx<{ id: string; account_type: string }[]>`
      SELECT id, account_type FROM ledger_accounts WHERE financial_entity_id = ${entityId} AND status = 'active' AND is_postable`).map((a) => [a.id, a.account_type]));
    const funds = new Set((await tx<{ id: string }[]>`SELECT id FROM funds WHERE financial_entity_id = ${entityId}`).map((f) => f.id));
    let saved = 0;
    for (const [k, val] of form.entries()) {
      const m = /^map\[((?:method|category):[A-Za-z0-9_]+)\]$/.exec(k);
      if (!m) continue;
      const key = m[1], accountId = String(val);
      const fundId = String(form.get(`fund[${key}]`) ?? "") || null;
      if (!accountId) { await tx`DELETE FROM posting_mappings WHERE financial_entity_id = ${entityId} AND source_module = 'collections' AND mapping_key = ${key}`; continue; }
      const type = accounts.get(accountId);
      if (!type) throw new UserError("Choose active detail accounts of these books.");
      if (key.startsWith("method:") && type !== "asset") throw new UserError(`Money received by ${METHODS[key.slice(7)] ?? key} must go to an asset account (cash, bank or M-Pesa).`);
      if (key.startsWith("category:") && !["income", "liability", "net_assets"].includes(type)) {
        throw new UserError("A collection category posts to an income account, or to a liability when it is held for someone else (e.g. Peter's Pence).");
      }
      if (fundId && !funds.has(fundId)) throw new UserError("That fund belongs to other books.");
      await tx`INSERT INTO posting_mappings (tenant_id, financial_entity_id, source_module, mapping_key, account_id, fund_id, updated_by)
               VALUES (app_tenant_id(), ${entityId}, 'collections', ${key}, ${accountId}, ${fundId}, ${ctx.user.id})
               ON CONFLICT (tenant_id, financial_entity_id, source_module, mapping_key)
               DO UPDATE SET account_id = EXCLUDED.account_id, fund_id = EXCLUDED.fund_id, updated_at = now(), updated_by = EXCLUDED.updated_by`;
      saved++;
    }
    await audit(tx, { action: "accounting.mappings.collections", entityType: "financial_entities", entityId, actorUserId: ctx.user.id, details: { saved } });
    return `Posting mappings saved for ${e.name}.`;
  });
}

export async function createCategory(_: ActionResult, form: FormData): Promise<ActionResult> {
  const parsed = z.object({
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,20}$/, "A code is 2 to 20 capital letters, digits or underscores."),
    name: z.string().trim().min(2, "A name is required.").max(80),
    kind: z.enum(["offertory", "tithe", "thanksgiving", "special", "donation", "harambee", "other"]),
    fundCode: z.string().trim().toUpperCase().max(20).default("").transform((s) => s || null),
    description: z.string().trim().max(300).default("").transform((s) => s || null),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  return settingsAction("finance.collection.configure", PATHS, async (ctx, tx) => {
    const [dup] = await tx`SELECT 1 FROM collection_categories WHERE code = ${v.code}`;
    if (dup) throw new UserError("That category code is already in use.");
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO collection_categories (tenant_id, code, name, kind, fund_code, description, created_by)
      VALUES (app_tenant_id(), ${v.code}, ${v.name}, ${v.kind}, ${v.fundCode}, ${v.description}, ${ctx.user.id}) RETURNING id`;
    await audit(tx, { action: "finance.collection.category.create", entityType: "collection_categories", entityId: row.id, actorUserId: ctx.user.id, details: v });
    return `Category ${v.name} added. Each parish's accountant maps it to an account before batches with it can post.`;
  });
}
