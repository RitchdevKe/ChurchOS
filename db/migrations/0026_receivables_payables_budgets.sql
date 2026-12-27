-- Phase 4: receivables, payables, payments and yearly budgets.
--   * One `invoices` table for both sides: 'receivable' (we invoice someone) and 'payable' (a supplier's bill).
--     Approving one posts it to the books, so what is owed always agrees with the control account.
--   * Money out needs two approvals: the bill, then its payment, by different people, neither of whom entered it.
--   * Every customer and supplier is a registered record (registrations), never a typed name.
--   * A mistake is voided: the entry is mirrored in the books on the day of the void. Nothing is deleted.
--   * Yearly budgets, prorated over the months; approved expense lines feed the monthly budget checks.
--   * Premium payments on vehicle insurance can be posted to the books.
-- Church OS records payments; it does not move money.

ALTER TABLE journals DROP CONSTRAINT journals_source_module_check;
ALTER TABLE journals ADD CONSTRAINT journals_source_module_check CHECK (source_module IN
  ('manual','opening_balance','reversal','collections','remittances','expenditure','payroll','welfare','fleet_leasing',
   'receivables','payables','fleet_insurance'));
ALTER TABLE posting_mappings DROP CONSTRAINT posting_mappings_source_module_check;
ALTER TABLE posting_mappings ADD CONSTRAINT posting_mappings_source_module_check CHECK (source_module IN
  ('collections','remittances','expenditure','payroll','welfare','fleet_leasing','receivables','payables','fleet_insurance'));

-- ---------------------------------------------------------------------------
-- Invoices (receivable) and bills (payable)
-- ---------------------------------------------------------------------------
ALTER TABLE expense_requests ADD CONSTRAINT expense_requests_tenant_id UNIQUE (tenant_id, id);

CREATE TABLE invoices (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  side                text NOT NULL CHECK (side IN ('receivable','payable')),
  number              text NOT NULL,
  financial_entity_id uuid NOT NULL,
  party_id            uuid NOT NULL,                 -- registrations.id: who owes us, or whom we owe
  party_name          text NOT NULL CHECK (length(party_name) BETWEEN 1 AND 200),  -- as it was on the document
  document_date       date NOT NULL,
  due_date            date NOT NULL,
  external_ref        text CHECK (external_ref IS NULL OR length(external_ref) BETWEEN 1 AND 80),  -- the supplier's own invoice number
  tax_ref             text CHECK (tax_ref IS NULL OR length(tax_ref) BETWEEN 1 AND 80),            -- KRA eTIMS invoice number, typed in
  description         text NOT NULL CHECK (length(trim(description)) BETWEEN 3 AND 300),
  total_minor         bigint NOT NULL CHECK (total_minor > 0),
  expense_request_id  uuid,  -- the spending request this bill settles
  status              text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','approved','rejected','withdrawn','void')),
  created_by          uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  decided_by          uuid,
  decided_at          timestamptz,
  decision_note       text CHECK (decision_note IS NULL OR length(decision_note) <= 300),
  control_account_id  uuid,                          -- the receivable or payable account it was posted to
  journal_id          uuid,
  voided_by           uuid,
  voided_at           timestamptz,
  void_reason         text CHECK (void_reason IS NULL OR length(void_reason) BETWEEN 3 AND 300),
  void_journal_id     uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, financial_entity_id, id),
  UNIQUE (tenant_id, side, financial_entity_id, number),
  FOREIGN KEY (tenant_id, financial_entity_id) REFERENCES financial_entities (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES registrations (tenant_id, id),
  FOREIGN KEY (tenant_id, expense_request_id) REFERENCES expense_requests (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, voided_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, control_account_id) REFERENCES ledger_accounts (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, journal_id) REFERENCES journals (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, void_journal_id) REFERENCES journals (tenant_id, financial_entity_id, id),
  CHECK (due_date >= document_date),
  CHECK (side = 'receivable' OR external_ref IS NOT NULL),
  CHECK (side = 'payable' OR expense_request_id IS NULL),
  CHECK ((status IN ('approved','rejected','void')) = (decided_by IS NOT NULL) AND (decided_by IS NULL) = (decided_at IS NULL)),
  CHECK ((status IN ('approved','void')) = (journal_id IS NOT NULL) AND (journal_id IS NULL) = (control_account_id IS NULL)),
  CHECK ((status = 'void') = (voided_by IS NOT NULL AND voided_at IS NOT NULL AND void_reason IS NOT NULL AND void_journal_id IS NOT NULL)),
  CONSTRAINT invoices_two_people CHECK (decided_by <> created_by AND voided_by <> created_by)
);
CREATE INDEX invoices_open ON invoices (financial_entity_id, side, status, due_date);
CREATE INDEX invoices_party ON invoices (party_id);
-- The same supplier invoice is not entered (and paid) twice.
CREATE UNIQUE INDEX invoices_supplier_ref ON invoices (tenant_id, party_id, lower(external_ref))
  WHERE side = 'payable' AND status IN ('submitted','approved');

CREATE TABLE invoice_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  financial_entity_id uuid NOT NULL,
  invoice_id          uuid NOT NULL,
  line_no             smallint NOT NULL CHECK (line_no > 0),
  description         text NOT NULL CHECK (length(trim(description)) BETWEEN 2 AND 200),
  account_id          uuid NOT NULL,
  fund_id             uuid,
  amount_minor        bigint NOT NULL CHECK (amount_minor > 0),
  -- Part of a period: the full charge for period_from..period_to, charged only for charged_from..charged_to.
  full_minor          bigint CHECK (full_minor > 0),
  period_from         date,
  period_to           date,
  charged_from        date,
  charged_to          date,
  UNIQUE (invoice_id, line_no),
  FOREIGN KEY (tenant_id, financial_entity_id, invoice_id) REFERENCES invoices (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, account_id) REFERENCES ledger_accounts (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, fund_id) REFERENCES funds (tenant_id, financial_entity_id, id),
  CHECK (num_nonnulls(full_minor, period_from, period_to, charged_from, charged_to) IN (0, 5)),
  CHECK (full_minor IS NULL OR (charged_from >= period_from AND charged_to <= period_to AND charged_to >= charged_from AND amount_minor <= full_minor))
);

-- ---------------------------------------------------------------------------
-- Money received, money paid, and debts written off
-- ---------------------------------------------------------------------------
CREATE TABLE invoice_payments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  side                text NOT NULL CHECK (side IN ('receivable','payable')),
  kind                text NOT NULL DEFAULT 'payment' CHECK (kind IN ('payment','write_off')),
  number              text NOT NULL,
  financial_entity_id uuid NOT NULL,
  party_id            uuid NOT NULL,
  party_name          text NOT NULL,
  amount_minor        bigint NOT NULL CHECK (amount_minor > 0),
  account_id          uuid NOT NULL,                 -- the bank, cash or M-Pesa account; for a write-off, the expense account
  method              text CHECK (method IN ('bank_transfer','mpesa','cheque','cash')),
  reference           text CHECK (reference IS NULL OR length(reference) BETWEEN 2 AND 80),
  paid_on             date,
  note                text CHECK (note IS NULL OR length(note) <= 300),
  status              text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','paid','rejected','withdrawn','void')),
  created_by          uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  decided_by          uuid,
  decided_at          timestamptz,
  decision_note       text CHECK (decision_note IS NULL OR length(decision_note) <= 300),
  paid_by             uuid,                          -- who recorded that the money moved
  paid_at             timestamptz,
  journal_id          uuid,
  voided_by           uuid,
  voided_at           timestamptz,
  void_reason         text CHECK (void_reason IS NULL OR length(void_reason) BETWEEN 3 AND 300),
  void_journal_id     uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, financial_entity_id, id),
  UNIQUE (tenant_id, side, financial_entity_id, number),
  FOREIGN KEY (tenant_id, financial_entity_id) REFERENCES financial_entities (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES registrations (tenant_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, account_id) REFERENCES ledger_accounts (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, paid_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, voided_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, journal_id) REFERENCES journals (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, void_journal_id) REFERENCES journals (tenant_id, financial_entity_id, id),
  CHECK (kind = 'payment' OR side = 'receivable'),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK (status NOT IN ('approved','rejected') OR decided_by IS NOT NULL),
  CHECK ((status IN ('paid','void')) = (paid_on IS NOT NULL AND paid_by IS NOT NULL AND paid_at IS NOT NULL AND journal_id IS NOT NULL)),
  CHECK (status NOT IN ('paid','void') OR kind = 'write_off' OR (method IS NOT NULL AND reference IS NOT NULL)),
  CHECK ((status = 'void') = (voided_by IS NOT NULL AND voided_at IS NOT NULL AND void_reason IS NOT NULL AND void_journal_id IS NOT NULL)),
  -- Money out and write-offs take effect only after somebody else approved them.
  CONSTRAINT invoice_payments_approved CHECK (status NOT IN ('paid','void') OR decided_by IS NOT NULL OR (side = 'receivable' AND kind = 'payment')),
  CONSTRAINT invoice_payments_two_people CHECK (decided_by <> created_by AND (side = 'receivable' OR decided_by <> paid_by) AND voided_by <> paid_by)
);
CREATE INDEX invoice_payments_party ON invoice_payments (party_id);
CREATE INDEX invoice_payments_open ON invoice_payments (financial_entity_id, side, status);
-- One receipt number or transfer reference is recorded once per account.
CREATE UNIQUE INDEX invoice_payments_reference ON invoice_payments (account_id, method, lower(reference)) WHERE status = 'paid' AND kind = 'payment';

CREATE TABLE invoice_payment_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  financial_entity_id uuid NOT NULL,
  payment_id          uuid NOT NULL,
  invoice_id          uuid NOT NULL,
  amount_minor        bigint NOT NULL CHECK (amount_minor > 0),
  UNIQUE (payment_id, invoice_id),
  FOREIGN KEY (tenant_id, financial_entity_id, payment_id) REFERENCES invoice_payments (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, invoice_id) REFERENCES invoices (tenant_id, financial_entity_id, id)
);
CREATE INDEX invoice_payment_lines_invoice ON invoice_payment_lines (invoice_id);

-- Chasing a debt: who was contacted, and what they promised.
CREATE TABLE invoice_followups (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  invoice_id   uuid NOT NULL,
  contacted_on date NOT NULL,
  how          text NOT NULL CHECK (how IN ('call','visit','letter','email','message')),
  note         text NOT NULL CHECK (length(trim(note)) BETWEEN 3 AND 500),
  promised_on  date CHECK (promised_on >= contacted_on),
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX invoice_followups_invoice ON invoice_followups (invoice_id, contacted_on);

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION invoices_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_kind text; v_total bigint; v_live int;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'An invoice is never deleted; withdraw or void it instead'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'submitted' THEN RAISE EXCEPTION 'An invoice starts by being sent for approval'; END IF;
    SELECT kind INTO v_kind FROM registrations WHERE id = NEW.party_id AND status = 'active';
    IF v_kind IS NULL OR v_kind NOT IN ('org_unit','person','legal_entity','institution','association') THEN
      RAISE EXCEPTION 'An invoice needs an active registered person, unit, institution, association or organisation';
    END IF;
    IF NEW.side = 'payable' AND NOT EXISTS (
      SELECT 1 FROM registrations r JOIN registration_partners p ON p.kind = 'supplier' AND r.record_id IN (p.person_id, p.legal_entity_id)
       WHERE r.id = NEW.party_id) THEN
      RAISE EXCEPTION 'A bill can come only from a registered supplier';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status','decided_by','decided_at','decision_note','control_account_id','journal_id','voided_by','voided_at','void_reason','void_journal_id'])
     <> (to_jsonb(OLD) - ARRAY['status','decided_by','decided_at','decision_note','control_account_id','journal_id','voided_by','voided_at','void_reason','void_journal_id']) THEN
    RAISE EXCEPTION 'An invoice cannot be edited; withdraw or void it and enter a corrected one';
  END IF;
  IF NOT ((OLD.status = 'submitted' AND NEW.status IN ('approved','rejected','withdrawn')) OR (OLD.status = 'approved' AND NEW.status = 'void')) THEN
    RAISE EXCEPTION 'An invoice cannot go from % to %', OLD.status, NEW.status;
  END IF;
  IF OLD.status = 'approved' AND (NEW.decided_by, NEW.decided_at, NEW.journal_id, NEW.control_account_id) IS DISTINCT FROM
     (OLD.decided_by, OLD.decided_at, OLD.journal_id, OLD.control_account_id) THEN
    RAISE EXCEPTION 'An invoice''s approval cannot be changed';
  END IF;
  IF NEW.status = 'approved' THEN
    SELECT coalesce(sum(amount_minor), 0) INTO v_total FROM invoice_lines WHERE invoice_id = NEW.id;
    IF v_total <> NEW.total_minor THEN RAISE EXCEPTION 'The lines do not add up to the invoice total'; END IF;
  ELSIF NEW.status = 'void' THEN
    SELECT count(*) INTO v_live FROM invoice_payment_lines l JOIN invoice_payments p ON p.id = l.payment_id
     WHERE l.invoice_id = NEW.id AND p.status IN ('requested','approved','paid');
    IF v_live > 0 THEN RAISE EXCEPTION 'An invoice with payments cannot be voided; void the payments first'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoices_guard BEFORE INSERT OR UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION invoices_guard();

CREATE OR REPLACE FUNCTION invoice_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Invoice lines cannot change; withdraw the invoice and enter a corrected one'; END IF;
  IF (SELECT status FROM invoices WHERE id = NEW.invoice_id) IS DISTINCT FROM 'submitted' THEN RAISE EXCEPTION 'Lines are entered with the invoice'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION invoice_lines_guard();

CREATE OR REPLACE FUNCTION invoice_payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_total bigint; v_involved int;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A payment is never deleted; withdraw or void it instead'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'requested' THEN RAISE EXCEPTION 'A payment starts as a request'; END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status','decided_by','decided_at','decision_note','paid_on','paid_by','paid_at','method','reference','journal_id','voided_by','voided_at','void_reason','void_journal_id'])
     <> (to_jsonb(OLD) - ARRAY['status','decided_by','decided_at','decision_note','paid_on','paid_by','paid_at','method','reference','journal_id','voided_by','voided_at','void_reason','void_journal_id']) THEN
    RAISE EXCEPTION 'A payment cannot be edited; withdraw or void it and enter a corrected one';
  END IF;
  IF OLD.status = 'paid' AND (NEW.paid_on, NEW.paid_by, NEW.method, NEW.reference, NEW.journal_id, NEW.decided_by) IS DISTINCT FROM
     (OLD.paid_on, OLD.paid_by, OLD.method, OLD.reference, OLD.journal_id, OLD.decided_by) THEN
    RAISE EXCEPTION 'A recorded payment cannot change; void it instead';
  END IF;
  IF OLD.status = 'approved' AND NEW.decided_by IS DISTINCT FROM OLD.decided_by THEN RAISE EXCEPTION 'A payment''s approval cannot be changed'; END IF;
  IF NOT (
       (OLD.status = 'requested' AND NEW.status IN ('rejected','withdrawn'))
    OR (OLD.status = 'requested' AND NEW.status = 'approved' AND NEW.side = 'payable')
    OR (OLD.status = 'requested' AND NEW.status = 'paid' AND NEW.side = 'receivable')
    OR (OLD.status = 'approved' AND NEW.status IN ('paid','withdrawn'))
    OR (OLD.status = 'paid' AND NEW.status = 'void')) THEN
    RAISE EXCEPTION 'A payment cannot go from % to %', OLD.status, NEW.status;
  END IF;
  IF NEW.status IN ('approved','paid') THEN
    SELECT coalesce(sum(amount_minor), 0) INTO v_total FROM invoice_payment_lines WHERE payment_id = NEW.id;
    IF v_total <> NEW.amount_minor THEN RAISE EXCEPTION 'The payment does not add up to the invoices it settles'; END IF;
  END IF;
  -- The second approval is a different person: not whoever entered or approved the bill.
  IF NEW.status = 'approved' AND NEW.side = 'payable' THEN
    SELECT count(*) INTO v_involved FROM invoice_payment_lines l JOIN invoices i ON i.id = l.invoice_id
     WHERE l.payment_id = NEW.id AND NEW.decided_by IN (i.created_by, i.decided_by);
    IF v_involved > 0 THEN RAISE EXCEPTION 'Someone who entered or approved the bill cannot also approve its payment'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_payments_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_payments FOR EACH ROW EXECUTE FUNCTION invoice_payments_guard();

CREATE OR REPLACE FUNCTION invoice_payment_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE i record; p record; v_used bigint;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'What a payment settles cannot change; void it and enter a corrected one'; END IF;
  -- Lock the invoice so two payments entered together cannot settle it twice.
  SELECT * INTO i FROM invoices WHERE id = NEW.invoice_id FOR UPDATE;
  SELECT * INTO p FROM invoice_payments WHERE id = NEW.payment_id;
  IF i.status <> 'approved' THEN RAISE EXCEPTION 'Only an approved invoice can be paid'; END IF;
  IF p.status <> 'requested' THEN RAISE EXCEPTION 'A payment''s invoices are chosen when it is entered'; END IF;
  IF (i.side, i.party_id) IS DISTINCT FROM (p.side, p.party_id) THEN RAISE EXCEPTION 'A payment settles invoices of one customer or supplier'; END IF;
  SELECT coalesce(sum(l.amount_minor), 0) INTO v_used FROM invoice_payment_lines l JOIN invoice_payments x ON x.id = l.payment_id
   WHERE l.invoice_id = NEW.invoice_id AND x.status IN ('requested','approved','paid');
  IF v_used + NEW.amount_minor > i.total_minor THEN RAISE EXCEPTION 'Payments cannot exceed the balance of the invoice'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_payment_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_payment_lines FOR EACH ROW EXECUTE FUNCTION invoice_payment_lines_guard();
CREATE TRIGGER invoice_followups_no_change BEFORE UPDATE OR DELETE ON invoice_followups FOR EACH ROW EXECUTE FUNCTION accounting_no_delete();

-- Reversing an invoice's journal by hand would leave the invoice owing in one place and not the other.
CREATE OR REPLACE FUNCTION journals_reversal_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.reversal_of IS NOT NULL AND (SELECT source_module FROM journals WHERE id = NEW.reversal_of) IN ('receivables','payables') THEN
    RAISE EXCEPTION 'This journal came from an invoice or payment; void that record instead of reversing its journal';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journals_reversal_source BEFORE INSERT ON journals FOR EACH ROW EXECUTE FUNCTION journals_reversal_source();

-- ---------------------------------------------------------------------------
-- Yearly budgets, spread over the months
-- ---------------------------------------------------------------------------
CREATE TABLE annual_budgets (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  financial_entity_id uuid NOT NULL,
  fiscal_year         smallint NOT NULL,
  fund_id             uuid NOT NULL,
  account_id          uuid NOT NULL,                 -- an income or expense account
  full_year_minor     bigint NOT NULL CHECK (full_year_minor > 0),
  total_minor         bigint NOT NULL CHECK (total_minor > 0 AND total_minor <= full_year_minor),  -- after proration
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','withdrawn')),
  owner_id            uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  approved_by         uuid,
  approved_at         timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, fund_id) REFERENCES funds (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, account_id) REFERENCES ledger_accounts (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, approved_by) REFERENCES users (tenant_id, id),
  CHECK ((status = 'approved') = (approved_by IS NOT NULL) AND (approved_by IS NULL) = (approved_at IS NULL)),
  CONSTRAINT annual_budgets_two_people CHECK (approved_by <> owner_id)
);
CREATE UNIQUE INDEX annual_budgets_one ON annual_budgets (financial_entity_id, fiscal_year, fund_id, account_id) WHERE status <> 'withdrawn';

CREATE TABLE annual_budget_months (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  financial_entity_id uuid NOT NULL,
  annual_budget_id    uuid NOT NULL,
  period_id           uuid NOT NULL,
  amount_minor        bigint NOT NULL CHECK (amount_minor > 0),
  UNIQUE (annual_budget_id, period_id),
  FOREIGN KEY (tenant_id, financial_entity_id, annual_budget_id) REFERENCES annual_budgets (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, period_id) REFERENCES accounting_periods (tenant_id, financial_entity_id, id)
);

CREATE OR REPLACE FUNCTION annual_budgets_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_total bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A budget is never deleted; withdraw a draft instead'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN RAISE EXCEPTION 'A budget starts as a draft'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'An approved or withdrawn budget cannot change'; END IF;
  IF (to_jsonb(NEW) - ARRAY['status','approved_by','approved_at']) <> (to_jsonb(OLD) - ARRAY['status','approved_by','approved_at']) THEN
    RAISE EXCEPTION 'A budget cannot be edited; withdraw it and prepare another';
  END IF;
  SELECT coalesce(sum(amount_minor), 0) INTO v_total FROM annual_budget_months WHERE annual_budget_id = NEW.id;
  IF NEW.status = 'approved' AND v_total <> NEW.total_minor THEN RAISE EXCEPTION 'The months do not add up to the budget'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER annual_budgets_guard BEFORE INSERT OR UPDATE OR DELETE ON annual_budgets FOR EACH ROW EXECUTE FUNCTION annual_budgets_guard();
CREATE OR REPLACE FUNCTION annual_budget_months_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' OR (SELECT status FROM annual_budgets WHERE id = NEW.annual_budget_id) IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'A budget''s months cannot change; withdraw it and prepare another';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER annual_budget_months_guard BEFORE INSERT OR UPDATE OR DELETE ON annual_budget_months FOR EACH ROW EXECUTE FUNCTION annual_budget_months_guard();

-- ---------------------------------------------------------------------------
-- Premium payments post to the books once; a posted one is voided only after its journal is reversed
-- ---------------------------------------------------------------------------
ALTER TABLE insurance_payments
  ADD COLUMN financial_entity_id uuid,
  ADD COLUMN journal_id uuid,
  ADD COLUMN posted_at timestamptz,
  ADD COLUMN posted_by uuid,
  ADD CONSTRAINT insurance_payments_journal FOREIGN KEY (tenant_id, financial_entity_id, journal_id) REFERENCES journals (tenant_id, financial_entity_id, id),
  ADD CONSTRAINT insurance_payments_poster FOREIGN KEY (tenant_id, posted_by) REFERENCES users (tenant_id, id),
  ADD CONSTRAINT insurance_payments_posted CHECK (num_nonnulls(financial_entity_id, journal_id, posted_at, posted_by) IN (0, 4));
CREATE UNIQUE INDEX insurance_payments_one_journal ON insurance_payments (journal_id) WHERE journal_id IS NOT NULL;

CREATE OR REPLACE FUNCTION insurance_payments_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posting text[] := ARRAY['financial_entity_id','journal_id','posted_at','posted_by']; voiding text[] := ARRAY['voided_at','voided_by','void_reason'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A premium payment is never deleted; void it with a reason instead'; END IF;
  IF OLD.voided_at IS NOT NULL THEN RAISE EXCEPTION 'A voided premium payment cannot change'; END IF;
  IF OLD.journal_id IS NULL AND NEW.journal_id IS NOT NULL AND (to_jsonb(NEW) - posting) = (to_jsonb(OLD) - posting) THEN RETURN NEW; END IF;
  IF NEW.voided_at IS NULL OR (to_jsonb(NEW) - voiding) <> (to_jsonb(OLD) - voiding) THEN
    RAISE EXCEPTION 'A premium payment cannot be edited; void it and record a corrected one';
  END IF;
  IF OLD.journal_id IS NOT NULL AND (SELECT reversed_by FROM journals WHERE id = OLD.journal_id) IS NULL THEN
    RAISE EXCEPTION 'This payment is in the books; the accountant reverses its journal first';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER insurance_payments_void_only ON insurance_payments;
CREATE TRIGGER insurance_payments_change BEFORE UPDATE OR DELETE ON insurance_payments FOR EACH ROW EXECUTE FUNCTION insurance_payments_change();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invoices','invoice_lines','invoice_payments','invoice_payment_lines','invoice_followups','annual_budgets','annual_budget_months'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Permissions for dioceses that already exist (new ones get them from the catalogue)
-- ---------------------------------------------------------------------------
INSERT INTO permissions (code, module, resource, action, description, sensitive) VALUES
  ('finance.receivable.view', 'finance', 'receivable', 'view', 'View invoices, receipts and what customers owe', false),
  ('finance.receivable.create', 'finance', 'receivable', 'create', 'Prepare invoices, record debt follow-up and ask to write off a debt', false),
  ('finance.receivable.approve', 'finance', 'receivable', 'approve', 'Approve invoices and write-offs, and void them (not your own)', false),
  ('finance.receipt.create', 'finance', 'receipt', 'create', 'Record money received from customers', false),
  ('finance.payable.view', 'finance', 'payable', 'view', 'View bills, payments and what is owed to suppliers', false),
  ('finance.payable.create', 'finance', 'payable', 'create', 'Enter bills and ask for them to be paid', false),
  ('finance.payable.verify', 'finance', 'payable', 'verify', 'First approval: approve bills (not your own)', false),
  ('finance.payable.approve', 'finance', 'payable', 'approve', 'Second approval: approve payments (not bills you entered or approved)', false),
  ('finance.payable.pay', 'finance', 'payable', 'pay', 'Record that an approved payment was made', false),
  ('accounting.journal.export', 'accounting', 'journal', 'export', 'Export posted journals for QuickBooks', false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code FROM roles r JOIN (VALUES
  ('bishop', 'finance.receivable.view'), ('bishop', 'finance.payable.view'), ('bishop', 'finance.payable.approve'),
  ('vicar_general', 'finance.receivable.view'), ('vicar_general', 'finance.payable.view'), ('vicar_general', 'finance.payable.approve'),
  ('diocesan_financial_administrator', 'finance.receivable.view'), ('diocesan_financial_administrator', 'finance.receivable.approve'),
  ('diocesan_financial_administrator', 'finance.payable.view'), ('diocesan_financial_administrator', 'finance.payable.verify'),
  ('diocesan_financial_administrator', 'finance.payable.approve'), ('diocesan_financial_administrator', 'accounting.journal.export'),
  ('diocesan_accountant', 'finance.receivable.view'), ('diocesan_accountant', 'finance.receivable.create'), ('diocesan_accountant', 'finance.receipt.create'),
  ('diocesan_accountant', 'finance.payable.view'), ('diocesan_accountant', 'finance.payable.create'), ('diocesan_accountant', 'finance.payable.pay'),
  ('diocesan_accountant', 'finance.budget.view'), ('diocesan_accountant', 'accounting.journal.export'),
  ('parish_priest', 'finance.receivable.view'), ('parish_priest', 'finance.receivable.approve'),
  ('parish_priest', 'finance.payable.view'), ('parish_priest', 'finance.payable.verify'), ('parish_priest', 'finance.payable.approve'),
  ('parish_financial_administrator', 'finance.receivable.view'), ('parish_financial_administrator', 'finance.receivable.create'),
  ('parish_financial_administrator', 'finance.receivable.approve'), ('parish_financial_administrator', 'finance.receipt.create'),
  ('parish_financial_administrator', 'finance.payable.view'), ('parish_financial_administrator', 'finance.payable.create'),
  ('parish_financial_administrator', 'finance.payable.verify'), ('parish_financial_administrator', 'finance.payable.pay'),
  ('parish_accountant', 'finance.receivable.view'), ('parish_accountant', 'finance.receivable.create'), ('parish_accountant', 'finance.receipt.create'),
  ('parish_accountant', 'finance.payable.view'), ('parish_accountant', 'finance.payable.create'), ('parish_accountant', 'finance.payable.pay'),
  ('parish_accountant', 'finance.budget.view'), ('parish_accountant', 'accounting.journal.export'),
  ('auditor', 'finance.receivable.view'), ('auditor', 'finance.payable.view')
) AS p(role, code) ON p.role = r.code
WHERE r.is_system
ON CONFLICT DO NOTHING;
-- (The migrator gives the super administrator every new permission.)

SELECT attach_change_log();
GRANT SELECT, INSERT, UPDATE ON invoices, invoice_lines, invoice_payments, invoice_payment_lines, invoice_followups, annual_budgets, annual_budget_months TO churchos_app;
