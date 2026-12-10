import type { Sql } from "postgres";

export async function seedRegistrationRegisters(tx: Sql, tenantId: string) {
  const [account] = await tx<{ entity_id: string; ledger_id: string; owner_id: string }[]>`
    SELECT e.id AS entity_id, a.id AS ledger_id, u.id AS owner_id
      FROM financial_entities e
      JOIN ledger_accounts a ON a.financial_entity_id = e.id AND a.code = '1020'
      JOIN users u ON u.tenant_id = e.tenant_id AND lower(u.email) = 'finance.stjoseph@mwangaza.demo'
     WHERE e.tenant_id = ${tenantId} AND e.code = 'FE-SJ'`;
  if (!account) throw new Error("The demo bank ledger and its named owner are required.");
  await tx`
    INSERT INTO registration_bank_accounts (tenant_id, financial_entity_id, ledger_account_id, owner_id, label, bank_name, account_last4)
    VALUES (${tenantId}, ${account.entity_id}, ${account.ledger_id}, ${account.owner_id}, 'St. Joseph operating account', 'Mwangaza Community Bank (demo)', '3026')
    ON CONFLICT (tenant_id, ledger_account_id) DO NOTHING`;

  const examples = [
    { kind: "supplier", name: "Kirima Office Supplies (demo)", purpose: "Office stationery and parish printing", ref: "DEMO-PARTNER-001" },
    { kind: "donor", name: "Ridgeway Community Foundation (demo)", purpose: "Parish school support", ref: "DEMO-PARTNER-002" },
  ];
  for (const { kind, name, purpose, ref } of examples) {
    const [existing] = await tx<{ id: string }[]>`
      SELECT id FROM legal_entities WHERE tenant_id = ${tenantId} AND registration_ref = ${ref}`;
    const entity = existing ?? (await tx<{ id: string }[]>`
      INSERT INTO legal_entities (tenant_id, name, kind, registration_ref, created_by)
      VALUES (${tenantId}, ${name}, 'company', ${ref}, ${account.owner_id}) RETURNING id`)[0];
    await tx`
      INSERT INTO registration_partners (tenant_id, kind, legal_entity_id, owner_id, purpose)
      VALUES (${tenantId}, ${kind}, ${entity.id}, ${account.owner_id}, ${purpose})
      ON CONFLICT (tenant_id, kind, legal_entity_id) DO NOTHING`;
  }
}
