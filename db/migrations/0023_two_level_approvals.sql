-- Phase 1 of the 2026-12 refactor:
--   * Two-step verification is off by default (owner's decision, "for now"). Settings > Roles >
--     Security turns it back on for a diocese; nothing about enrolment is removed.
--   * A vehicle request needs two approvals by two people, neither of them the requester:
--     the requesting department's head, then the transport office that answers for the vehicle.
--   * In-app notifications (with an optional email) tell each person what waits for them.
--   * Units for the secretariat and presbyteries, and roles for heads of department,
--     the assistant manager, the secretariat, priests and department staff.

-- ---------------------------------------------------------------------------
-- Two-step verification
-- ---------------------------------------------------------------------------
ALTER TABLE tenant_settings ALTER COLUMN mfa_required_for_privileged SET DEFAULT false;
UPDATE tenant_settings SET mfa_required_for_privileged = false WHERE mfa_required_for_privileged;

-- ---------------------------------------------------------------------------
-- Units
-- ---------------------------------------------------------------------------
ALTER TABLE org_units DROP CONSTRAINT org_units_kind_check;
ALTER TABLE org_units ADD CONSTRAINT org_units_kind_check CHECK (kind IN (
  'diocese','deanery','parish','outstation','scc','department','project','cost_centre','secretariat','presbytery'));

CREATE OR REPLACE FUNCTION org_rel_check_kinds() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  c_kind text; p_kind text;
BEGIN
  SELECT kind INTO c_kind FROM org_units WHERE id = NEW.child_id;
  SELECT kind INTO p_kind FROM org_units WHERE id = NEW.parent_id;
  IF c_kind = 'diocese' THEN
    RAISE EXCEPTION 'A diocese cannot have a parent';
  ELSIF c_kind = 'deanery' AND p_kind <> 'diocese' THEN
    RAISE EXCEPTION 'A deanery must sit under the diocese (got %)', p_kind;
  ELSIF c_kind = 'secretariat' AND p_kind <> 'diocese' THEN
    RAISE EXCEPTION 'A secretariat must sit under the diocese (got %)', p_kind;
  ELSIF c_kind = 'parish' AND p_kind NOT IN ('diocese','deanery') THEN
    RAISE EXCEPTION 'A parish must sit under the diocese or a deanery (got %)', p_kind;
  ELSIF c_kind = 'presbytery' AND p_kind NOT IN ('parish','diocese') THEN
    RAISE EXCEPTION 'A presbytery must sit under a parish or the diocese (got %)', p_kind;
  ELSIF c_kind = 'outstation' AND p_kind <> 'parish' THEN
    RAISE EXCEPTION 'An outstation must sit under a parish (got %)', p_kind;
  ELSIF c_kind = 'scc' AND p_kind NOT IN ('parish','outstation') THEN
    RAISE EXCEPTION 'An SCC must sit under a parish or outstation (got %)', p_kind;
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Trips: requested -> hod_approved -> approved
-- ---------------------------------------------------------------------------
ALTER TABLE trips
  -- The department (or parish) asking. org_unit_id stays the unit answering for the vehicle.
  ADD COLUMN requesting_unit_id uuid,
  ADD COLUMN hod_decided_by uuid,
  ADD COLUMN hod_decided_at timestamptz,
  ADD COLUMN hod_note text CHECK (hod_note IS NULL OR length(hod_note) <= 300);

-- Closed trips refuse updates, so the guards pause for this one backfill.
ALTER TABLE trips DISABLE TRIGGER USER;
UPDATE trips SET requesting_unit_id = org_unit_id;
ALTER TABLE trips ENABLE TRIGGER USER;

ALTER TABLE trips
  ALTER COLUMN requesting_unit_id SET NOT NULL,
  ADD FOREIGN KEY (tenant_id, requesting_unit_id) REFERENCES org_units (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, hod_decided_by) REFERENCES users (tenant_id, id),
  ADD CONSTRAINT trips_hod_pair CHECK ((hod_decided_by IS NULL) = (hod_decided_at IS NULL)),
  ADD CONSTRAINT trips_hod_not_requester CHECK (hod_decided_by <> requested_by),
  -- Two levels mean two people. Trips approved before this rule have no first approver.
  ADD CONSTRAINT trips_two_approvers CHECK (decided_by <> hod_decided_by),
  DROP CONSTRAINT trips_status_check,
  ADD CONSTRAINT trips_status_check CHECK (status IN ('requested','hod_approved','approved','rejected','in_progress','completed','cancelled'));
CREATE INDEX trips_requesting_unit ON trips (tenant_id, requesting_unit_id, status);
CREATE INDEX trips_requester ON trips (tenant_id, requested_by, requested_at DESC);

CREATE OR REPLACE FUNCTION trips_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A trip is never deleted; cancel it instead'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'requested' THEN RAISE EXCEPTION 'A trip starts as a request'; END IF;
    NEW.requesting_unit_id := coalesce(NEW.requesting_unit_id, NEW.org_unit_id);
    RETURN NEW;
  END IF;
  IF OLD.status IN ('rejected','completed','cancelled') THEN
    RAISE EXCEPTION 'A % trip cannot change', OLD.status;
  END IF;
  IF NEW.number IS DISTINCT FROM OLD.number OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.requested_at IS DISTINCT FROM OLD.requested_at OR NEW.org_unit_id IS DISTINCT FROM OLD.org_unit_id
     OR NEW.requesting_unit_id IS DISTINCT FROM OLD.requesting_unit_id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'A trip''s number, unit and requester are fixed';
  END IF;
  IF OLD.status <> 'requested' AND (NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id
     OR NEW.depart_at IS DISTINCT FROM OLD.depart_at OR NEW.return_at IS DISTINCT FROM OLD.return_at
     OR NEW.purpose IS DISTINCT FROM OLD.purpose OR NEW.destination IS DISTINCT FROM OLD.destination
     OR NEW.passengers IS DISTINCT FROM OLD.passengers
     OR NEW.hod_decided_by IS DISTINCT FROM OLD.hod_decided_by OR NEW.hod_decided_at IS DISTINCT FROM OLD.hod_decided_at
     OR NEW.hod_note IS DISTINCT FROM OLD.hod_note) THEN
    RAISE EXCEPTION 'A trip''s details can change only while it is a request';
  END IF;
  -- The transport office may still assign the driver at the final approval.
  IF OLD.status NOT IN ('requested','hod_approved') AND NEW.driver_id IS DISTINCT FROM OLD.driver_id THEN
    RAISE EXCEPTION 'A trip''s details can change only while it is a request';
  END IF;
  IF OLD.status = 'in_progress' AND (NEW.started_at IS DISTINCT FROM OLD.started_at OR NEW.start_odometer IS DISTINCT FROM OLD.start_odometer) THEN
    RAISE EXCEPTION 'A started trip''s start reading is fixed';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'requested' AND NEW.status IN ('hod_approved','rejected','cancelled'))
    OR (OLD.status = 'hod_approved' AND NEW.status IN ('approved','rejected','cancelled'))
    OR (OLD.status = 'approved' AND NEW.status IN ('in_progress','cancelled'))
    OR (OLD.status = 'in_progress' AND NEW.status = 'completed')) THEN
    RAISE EXCEPTION 'A trip cannot go from % to %', OLD.status, NEW.status;
  END IF;
  IF NEW.status = 'hod_approved' AND NEW.hod_decided_by IS NULL THEN
    RAISE EXCEPTION 'A trip needs its first approver on record';
  END IF;
  IF NEW.status IN ('approved','in_progress') AND NEW.status IS DISTINCT FROM OLD.status THEN
    SELECT EXISTS (SELECT 1 FROM drivers d JOIN driver_licences l ON l.driver_id = d.id AND l.voided_at IS NULL
                    WHERE d.id = NEW.driver_id AND d.status = 'active'
                      AND l.issued_on <= (NEW.depart_at AT TIME ZONE 'Africa/Nairobi')::date
                      AND l.expires_on >= (NEW.return_at AT TIME ZONE 'Africa/Nairobi')::date) INTO ok;
    IF NOT ok THEN RAISE EXCEPTION 'The driver has no valid licence for the whole trip'; END IF;
  END IF;
  IF NEW.status = 'in_progress' AND OLD.status = 'approved' THEN
    PERFORM fleet_check_odometer(NEW.vehicle_id, NEW.started_at, NEW.start_odometer, NEW.id);
  END IF;
  IF NEW.status = 'completed' THEN
    PERFORM fleet_check_odometer(NEW.vehicle_id, NEW.ended_at, NEW.end_odometer, NEW.id);
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Notifications: one row per person told. Reading one never changes the record it points to.
-- ---------------------------------------------------------------------------
CREATE TABLE notifications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  user_id       uuid NOT NULL,
  title         text NOT NULL CHECK (length(title) BETWEEN 3 AND 120),
  body          text NOT NULL DEFAULT '' CHECK (length(body) <= 300),
  href          text NOT NULL CHECK (href LIKE '/%' AND href NOT LIKE '//%'),
  entity_type   text NOT NULL,
  entity_id     uuid NOT NULL,
  -- True when the person has to decide something; it pops up until read or resolved.
  needs_action  boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  read_at       timestamptz,
  -- Set when the decision was made (by anyone), so nobody is chased for it.
  resolved_at   timestamptz,
  email_status  text NOT NULL DEFAULT 'pending' CHECK (email_status IN ('pending','sent','failed','not_configured')),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id)
);
CREATE INDEX notifications_inbox ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_open ON notifications (tenant_id, entity_type, entity_id) WHERE needs_action AND resolved_at IS NULL;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notifications USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
-- The record itself is in the change log; reading a message about it need not be.
CREATE OR REPLACE FUNCTION change_log_skipped() RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$ SELECT ARRAY['audit_events','record_changes','registration_events','registration_sequences',
  'document_sequences','journal_sequences','sessions','vehicle_positions','notifications'] $$;

-- ---------------------------------------------------------------------------
-- Permissions and roles for dioceses that already exist (new ones get them from the catalogue)
-- ---------------------------------------------------------------------------
INSERT INTO permissions (code, module, resource, action, description, sensitive) VALUES
  ('fleet.trip.verify', 'fleet', 'trip', 'verify', 'First approval of vehicle requests, as head of the requesting department (not your own)', false)
ON CONFLICT (code) DO NOTHING;
UPDATE permissions SET description = 'Request a vehicle for your unit' WHERE code = 'fleet.trip.create';
UPDATE permissions SET description = 'Final approval of vehicle requests, as the transport office (not your own)' WHERE code = 'fleet.trip.approve';

-- The parish priest and Vicar General approve first; the transport office approves last.
DELETE FROM role_permissions rp USING roles r
 WHERE r.id = rp.role_id AND r.is_system AND r.code IN ('parish_priest','vicar_general') AND rp.permission_code = 'fleet.trip.approve';

INSERT INTO roles (tenant_id, code, name, description, requires_mfa, is_system)
SELECT t.id, v.code, v.name, v.description, v.mfa, true FROM tenants t CROSS JOIN (VALUES
  ('head_of_department', 'Head of Department (HOD)', 'First approval of the department''s requests.', true),
  ('assistant_manager', 'Assistant Manager', 'Oversight of diocesan operations and first approval of requests. No financial approvals.', true),
  ('secretariat_officer', 'Secretariat Officer', 'Runs the secretariat''s day-to-day requests and sees the people and vehicles registers.', true),
  ('priest', 'Priest', 'A priest in a parish, presbytery or office: requests vehicles and follows their own requests.', false),
  ('department_staff', 'Department staff (initiator)', 'Starts requests for their department. Approves nothing.', false)
) AS v(code, name, description, mfa)
ON CONFLICT (tenant_id, code) DO NOTHING;

INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code FROM roles r JOIN (VALUES
  ('parish_priest', 'fleet.trip.verify'), ('vicar_general', 'fleet.trip.verify'), ('vicar_general', 'fleet.trip.create'),
  ('parish_fleet_officer', 'fleet.trip.approve'),
  ('head_of_department', 'dashboard.dashboard.view'), ('head_of_department', 'fleet.trip.view'), ('head_of_department', 'fleet.trip.create'),
  ('head_of_department', 'fleet.trip.verify'), ('head_of_department', 'fleet.vehicle.view'),
  ('assistant_manager', 'dashboard.dashboard.view'), ('assistant_manager', 'registration.org_unit.view'),
  ('assistant_manager', 'fleet.vehicle.view'), ('assistant_manager', 'fleet.insurance.view'), ('assistant_manager', 'fleet.trip.view'),
  ('assistant_manager', 'fleet.trip.create'), ('assistant_manager', 'fleet.trip.verify'), ('assistant_manager', 'fleet.driver.view'),
  ('assistant_manager', 'fleet.upkeep.view'), ('assistant_manager', 'finance.budget.view'), ('assistant_manager', 'expenditure.request.view'),
  ('secretariat_officer', 'dashboard.dashboard.view'), ('secretariat_officer', 'registration.org_unit.view'),
  ('secretariat_officer', 'registration.person.view'), ('secretariat_officer', 'fleet.vehicle.view'),
  ('secretariat_officer', 'fleet.trip.view'), ('secretariat_officer', 'fleet.trip.create'),
  ('priest', 'dashboard.dashboard.view'), ('priest', 'fleet.trip.create'),
  ('department_staff', 'dashboard.dashboard.view'), ('department_staff', 'fleet.trip.create')
) AS p(role, code) ON p.role = r.code
WHERE r.is_system
ON CONFLICT DO NOTHING;
