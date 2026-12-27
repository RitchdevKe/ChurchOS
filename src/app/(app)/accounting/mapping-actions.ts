"use server";

import { settingsAction } from "@/lib/settings/run";
import { UserError } from "@/lib/actions-util";
import { audit } from "@/lib/audit/log";
import { ForbiddenError } from "@/lib/rbac/authz";
import { canOnEntity, type Entity } from "@/lib/accounting/queries";
import { LEASE_INCOME_KEYS, LEASE_METHOD_KEYS, WELFARE_METHOD_KEYS } from "@/lib/accounting/source-posting";
import { PREMIUM_KEYS } from "@/lib/finance/premium-posting";
import { CATEGORY_LABEL } from "@/lib/welfare/catalog";
import type { ActionResult } from "@/components/ActionForm";

/** Which keys each module accepts, and which account types each key may use. */
export type MappedModule = "welfare" | "fleet_leasing" | "receivables" | "payables" | "fleet_insurance";
const RULES: Record<MappedModule, { keys: Set<string>; types: (key: string) => string[]; why: (key: string) => string; label: string }> = {
  welfare: {
    label: "welfare",
    keys: new Set([...Object.keys(CATEGORY_LABEL).map((c) => `category:${c}`), ...WELFARE_METHOD_KEYS.map((m) => `method:${m}`)]),
    types: (k) => (k.startsWith("method:") ? ["asset"] : ["expense", "asset"]),
    why: (k) => (k.startsWith("method:") ? "A payment comes out of an asset account (bank, cash or M-Pesa)." : "A welfare category posts to an expense account (or an asset, such as a prepayment)."),
  },
  fleet_leasing: {
    label: "leasing",
    keys: new Set([...LEASE_METHOD_KEYS.map((m) => `method:${m}`), ...Object.keys(LEASE_INCOME_KEYS).map((k) => `income:${k}`)]),
    types: (k) => (k.startsWith("method:") ? ["asset"] : ["income", "liability", "net_assets"]),
    why: (k) => (k.startsWith("method:") ? "Money received goes to an asset account (bank, cash or M-Pesa)." : "Lease income posts to an income account, or a liability when it is held for an association."),
  },
  receivables: { label: "invoices", keys: new Set(["control:account"]), types: () => ["asset"], why: () => "What customers owe is an asset account." },
  payables: { label: "bills", keys: new Set(["control:account"]), types: () => ["liability"], why: () => "What is owed to suppliers is a liability account." },
  fleet_insurance: {
    label: "vehicle insurance", keys: new Set(PREMIUM_KEYS),
    types: (k) => (k === "category:premium" ? ["expense", "asset"] : k === "method:premium_finance" ? ["liability"] : ["asset"]),
    why: (k) => (k === "category:premium" ? "Premiums post to an expense account (or an asset, such as a prepayment)." : k === "method:premium_finance" ? "Premium finance is a loan, so it is a liability account." : "A payment comes out of an asset account (bank, cash or M-Pesa)."),
  },
};

export async function saveSourceMappings(module: MappedModule, entityId: string, _: ActionResult, form: FormData): Promise<ActionResult> {
  const rule = RULES[module];
  if (!rule) return { error: "Unknown module." };
  return settingsAction("accounting.account.configure", ["/accounting/chart-of-accounts"], async (ctx, tx) => {
    const [e] = await tx<Entity[]>`SELECT id, name, code, reporting_org_unit_id, accounting_basis, fy_start_month FROM financial_entities WHERE id = ${entityId}`;
    if (!e) throw new UserError("Those books do not exist.");
    if (!canOnEntity(ctx.principal, "accounting.account.configure", e)) throw new ForbiddenError("accounting.account.configure");
    const accounts = new Map((await tx<{ id: string; account_type: string }[]>`
      SELECT id, account_type FROM ledger_accounts WHERE financial_entity_id = ${entityId} AND status = 'active' AND is_postable`).map((a) => [a.id, a.account_type]));
    const funds = new Set((await tx<{ id: string }[]>`SELECT id FROM funds WHERE financial_entity_id = ${entityId}`).map((f) => f.id));
    const changes: Record<string, string | null> = {};
    for (const [k, val] of form.entries()) {
      const m = /^map\[([a-z]+:[A-Za-z0-9_]+)\]$/.exec(k);
      if (!m || !rule.keys.has(m[1])) continue;
      const key = m[1], accountId = String(val);
      const fundId = String(form.get(`fund[${key}]`) ?? "") || null;
      if (!accountId) {
        await tx`DELETE FROM posting_mappings WHERE financial_entity_id = ${entityId} AND source_module = ${module} AND mapping_key = ${key}`;
        changes[key] = null;
        continue;
      }
      const type = accounts.get(accountId);
      if (!type) throw new UserError("Choose active detail accounts of these books.");
      if (!rule.types(key).includes(type)) throw new UserError(rule.why(key));
      if (fundId && !funds.has(fundId)) throw new UserError("That fund belongs to other books.");
      await tx`INSERT INTO posting_mappings (tenant_id, financial_entity_id, source_module, mapping_key, account_id, fund_id, updated_by)
               VALUES (app_tenant_id(), ${entityId}, ${module}, ${key}, ${accountId}, ${fundId}, ${ctx.user.id})
               ON CONFLICT (tenant_id, financial_entity_id, source_module, mapping_key)
               DO UPDATE SET account_id = EXCLUDED.account_id, fund_id = EXCLUDED.fund_id, updated_at = now(), updated_by = EXCLUDED.updated_by`;
      changes[key] = accountId;
    }
    await audit(tx, { action: `accounting.mappings.${module}`, entityType: "financial_entities", entityId, actorUserId: ctx.user.id, details: { changes } });
    return `Posting mappings for ${rule.label} saved for ${e.name}.`;
  });
}
