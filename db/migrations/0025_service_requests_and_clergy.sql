-- Phase 3: the priests' portal (service requests to departments), clergy status through ministry,
-- monthly allowances, and closing a person's affairs when they die.

-- ---------------------------------------------------------------------------
-- Service requests: received -> pending (assigned) -> under review -> approved | rejected
-- ---------------------------------------------------------------------------
CREATE TABLE service_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  number          text NOT NULL,
  subject         text NOT NULL CHECK (length(subject) BETWEEN 3 AND 120),
  details         text NOT NULL CHECK (length(details) BETWEEN 5 AND 3000),
  urgent          boolean NOT NULL DEFAULT false,
  needed_by       date,
  requested_by    uuid NOT NULL,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  -- The department answering now; it changes when the request is referred.
  department_id   uuid NOT NULL,
  status          text NOT NULL DEFAULT 'received' CHECK (status IN ('received','pending','under_review','approved','rejected','withdrawn')),
  assigned_to     uuid,
  assigned_at     timestamptz,
  -- The appraisal: the assigned person's findings and advice to whoever decides.
  recommendation  text CHECK (recommendation IN ('approve','approve_in_part','reject')),
  findings        text CHECK (findings IS NULL OR length(findings) BETWEEN 5 AND 3000),
  estimated_cost_minor bigint CHECK (estimated_cost_minor IS NULL OR estimated_cost_minor >= 0),
  appraised_by    uuid,
  appraised_at    timestamptz,
  decided_by      uuid,
  decided_at      timestamptz,
  decision_note   text CHECK (decision_note IS NULL OR length(decision_note) <= 1000),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, department_id) REFERENCES org_units (tenant_id, id),
  FOREIGN KEY (tenant_id, assigned_to) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, appraised_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES users (tenant_id, id),
  CHECK ((assigned_to IS NULL) = (assigned_at IS NULL)),
  CHECK (status <> 'received' OR assigned_to IS NULL),
  CHECK (status NOT IN ('pending','under_review','approved') OR assigned_to IS NOT NULL),
  CHECK ((appraised_by IS NULL) = (appraised_at IS NULL) AND (appraised_by IS NULL) = (recommendation IS NULL) AND (appraised_by IS NULL) = (findings IS NULL)),
  CHECK ((status IN ('approved','rejected')) = (decided_by IS NOT NULL) AND (decided_by IS NULL) = (decided_at IS NULL)),
  CHECK (status <> 'approved' OR appraised_by IS NOT NULL),
  CHECK (status <> 'rejected' OR length(coalesce(decision_note, '')) >= 3),
  -- Asking, appraising and deciding: the requester does neither of the others, and two people handle it.
  CONSTRAINT service_requests_assignee_not_requester CHECK (assigned_to <> requested_by),
  CONSTRAINT service_requests_decider_not_requester CHECK (decided_by <> requested_by),
  CONSTRAINT service_requests_two_people CHECK (decided_by <> appraised_by)
);
CREATE INDEX service_requests_department ON service_requests (tenant_id, department_id, status);
CREATE INDEX service_requests_requester ON service_requests (tenant_id, requested_by, requested_at DESC);
CREATE INDEX service_requests_assignee ON service_requests (tenant_id, assigned_to) WHERE status IN ('pending','under_review');

CREATE OR REPLACE FUNCTION service_requests_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE open_fields text[] := ARRAY['department_id','status','assigned_to','assigned_at','recommendation','findings','estimated_cost_minor',
  'appraised_by','appraised_at','decided_by','decided_at','decision_note'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A service request is never deleted; withdraw it instead'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'received' THEN RAISE EXCEPTION 'A service request starts as received'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('approved','rejected','withdrawn') THEN RAISE EXCEPTION 'A closed service request cannot change'; END IF;
  IF (to_jsonb(NEW) - open_fields) <> (to_jsonb(OLD) - open_fields) THEN
    RAISE EXCEPTION 'A service request''s number, wording and requester are fixed';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'received' AND NEW.status IN ('pending','rejected','withdrawn'))
    OR (OLD.status = 'pending' AND NEW.status IN ('received','under_review','rejected','withdrawn'))
    OR (OLD.status = 'under_review' AND NEW.status IN ('received','pending','approved','rejected','withdrawn'))) THEN
    RAISE EXCEPTION 'A service request cannot go from % to %', OLD.status, NEW.status;
  END IF;
  IF NEW.department_id IS DISTINCT FROM OLD.department_id AND NEW.status <> 'received' THEN
    RAISE EXCEPTION 'A service request referred to another department starts there as received';
  END IF;
  -- Moving it to someone else, or sending it back, asks for a fresh appraisal. The old one stays in the history.
  IF NEW.status IN ('received','pending') AND NEW.appraised_by IS NOT NULL THEN
    RAISE EXCEPTION 'A service request is appraised only while under review';
  END IF;
  IF NEW.assigned_to IS DISTINCT FROM OLD.assigned_to AND NEW.status NOT IN ('received','pending') THEN
    RAISE EXCEPTION 'A service request assigned to someone new starts as pending';
  END IF;
  IF NEW.appraised_by IS DISTINCT FROM OLD.appraised_by AND NEW.appraised_by IS NOT NULL AND NEW.appraised_by IS DISTINCT FROM NEW.assigned_to THEN
    RAISE EXCEPTION 'A service request is appraised by the person it is assigned to';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER service_requests_guard BEFORE INSERT OR UPDATE OR DELETE ON service_requests FOR EACH ROW EXECUTE FUNCTION service_requests_guard();

CREATE TABLE service_request_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  request_id    uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('created','assigned','referred','review_started','note','appraised','returned','released','approved','rejected','withdrawn')),
  note          text CHECK (note IS NULL OR length(note) <= 3000),
  -- Internal entries are for the department; the requester is never shown them.
  internal      boolean NOT NULL DEFAULT false,
  to_user_id    uuid,
  to_unit_id    uuid,
  actor_user_id uuid NOT NULL,
  occurred_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id, request_id) REFERENCES service_requests (tenant_id, id),
  FOREIGN KEY (tenant_id, to_user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, to_unit_id) REFERENCES org_units (tenant_id, id),
  FOREIGN KEY (tenant_id, actor_user_id) REFERENCES users (tenant_id, id)
);
CREATE INDEX service_request_events_request ON service_request_events (request_id, id);
CREATE TRIGGER service_request_events_append_only BEFORE UPDATE OR DELETE ON service_request_events FOR EACH ROW EXECUTE FUNCTION fleet_append_only();

-- ---------------------------------------------------------------------------
-- Clergy status through ministry
-- ---------------------------------------------------------------------------
CREATE TABLE clergy_statuses (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id),
  person_id          uuid NOT NULL,
  status             text NOT NULL CHECK (status IN ('ministry','studies','sabbatical','sick_leave','leave','retired','deceased')),
  valid_from         date NOT NULL,
  valid_to           date,
  expected_return_on date,
  place              text CHECK (place IS NULL OR length(place) <= 200),
  reference          text CHECK (reference IS NULL OR length(reference) <= 100),
  note               text CHECK (note IS NULL OR length(note) <= 500),
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid NOT NULL,
  ended_by           uuid,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, ended_by) REFERENCES users (tenant_id, id),
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  CHECK (expected_return_on IS NULL OR expected_return_on > valid_from),
  CHECK (status <> 'deceased' OR valid_to IS NULL),
  CONSTRAINT clergy_statuses_one_at_a_time EXCLUDE USING gist (person_id WITH =, daterange(valid_from, valid_to) WITH &&)
);

CREATE OR REPLACE FUNCTION clergy_statuses_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A clergy status is never deleted; record the next one instead'; END IF;
  IF OLD.valid_to IS NOT NULL OR NEW.valid_to IS NULL
     OR (to_jsonb(NEW) - ARRAY['valid_to','ended_by']) <> (to_jsonb(OLD) - ARRAY['valid_to','ended_by']) THEN
    RAISE EXCEPTION 'A clergy status in the history cannot change; only the current one can end';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER clergy_statuses_guard BEFORE UPDATE OR DELETE ON clergy_statuses FOR EACH ROW EXECUTE FUNCTION clergy_statuses_guard();

-- ---------------------------------------------------------------------------
-- Monthly allowances: what each person is entitled to. HR and payroll pay them; Church OS does not.
-- ---------------------------------------------------------------------------
CREATE TABLE clergy_allowances (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  person_id      uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('upkeep','housing','transport','medical','retirement','studies','other')),
  monthly_minor  bigint NOT NULL CHECK (monthly_minor > 0),
  valid_from     date NOT NULL,
  valid_to       date,
  note           text CHECK (note IS NULL OR length(note) <= 300),
  status         text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','rejected')),
  requested_by   uuid NOT NULL,
  requested_at   timestamptz NOT NULL DEFAULT now(),
  decided_by     uuid,
  decided_at     timestamptz,
  decision_note  text CHECK (decision_note IS NULL OR length(decision_note) <= 300),
  ended_by       uuid,
  end_reason     text CHECK (end_reason IS NULL OR length(end_reason) BETWEEN 3 AND 300),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, ended_by) REFERENCES users (tenant_id, id),
  -- Equal dates mean it was stopped before it began.
  CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CHECK ((valid_to IS NULL) = (ended_by IS NULL) AND (valid_to IS NULL) = (end_reason IS NULL)),
  CHECK ((status = 'requested') = (decided_by IS NULL) AND (decided_by IS NULL) = (decided_at IS NULL)),
  CONSTRAINT clergy_allowances_maker_checker CHECK (status <> 'approved' OR decided_by <> requested_by),
  CONSTRAINT clergy_allowances_one_per_kind EXCLUDE USING gist (person_id WITH =, kind WITH =, daterange(valid_from, valid_to) WITH &&)
    WHERE (status <> 'rejected')
);

CREATE OR REPLACE FUNCTION clergy_allowances_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'An allowance is never deleted; end it instead'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'requested' OR NEW.valid_to IS NOT NULL THEN RAISE EXCEPTION 'An allowance starts as a request'; END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status','decided_by','decided_at','decision_note','valid_to','ended_by','end_reason'])
     <> (to_jsonb(OLD) - ARRAY['status','decided_by','decided_at','decision_note','valid_to','ended_by','end_reason']) THEN
    RAISE EXCEPTION 'An allowance''s amount and start are fixed; end it and request a new one';
  END IF;
  IF OLD.status = 'rejected' OR OLD.valid_to IS NOT NULL THEN RAISE EXCEPTION 'An allowance that was rejected or has ended cannot change'; END IF;
  IF OLD.status = 'approved' AND (NEW.status, NEW.decided_by, NEW.decided_at) IS DISTINCT FROM (OLD.status, OLD.decided_by, OLD.decided_at) THEN
    RAISE EXCEPTION 'An allowance''s approval cannot be changed';
  END IF;
  IF NEW.valid_to IS NOT NULL AND NEW.status <> 'approved' THEN RAISE EXCEPTION 'An allowance ends only after it was approved'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER clergy_allowances_guard BEFORE INSERT OR UPDATE OR DELETE ON clergy_allowances FOR EACH ROW EXECUTE FUNCTION clergy_allowances_guard();

-- ---------------------------------------------------------------------------
-- A death: reported by one person, confirmed by another. Confirming closes the person's affairs.
-- ---------------------------------------------------------------------------
CREATE TABLE clergy_deaths (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  person_id     uuid NOT NULL,
  died_on       date NOT NULL,
  reference     text CHECK (reference IS NULL OR length(reference) <= 100),
  note          text CHECK (note IS NULL OR length(note) <= 500),
  status        text NOT NULL DEFAULT 'reported' CHECK (status IN ('reported','confirmed','cancelled')),
  reported_by   uuid NOT NULL,
  reported_at   timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid,
  decided_at    timestamptz,
  cancel_reason text CHECK (cancel_reason IS NULL OR length(cancel_reason) BETWEEN 3 AND 300),
  -- What confirming did, and what still needs a person: {"done": [...], "todo": [...]}.
  closure       jsonb,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id),
  FOREIGN KEY (tenant_id, reported_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES users (tenant_id, id),
  CHECK ((status = 'reported') = (decided_by IS NULL) AND (decided_by IS NULL) = (decided_at IS NULL)),
  CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CHECK ((status = 'confirmed') = (closure IS NOT NULL)),
  CONSTRAINT clergy_deaths_two_people CHECK (status <> 'confirmed' OR decided_by <> reported_by)
);
CREATE UNIQUE INDEX clergy_deaths_one ON clergy_deaths (person_id) WHERE status <> 'cancelled';

CREATE OR REPLACE FUNCTION clergy_deaths_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A death record is never deleted; cancel the report instead'; END IF;
  IF OLD.status <> 'reported' THEN RAISE EXCEPTION 'A death record that is confirmed or cancelled cannot change'; END IF;
  IF (to_jsonb(NEW) - ARRAY['status','decided_by','decided_at','cancel_reason','closure'])
     <> (to_jsonb(OLD) - ARRAY['status','decided_by','decided_at','cancel_reason','closure']) THEN
    RAISE EXCEPTION 'A death report cannot be edited; cancel it and report again';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER clergy_deaths_guard BEFORE UPDATE OR DELETE ON clergy_deaths FOR EACH ROW EXECUTE FUNCTION clergy_deaths_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['service_requests','service_request_events','clergy_statuses','clergy_allowances','clergy_deaths'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Permissions for dioceses that already exist (new ones get them from the catalogue)
-- ---------------------------------------------------------------------------
INSERT INTO permissions (code, module, resource, action, description, sensitive) VALUES
  ('requests.service.create', 'requests', 'service', 'create', 'Ask a department for a service and follow your own requests', false),
  ('requests.service.submit', 'requests', 'service', 'submit', 'Work on service requests assigned to you: notes and appraisal', false),
  ('requests.service.view', 'requests', 'service', 'view', 'See every service request sent to your department', true),
  ('requests.service.approve', 'requests', 'service', 'approve', 'Assign, refer and decide service requests (not your own, nor ones you appraised)', true),
  ('welfare.clergy.view', 'welfare', 'clergy', 'view', 'See priests'' status and monthly allowances', true),
  ('welfare.clergy.create', 'welfare', 'clergy', 'create', 'Record priests'' status, request allowances and report a death', true),
  ('welfare.clergy.approve', 'welfare', 'clergy', 'approve', 'Approve allowances and confirm a reported death (not your own entries)', true),
  ('welfare.clergy.export', 'welfare', 'clergy', 'export', 'Export the monthly allowance list for HR and payroll', true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code FROM roles r JOIN (VALUES
  ('bishop', 'welfare.clergy.view'), ('bishop', 'welfare.clergy.approve'),
  ('vicar_general', 'requests.service.create'), ('vicar_general', 'requests.service.submit'), ('vicar_general', 'requests.service.view'), ('vicar_general', 'requests.service.approve'), ('vicar_general', 'welfare.clergy.view'), ('vicar_general', 'welfare.clergy.create'), ('vicar_general', 'welfare.clergy.approve'), ('vicar_general', 'welfare.clergy.export'),
  ('diocesan_financial_administrator', 'requests.service.create'), ('diocesan_financial_administrator', 'requests.service.submit'), ('diocesan_financial_administrator', 'requests.service.view'), ('diocesan_financial_administrator', 'requests.service.approve'), ('diocesan_financial_administrator', 'welfare.clergy.view'), ('diocesan_financial_administrator', 'welfare.clergy.export'),
  ('diocesan_accountant', 'requests.service.create'), ('diocesan_accountant', 'requests.service.submit'),
  ('parish_priest', 'requests.service.create'),
  ('parish_financial_administrator', 'requests.service.create'),
  ('parish_accountant', 'requests.service.create'),
  ('parish_fleet_officer', 'requests.service.create'),
  ('diocesan_fleet_officer', 'requests.service.create'), ('diocesan_fleet_officer', 'requests.service.submit'),
  ('hr_payroll_officer', 'requests.service.create'), ('hr_payroll_officer', 'requests.service.submit'), ('hr_payroll_officer', 'welfare.clergy.view'), ('hr_payroll_officer', 'welfare.clergy.export'),
  ('clergy_welfare_officer', 'requests.service.create'), ('clergy_welfare_officer', 'requests.service.submit'), ('clergy_welfare_officer', 'welfare.clergy.view'), ('clergy_welfare_officer', 'welfare.clergy.create'), ('clergy_welfare_officer', 'welfare.clergy.export'),
  ('institution_administrator', 'requests.service.create'),
  ('head_of_department', 'requests.service.create'), ('head_of_department', 'requests.service.submit'), ('head_of_department', 'requests.service.view'), ('head_of_department', 'requests.service.approve'),
  ('assistant_manager', 'requests.service.create'), ('assistant_manager', 'requests.service.submit'), ('assistant_manager', 'requests.service.view'), ('assistant_manager', 'requests.service.approve'),
  ('secretariat_officer', 'requests.service.create'), ('secretariat_officer', 'requests.service.submit'), ('secretariat_officer', 'requests.service.view'),
  ('priest', 'requests.service.create'),
  ('department_staff', 'requests.service.create'), ('department_staff', 'requests.service.submit'),
  ('auditor', 'requests.service.view'), ('auditor', 'welfare.clergy.view')
) AS p(role, code) ON p.role = r.code
WHERE r.is_system
ON CONFLICT DO NOTHING;

SELECT attach_change_log();
