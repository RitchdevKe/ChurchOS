CREATE TABLE registration_bank_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  financial_entity_id uuid NOT NULL,
  ledger_account_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  label text NOT NULL CHECK (length(trim(label)) BETWEEN 2 AND 120),
  bank_name text NOT NULL CHECK (length(trim(bank_name)) BETWEEN 2 AND 120),
  account_last4 text NOT NULL CHECK (account_last4 ~ '^[0-9]{4}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, ledger_account_id),
  FOREIGN KEY (tenant_id, financial_entity_id, ledger_account_id)
    REFERENCES ledger_accounts (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES users (tenant_id, id)
);

CREATE TABLE registration_partners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('supplier', 'donor')),
  person_id uuid,
  legal_entity_id uuid,
  owner_id uuid NOT NULL,
  purpose text NOT NULL CHECK (length(trim(purpose)) BETWEEN 2 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(person_id, legal_entity_id) = 1),
  UNIQUE (tenant_id, kind, person_id),
  UNIQUE (tenant_id, kind, legal_entity_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES users (tenant_id, id)
);

ALTER TABLE registration_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE registration_bank_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON registration_bank_accounts
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
ALTER TABLE registration_partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE registration_partners FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON registration_partners
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());

SELECT attach_change_log();
GRANT SELECT, INSERT ON registration_bank_accounts, registration_partners TO churchos_app;

INSERT INTO permissions (code, module, resource, action, description) VALUES
  ('registration.bank_account.view', 'registration', 'bank_account', 'view', 'View registered bank accounts'),
  ('registration.bank_account.create', 'registration', 'bank_account', 'create', 'Register bank accounts'),
  ('registration.partner.view', 'registration', 'partner', 'view', 'View suppliers and donors'),
  ('registration.partner.create', 'registration', 'partner', 'create', 'Register suppliers and donors')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM roles r CROSS JOIN permissions p
 WHERE p.code IN ('registration.bank_account.view', 'registration.bank_account.create',
                  'registration.partner.view', 'registration.partner.create')
   AND (r.code IN ('super_administrator', 'tenant_administrator')
     OR (p.action = 'view' AND r.code IN ('bishop', 'vicar_general', 'diocesan_financial_administrator', 'auditor')))
ON CONFLICT DO NOTHING;
