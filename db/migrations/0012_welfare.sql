-- =============================================================================
-- Church OS - 0012 Welfare: Education and Health insurance
--   * Education: priests furthering their studies and seminarians in formation,
--     in Kenya or abroad, funded by the Diocese, by an external sponsor
--     (scholarship), or both. The Diocesan Financial Administrator oversees
--     fees, upkeep, travel and other expenses, and the reports sponsors and
--     the Bishop expect.
--   * Health insurance: the schemes the Diocese uses (public scheme, private
--     insurer, diocesan medical fund, overseas cover), who is covered when,
--     and medical bills. No statutory contribution rates are stored here:
--     schemes carry the premium the Diocese actually pays.
--   * Health details are sensitive personal data (Kenya Data Protection Act):
--     only the bill, payee and amount are kept, never a diagnosis.
--   * Welfare expenses: requested by one person, approved by another within
--     their approval limit, paid by a third (maker-checker), each step kept
--     in an append-only history. Expenses a sponsor or insurer pays directly
--     are recorded for oversight without approval or payment.
--   * Nothing is deleted.
-- =============================================================================

INSERT INTO permissions (code, module, resource, action, description, sensitive) VALUES
  ('welfare.study.view',     'welfare', 'study',   'view',    'View priests and seminarians in studies, their sponsors and reports', true),
  ('welfare.study.create',   'welfare', 'study',   'create',  'Record study programmes, sponsors and reports', true),
  ('welfare.expense.create', 'welfare', 'expense', 'create',  'Request welfare expenses (fees, upkeep, travel, medical bills)', true),
  ('welfare.expense.approve','welfare', 'expense', 'approve', 'Approve or reject welfare expenses within your approval limit (not your own)', true),
  ('welfare.expense.pay',    'welfare', 'expense', 'pay',     'Record payment of approved welfare expenses (not ones you requested or approved)', true),
  ('welfare.health.view',    'welfare', 'health',  'view',    'View medical schemes, cover and medical bills', true),
  ('welfare.health.create',  'welfare', 'health',  'create',  'Record medical schemes and cover', true)
ON CONFLICT (code) DO NOTHING;

-- Clergy Welfare Officer: keeps the records and raises expenses; does not approve or pay.
INSERT INTO roles (tenant_id, code, name, description, requires_mfa, is_system)
SELECT t.id, 'clergy_welfare_officer', 'Clergy Welfare Officer',
       'Keeps the education and health records of priests and seminarians and requests their welfare expenses. Does not approve or pay.',
       true, true
  FROM tenants t
ON CONFLICT (tenant_id, code) DO NOTHING;

INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM roles r
  JOIN (VALUES
    ('clergy_welfare_officer', 'dashboard.dashboard.view'), ('clergy_welfare_officer', 'welfare.study.view'),
    ('clergy_welfare_officer', 'welfare.study.create'), ('clergy_welfare_officer', 'welfare.expense.create'),
    ('clergy_welfare_officer', 'welfare.health.view'), ('clergy_welfare_officer', 'welfare.health.create'),
    ('clergy_welfare_officer', 'registration.person.view'), ('clergy_welfare_officer', 'registration.person.create'),
    ('clergy_welfare_officer', 'registration.registry.view'),
    -- The Financial Administrator oversees all of it and approves within the delegated limit.
    ('diocesan_financial_administrator', 'welfare.study.view'), ('diocesan_financial_administrator', 'welfare.health.view'),
    ('diocesan_financial_administrator', 'welfare.expense.create'), ('diocesan_financial_administrator', 'welfare.expense.approve'),
    -- The Bishop approves what is above the Financial Administrator's limit.
    ('bishop', 'welfare.study.view'), ('bishop', 'welfare.health.view'), ('bishop', 'welfare.expense.approve'),
    ('vicar_general', 'welfare.study.view'),
    -- The diocesan accountant records the payment (a third person).
    ('diocesan_accountant', 'welfare.study.view'), ('diocesan_accountant', 'welfare.health.view'), ('diocesan_accountant', 'welfare.expense.pay'),
    ('auditor', 'welfare.study.view'), ('auditor', 'welfare.health.view')
  ) AS p(role_code, code) ON p.role_code = r.code
ON CONFLICT DO NOTHING;

-- Shared: append-only history tables.
CREATE OR REPLACE FUNCTION welfare_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Welfare history is append-only';
END $$;

-- ---------------------------------------------------------------------------
-- Education
-- ---------------------------------------------------------------------------
CREATE TABLE study_programmes (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  person_id           uuid NOT NULL,
  student_type        text NOT NULL CHECK (student_type IN ('priest','seminarian')),
  -- The unit that answers for the student (normally the Diocese): scope for viewing and approving.
  org_unit_id         uuid NOT NULL,
  institution_name    text NOT NULL CHECK (length(institution_name) BETWEEN 2 AND 200),
  country             char(2) NOT NULL DEFAULT 'KE' CHECK (country ~ '^[A-Z]{2}$'),
  city                text CHECK (city IS NULL OR length(city) <= 100),
  level               text NOT NULL CHECK (level IN ('propaedeutic','philosophy','theology','certificate','diploma','bachelor',
                        'licentiate','masters','doctorate','other')),
  field               text NOT NULL CHECK (length(field) BETWEEN 2 AND 200),
  start_on            date NOT NULL,
  expected_end_on     date NOT NULL,
  ended_on            date,
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('planned','active','suspended','completed','withdrawn')),
  status_note         text,
  funding             text NOT NULL CHECK (funding IN ('diocese','external','mixed')),
  sponsor_name        text CHECK (sponsor_name IS NULL OR length(sponsor_name) BETWEEN 2 AND 200),
  sponsor_reference   text CHECK (sponsor_reference IS NULL OR length(sponsor_reference) <= 100),
  sponsor_covers      text CHECK (sponsor_covers IS NULL OR length(sponsor_covers) <= 300),
  -- The local currency of the programme (fees abroad are usually billed in EUR, USD...).
  currency            char(3) NOT NULL DEFAULT 'KES' CHECK (currency ~ '^[A-Z]{3}$'),
  -- What the Diocese expects to spend in a year, in the programme currency (its own share only).
  annual_budget_minor bigint CHECK (annual_budget_minor IS NULL OR annual_budget_minor >= 0),
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_units (tenant_id, id),
  CHECK (expected_end_on > start_on),
  CHECK (ended_on IS NULL OR ended_on >= start_on),
  CHECK ((status IN ('completed','withdrawn')) = (ended_on IS NOT NULL)),
  CHECK (status NOT IN ('suspended','withdrawn') OR coalesce(status_note, '') <> ''),
  CONSTRAINT study_programmes_sponsor CHECK (funding = 'diocese' OR sponsor_name IS NOT NULL)
);
CREATE INDEX study_programmes_person ON study_programmes (tenant_id, person_id, start_on DESC);
-- One open programme per person at a time.
CREATE UNIQUE INDEX study_programmes_one_open ON study_programmes (tenant_id, person_id) WHERE status IN ('planned','active','suspended');

CREATE OR REPLACE FUNCTION study_programmes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A study programme is never deleted; mark it withdrawn instead'; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.person_id IS DISTINCT FROM OLD.person_id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.student_type IS DISTINCT FROM OLD.student_type THEN
      RAISE EXCEPTION 'A study programme always belongs to the same student';
    END IF;
    IF OLD.status IN ('completed','withdrawn') THEN
      RAISE EXCEPTION 'A % study programme cannot change', OLD.status;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER study_programmes_guard BEFORE UPDATE OR DELETE ON study_programmes FOR EACH ROW EXECUTE FUNCTION study_programmes_guard();

-- Reports a sponsor, the Bishop or the institution expects, with due dates.
CREATE TABLE study_reports (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  programme_id  uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('academic_results','sponsor_report','report_to_bishop','fee_statement','other')),
  period_label  text NOT NULL CHECK (length(period_label) BETWEEN 2 AND 60),
  due_on        date NOT NULL,
  submitted_on  date,
  note          text CHECK (note IS NULL OR length(note) <= 300),
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  submitted_by  uuid,
  FOREIGN KEY (tenant_id, programme_id) REFERENCES study_programmes (tenant_id, id),
  CHECK ((submitted_on IS NULL) = (submitted_by IS NULL))
);
CREATE INDEX study_reports_programme ON study_reports (programme_id, due_on);

CREATE OR REPLACE FUNCTION study_reports_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A study report is never deleted'; END IF;
  IF OLD.submitted_on IS NOT NULL THEN RAISE EXCEPTION 'A received report cannot change'; END IF;
  IF NEW.submitted_on IS NULL
     OR (to_jsonb(NEW) - ARRAY['submitted_on','submitted_by','note']) <> (to_jsonb(OLD) - ARRAY['submitted_on','submitted_by','note']) THEN
    RAISE EXCEPTION 'A report can only be marked as received';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER study_reports_guard BEFORE UPDATE OR DELETE ON study_reports FOR EACH ROW EXECUTE FUNCTION study_reports_guard();

-- ---------------------------------------------------------------------------
-- Health insurance
-- ---------------------------------------------------------------------------
CREATE TABLE medical_schemes (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES tenants(id),
  name                   text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  kind                   text NOT NULL CHECK (kind IN ('public_scheme','private_insurer','diocesan_fund','overseas_cover')),
  provider               text NOT NULL CHECK (length(provider) BETWEEN 2 AND 120),
  policy_no              text CHECK (policy_no IS NULL OR length(policy_no) <= 60),
  -- Limits and premium as the Diocese's contract states them (per member per year). Not statutory rates.
  inpatient_limit_minor  bigint CHECK (inpatient_limit_minor IS NULL OR inpatient_limit_minor > 0),
  outpatient_limit_minor bigint CHECK (outpatient_limit_minor IS NULL OR outpatient_limit_minor > 0),
  annual_premium_minor   bigint CHECK (annual_premium_minor IS NULL OR annual_premium_minor >= 0),
  currency               char(3) NOT NULL DEFAULT 'KES' CHECK (currency ~ '^[A-Z]{3}$'),
  valid_from             date NOT NULL,
  valid_to               date,
  notes                  text CHECK (notes IS NULL OR length(notes) <= 300),
  created_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  updated_by             uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  CHECK (valid_to IS NULL OR valid_to > valid_from)
);
CREATE TRIGGER medical_schemes_no_delete BEFORE DELETE ON medical_schemes FOR EACH ROW EXECUTE FUNCTION welfare_append_only();

-- Who is covered by which scheme, and when. History is kept: cover is closed, never rewritten.
CREATE TABLE medical_cover (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  scheme_id    uuid NOT NULL,
  person_id    uuid NOT NULL,
  member_no    text CHECK (member_no IS NULL OR length(member_no) <= 60),
  valid_from   date NOT NULL,
  valid_to     date,
  end_reason   text CHECK (end_reason IS NULL OR length(end_reason) <= 200),
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, scheme_id) REFERENCES medical_schemes (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id),
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  CHECK ((valid_to IS NULL) = (end_reason IS NULL)),
  CONSTRAINT medical_cover_overlap EXCLUDE USING gist (scheme_id WITH =, person_id WITH =, daterange(valid_from, valid_to) WITH &&)
);
CREATE INDEX medical_cover_person ON medical_cover (tenant_id, person_id);

CREATE OR REPLACE FUNCTION medical_cover_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Cover history is never deleted; end the cover instead'; END IF;
  IF OLD.valid_to IS NOT NULL OR NEW.valid_to IS NULL
     OR (to_jsonb(NEW) - ARRAY['valid_to','end_reason']) <> (to_jsonb(OLD) - ARRAY['valid_to','end_reason']) THEN
    RAISE EXCEPTION 'Cover history is immutable; only open cover can be ended';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER medical_cover_guard BEFORE UPDATE OR DELETE ON medical_cover FOR EACH ROW EXECUTE FUNCTION medical_cover_guard();

-- ---------------------------------------------------------------------------
-- Welfare expenses (education and health)
-- ---------------------------------------------------------------------------
CREATE TABLE welfare_expenses (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  number           text NOT NULL,
  domain           text NOT NULL CHECK (domain IN ('education','health')),
  category         text NOT NULL CHECK (category IN (
                     'tuition','accommodation','upkeep','travel','books_research','visa_permits','other_education',
                     'hospital','outpatient','medication','dental_optical','premium','other_health')),
  person_id        uuid NOT NULL,
  programme_id     uuid,
  scheme_id        uuid,
  org_unit_id      uuid NOT NULL,
  -- The books that pay (and will carry the expense): normally the Diocese/Curia.
  financial_entity_id uuid NOT NULL,
  description      text NOT NULL CHECK (length(description) BETWEEN 3 AND 300),
  payee            text NOT NULL CHECK (length(payee) BETWEEN 2 AND 200),
  invoice_ref      text CHECK (invoice_ref IS NULL OR length(invoice_ref) <= 60),
  incurred_on      date NOT NULL,
  -- Abroad: the bill's own currency and the rate used to convert to the base currency (KES).
  currency         char(3) NOT NULL DEFAULT 'KES' CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor     bigint NOT NULL CHECK (amount_minor > 0),
  fx_rate          numeric(14,6) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  amount_kes_minor bigint GENERATED ALWAYS AS (round(amount_minor * fx_rate)::bigint) STORED,
  -- Who pays: the Diocese (approval and payment here), or a sponsor / the scheme / the person directly (recorded for oversight).
  paid_by          text NOT NULL CHECK (paid_by IN ('diocese','sponsor','scheme','self')),
  status           text NOT NULL CHECK (status IN ('requested','approved','rejected','cancelled','paid','recorded')),
  requested_by     uuid NOT NULL,
  requested_at     timestamptz NOT NULL DEFAULT now(),
  decided_by       uuid,
  decided_at       timestamptz,
  decision_note    text,
  paid_by_user     uuid,
  paid_at          timestamptz,
  payment_method   text CHECK (payment_method IN ('bank_transfer','international_wire','mpesa','cheque','cash')),
  payment_ref      text CHECK (payment_ref IS NULL OR length(payment_ref) BETWEEN 3 AND 60),
  cancelled_by     uuid,
  cancelled_at     timestamptz,
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id),
  FOREIGN KEY (tenant_id, programme_id) REFERENCES study_programmes (tenant_id, id),
  FOREIGN KEY (tenant_id, scheme_id) REFERENCES medical_schemes (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_units (tenant_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id) REFERENCES financial_entities (tenant_id, id),
  CHECK ((domain = 'education') = (category IN ('tuition','accommodation','upkeep','travel','books_research','visa_permits','other_education'))),
  CHECK (domain <> 'education' OR programme_id IS NOT NULL),
  CHECK (domain <> 'health' OR programme_id IS NULL),
  CHECK (paid_by <> 'scheme' OR domain = 'health'),
  CHECK (currency <> 'KES' OR fx_rate = 1),
  CHECK ((paid_by = 'diocese') = (status <> 'recorded')),
  CONSTRAINT welfare_expenses_maker_checker CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CONSTRAINT welfare_expenses_payer_separate CHECK (paid_by_user IS NULL OR (paid_by_user <> requested_by AND paid_by_user <> decided_by)),
  CHECK (status NOT IN ('approved','rejected','paid') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status <> 'rejected' OR coalesce(decision_note, '') <> ''),
  CHECK ((status = 'paid') = (paid_by_user IS NOT NULL AND paid_at IS NOT NULL AND payment_method IS NOT NULL AND payment_ref IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancelled_by IS NOT NULL))
);
CREATE INDEX welfare_expenses_person ON welfare_expenses (tenant_id, person_id, incurred_on DESC);
CREATE INDEX welfare_expenses_status ON welfare_expenses (tenant_id, status);

CREATE OR REPLACE FUNCTION welfare_expenses_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_person uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A welfare expense is never deleted; cancel or reject it instead'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('requested','recorded') THEN RAISE EXCEPTION 'A welfare expense starts as a request or a record'; END IF;
    IF NEW.programme_id IS NOT NULL THEN
      SELECT person_id INTO v_person FROM study_programmes WHERE id = NEW.programme_id;
      IF v_person IS DISTINCT FROM NEW.person_id THEN RAISE EXCEPTION 'An education expense must be for the student of that programme'; END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('rejected','cancelled','paid','recorded') THEN
    RAISE EXCEPTION 'A % welfare expense cannot change', OLD.status;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['amount_kes_minor','status','decided_by','decided_at','decision_note','paid_by_user','paid_at','payment_method','payment_ref',
        'cancelled_by','cancelled_at'])
     <> (to_jsonb(OLD) - ARRAY['amount_kes_minor','status','decided_by','decided_at','decision_note','paid_by_user','paid_at','payment_method','payment_ref',
        'cancelled_by','cancelled_at']) THEN
    RAISE EXCEPTION 'A welfare expense''s details are fixed once requested; cancel it and request a corrected one';
  END IF;
  IF OLD.status = 'approved' AND (NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_at IS DISTINCT FROM OLD.decided_at) THEN
    RAISE EXCEPTION 'An approval cannot be changed';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'requested' AND NEW.status IN ('approved','rejected','cancelled'))
    OR (OLD.status = 'approved' AND NEW.status IN ('paid','cancelled'))) THEN
    RAISE EXCEPTION 'A welfare expense cannot go from % to %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER welfare_expenses_guard BEFORE INSERT OR UPDATE OR DELETE ON welfare_expenses FOR EACH ROW EXECUTE FUNCTION welfare_expenses_guard();

CREATE TABLE welfare_expense_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  expense_id    uuid NOT NULL,
  from_status   text,
  to_status     text NOT NULL,
  note          text,
  actor_user_id uuid NOT NULL,
  occurred_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id, expense_id) REFERENCES welfare_expenses (tenant_id, id)
);
CREATE TRIGGER welfare_expense_events_append_only BEFORE UPDATE OR DELETE ON welfare_expense_events FOR EACH ROW EXECUTE FUNCTION welfare_append_only();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['study_programmes','study_reports','medical_schemes','medical_cover','welfare_expenses','welfare_expense_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;
