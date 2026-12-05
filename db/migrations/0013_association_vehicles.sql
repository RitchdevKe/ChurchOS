-- =============================================================================
-- Church OS - 0013 Associations, their vehicles, and vehicle leasing
--   * Associations (CMA, CWA, PMC, YASA, Catholic Youth...) are registered once in
--     Registration, at diocesan or parish level. They are not reporting units: each
--     belongs to a unit (the Diocese or a parish), which keeps oversight with the
--     Diocesan Financial Administrator.
--   * A vehicle can be held by an association. Its answering unit is the
--     association's unit, so the Financial Administrator sees it.
--   * Leasing, both ways (ASSUMPTION, to confirm with the Diocese):
--       - to an association: a Diocese or parish vehicle leased to an association;
--       - by an association: a vehicle the association holds, hired out to another
--         association, a unit, or an outside party.
--     A lease is requested, approved by someone else, handed over (odometer),
--     returned (odometer, condition, charges), and closed once the money received
--     equals what is due. A leased vehicle cannot be booked for trips at the same time.
--   * Rates are agreed per lease (per day, per km, per month or fixed); none is hardcoded.
--   * Nothing is deleted.
-- =============================================================================

INSERT INTO permissions (code, module, resource, action, description, sensitive) VALUES
  ('registration.association.view',   'registration', 'association',   'view',   'View associations (CMA, CWA, PMC, YASA, youth...)', false),
  ('registration.association.create', 'registration', 'association',   'create', 'Register associations and update their details', false),
  ('fleet.lease.view',                'fleet',        'lease',         'view',   'View vehicle leases and hire-outs', false),
  ('fleet.lease.create',              'fleet',        'lease',         'create', 'Request vehicle leases to or by associations', false),
  ('fleet.lease.approve',             'fleet',        'lease',         'approve','Approve or reject vehicle leases (not your own)', false),
  ('fleet.lease.post',                'fleet',        'lease',         'post',   'Hand over and take back leased vehicles (odometer, condition, charges)', false),
  ('fleet.lease_receipt.create',      'fleet',        'lease_receipt', 'create', 'Record money received or refunded for vehicle leases', false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM roles r
  JOIN (VALUES
    ('diocesan_fleet_officer', 'registration.association.view'), ('diocesan_fleet_officer', 'registration.association.create'),
    ('diocesan_fleet_officer', 'fleet.lease.view'), ('diocesan_fleet_officer', 'fleet.lease.create'), ('diocesan_fleet_officer', 'fleet.lease.post'),
    ('diocesan_fleet_officer', 'fleet.lease_receipt.create'),
    ('parish_fleet_officer', 'registration.association.view'), ('parish_fleet_officer', 'registration.association.create'),
    ('parish_fleet_officer', 'fleet.lease.view'), ('parish_fleet_officer', 'fleet.lease.create'), ('parish_fleet_officer', 'fleet.lease.post'),
    ('parish_fleet_officer', 'fleet.lease_receipt.create'),
    -- Oversight and approval: the Financial Administrator (Diocese) and the parish priest (parish).
    ('diocesan_financial_administrator', 'fleet.lease.approve'),
    ('parish_priest', 'registration.association.view'), ('parish_priest', 'fleet.lease.view'), ('parish_priest', 'fleet.lease.approve'),
    ('parish_financial_administrator', 'registration.association.view'), ('parish_financial_administrator', 'fleet.lease.view'),
    ('parish_financial_administrator', 'fleet.lease_receipt.create')
  ) AS p(role_code, code) ON p.role_code = r.code
ON CONFLICT DO NOTHING;

-- Roles that see every non-sensitive view get the new views too.
INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM roles r CROSS JOIN (VALUES ('registration.association.view'), ('fleet.lease.view')) AS p(code)
 WHERE r.code IN ('bishop','vicar_general','diocesan_financial_administrator','auditor')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM roles r CROSS JOIN (VALUES ('registration.association.view'), ('registration.association.create')) AS p(code)
 WHERE r.code = 'tenant_administrator'
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Associations (master records)
-- ---------------------------------------------------------------------------
CREATE TABLE associations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  code             text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9\-]{1,19}$'),
  name             text NOT NULL CHECK (length(name) BETWEEN 2 AND 160),
  kind             text NOT NULL CHECK (kind IN ('cma','cwa','pmc','yasa','youth','other')),
  level            text NOT NULL CHECK (level IN ('diocesan','parish')),
  -- The unit the association belongs to (the Diocese or a parish): oversight and scope.
  org_unit_id      uuid NOT NULL,
  chair_person_id  uuid,
  treasurer_person_id uuid,
  phone            text CHECK (phone IS NULL OR phone ~ '^\+?[0-9 ]{9,16}$'),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active','dormant','dissolved')),
  status_note      text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_units (tenant_id, id),
  FOREIGN KEY (tenant_id, chair_person_id) REFERENCES persons (tenant_id, id),
  FOREIGN KEY (tenant_id, treasurer_person_id) REFERENCES persons (tenant_id, id),
  CHECK (status = 'active' OR coalesce(status_note, '') <> '')
);

CREATE OR REPLACE FUNCTION associations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_kind text;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'An association is never deleted; mark it dissolved instead'; END IF;
  SELECT kind INTO v_kind FROM org_units WHERE id = NEW.org_unit_id;
  IF NEW.level = 'diocesan' AND v_kind <> 'diocese' THEN RAISE EXCEPTION 'A diocesan association belongs to the Diocese'; END IF;
  IF NEW.level = 'parish' AND v_kind <> 'parish' THEN RAISE EXCEPTION 'A parish association belongs to a parish'; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.code IS DISTINCT FROM OLD.code) THEN
    RAISE EXCEPTION 'An association''s code is fixed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER associations_guard BEFORE INSERT OR UPDATE OR DELETE ON associations FOR EACH ROW EXECUTE FUNCTION associations_guard();

-- Registered in Registration like other master records (REG-ASSOC-00001).
ALTER TABLE registrations DROP CONSTRAINT registrations_kind_check;
ALTER TABLE registrations ADD CONSTRAINT registrations_kind_check CHECK (kind IN ('org_unit','person','user','legal_entity','financial_entity',
  'fund','vehicle','property','institution','driver','association'));

CREATE OR REPLACE FUNCTION registry_default_owner(p_kind text, p_tenant uuid, p_id uuid) RETURNS uuid
LANGUAGE plpgsql STABLE AS $$
DECLARE v uuid;
BEGIN
  v := CASE p_kind
    WHEN 'org_unit' THEN p_id
    WHEN 'person' THEN (SELECT coalesce(pe.home_org_unit_id,
        (SELECT d.org_unit_id FROM drivers d WHERE d.person_id = pe.id),
        (SELECT ra.scope_org_unit_id FROM users u JOIN role_assignments ra ON ra.user_id = u.id
          WHERE u.person_id = pe.id AND ra.scope_type = 'org_unit' AND (ra.valid_to IS NULL OR ra.valid_to > now()) ORDER BY ra.valid_from LIMIT 1),
        (SELECT a.org_unit_id FROM appointments a WHERE a.person_id = pe.id ORDER BY a.valid_to NULLS FIRST, a.valid_from DESC LIMIT 1))
        FROM persons pe WHERE pe.id = p_id)
    WHEN 'financial_entity' THEN (SELECT reporting_org_unit_id FROM financial_entities WHERE id = p_id)
    WHEN 'fund' THEN (SELECT fe.reporting_org_unit_id FROM funds f JOIN financial_entities fe ON fe.id = f.financial_entity_id WHERE f.id = p_id)
    WHEN 'property' THEN (SELECT custodian_org_unit_id FROM properties WHERE id = p_id)
    WHEN 'institution' THEN (SELECT reporting_org_unit_id FROM institutions WHERE id = p_id)
    WHEN 'driver' THEN (SELECT org_unit_id FROM drivers WHERE id = p_id)
    WHEN 'association' THEN (SELECT org_unit_id FROM associations WHERE id = p_id)
    ELSE NULL END;
  RETURN coalesce(v, tenant_root_unit(p_tenant));
END $$;

CREATE OR REPLACE FUNCTION register_record(p_kind text, p_tenant uuid, p_id uuid, p_by uuid DEFAULT NULL,
                                           p_owner uuid DEFAULT NULL, p_steward uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid; v_owner uuid; v_steward uuid; v_seq int; v_by uuid;
  v_prefix text := CASE p_kind WHEN 'org_unit' THEN 'UNIT' WHEN 'person' THEN 'PER' WHEN 'user' THEN 'USR'
    WHEN 'legal_entity' THEN 'LEG' WHEN 'financial_entity' THEN 'FE' WHEN 'fund' THEN 'FUND' WHEN 'vehicle' THEN 'VEH'
    WHEN 'property' THEN 'PROP' WHEN 'institution' THEN 'INST' WHEN 'driver' THEN 'DRV' WHEN 'association' THEN 'ASSOC' END;
BEGIN
  SELECT id INTO v_id FROM registrations WHERE tenant_id = p_tenant AND kind = p_kind AND record_id = p_id;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  v_owner := coalesce(p_owner, registry_default_owner(p_kind, p_tenant, p_id));
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'A record cannot be registered without an owning unit (no diocese unit yet)';
  END IF;
  v_steward := coalesce(p_steward, registry_default_steward(p_tenant, v_owner));
  v_by := coalesce(app_user_id(), p_by);
  INSERT INTO registration_sequences (tenant_id, kind, last_value) VALUES (p_tenant, p_kind, 1)
  ON CONFLICT (tenant_id, kind) DO UPDATE SET last_value = registration_sequences.last_value + 1
  RETURNING last_value INTO v_seq;
  INSERT INTO registrations (tenant_id, kind, record_id, number, owner_org_unit_id, steward_user_id, registered_by)
  VALUES (p_tenant, p_kind, p_id, 'REG-' || v_prefix || '-' || lpad(v_seq::text, 5, '0'), v_owner, v_steward, v_by)
  RETURNING id INTO v_id;
  INSERT INTO registration_events (tenant_id, registration_id, event, to_owner_id, to_steward_id, by_user_id, reason)
  VALUES (p_tenant, v_id, 'registered', v_owner, v_steward, v_by, 'Registered');
  RETURN v_id;
END $$;

CREATE CONSTRAINT TRIGGER zz_registry AFTER INSERT ON associations DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION registry_on_insert('association');

-- ---------------------------------------------------------------------------
-- Vehicles held by associations
-- ---------------------------------------------------------------------------
ALTER TABLE vehicle_custodians DROP CONSTRAINT vehicle_custodians_holder_kind_check;
ALTER TABLE vehicle_custodians
  ADD CONSTRAINT vehicle_custodians_holder_kind_check CHECK (holder_kind IN ('unit','institution','association','unallocated')),
  ADD COLUMN association_id uuid,
  ADD CONSTRAINT vehicle_custodians_association_fk FOREIGN KEY (tenant_id, association_id) REFERENCES associations (tenant_id, id),
  ADD CONSTRAINT vehicle_custodians_association CHECK ((holder_kind = 'association') = (association_id IS NOT NULL));

CREATE OR REPLACE FUNCTION vehicle_custodians_holder() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_unit uuid; v_status text;
BEGIN
  IF NEW.holder_kind = 'institution' THEN
    SELECT reporting_org_unit_id, status INTO v_unit, v_status FROM institutions WHERE id = NEW.institution_id;
    IF v_unit IS NULL THEN RAISE EXCEPTION 'A vehicle can only be placed with a registered institution'; END IF;
    IF v_status = 'closed' THEN RAISE EXCEPTION 'A vehicle cannot be placed with a closed institution'; END IF;
    NEW.org_unit_id := v_unit;
  ELSIF NEW.holder_kind = 'association' THEN
    SELECT org_unit_id, status INTO v_unit, v_status FROM associations WHERE id = NEW.association_id;
    IF v_unit IS NULL THEN RAISE EXCEPTION 'A vehicle can only be placed with a registered association'; END IF;
    IF v_status = 'dissolved' THEN RAISE EXCEPTION 'A vehicle cannot be placed with a dissolved association'; END IF;
    NEW.org_unit_id := v_unit;
  ELSIF NEW.holder_kind = 'unallocated' THEN
    NEW.org_unit_id := tenant_root_unit(NEW.tenant_id);
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION vehicle_custodians_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Custody history is immutable';
  END IF;
  IF NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id OR NEW.org_unit_id IS DISTINCT FROM OLD.org_unit_id
     OR NEW.person_id IS DISTINCT FROM OLD.person_id OR NEW.valid_from IS DISTINCT FROM OLD.valid_from
     OR NEW.reason IS DISTINCT FROM OLD.reason OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.holder_kind IS DISTINCT FROM OLD.holder_kind OR NEW.institution_id IS DISTINCT FROM OLD.institution_id
     OR NEW.association_id IS DISTINCT FROM OLD.association_id
     OR NEW.unallocated_reason IS DISTINCT FROM OLD.unallocated_reason
     OR OLD.valid_to IS NOT NULL OR NEW.valid_to IS NULL THEN
    RAISE EXCEPTION 'Custody history is immutable; only an open custody can be closed';
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Leases
-- ---------------------------------------------------------------------------
CREATE TABLE vehicle_leases (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  number               text NOT NULL,
  vehicle_id           uuid NOT NULL,
  -- to_association: a Diocese/parish vehicle leased to an association; by_association: an association hires out its vehicle.
  direction            text NOT NULL CHECK (direction IN ('to_association','by_association')),
  -- Who gives the vehicle: its holder when the lease starts (set from custody by the database).
  lessor_kind          text NOT NULL CHECK (lessor_kind IN ('unit','association')),
  lessor_org_unit_id   uuid,
  lessor_association_id uuid,
  -- Who takes it.
  lessee_kind          text NOT NULL CHECK (lessee_kind IN ('association','unit','external')),
  lessee_association_id uuid,
  lessee_org_unit_id   uuid,
  lessee_name          text CHECK (lessee_name IS NULL OR length(lessee_name) BETWEEN 2 AND 160),
  lessee_phone         text CHECK (lessee_phone IS NULL OR lessee_phone ~ '^\+?[0-9 ]{9,16}$'),
  -- The unit that answers for the vehicle (its custody unit): scope for approval and viewing.
  org_unit_id          uuid NOT NULL,
  purpose              text NOT NULL CHECK (length(purpose) BETWEEN 3 AND 300),
  start_at             timestamptz NOT NULL,
  end_at               timestamptz NOT NULL,
  rate_basis           text NOT NULL CHECK (rate_basis IN ('per_day','per_km','per_month','fixed','free')),
  rate_minor           bigint NOT NULL DEFAULT 0 CHECK (rate_minor >= 0),
  deposit_minor        bigint NOT NULL DEFAULT 0 CHECK (deposit_minor >= 0),
  driver_provided      boolean NOT NULL DEFAULT false,
  fuel_by              text NOT NULL DEFAULT 'lessee' CHECK (fuel_by IN ('lessor','lessee')),
  status               text NOT NULL DEFAULT 'requested'
                       CHECK (status IN ('requested','approved','rejected','cancelled','active','returned','closed')),
  requested_by         uuid NOT NULL,
  requested_at         timestamptz NOT NULL DEFAULT now(),
  decided_by           uuid,
  decided_at           timestamptz,
  decision_note        text,
  handed_over_at       timestamptz,
  handover_odometer    int CHECK (handover_odometer IS NULL OR handover_odometer BETWEEN 0 AND 3000000),
  handover_note        text,
  returned_at          timestamptz,
  return_odometer      int CHECK (return_odometer IS NULL OR return_odometer BETWEEN 0 AND 3000000),
  return_note          text,
  distance_km          int GENERATED ALWAYS AS (return_odometer - handover_odometer) STORED,
  -- Charges, worked out on return and shown with their basis.
  charge_units         numeric(10,2),
  charge_minor         bigint CHECK (charge_minor IS NULL OR charge_minor >= 0),
  extra_charges_minor  bigint CHECK (extra_charges_minor IS NULL OR extra_charges_minor >= 0),
  extra_charges_note   text,
  amount_due_minor     bigint GENERATED ALWAYS AS (coalesce(charge_minor, 0) + coalesce(extra_charges_minor, 0)) STORED,
  closed_at            timestamptz,
  closed_by            uuid,
  cancelled_by         uuid,
  cancelled_at         timestamptz,
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id),
  FOREIGN KEY (tenant_id, lessor_org_unit_id) REFERENCES org_units (tenant_id, id),
  FOREIGN KEY (tenant_id, lessor_association_id) REFERENCES associations (tenant_id, id),
  FOREIGN KEY (tenant_id, lessee_association_id) REFERENCES associations (tenant_id, id),
  FOREIGN KEY (tenant_id, lessee_org_unit_id) REFERENCES org_units (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_units (tenant_id, id),
  CHECK ((lessor_kind = 'unit') = (lessor_org_unit_id IS NOT NULL) AND (lessor_kind = 'association') = (lessor_association_id IS NOT NULL)),
  CHECK ((lessee_kind = 'association') = (lessee_association_id IS NOT NULL)
     AND (lessee_kind = 'unit') = (lessee_org_unit_id IS NOT NULL)
     AND (lessee_kind = 'external') = (lessee_name IS NOT NULL)),
  CONSTRAINT vehicle_leases_direction CHECK (
       (direction = 'to_association' AND lessor_kind = 'unit' AND lessee_kind = 'association')
    OR (direction = 'by_association' AND lessor_kind = 'association')),
  CONSTRAINT vehicle_leases_not_self CHECK (lessor_association_id IS NULL OR lessor_association_id IS DISTINCT FROM lessee_association_id),
  CHECK (end_at > start_at AND end_at <= start_at + interval '366 days'),
  CHECK (rate_basis = 'free' OR rate_minor > 0),
  CHECK (rate_basis <> 'free' OR rate_minor = 0),
  CONSTRAINT vehicle_leases_maker_checker CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK (status NOT IN ('approved','rejected','active','returned','closed') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status <> 'rejected' OR coalesce(decision_note, '') <> ''),
  CHECK (status NOT IN ('active','returned','closed') OR (handed_over_at IS NOT NULL AND handover_odometer IS NOT NULL)),
  CHECK (status NOT IN ('returned','closed') OR (returned_at IS NOT NULL AND return_odometer IS NOT NULL AND charge_minor IS NOT NULL)),
  CHECK (return_odometer IS NULL OR return_odometer >= handover_odometer),
  CHECK (returned_at IS NULL OR returned_at >= handed_over_at),
  CHECK ((status = 'closed') = (closed_by IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancelled_by IS NOT NULL)),
  -- Never two live leases of one vehicle for overlapping times.
  CONSTRAINT vehicle_leases_overlap EXCLUDE USING gist (vehicle_id WITH =, tstzrange(start_at, end_at) WITH &&)
    WHERE (status IN ('approved','active'))
);
CREATE INDEX vehicle_leases_vehicle ON vehicle_leases (vehicle_id, start_at DESC);
CREATE INDEX vehicle_leases_unit ON vehicle_leases (tenant_id, org_unit_id, status);

CREATE TABLE vehicle_lease_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  lease_id      uuid NOT NULL,
  from_status   text,
  to_status     text NOT NULL,
  note          text,
  actor_user_id uuid NOT NULL,
  occurred_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id, lease_id) REFERENCES vehicle_leases (tenant_id, id)
);
CREATE TRIGGER vehicle_lease_events_append_only BEFORE UPDATE OR DELETE ON vehicle_lease_events FOR EACH ROW EXECUTE FUNCTION fleet_append_only();

-- Money received (deposit, payment) or given back (refund). A wrong entry is voided with a reason.
CREATE TABLE vehicle_lease_receipts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  lease_id     uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('deposit','payment','refund')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  received_on  date NOT NULL,
  method       text NOT NULL CHECK (method IN ('mpesa','bank_transfer','cheque','cash')),
  reference    text NOT NULL CHECK (length(reference) BETWEEN 3 AND 60),
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid NOT NULL,
  voided_at    timestamptz,
  voided_by    uuid,
  void_reason  text,
  FOREIGN KEY (tenant_id, lease_id) REFERENCES vehicle_leases (tenant_id, id),
  CHECK ((voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX vehicle_lease_receipts_lease ON vehicle_lease_receipts (lease_id);
CREATE TRIGGER vehicle_lease_receipts_void_only BEFORE UPDATE OR DELETE ON vehicle_lease_receipts FOR EACH ROW EXECUTE FUNCTION fleet_void_only();

-- Net money received on a lease (payments and deposits less refunds), voided entries excluded.
CREATE OR REPLACE FUNCTION lease_received(p_lease uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(CASE WHEN kind = 'refund' THEN -amount_minor ELSE amount_minor END), 0)::bigint
    FROM vehicle_lease_receipts WHERE lease_id = p_lease AND voided_at IS NULL
$$;

-- Lease readings join the odometer history, so trips, fuel, services and leases agree.
CREATE OR REPLACE VIEW vehicle_odometer_readings WITH (security_invoker = true) AS
  SELECT vehicle_id, started_at AS at, start_odometer AS reading, 'trip_start'::text AS source, id AS source_id
    FROM trips WHERE start_odometer IS NOT NULL AND status IN ('in_progress','completed')
  UNION ALL
  SELECT vehicle_id, ended_at, end_odometer, 'trip_end', id FROM trips WHERE end_odometer IS NOT NULL AND status = 'completed'
  UNION ALL
  SELECT vehicle_id, filled_at, odometer, 'fuel', id FROM fuel_entries WHERE voided_at IS NULL
  UNION ALL
  SELECT vehicle_id, (service_date + time '12:00') AT TIME ZONE 'Africa/Nairobi', odometer, 'service', id
    FROM service_records WHERE voided_at IS NULL
  UNION ALL
  SELECT vehicle_id, handed_over_at, handover_odometer, 'lease_out', id FROM vehicle_leases
   WHERE handover_odometer IS NOT NULL AND status IN ('active','returned','closed')
  UNION ALL
  SELECT vehicle_id, returned_at, return_odometer, 'lease_back', id FROM vehicle_leases
   WHERE return_odometer IS NOT NULL AND status IN ('returned','closed');

-- Lessor follows custody; state machine; frozen fields; no clash with trips; odometer order; settled before closing.
CREATE OR REPLACE FUNCTION vehicle_leases_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c record; v_day date; v_clash text; v_got bigint; v_due bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A lease is never deleted; cancel it instead'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'requested' THEN RAISE EXCEPTION 'A lease starts as a request'; END IF;
    v_day := (NEW.start_at AT TIME ZONE coalesce((SELECT timezone FROM tenant_settings WHERE tenant_id = NEW.tenant_id), 'Africa/Nairobi'))::date;
    SELECT holder_kind, org_unit_id, association_id INTO c FROM vehicle_custodians
     WHERE vehicle_id = NEW.vehicle_id AND valid_from <= v_day AND (valid_to IS NULL OR valid_to > v_day);
    IF c.holder_kind IS NULL THEN RAISE EXCEPTION 'Nobody holds the vehicle when the lease starts'; END IF;
    IF c.holder_kind = 'unallocated' THEN RAISE EXCEPTION 'An unallocated vehicle cannot be leased; allocate it first'; END IF;
    IF c.holder_kind = 'institution' THEN RAISE EXCEPTION 'A vehicle held by an institution is not leased through associations'; END IF;
    IF NEW.direction = 'to_association' AND c.holder_kind <> 'unit' THEN
      RAISE EXCEPTION 'Only a vehicle held by the Diocese or a parish can be leased to an association';
    END IF;
    IF NEW.direction = 'by_association' AND c.holder_kind <> 'association' THEN
      RAISE EXCEPTION 'Only a vehicle held by an association can be hired out by it';
    END IF;
    NEW.lessor_kind := CASE WHEN c.holder_kind = 'association' THEN 'association' ELSE 'unit' END;
    NEW.lessor_org_unit_id := CASE WHEN c.holder_kind = 'unit' THEN c.org_unit_id END;
    NEW.lessor_association_id := c.association_id;
    NEW.org_unit_id := c.org_unit_id;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('rejected','cancelled','closed') THEN RAISE EXCEPTION 'A % lease cannot change', OLD.status; END IF;
  IF (to_jsonb(NEW) - ARRAY['status','decided_by','decided_at','decision_note','handed_over_at','handover_odometer','handover_note',
        'returned_at','return_odometer','return_note','distance_km','charge_units','charge_minor','extra_charges_minor','extra_charges_note',
        'amount_due_minor','closed_at','closed_by','cancelled_by','cancelled_at'])
     <> (to_jsonb(OLD) - ARRAY['status','decided_by','decided_at','decision_note','handed_over_at','handover_odometer','handover_note',
        'returned_at','return_odometer','return_note','distance_km','charge_units','charge_minor','extra_charges_minor','extra_charges_note',
        'amount_due_minor','closed_at','closed_by','cancelled_by','cancelled_at']) THEN
    RAISE EXCEPTION 'A lease''s terms are fixed once requested; cancel it and request a new one';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'requested' AND NEW.status IN ('approved','rejected','cancelled'))
    OR (OLD.status = 'approved' AND NEW.status IN ('active','cancelled'))
    OR (OLD.status = 'active' AND NEW.status = 'returned')
    OR (OLD.status = 'returned' AND NEW.status = 'closed')) THEN
    RAISE EXCEPTION 'A lease cannot go from % to %', OLD.status, NEW.status;
  END IF;
  IF OLD.status <> 'requested' AND (NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_at IS DISTINCT FROM OLD.decided_at) THEN
    RAISE EXCEPTION 'A lease decision cannot be changed';
  END IF;
  IF OLD.status IN ('active','returned') AND (NEW.handed_over_at IS DISTINCT FROM OLD.handed_over_at OR NEW.handover_odometer IS DISTINCT FROM OLD.handover_odometer) THEN
    RAISE EXCEPTION 'The handover reading is fixed';
  END IF;
  IF OLD.status = 'returned' AND (NEW.returned_at IS DISTINCT FROM OLD.returned_at OR NEW.return_odometer IS DISTINCT FROM OLD.return_odometer
     OR NEW.charge_minor IS DISTINCT FROM OLD.charge_minor OR NEW.extra_charges_minor IS DISTINCT FROM OLD.extra_charges_minor) THEN
    RAISE EXCEPTION 'The return reading and charges are fixed';
  END IF;
  IF NEW.status IN ('approved','active') AND NEW.status IS DISTINCT FROM OLD.status THEN
    SELECT number INTO v_clash FROM trips WHERE vehicle_id = NEW.vehicle_id AND status IN ('approved','in_progress')
       AND tstzrange(depart_at, return_at) && tstzrange(NEW.start_at, NEW.end_at) LIMIT 1;
    IF v_clash IS NOT NULL THEN RAISE EXCEPTION 'The vehicle is booked for trip % during the lease', v_clash; END IF;
  END IF;
  IF NEW.status = 'active' AND OLD.status = 'approved' THEN
    PERFORM fleet_check_odometer(NEW.vehicle_id, NEW.handed_over_at, NEW.handover_odometer, NEW.id);
  END IF;
  IF NEW.status = 'returned' AND OLD.status = 'active' THEN
    PERFORM fleet_check_odometer(NEW.vehicle_id, NEW.returned_at, NEW.return_odometer, NEW.id);
  END IF;
  IF NEW.status = 'closed' THEN
    v_got := lease_received(NEW.id);
    -- Generated columns are not computed yet in a BEFORE trigger, so the amount due is worked out here.
    v_due := coalesce(NEW.charge_minor, 0) + coalesce(NEW.extra_charges_minor, 0);
    IF v_got <> v_due THEN
      RAISE EXCEPTION 'A lease closes only when the money received (%) equals the amount due (%)', v_got, v_due;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER vehicle_leases_guard BEFORE INSERT OR UPDATE OR DELETE ON vehicle_leases FOR EACH ROW EXECUTE FUNCTION vehicle_leases_guard();

-- A trip cannot be booked while the vehicle is leased out.
CREATE OR REPLACE FUNCTION trips_lease_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_lease text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  IF NEW.status NOT IN ('requested','approved','in_progress') THEN RETURN NEW; END IF;
  SELECT number INTO v_lease FROM vehicle_leases WHERE vehicle_id = NEW.vehicle_id AND status IN ('approved','active')
     AND tstzrange(start_at, end_at) && tstzrange(NEW.depart_at, NEW.return_at) LIMIT 1;
  IF v_lease IS NOT NULL THEN RAISE EXCEPTION 'The vehicle is leased out then (lease %)', v_lease; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trips_lease_guard BEFORE INSERT OR UPDATE ON trips FOR EACH ROW EXECUTE FUNCTION trips_lease_guard();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['associations','vehicle_leases','vehicle_lease_events','vehicle_lease_receipts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;
