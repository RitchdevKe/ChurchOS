-- =============================================================================
-- Church OS - 0006 Accounting core (Phase 2a)
--   * Chart of accounts per financial entity (separate books per entity).
--   * Accounting periods per financial entity: open -> closed; reopening needs
--     elevated authority and a reason (audited).
--   * Double-entry journals: draft -> submitted -> posted. Enforced here:
--       - a posted journal balances (sum debits = sum credits > 0);
--       - it posts only into an OPEN period, to active postable accounts of
--         the same financial entity;
--       - manual, opening-balance and reversal journals need a second person
--         (posted_by <> created_by);
--       - posted journals and their lines never change; a correction is a
--         reversal journal (the original records who reversed it, once).
--   * Nothing is deleted: a draft that is not wanted is discarded.
-- ASSUMPTION (decision D-07): accounting basis and chart of accounts are
-- configuration; the seeded church chart is a demo template "to confirm".
-- =============================================================================

INSERT INTO permissions (code, module, resource, action, description, sensitive) VALUES
  ('accounting.account.configure',  'accounting', 'account', 'configure',  'Maintain the chart of accounts and import from QuickBooks', false),
  ('accounting.period.administer',  'accounting', 'period',  'administer', 'Reopen a closed period (with a reason)', false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM roles r
  JOIN (VALUES
    ('diocesan_accountant', 'accounting.account.configure'),
    ('diocesan_financial_administrator', 'accounting.journal.approve'),
    ('diocesan_financial_administrator', 'accounting.period.administer'),
    ('parish_priest', 'accounting.journal.approve'), ('parish_priest', 'accounting.period.view'),
    ('parish_accountant', 'accounting.account.configure'), ('parish_accountant', 'accounting.period.configure'),
    ('parish_accountant', 'accounting.journal.reverse')
  ) AS p(role_code, code) ON p.role_code = r.code
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Chart of accounts
-- ---------------------------------------------------------------------------
CREATE TABLE ledger_accounts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  financial_entity_id uuid NOT NULL,
  code                text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9.\-]{0,19}$'),
  name                text NOT NULL CHECK (length(name) BETWEEN 2 AND 160),
  -- net_assets is "equity" for a non-profit (accumulated fund).
  account_type        text NOT NULL CHECK (account_type IN ('asset','liability','net_assets','income','expense')),
  subtype             text NOT NULL CHECK (subtype IN (
                        'bank','cash','mobile_money','receivable','other_current_asset','fixed_asset','other_asset',
                        'payable','credit_card','other_current_liability','long_term_liability',
                        'accumulated_fund','restricted_fund','opening_balance','retained_surplus',
                        'offertory','tithe','donation','grant','fees','rental','other_income',
                        'cost_of_sales','personnel','pastoral','administration','utilities','maintenance','depreciation',
                        'transfer','other_expense')),
  parent_id           uuid,
  is_postable         boolean NOT NULL DEFAULT true,   -- false = header (grouping) account
  description         text,
  -- Where it came from (e.g. the QuickBooks "Parent:Child" full name).
  external_source     text CHECK (external_source IN ('quickbooks_online','quickbooks_desktop','template','manual')),
  external_ref        text,
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, financial_entity_id, id),
  UNIQUE (tenant_id, financial_entity_id, code),
  FOREIGN KEY (tenant_id, financial_entity_id) REFERENCES financial_entities (tenant_id, id),
  -- A parent must be in the same books.
  FOREIGN KEY (tenant_id, financial_entity_id, parent_id) REFERENCES ledger_accounts (tenant_id, financial_entity_id, id),
  CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE UNIQUE INDEX ledger_accounts_name_unique ON ledger_accounts (tenant_id, financial_entity_id, lower(name));

-- ---------------------------------------------------------------------------
-- Periods
-- ---------------------------------------------------------------------------
CREATE TABLE accounting_periods (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  financial_entity_id uuid NOT NULL,
  name                text NOT NULL,          -- e.g. "Jan 2026"
  fiscal_year         smallint NOT NULL,      -- year in which the financial year ENDS
  start_date          date NOT NULL,
  end_date            date NOT NULL,
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closed_at           timestamptz,
  closed_by           uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id) REFERENCES financial_entities (tenant_id, id),
  CHECK (end_date >= start_date),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
  EXCLUDE USING gist (financial_entity_id WITH =, daterange(start_date, end_date, '[]') WITH &&)
);

CREATE TABLE period_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  period_id   uuid NOT NULL,
  action      text NOT NULL CHECK (action IN ('closed','reopened')),
  reason      text,
  actor_id    uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, period_id) REFERENCES accounting_periods (tenant_id, id),
  CHECK (action <> 'reopened' OR length(coalesce(reason, '')) >= 5)
);

-- ---------------------------------------------------------------------------
-- Journals
-- ---------------------------------------------------------------------------
CREATE TABLE journal_sequences (
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  financial_entity_id uuid NOT NULL,
  year                smallint NOT NULL,
  last_value          int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, financial_entity_id, year)
);

CREATE TABLE journals (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  financial_entity_id uuid NOT NULL,
  number              text,                    -- assigned when posted
  journal_date        date NOT NULL,
  period_id           uuid,                    -- set when posted
  -- Which module produced it, and the record it came from (traceability).
  source_module       text NOT NULL CHECK (source_module IN ('manual','opening_balance','reversal','collections','remittances','expenditure','payroll')),
  source_record_id    uuid,
  memo                text NOT NULL CHECK (length(memo) BETWEEN 3 AND 500),
  evidence_ref        text,                    -- voucher / document reference
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','posted','discarded')),
  reversal_of         uuid,
  reversed_by         uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid NOT NULL,
  submitted_at        timestamptz,
  submitted_by        uuid,
  posted_at           timestamptz,
  posted_by           uuid,
  returned_note       text,                    -- why a checker sent it back
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id) REFERENCES financial_entities (tenant_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, period_id) REFERENCES accounting_periods (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, reversal_of) REFERENCES journals (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, reversed_by) REFERENCES journals (tenant_id, financial_entity_id, id),
  CHECK ((status = 'posted') = (posted_at IS NOT NULL AND posted_by IS NOT NULL AND number IS NOT NULL AND period_id IS NOT NULL)),
  CHECK ((source_module = 'reversal') = (reversal_of IS NOT NULL)),
  -- Maker-checker for human-prepared journals.
  CONSTRAINT journals_maker_checker CHECK (
    status <> 'posted' OR source_module NOT IN ('manual','opening_balance','reversal') OR posted_by <> created_by)
);
CREATE UNIQUE INDEX journals_number_unique ON journals (tenant_id, financial_entity_id, number) WHERE number IS NOT NULL;
CREATE UNIQUE INDEX journals_one_reversal ON journals (reversal_of) WHERE reversal_of IS NOT NULL AND status <> 'discarded';
CREATE INDEX journals_by_entity_date ON journals (financial_entity_id, journal_date);

-- funds needs a (tenant, entity, id) key for the line FK below.
ALTER TABLE funds ADD CONSTRAINT funds_entity_id_unique UNIQUE (tenant_id, financial_entity_id, id);

CREATE TABLE journal_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  financial_entity_id uuid NOT NULL,
  journal_id          uuid NOT NULL,
  line_no             smallint NOT NULL CHECK (line_no > 0),
  account_id          uuid NOT NULL,
  debit_minor         bigint NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor        bigint NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  fund_id             uuid,
  org_unit_id         uuid,
  description         text,
  UNIQUE (journal_id, line_no),
  FOREIGN KEY (tenant_id, financial_entity_id, journal_id) REFERENCES journals (tenant_id, financial_entity_id, id),
  -- Same books as the journal: an account of another entity cannot be used.
  FOREIGN KEY (tenant_id, financial_entity_id, account_id) REFERENCES ledger_accounts (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, fund_id) REFERENCES funds (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_units (tenant_id, id),
  -- Exactly one side per line.
  CHECK ((debit_minor > 0) <> (credit_minor > 0))
);
CREATE INDEX journal_lines_by_account ON journal_lines (account_id);

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------
-- Lines change only while the journal is a draft.
CREATE OR REPLACE FUNCTION journal_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM journals WHERE id = coalesce(NEW.journal_id, OLD.journal_id);
  IF st IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'Journal lines can change only while the journal is a draft (it is %)', st;
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER journal_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION journal_lines_guard();

CREATE OR REPLACE FUNCTION journals_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  dr bigint; cr bigint; n int; bad int; p record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Journals are never deleted; discard a draft instead';
  END IF;

  IF OLD.status = 'posted' THEN
    -- Only "reversed_by" may be recorded, once. Everything else is permanent.
    IF OLD.reversed_by IS NOT NULL OR NEW.reversed_by IS NULL
       OR (to_jsonb(NEW) - 'reversed_by') IS DISTINCT FROM (to_jsonb(OLD) - 'reversed_by') THEN
      RAISE EXCEPTION 'A posted journal is immutable; correct it with a reversal';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'discarded' THEN
    RAISE EXCEPTION 'A discarded journal cannot change';
  END IF;

  IF NEW.status = 'posted' THEN
    SELECT coalesce(sum(debit_minor), 0), coalesce(sum(credit_minor), 0), count(*)
      INTO dr, cr, n FROM journal_lines WHERE journal_id = NEW.id;
    IF n < 2 THEN RAISE EXCEPTION 'A journal needs at least two lines'; END IF;
    IF dr <> cr THEN RAISE EXCEPTION 'Journal does not balance: debits % and credits % (minor units)', dr, cr; END IF;
    IF dr = 0 THEN RAISE EXCEPTION 'A journal must move some amount'; END IF;

    SELECT * INTO p FROM accounting_periods WHERE id = NEW.period_id;
    IF p.id IS NULL OR p.financial_entity_id <> NEW.financial_entity_id THEN
      RAISE EXCEPTION 'No accounting period of these books covers %', NEW.journal_date;
    END IF;
    IF p.status <> 'open' THEN RAISE EXCEPTION 'Period % is closed; reopen it or date the journal in an open period', p.name; END IF;
    IF NEW.journal_date NOT BETWEEN p.start_date AND p.end_date THEN
      RAISE EXCEPTION 'The journal date is outside period %', p.name;
    END IF;

    SELECT count(*) INTO bad FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id
     WHERE l.journal_id = NEW.id AND (a.status <> 'active' OR NOT a.is_postable);
    IF bad > 0 THEN RAISE EXCEPTION 'Only active detail accounts can be posted to (not headers or archived accounts)'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journals_guard BEFORE UPDATE OR DELETE ON journals
  FOR EACH ROW EXECUTE FUNCTION journals_guard();

-- Posting a reversal marks the original as reversed.
CREATE OR REPLACE FUNCTION journals_after_post() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'posted' AND OLD.status <> 'posted' AND NEW.reversal_of IS NOT NULL THEN
    UPDATE journals SET reversed_by = NEW.id WHERE id = NEW.reversal_of;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER journals_after_post AFTER UPDATE ON journals
  FOR EACH ROW EXECUTE FUNCTION journals_after_post();

-- A journal is never inserted already posted (it must go through the checks above).
CREATE OR REPLACE FUNCTION journals_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status NOT IN ('draft','submitted') THEN
    RAISE EXCEPTION 'A journal starts as a draft';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journals_insert_guard BEFORE INSERT ON journals
  FOR EACH ROW EXECUTE FUNCTION journals_insert_guard();

-- An account with postings is archived, never deleted; its type cannot change.
CREATE OR REPLACE FUNCTION ledger_accounts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Accounts are never deleted; archive the account instead';
  END IF;
  IF (NEW.account_type <> OLD.account_type OR (OLD.is_postable AND NOT NEW.is_postable))
     AND EXISTS (SELECT 1 FROM journal_lines WHERE account_id = OLD.id) THEN
    RAISE EXCEPTION 'An account with entries cannot change type or become a header account';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ledger_accounts_guard BEFORE UPDATE OR DELETE ON ledger_accounts
  FOR EACH ROW EXECUTE FUNCTION ledger_accounts_guard();

CREATE OR REPLACE FUNCTION accounting_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Records in % are never deleted', TG_TABLE_NAME;
END $$;
CREATE TRIGGER accounting_periods_no_delete BEFORE DELETE ON accounting_periods FOR EACH ROW EXECUTE FUNCTION accounting_no_delete();
CREATE TRIGGER period_events_no_change BEFORE UPDATE OR DELETE ON period_events FOR EACH ROW EXECUTE FUNCTION accounting_no_delete();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ledger_accounts','accounting_periods','period_events','journal_sequences','journals','journal_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;
