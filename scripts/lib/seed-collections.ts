import type postgres from "postgres";
import { randomUUID } from "node:crypto";
import { collectionJournal } from "../../src/lib/collections/posting";

type Sql = postgres.Sql;

/**
 * Collections demo data: the Diocese's categories, St. Joseph's posting
 * mappings, and batches from Kambi and Mlimani outstations and the parish at
 * every stage (posted, verified, submitted, returned, draft captured offline).
 * Amounts are FICTIONAL. ASSUMPTION: categories are demo configuration.
 */
export async function seedCollections(t: Sql, s: {
  T1: string; u1: Record<string, string>; fes: Record<string, string>; r1: Record<string, string>; users1: Record<string, string>;
  categoryOwner: string;
  user: (tenantId: string, email: string, name: string, personId?: string | null) => Promise<string>;
  person: (tenantId: string, name: string, category: string, title?: string | null) => Promise<string>;
  assign: (tenantId: string, userId: string, roleId: string, scope: { tenant: true } | { unit: string; descendants?: boolean }) => Promise<string>;
}) {
  const { T1, u1, fes, users1 } = s;
  // Parish collection officer: records the parish Masses and helps the outstations (the parish office verifies).
  const pCol = await s.person(T1, "Joseph Kamande", "lay");
  users1.collectorSJ = await s.user(T1, "collections.stjoseph@mwangaza.demo", "Joseph Kamande", pCol);
  await s.assign(T1, users1.collectorSJ, s.r1.outstation_collection_officer, { unit: u1.stJoseph, descendants: true });
  const cats: [string, string, string, string | null, number][] = [
    ["SUN", "Sunday offertory", "offertory", null, 10], ["TITHE", "Tithe", "tithe", null, 20], ["THANKS", "Thanksgiving", "thanksgiving", null, 30],
    ["BUILD", "Church building collection", "special", "BLD", 40], ["CHARITY", "Charity / poor box", "special", "CHA", 50],
    ["PETERS", "Peter's Pence (held for remittance)", "special", null, 60], ["HARAMBEE", "Harambee", "harambee", null, 70],
  ];
  const cat: Record<string, { id: string; name: string; fund: string | null }> = {};
  for (const [code, name, kind, fund, sort] of cats) {
    const [r] = await t<{ id: string }[]>`INSERT INTO collection_categories (tenant_id, code, name, kind, fund_code, sort_order, created_by)
      VALUES (${T1}, ${code}, ${name}, ${kind}, ${fund}, ${sort}, ${s.categoryOwner}) RETURNING id`;
    cat[code] = { id: r.id, name, fund };
  }

  // St. Joseph's posting mappings (needs its chart of accounts).
  const fe = fes.stJoseph;
  const acct = async (code: string) => (await t<{ id: string }[]>`SELECT id FROM ledger_accounts WHERE financial_entity_id = ${fe} AND code = ${code}`)[0]?.id;
  if (!(await acct("1010"))) return;
  const general = (await t<{ id: string }[]>`SELECT id FROM funds WHERE financial_entity_id = ${fe} AND code = 'GEN'`)[0].id;
  const maps: [string, string, string | null][] = [
    ["method:cash", "1010", null], ["method:mpesa", "1030", null], ["method:bank", "1020", null], ["method:cheque", "1020", null],
    ["category:SUN", "4010", general], ["category:TITHE", "4020", general], ["category:THANKS", "4030", general],
    ["category:BUILD", "4050", null], ["category:CHARITY", "4040", null], ["category:PETERS", "2030", null], ["category:HARAMBEE", "4090", general],
  ];
  const mappings: { key: string; accountId: string; fundId: string | null }[] = [];
  for (const [key, code, fund] of maps) {
    const accountId = (await acct(code))!;
    await t`INSERT INTO posting_mappings (tenant_id, financial_entity_id, source_module, mapping_key, account_id, fund_id)
            VALUES (${T1}, ${fe}, 'collections', ${key}, ${accountId}, ${fund})`;
    mappings.push({ key, accountId, fundId: fund });
  }
  const funds = await t<{ id: string; code: string }[]>`SELECT id, code FROM funds WHERE financial_entity_id = ${fe}`;
  const units = await t<{ id: string; code: string; name: string }[]>`SELECT id, code, name FROM org_units WHERE id IN (${u1.kambi}, ${u1.mlimani}, ${u1.stJoseph})`;
  const unit = (id: string) => units.find((u) => u.id === id)!;

  // Dates: the last few days, never before the first of last month.
  const now = new Date();
  const floor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const ago = (n: number) => new Date(Math.max(now.getTime() - n * 86400_000, floor.getTime())).toISOString().slice(0, 10);

  const officer = users1.kambi, office = users1.finSJ;
  const seq = new Map<string, number>();
  const nextCol = async (unitCode: string, date: string) => {
    const year = Number(date.slice(0, 4));
    const k = `${unitCode}|${year}`;
    const v = (seq.get(k) ?? 0) + 1;
    seq.set(k, v);
    await t`INSERT INTO document_sequences (tenant_id, document, scope_key, year, last_value) VALUES (${T1}, 'collection_batch', ${unitCode}, ${year}, ${v})
            ON CONFLICT (tenant_id, document, scope_key, year) DO UPDATE SET last_value = EXCLUDED.last_value`;
    return `COL-${unitCode.replace(/[^A-Za-z0-9]/g, "")}-${year}-${String(v).padStart(5, "0")}`;
  };

  type L = [string, string, number, string?];
  async function batch(b: { unit: string; date: string; service: string; counted: string; lines: L[]; by: string;
    to: "draft" | "submitted" | "returned" | "verified" | "posted"; offline?: boolean; note?: string; deposit?: string }) {
    const total = b.lines.reduce((a, l) => a + l[2] * 100, 0);
    const [row] = await t<{ id: string }[]>`
      INSERT INTO collection_batches (tenant_id, client_ref, org_unit_id, financial_entity_id, collection_date, service, counted_by, total_minor,
                                      captured_offline, device_saved_at, created_by)
      VALUES (${T1}, ${randomUUID()}, ${b.unit}, ${fe}, ${b.date}, ${b.service}, ${b.counted}, ${String(total)}, ${!!b.offline},
              ${b.offline ? new Date() : null}, ${b.by}) RETURNING id`;
    const id = row.id;
    const ev = (action: string, from: string | null, to: string, actor: string, note: string | null = null) =>
      t`INSERT INTO collection_batch_events (tenant_id, batch_id, action, from_status, to_status, note, actor_id) VALUES (${T1}, ${id}, ${action}, ${from}, ${to}, ${note}, ${actor})`;
    await ev("created", null, "draft", b.by, b.offline ? "Captured offline and synced" : null);
    for (const [i, [code, method, amount, ref]] of b.lines.entries()) {
      await t`INSERT INTO collection_lines (tenant_id, batch_id, line_no, category_id, method, amount_minor, reference)
              VALUES (${T1}, ${id}, ${i + 1}, ${cat[code].id}, ${method}, ${String(amount * 100)}, ${ref ?? null})`;
    }
    if (b.to === "draft") return id;
    const number = await nextCol(unit(b.unit).code, b.date);
    await t`UPDATE collection_batches SET status = 'submitted', number = ${number}, submitted_at = now(), submitted_by = ${b.by} WHERE id = ${id}`;
    await ev("submitted", "draft", "submitted", b.by);
    if (b.to === "submitted") return id;
    if (b.to === "returned") {
      await t`UPDATE collection_batches SET status = 'returned', returned_note = ${b.note!} WHERE id = ${id}`;
      await ev("returned", "submitted", "returned", office, b.note!);
      return id;
    }
    await t`UPDATE collection_batches SET status = 'verified', verified_at = now(), verified_by = ${office}, deposit_ref = ${b.deposit!} WHERE id = ${id}`;
    await ev("verified", "submitted", "verified", office, `Checked against ${b.deposit}`);
    if (b.to === "verified") return id;
    const built = collectionJournal(b.lines.map(([code, method, amount]) => ({ categoryCode: code, categoryName: cat[code].name, categoryFundCode: cat[code].fund,
      method, amount: BigInt(amount * 100) })), mappings, funds, b.unit);
    if ("missing" in built) throw new Error(`Seed mapping missing: ${built.missing.join(", ")}`);
    const [period] = await t<{ id: string }[]>`SELECT id FROM accounting_periods WHERE financial_entity_id = ${fe} AND ${b.date}::date BETWEEN start_date AND end_date AND status = 'open'`;
    if (!period) return id; // books closed for that date: leave it verified
    const year = Number(b.date.slice(0, 4));
    const [sq] = await t<{ last_value: number }[]>`
      INSERT INTO journal_sequences (tenant_id, financial_entity_id, year, last_value) VALUES (${T1}, ${fe}, ${year}, 1)
      ON CONFLICT (tenant_id, financial_entity_id, year) DO UPDATE SET last_value = journal_sequences.last_value + 1 RETURNING last_value`;
    const [j] = await t<{ id: string }[]>`
      INSERT INTO journals (tenant_id, financial_entity_id, journal_date, source_module, source_record_id, memo, evidence_ref, status, created_by)
      VALUES (${T1}, ${fe}, ${b.date}, 'collections', ${id}, ${`Collection ${number}: ${unit(b.unit).name}, ${b.service}`}, ${b.deposit!}, 'draft', ${office}) RETURNING id`;
    for (const [i, l] of built.lines.entries()) {
      await t`INSERT INTO journal_lines (tenant_id, financial_entity_id, journal_id, line_no, account_id, debit_minor, credit_minor, fund_id, org_unit_id, description)
              VALUES (${T1}, ${fe}, ${j.id}, ${i + 1}, ${l.accountId}, ${l.debit.toString()}, ${l.credit.toString()}, ${l.fundId}, ${l.orgUnitId}, ${l.description})`;
    }
    await t`UPDATE journals SET status = 'submitted', submitted_at = now(), submitted_by = ${office} WHERE id = ${j.id}`;
    await t`UPDATE journals SET status = 'posted', posted_at = now(), posted_by = ${office}, period_id = ${period.id},
              number = ${`JNL-${year}-${String(sq.last_value).padStart(5, "0")}`} WHERE id = ${j.id}`;
    await t`UPDATE collection_batches SET status = 'posted', journal_id = ${j.id}, posted_at = now(), posted_by = ${office} WHERE id = ${id}`;
    await ev("posted", "verified", "posted", office, `Journal JNL-${year}-${String(sq.last_value).padStart(5, "0")}`);
    return id;
  }

  await batch({ unit: u1.kambi, date: ago(4), service: "Sunday Mass", counted: "Mary Njeri, John Kariuki", by: officer, to: "posted", deposit: "Equity slip 004417",
    lines: [["SUN", "cash", 18_450], ["TITHE", "cash", 6_200], ["SUN", "mpesa", 3_150, "SKL7QX2R9A"], ["BUILD", "cash", 5_000]] });
  await batch({ unit: u1.stJoseph, date: ago(4), service: "Sunday 2nd Mass", counted: "Parish counting team B", by: users1.collectorSJ,
    to: "verified", deposit: "Equity slip 004418", lines: [["SUN", "cash", 42_300], ["THANKS", "cash", 7_500], ["PETERS", "cash", 3_200], ["CHARITY", "cash", 2_150]] });
  await batch({ unit: u1.kambi, date: ago(1), service: "Sunday Mass", counted: "Mary Njeri, Peter Gitau", by: officer, to: "submitted",
    lines: [["SUN", "cash", 16_900], ["TITHE", "mpesa", 4_500, "SKM2PL8D1Z"], ["HARAMBEE", "cash", 12_000]] });
  await batch({ unit: u1.mlimani, date: ago(1), service: "Sunday Mass", counted: "Mlimani council", by: users1.collectorSJ, to: "returned",
    note: "M-Pesa total does not match the paybill statement (KES 2,400 there). Please recheck.", lines: [["SUN", "cash", 9_800], ["SUN", "mpesa", 2_600, "SKM9TT4C2Q"]] });
  await batch({ unit: u1.kambi, date: ago(0), service: "Weekday Mass", counted: "Mary Njeri", by: officer, to: "draft", offline: true,
    lines: [["SUN", "cash", 2_350]] });
}
