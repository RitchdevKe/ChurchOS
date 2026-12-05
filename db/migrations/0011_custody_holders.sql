-- 0011 Custody holders: a vehicle is held by a unit, by an institution (e.g. a school), or is unallocated.
--
--   * institution: the institution holds and uses the vehicle. org_unit_id is set to the unit the institution
--     reports to, so that parish and the Diocese (Financial Administrator) keep oversight.
--   * unallocated: nobody holds it (a new vehicle awaiting allocation, or its custodian died, was transferred
--     or left the country). It returns to the Diocese, which answers for it until it is allocated.
--     An unallocated vehicle cannot be booked for trips.

ALTER TABLE vehicle_custodians
  ADD COLUMN holder_kind text NOT NULL DEFAULT 'unit' CHECK (holder_kind IN ('unit','institution','unallocated')),
  ADD COLUMN institution_id uuid,
  ADD COLUMN unallocated_reason text CHECK (unallocated_reason IN (
    'new_awaiting_allocation','custodian_deceased','custodian_transferred','custodian_abroad','returned_to_diocese','other')),
  ADD CONSTRAINT vehicle_custodians_institution_fk FOREIGN KEY (tenant_id, institution_id) REFERENCES institutions (tenant_id, id),
  ADD CONSTRAINT vehicle_custodians_institution CHECK ((holder_kind = 'institution') = (institution_id IS NOT NULL)),
  ADD CONSTRAINT vehicle_custodians_unallocated CHECK ((holder_kind = 'unallocated') = (unallocated_reason IS NOT NULL)),
  ADD CONSTRAINT vehicle_custodians_unallocated_person CHECK (holder_kind <> 'unallocated' OR person_id IS NULL);

-- The answering unit follows from the holder, so it cannot be set wrongly.
CREATE OR REPLACE FUNCTION vehicle_custodians_holder() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_unit uuid; v_status text;
BEGIN
  IF NEW.holder_kind = 'institution' THEN
    SELECT reporting_org_unit_id, status INTO v_unit, v_status FROM institutions WHERE id = NEW.institution_id;
    IF v_unit IS NULL THEN RAISE EXCEPTION 'A vehicle can only be placed with a registered institution'; END IF;
    IF v_status = 'closed' THEN RAISE EXCEPTION 'A vehicle cannot be placed with a closed institution'; END IF;
    NEW.org_unit_id := v_unit;
  ELSIF NEW.holder_kind = 'unallocated' THEN
    NEW.org_unit_id := tenant_root_unit(NEW.tenant_id);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER vehicle_custodians_holder BEFORE INSERT ON vehicle_custodians FOR EACH ROW EXECUTE FUNCTION vehicle_custodians_holder();

-- Custody history stays immutable, holder fields included.
CREATE OR REPLACE FUNCTION vehicle_custodians_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Custody history is immutable';
  END IF;
  IF NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id OR NEW.org_unit_id IS DISTINCT FROM OLD.org_unit_id
     OR NEW.person_id IS DISTINCT FROM OLD.person_id OR NEW.valid_from IS DISTINCT FROM OLD.valid_from
     OR NEW.reason IS DISTINCT FROM OLD.reason OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.holder_kind IS DISTINCT FROM OLD.holder_kind OR NEW.institution_id IS DISTINCT FROM OLD.institution_id
     OR NEW.unallocated_reason IS DISTINCT FROM OLD.unallocated_reason
     OR OLD.valid_to IS NOT NULL OR NEW.valid_to IS NULL THEN
    RAISE EXCEPTION 'Custody history is immutable; only an open custody can be closed';
  END IF;
  RETURN NEW;
END $$;

-- An unallocated vehicle cannot be requested, approved or started for a trip.
CREATE OR REPLACE FUNCTION trips_unallocated_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_kind text; v_day date;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  IF NEW.status NOT IN ('requested','approved','in_progress') THEN RETURN NEW; END IF;
  v_day := (NEW.depart_at AT TIME ZONE coalesce((SELECT timezone FROM tenant_settings WHERE tenant_id = NEW.tenant_id), 'Africa/Nairobi'))::date;
  SELECT holder_kind INTO v_kind FROM vehicle_custodians
   WHERE vehicle_id = NEW.vehicle_id AND valid_from <= v_day AND (valid_to IS NULL OR valid_to > v_day);
  IF v_kind = 'unallocated' THEN
    RAISE EXCEPTION 'A vehicle that is unallocated on the trip date cannot be booked; allocate it first';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trips_unallocated_guard BEFORE INSERT OR UPDATE ON trips FOR EACH ROW EXECUTE FUNCTION trips_unallocated_guard();
