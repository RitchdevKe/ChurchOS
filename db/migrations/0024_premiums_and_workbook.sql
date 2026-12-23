-- Phase 2: insurance premium payments and balances, and the digital vehicle workbook
-- (fuel level out and in, signed off by the head of department).

-- ---------------------------------------------------------------------------
-- Premium payments. The policy fixes what is owed; each payment is its own record.
-- ---------------------------------------------------------------------------
-- Policies recorded before this have no due date: their payments were never tracked, so they are
-- not reported as owing.
ALTER TABLE insurance_policies ADD COLUMN premium_due_on date;
ALTER TABLE insurance_policies ADD CONSTRAINT insurance_policies_due_check
  CHECK (premium_due_on IS NULL OR premium_due_on BETWEEN start_date - 90 AND end_date);

CREATE TABLE insurance_payments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  policy_id     uuid NOT NULL,
  paid_on       date NOT NULL,
  amount_minor  bigint NOT NULL CHECK (amount_minor > 0),
  -- 'premium_finance': a lender paid the insurer (IPF); the loan itself is not tracked here.
  method        text NOT NULL CHECK (method IN ('bank_transfer','cheque','mpesa','cash','premium_finance')),
  reference     text NOT NULL CHECK (length(reference) BETWEEN 2 AND 80),
  notes         text CHECK (notes IS NULL OR length(notes) <= 300),
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid NOT NULL,
  voided_at     timestamptz,
  voided_by     uuid,
  void_reason   text,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, policy_id) REFERENCES insurance_policies (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  CHECK ((voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX insurance_payments_policy ON insurance_payments (policy_id, paid_on);
-- The same receipt is not entered twice for one policy.
CREATE UNIQUE INDEX insurance_payments_once ON insurance_payments (policy_id, method, lower(reference)) WHERE voided_at IS NULL;
CREATE TRIGGER insurance_payments_void_only BEFORE UPDATE OR DELETE ON insurance_payments FOR EACH ROW EXECUTE FUNCTION fleet_void_only();

CREATE OR REPLACE FUNCTION insurance_payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE total bigint; paid bigint; pstatus text;
BEGIN
  -- Lock the policy so two payments entered together cannot overpay it.
  SELECT total_premium_minor, status INTO total, pstatus FROM insurance_policies WHERE id = NEW.policy_id FOR UPDATE;
  IF pstatus <> 'in_force' THEN RAISE EXCEPTION 'A cancelled policy takes no more payments'; END IF;
  SELECT coalesce(sum(amount_minor), 0) INTO paid FROM insurance_payments WHERE policy_id = NEW.policy_id AND voided_at IS NULL;
  IF paid + NEW.amount_minor > total THEN RAISE EXCEPTION 'Payments cannot exceed the premium'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER insurance_payments_guard BEFORE INSERT ON insurance_payments FOR EACH ROW EXECUTE FUNCTION insurance_payments_guard();

ALTER TABLE insurance_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE insurance_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON insurance_payments USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());

-- ---------------------------------------------------------------------------
-- Workbook: fuel gauge in eighths of a tank (0 empty, 8 full), and the head of department's sign-off
-- ---------------------------------------------------------------------------
ALTER TABLE trips
  ADD COLUMN start_fuel smallint CHECK (start_fuel BETWEEN 0 AND 8),
  ADD COLUMN end_fuel smallint CHECK (end_fuel BETWEEN 0 AND 8),
  ADD COLUMN signed_off_by uuid,
  ADD COLUMN signed_off_at timestamptz,
  ADD COLUMN signoff_note text CHECK (signoff_note IS NULL OR length(signoff_note) <= 300),
  ADD FOREIGN KEY (tenant_id, signed_off_by) REFERENCES users (tenant_id, id),
  ADD CONSTRAINT trips_signoff_pair CHECK ((signed_off_by IS NULL) = (signed_off_at IS NULL)),
  ADD CONSTRAINT trips_signoff_completed CHECK (signed_off_at IS NULL OR status = 'completed'),
  ADD CONSTRAINT trips_signoff_not_requester CHECK (signed_off_by <> requested_by);
-- Trips completed before the workbook existed have no fuel level and are not chased for a signature.
CREATE INDEX trips_unsigned ON trips (tenant_id, requesting_unit_id) WHERE status = 'completed' AND end_fuel IS NOT NULL AND signed_off_at IS NULL;

CREATE OR REPLACE FUNCTION trips_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ok boolean;
  -- distance_km is generated after this trigger runs, so it is not compared either.
  signing text[] := ARRAY['signed_off_by','signed_off_at','signoff_note','distance_km'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A trip is never deleted; cancel it instead'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'requested' THEN RAISE EXCEPTION 'A trip starts as a request'; END IF;
    NEW.requesting_unit_id := coalesce(NEW.requesting_unit_id, NEW.org_unit_id);
    RETURN NEW;
  END IF;
  -- The one change a completed trip allows: the head of department signs its workbook entry, once.
  IF OLD.status = 'completed' AND NEW.signed_off_at IS NOT NULL THEN
    IF OLD.signed_off_at IS NOT NULL THEN RAISE EXCEPTION 'This trip is already signed off'; END IF;
    IF (to_jsonb(NEW) - signing) <> (to_jsonb(OLD) - signing) THEN
      RAISE EXCEPTION 'Signing off changes nothing else on the trip';
    END IF;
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
  IF OLD.status = 'in_progress' AND (NEW.started_at IS DISTINCT FROM OLD.started_at OR NEW.start_odometer IS DISTINCT FROM OLD.start_odometer
     OR NEW.start_fuel IS DISTINCT FROM OLD.start_fuel) THEN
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
    IF NEW.start_fuel IS NULL THEN RAISE EXCEPTION 'Record the fuel level when the vehicle leaves'; END IF;
    PERFORM fleet_check_odometer(NEW.vehicle_id, NEW.started_at, NEW.start_odometer, NEW.id);
  END IF;
  IF NEW.status = 'completed' THEN
    IF NEW.end_fuel IS NULL THEN RAISE EXCEPTION 'Record the fuel level when the vehicle returns'; END IF;
    PERFORM fleet_check_odometer(NEW.vehicle_id, NEW.ended_at, NEW.end_odometer, NEW.id);
  END IF;
  RETURN NEW;
END $$;

SELECT attach_change_log();
