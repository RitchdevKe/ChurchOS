CREATE TABLE expense_budgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  financial_entity_id uuid NOT NULL,
  period_id uuid NOT NULL,
  fund_id uuid NOT NULL,
  account_id uuid NOT NULL,
  limit_minor bigint NOT NULL CHECK (limit_minor > 0),
  owner_id uuid NOT NULL,
  approved_by uuid,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, financial_entity_id, period_id, fund_id, account_id),
  FOREIGN KEY (tenant_id, financial_entity_id, period_id) REFERENCES accounting_periods (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, fund_id) REFERENCES funds (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, account_id) REFERENCES ledger_accounts (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, approved_by) REFERENCES users (tenant_id, id),
  CHECK ((approved_by IS NULL) = (approved_at IS NULL)),
  CHECK (approved_by <> owner_id)
);

CREATE TABLE expense_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  budget_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  purpose text NOT NULL CHECK (length(trim(purpose)) BETWEEN 3 AND 300),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  FOREIGN KEY (tenant_id, budget_id) REFERENCES expense_budgets (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES users (tenant_id, id)
);
CREATE INDEX expense_requests_budget_idx ON expense_requests (tenant_id, budget_id);

ALTER TABLE expense_budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_budgets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON expense_budgets USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
ALTER TABLE expense_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON expense_requests USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());

SELECT attach_change_log();
GRANT SELECT, INSERT, UPDATE ON expense_budgets, expense_requests TO churchos_app;
