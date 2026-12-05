import type { Tx } from "@/lib/db";

type Rule = { prefix?: string; padding?: number; reset?: "yearly" | "never"; include_unit_code?: boolean };

/** The approved numbering rule (Settings > Rules & rates) in force on `date`, if any. */
async function numberingRule(tx: Tx, code: string, date: string): Promise<Rule | null> {
  const [rule] = await tx<{ params: Rule }[]>`
    SELECT params FROM policy_rules WHERE kind = 'numbering' AND code = ${code} AND status = 'approved'
       AND valid_from <= ${date}::date AND (valid_to IS NULL OR valid_to > ${date}::date)
     ORDER BY version DESC LIMIT 1`;
  return rule?.params ?? null;
}

const clean = (s: string | undefined, fallback: string) => (s ?? fallback).replace(/[^A-Z0-9]/gi, "").toUpperCase().slice(0, 8) || fallback;
const pad = (r: Rule | null) => Math.min(Math.max(r?.padding ?? 5, 3), 8);

/** Next journal number for a set of books, e.g. JNL-2026-00042 (sequence per books and year). */
export async function nextJournalNumber(tx: Tx, entityId: string, journalDate: string) {
  const year = Number(journalDate.slice(0, 4));
  const rule = await numberingRule(tx, "journal", journalDate);
  const [seq] = await tx<{ last_value: number }[]>`
    INSERT INTO journal_sequences (tenant_id, financial_entity_id, year, last_value) VALUES (app_tenant_id(), ${entityId}, ${year}, 1)
    ON CONFLICT (tenant_id, financial_entity_id, year) DO UPDATE SET last_value = journal_sequences.last_value + 1
    RETURNING last_value`;
  return `${clean(rule?.prefix, "JNL")}-${year}-${String(seq.last_value).padStart(pad(rule), "0")}`;
}

/**
 * Next number for another document (collection batches, receipts...), following
 * its numbering rule: prefix, optional unit code, optional yearly reset, padding.
 * The sequence runs per unit when the unit code is part of the number.
 */
export async function nextDocumentNumber(tx: Tx, code: string, fallbackPrefix: string, date: string, unitCode: string) {
  const rule = await numberingRule(tx, code, date);
  const yearly = (rule?.reset ?? "yearly") === "yearly";
  const withUnit = rule?.include_unit_code ?? true;
  const year = yearly ? Number(date.slice(0, 4)) : 0;
  const scope = withUnit ? unitCode : "*";
  const [seq] = await tx<{ last_value: number }[]>`
    INSERT INTO document_sequences (tenant_id, document, scope_key, year, last_value) VALUES (app_tenant_id(), ${code}, ${scope}, ${year}, 1)
    ON CONFLICT (tenant_id, document, scope_key, year) DO UPDATE SET last_value = document_sequences.last_value + 1
    RETURNING last_value`;
  const parts = [clean(rule?.prefix, fallbackPrefix)];
  if (withUnit) parts.push(unitCode.replace(/[^A-Za-z0-9]/g, "").toUpperCase());
  if (yearly) parts.push(String(year));
  parts.push(String(seq.last_value).padStart(pad(rule), "0"));
  return parts.join("-");
}
