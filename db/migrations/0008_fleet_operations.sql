-- =============================================================================
-- Church OS - 0008 Fleet operations: trips, drivers, fuel, servicing, inspection
--   * Parish-level use of vehicles (blueprint fleet split): the Diocese keeps
--     the register, custody, insurance and disposal; parishes request and log
--     trips, keep drivers, fuel and servicing. Each authority is a separate
--     permission, so a Diocese can move it.
--   * Drivers are people from Registration (persons); a licence renewal is a
--     new licence record. Licence classes follow the NTSA classes.
--   * Trip requests need another person's approval; a vehicle or driver is
--     never booked twice for the same time (enforced here).
--   * Odometer readings from trips, fuel and services must agree in time order.
--   * Nothing is deleted. A wrong fuel, service, licence or inspection record
--     is voided with a reason and stays visible.
-- =============================================================================

INSERT INTO permissions (code, module, resource, action, description, sensitive) VALUES
  ('fleet.trip.view',         'fleet', 'trip',       'view',      'View trip requests and the trip log', false),
  ('fleet.trip.create',       'fleet', 'trip',       'create',    'Request trips for vehicles your unit holds', false),
  ('fleet.trip.approve',      'fleet', 'trip',       'approve',   'Approve or reject trip requests (not your own)', false),
  ('fleet.trip.post',          'fleet', 'trip',       'post',      'Start and complete trips (odometer readings)', false),
  ('fleet.driver.view',       'fleet', 'driver',     'view',      'View drivers and their licences', false),
  ('fleet.driver.create',     'fleet', 'driver',     'create',    'Register drivers and record licences', false),
  ('fleet.upkeep.view',       'fleet', 'upkeep',     'view',      'View fuel, servicing and inspection records', false),
  ('fleet.fuel.create',       'fleet', 'fuel',       'create',    'Record fuel', false),
  ('fleet.service.create',    'fleet', 'service',    'create',    'Record servicing and repairs, and set service intervals', false),
  ('fleet.compliance.create', 'fleet', 'compliance', 'create',    'Record inspections, speed governors and permits', false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM roles r
  JOIN (VALUES
    ('parish_fleet_officer', 'fleet.trip.view'), ('parish_fleet_officer', 'fleet.trip.create'), ('parish_fleet_officer', 'fleet.trip.post'),
    ('parish_fleet_officer', 'fleet.driver.view'), ('parish_fleet_officer', 'fleet.driver.create'), ('parish_fleet_officer', 'fleet.upkeep.view'),
    ('parish_fleet_officer', 'fleet.fuel.create'), ('parish_fleet_officer', 'fleet.service.create'), ('parish_fleet_officer', 'fleet.compliance.create'),
    ('parish_priest', 'fleet.trip.view'), ('parish_priest', 'fleet.trip.create'), ('parish_priest', 'fleet.trip.approve'),
    ('parish_priest', 'fleet.driver.view'), ('parish_priest', 'fleet.upkeep.view'),
    ('diocesan_fleet_officer', 'fleet.trip.view'), ('diocesan_fleet_officer', 'fleet.trip.create'), ('diocesan_fleet_officer', 'fleet.trip.approve'),
    ('diocesan_fleet_officer', 'fleet.trip.post'), ('diocesan_fleet_officer', 'fleet.driver.view'), ('diocesan_fleet_officer', 'fleet.driver.create'),
    ('diocesan_fleet_officer', 'fleet.upkeep.view'), ('diocesan_fleet_officer', 'fleet.fuel.create'), ('diocesan_fleet_officer', 'fleet.service.create'),
    ('diocesan_fleet_officer', 'fleet.compliance.create'),
    ('bishop', 'fleet.trip.view'), ('bishop', 'fleet.driver.view'), ('bishop', 'fleet.upkeep.view'),
    -- The Vicar General approves trips of Curia vehicles (a second person besides the diocesan fleet officer).
    ('vicar_general', 'fleet.trip.view'), ('vicar_general', 'fleet.trip.approve'), ('vicar_general', 'fleet.driver.view'), ('vicar_general', 'fleet.upkeep.view'),
    ('diocesan_financial_administrator', 'fleet.trip.view'), ('diocesan_financial_administrator', 'fleet.driver.view'),
    ('diocesan_financial_administrator', 'fleet.upkeep.view'),
    ('auditor', 'fleet.trip.view'), ('auditor', 'fleet.driver.view'), ('auditor', 'fleet.upkeep.view')
  ) AS p(role_code, code) ON p.role_code = r.code
ON CONFLICT DO NOTHING;

-- Service schedule and tank size (upkeep settings, not identity).
ALTER TABLE vehicles
  ADD COLUMN service_interval_km     int      CHECK (service_interval_km IS NULL OR service_interval_km BETWEEN 500 AND 100000),
  ADD COLUMN service_interval_months smallint CHECK (service_interval_months IS NULL OR service_interval_months BETWEEN 1 AND 36),
  ADD COLUMN tank_litres             numeric(6,1) CHECK (tank_litres IS NULL OR tank_litres BETWEEN 1 AND 2000);

-- Shared rule for correctable records: never deleted; the only change is a void with a reason.
CREATE OR REPLACE FUNCTION fleet_void_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A % record is never deleted; void it with a reason instead', TG_TABLE_NAME;
  END IF;
  IF OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'A voided % record cannot change', TG_TABLE_NAME;
  END IF;
  IF NEW.voided_at IS NULL
     OR (to_jsonb(NEW) - ARRAY['voided_at','voided_by','void_reason']) <> (to_jsonb(OLD) - ARRAY['voided_at','voided_by','void_reason']) THEN
    RAISE EXCEPTION 'A % record cannot be edited; void it and record a corrected one', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Drivers and licences
-- ---------------------------------------------------------------------------
CREATE TABLE drivers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  person_id   uuid NOT NULL,
  -- Home unit: who manages this driver (scope). A driver may drive other units' vehicles when booked.
  org_unit_id uuid NOT NULL,
  phone       text CHECK (phone IS NULL OR phone ~ '^\+?[0-9 ]{9,16}$'),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','left')),
  status_note text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  UNIQUE (tenant_id, person_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_units (tenant_id, id),
  CHECK (status = 'active' OR coalesce(status_note, '') <> '')
);

CREATE OR REPLACE FUNCTION drivers_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A driver is never deleted; mark them as left instead'; END IF;
  IF NEW.person_id IS DISTINCT FROM OLD.person_id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'A driver record always belongs to the same person';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER drivers_guard BEFORE UPDATE OR DELETE ON drivers FOR EACH ROW EXECUTE FUNCTION drivers_guard();

CREATE TABLE driver_licences (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  driver_id    uuid NOT NULL,
  licence_no   text NOT NULL CHECK (licence_no ~ '^[A-Z0-9/ -]{4,20}$'),
  -- NTSA classes (smart DL): A1-A3 motorcycles, B light vehicles, C1/C/CE trucks, D1-D3 passenger, G plant.
  classes      text[] NOT NULL CHECK (cardinality(classes) > 0
                 AND classes <@ ARRAY['A1','A2','A3','B','C1','C','CE','D1','D2','D3','G']::text[]),
  issued_on    date NOT NULL,
  expires_on   date NOT NULL,
  verified_ref text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  voided_at    timestamptz,
  voided_by    uuid,
  void_reason  text,
  FOREIGN KEY (tenant_id, driver_id) REFERENCES drivers (tenant_id, id),
  CHECK (expires_on > issued_on AND expires_on <= issued_on + 3660),
  CHECK ((voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX driver_licences_driver ON driver_licences (driver_id, expires_on DESC);
CREATE TRIGGER driver_licences_void_only BEFORE UPDATE OR DELETE ON driver_licences FOR EACH ROW EXECUTE FUNCTION fleet_void_only();

-- ---------------------------------------------------------------------------
-- Trips
-- ---------------------------------------------------------------------------
CREATE TABLE trips (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  number          text NOT NULL,
  vehicle_id      uuid NOT NULL,
  driver_id       uuid,
  -- The unit using the vehicle (its custodian when requested): scope for approval and viewing.
  org_unit_id     uuid NOT NULL,
  purpose         text NOT NULL CHECK (length(purpose) BETWEEN 3 AND 300),
  destination     text NOT NULL CHECK (length(destination) BETWEEN 2 AND 200),
  passengers      smallint NOT NULL DEFAULT 0 CHECK (passengers BETWEEN 0 AND 90),
  depart_at       timestamptz NOT NULL,
  return_at       timestamptz NOT NULL,
  status          text NOT NULL DEFAULT 'requested'
                  CHECK (status IN ('requested','approved','rejected','in_progress','completed','cancelled')),
  requested_by    uuid NOT NULL,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  decided_by      uuid,
  decided_at      timestamptz,
  decision_note   text,
  started_at      timestamptz,
  start_odometer  int CHECK (start_odometer IS NULL OR start_odometer BETWEEN 0 AND 3000000),
  ended_at        timestamptz,
  end_odometer    int CHECK (end_odometer IS NULL OR end_odometer BETWEEN 0 AND 3000000),
  distance_km     int GENERATED ALWAYS AS (end_odometer - start_odometer) STORED,
  completion_note text,
  cancelled_by    uuid,
  cancelled_at    timestamptz,
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id),
  FOREIGN KEY (tenant_id, driver_id) REFERENCES drivers (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_units (tenant_id, id),
  CHECK (return_at > depart_at AND return_at <= depart_at + interval '31 days'),
  CONSTRAINT trips_maker_checker CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK (status NOT IN ('approved','rejected','in_progress','completed') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status <> 'rejected' OR coalesce(decision_note, '') <> ''),
  CHECK (status NOT IN ('approved','in_progress','completed') OR driver_id IS NOT NULL),
  CHECK (status NOT IN ('in_progress','completed') OR (started_at IS NOT NULL AND start_odometer IS NOT NULL)),
  CHECK (status <> 'completed' OR (ended_at IS NOT NULL AND end_odometer IS NOT NULL)),
  CHECK (end_odometer IS NULL OR (end_odometer >= start_odometer AND end_odometer - start_odometer <= 20000)),
  CHECK (ended_at IS NULL OR ended_at >= started_at),
  CHECK ((status = 'cancelled') = (cancelled_by IS NOT NULL)),
  -- Never two live bookings of one vehicle, or of one driver, for overlapping times.
  CONSTRAINT trips_vehicle_overlap EXCLUDE USING gist (vehicle_id WITH =, tstzrange(depart_at, return_at) WITH &&)
    WHERE (status IN ('approved','in_progress')),
  CONSTRAINT trips_driver_overlap EXCLUDE USING gist (driver_id WITH =, tstzrange(depart_at, return_at) WITH &&)
    WHERE (status IN ('approved','in_progress'))
);
CREATE INDEX trips_vehicle ON trips (vehicle_id, depart_at DESC);
CREATE INDEX trips_unit ON trips (tenant_id, org_unit_id, status);

CREATE TABLE trip_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  trip_id       uuid NOT NULL,
  from_status   text,
  to_status     text NOT NULL,
  note          text,
  actor_user_id uuid NOT NULL,
  occurred_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id, trip_id) REFERENCES trips (tenant_id, id)
);
CREATE TRIGGER trip_events_append_only BEFORE UPDATE OR DELETE ON trip_events FOR EACH ROW EXECUTE FUNCTION fleet_append_only();

-- ---------------------------------------------------------------------------
-- Fuel, servicing, inspection and licensing
-- ---------------------------------------------------------------------------
CREATE TABLE fuel_entries (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  vehicle_id     uuid NOT NULL,
  -- The vehicle's custodian unit when it was filled (scope).
  org_unit_id    uuid NOT NULL,
  filled_at      timestamptz NOT NULL,
  litres         numeric(7,2) NOT NULL CHECK (litres > 0 AND litres <= 1000),
  amount_minor   bigint NOT NULL CHECK (amount_minor > 0),
  odometer       int NOT NULL CHECK (odometer BETWEEN 0 AND 3000000),
  full_tank      boolean NOT NULL DEFAULT true,
  station        text NOT NULL CHECK (length(station) BETWEEN 2 AND 120),
  receipt_ref    text,
  payment_method text NOT NULL CHECK (payment_method IN ('cash','mpesa','card','fuel_card','account')),
  trip_id        uuid,
  driver_id      uuid,
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid NOT NULL,
  voided_at      timestamptz,
  voided_by      uuid,
  void_reason    text,
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_units (tenant_id, id),
  FOREIGN KEY (tenant_id, trip_id) REFERENCES trips (tenant_id, id),
  FOREIGN KEY (tenant_id, driver_id) REFERENCES drivers (tenant_id, id),
  -- Price per litre between KES 50 and 500: catches a misplaced decimal point.
  CHECK (amount_minor BETWEEN litres * 5000 AND litres * 50000),
  CHECK ((voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX fuel_entries_vehicle ON fuel_entries (vehicle_id, filled_at DESC);
CREATE TRIGGER fuel_entries_void_only BEFORE UPDATE OR DELETE ON fuel_entries FOR EACH ROW EXECUTE FUNCTION fleet_void_only();

CREATE TABLE service_records (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  vehicle_id    uuid NOT NULL,
  org_unit_id   uuid NOT NULL,
  service_date  date NOT NULL,
  odometer      int NOT NULL CHECK (odometer BETWEEN 0 AND 3000000),
  kind          text NOT NULL CHECK (kind IN ('routine_service','repair','tyres','battery','brakes','bodywork','other')),
  garage        text NOT NULL CHECK (length(garage) BETWEEN 2 AND 120),
  description   text NOT NULL CHECK (length(description) BETWEEN 3 AND 1000),
  cost_minor    bigint NOT NULL CHECK (cost_minor >= 0),
  invoice_ref   text,
  next_due_date date,
  next_due_km   int,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid NOT NULL,
  voided_at     timestamptz,
  voided_by     uuid,
  void_reason   text,
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_units (tenant_id, id),
  CHECK (next_due_date IS NULL OR next_due_date > service_date),
  CHECK (next_due_km IS NULL OR next_due_km > odometer),
  CHECK ((voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX service_records_vehicle ON service_records (vehicle_id, service_date DESC);
CREATE TRIGGER service_records_void_only BEFORE UPDATE OR DELETE ON service_records FOR EACH ROW EXECUTE FUNCTION fleet_void_only();

CREATE TABLE vehicle_compliance (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  vehicle_id  uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('ntsa_inspection','speed_governor','psv_licence','county_permit','advertising_permit','other')),
  reference   text NOT NULL CHECK (length(reference) BETWEEN 2 AND 80),
  issuer      text,
  issued_on   date NOT NULL,
  expires_on  date NOT NULL,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid NOT NULL,
  voided_at   timestamptz,
  voided_by   uuid,
  void_reason text,
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id),
  CHECK (expires_on > issued_on AND expires_on <= issued_on + 1830),
  CHECK ((voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX vehicle_compliance_vehicle ON vehicle_compliance (vehicle_id, kind, expires_on DESC);
CREATE TRIGGER vehicle_compliance_void_only BEFORE UPDATE OR DELETE ON vehicle_compliance FOR EACH ROW EXECUTE FUNCTION fleet_void_only();

-- ---------------------------------------------------------------------------
-- Odometer readings from every source must agree in time order.
-- ASSUMPTION: a service is read at midday Nairobi time on its date.
-- ---------------------------------------------------------------------------
CREATE VIEW vehicle_odometer_readings WITH (security_invoker = true) AS
  SELECT vehicle_id, started_at AS at, start_odometer AS reading, 'trip_start'::text AS source, id AS source_id
    FROM trips WHERE start_odometer IS NOT NULL AND status IN ('in_progress','completed')
  UNION ALL
  SELECT vehicle_id, ended_at, end_odometer, 'trip_end', id FROM trips WHERE end_odometer IS NOT NULL AND status = 'completed'
  UNION ALL
  SELECT vehicle_id, filled_at, odometer, 'fuel', id FROM fuel_entries WHERE voided_at IS NULL
  UNION ALL
  SELECT vehicle_id, (service_date + time '12:00') AT TIME ZONE 'Africa/Nairobi', odometer, 'service', id
    FROM service_records WHERE voided_at IS NULL;

CREATE OR REPLACE FUNCTION fleet_check_odometer(p_vehicle uuid, p_at timestamptz, p_reading int, p_self uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE lo int; hi int;
BEGIN
  SELECT max(reading) INTO lo FROM vehicle_odometer_readings WHERE vehicle_id = p_vehicle AND at < p_at AND source_id <> p_self;
  SELECT min(reading) INTO hi FROM vehicle_odometer_readings WHERE vehicle_id = p_vehicle AND at > p_at AND source_id <> p_self;
  IF lo IS NOT NULL AND p_reading < lo THEN
    RAISE EXCEPTION 'Odometer % km is below the % km already recorded before then', p_reading, lo;
  END IF;
  IF hi IS NOT NULL AND p_reading > hi THEN
    RAISE EXCEPTION 'Odometer % km is above the % km already recorded after then', p_reading, hi;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION fuel_service_odometer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'fuel_entries' THEN
    PERFORM fleet_check_odometer(NEW.vehicle_id, NEW.filled_at, NEW.odometer, NEW.id);
  ELSE
    PERFORM fleet_check_odometer(NEW.vehicle_id, (NEW.service_date + time '12:00') AT TIME ZONE 'Africa/Nairobi', NEW.odometer, NEW.id);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fuel_entries_odometer BEFORE INSERT ON fuel_entries FOR EACH ROW EXECUTE FUNCTION fuel_service_odometer();
CREATE TRIGGER service_records_odometer BEFORE INSERT ON service_records FOR EACH ROW EXECUTE FUNCTION fuel_service_odometer();

-- Trip state machine, frozen fields, licence validity and odometer order.
CREATE OR REPLACE FUNCTION trips_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A trip is never deleted; cancel it instead'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'requested' THEN RAISE EXCEPTION 'A trip starts as a request'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('rejected','completed','cancelled') THEN
    RAISE EXCEPTION 'A % trip cannot change', OLD.status;
  END IF;
  IF NEW.number IS DISTINCT FROM OLD.number OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.requested_at IS DISTINCT FROM OLD.requested_at OR NEW.org_unit_id IS DISTINCT FROM OLD.org_unit_id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'A trip''s number, unit and requester are fixed';
  END IF;
  IF OLD.status <> 'requested' AND (NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id OR NEW.driver_id IS DISTINCT FROM OLD.driver_id
     OR NEW.depart_at IS DISTINCT FROM OLD.depart_at OR NEW.return_at IS DISTINCT FROM OLD.return_at
     OR NEW.purpose IS DISTINCT FROM OLD.purpose OR NEW.destination IS DISTINCT FROM OLD.destination
     OR NEW.passengers IS DISTINCT FROM OLD.passengers) THEN
    RAISE EXCEPTION 'A trip''s details can change only while it is a request';
  END IF;
  IF OLD.status = 'in_progress' AND (NEW.started_at IS DISTINCT FROM OLD.started_at OR NEW.start_odometer IS DISTINCT FROM OLD.start_odometer) THEN
    RAISE EXCEPTION 'A started trip''s start reading is fixed';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'requested' AND NEW.status IN ('approved','rejected','cancelled'))
    OR (OLD.status = 'approved' AND NEW.status IN ('in_progress','cancelled'))
    OR (OLD.status = 'in_progress' AND NEW.status = 'completed')) THEN
    RAISE EXCEPTION 'A trip cannot go from % to %', OLD.status, NEW.status;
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
CREATE TRIGGER trips_guard BEFORE INSERT OR UPDATE OR DELETE ON trips FOR EACH ROW EXECUTE FUNCTION trips_guard();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['drivers','driver_licences','trips','trip_events','fuel_entries','service_records','vehicle_compliance'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;
