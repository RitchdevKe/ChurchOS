import type postgres from "postgres";
import { CHURCH_CHART } from "../../src/lib/accounting/catalog";
import { EDUCATION_CATEGORIES, HEALTH_CATEGORIES } from "../../src/lib/welfare/catalog";

type Sql = postgres.Sql;

/**
 * Posting mappings for welfare payments and lease income (demo; each Diocese chooses its own accounts).
 *  - Curia books: welfare (education 5110, medical 5120; paid from bank, M-Pesa or cash) and leasing.
 *  - St. Joseph books: leasing.
 *  Lease income: 4065 Vehicle hire income for vehicles a unit holds; 2050 Association money held for
 *  vehicles an association holds (the money is the association's, kept apart from the Diocese's).
 * Both books: invoices (1110), bills (2010) and vehicle insurance (5100).
 * Accounts added to the church chart template after a database was seeded are added here when missing.
 */
export async function seedPostingMappings(t: Sql, s: { T1: string; fes: Record<string, string>; by: string }) {
  const { T1, fes, by } = s;
  const NEW = ["1110", "2010", "2050", "4065", "5095", "5100", "5110", "5120"];

  const accounts = async (fe: string) => {
    const rows = await t<{ id: string; code: string }[]>`SELECT id, code FROM ledger_accounts WHERE financial_entity_id = ${fe}`;
    const ids = new Map(rows.map((r) => [r.code, r.id]));
    for (const a of CHURCH_CHART.filter((x) => NEW.includes(x.code) && !ids.has(x.code))) {
      const [row] = await t<{ id: string }[]>`
        INSERT INTO ledger_accounts (tenant_id, financial_entity_id, code, name, account_type, subtype, parent_id, is_postable, external_source, created_by, updated_by)
        VALUES (${T1}, ${fe}, ${a.code}, ${a.name}, ${a.type}, ${a.subtype}, ${a.parent ? ids.get(a.parent) ?? null : null}, true, 'template', ${by}, ${by}) RETURNING id`;
      ids.set(a.code, row.id);
    }
    return ids;
  };
  const map = async (fe: string, module: string, entries: Record<string, string>, ids: Map<string, string>) => {
    for (const [key, code] of Object.entries(entries)) {
      const acc = ids.get(code);
      if (!acc) continue;
      await t`INSERT INTO posting_mappings (tenant_id, financial_entity_id, source_module, mapping_key, account_id, updated_by)
              VALUES (${T1}, ${fe}, ${module}, ${key}, ${acc}, ${by})
              ON CONFLICT (tenant_id, financial_entity_id, source_module, mapping_key) DO NOTHING`;
    }
  };
  const leasing = { "method:mpesa": "1030", "method:bank_transfer": "1020", "method:cheque": "1020", "method:cash": "1010",
    "income:unit": "4065", "income:association": "2050" };

  const common = async (fe: string, ids: Map<string, string>) => {
    await map(fe, "receivables", { "control:account": "1110" }, ids);
    await map(fe, "payables", { "control:account": "2010" }, ids);
    await map(fe, "fleet_insurance", { "category:premium": "5100", "method:bank_transfer": "1020", "method:cheque": "1020", "method:mpesa": "1030", "method:cash": "1010" }, ids);
  };
  if (fes.curia) {
    const ids = await accounts(fes.curia);
    await common(fes.curia, ids);
    await map(fes.curia, "welfare", {
      "method:bank_transfer": "1020", "method:international_wire": "1020", "method:mpesa": "1030", "method:cheque": "1020", "method:cash": "1010",
      ...Object.fromEntries(Object.keys(EDUCATION_CATEGORIES).map((c) => [`category:${c}`, "5110"])),
      ...Object.fromEntries(Object.keys(HEALTH_CATEGORIES).map((c) => [`category:${c}`, "5120"])),
    }, ids);
    await map(fes.curia, "fleet_leasing", leasing, ids);
  }
  if (fes.stJoseph) {
    const ids = await accounts(fes.stJoseph);
    await common(fes.stJoseph, ids);
    await map(fes.stJoseph, "fleet_leasing", leasing, ids);
  }
}
