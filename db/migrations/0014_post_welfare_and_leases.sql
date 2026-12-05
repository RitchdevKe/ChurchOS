-- =============================================================================
-- Church OS - 0014 Posting welfare payments and lease income to the books;
--                  parish oversight of institution vehicles
--   * Two more modules post through posting mappings, like collections:
--       - 'welfare': a paid welfare expense debits the account for its category
--         and credits the account for how it was paid (in KES, at the bill's rate);
--       - 'fleet_leasing': a closed lease debits the accounts for how its money was
--         received (net of refunds) and credits lease income: one account for
--         vehicles the Diocese or a parish holds, another (with an optional fund)
--         for vehicles an association holds, so association money stays apart.
--   * Posting is a separate step by someone who may post journals in those books.
--     A record posts once; its journal is a normal posted journal, corrected only
--     by reversal.
--   * The parish financial administrator now sees the parish's vehicles (read only,
--     no live locations), including those held by institutions reporting to the
--     parish. Accountants see leases so they can post them.
-- =============================================================================

ALTER TABLE journals DROP CONSTRAINT journals_source_module_check;
ALTER TABLE journals ADD CONSTRAINT journals_source_module_check CHECK (source_module IN
  ('manual','opening_balance','reversal','collections','remittances','expenditure','payroll','welfare','fleet_leasing'));
ALTER TABLE posting_mappings DROP CONSTRAINT posting_mappings_source_module_check;
ALTER TABLE posting_mappings ADD CONSTRAINT posting_mappings_source_module_check CHECK (source_module IN
  ('collections','remittances','expenditure','payroll','welfare','fleet_leasing'));

-- ---------------------------------------------------------------------------
-- Welfare expenses: the journal that posted the payment
-- ---------------------------------------------------------------------------
ALTER TABLE welfare_expenses
  ADD COLUMN journal_id uuid,
  ADD COLUMN posted_at  timestamptz,
  ADD COLUMN posted_by  uuid,
  ADD CONSTRAINT welfare_expenses_journal FOREIGN KEY (tenant_id, financial_entity_id, journal_id) REFERENCES journals (tenant_id, financial_entity_id, id),
  ADD CONSTRAINT welfare_expenses_posted CHECK ((journal_id IS NULL) = (posted_at IS NULL) AND (journal_id IS NULL) = (posted_by IS NULL)),
  ADD CONSTRAINT welfare_expenses_posted_paid CHECK (journal_id IS NULL OR status = 'paid');
CREATE UNIQUE INDEX welfare_expenses_one_journal ON welfare_expenses (journal_id) WHERE journal_id IS NOT NULL;

CREATE OR REPLACE FUNCTION welfare_expenses_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_person uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A welfare expense is never deleted; cancel or reject it instead'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('requested','recorded') THEN RAISE EXCEPTION 'A welfare expense starts as a request or a record'; END IF;
    IF NEW.journal_id IS NOT NULL THEN RAISE EXCEPTION 'A welfare expense is posted after it is paid'; END IF;
    IF NEW.programme_id IS NOT NULL THEN
      SELECT person_id INTO v_person FROM study_programmes WHERE id = NEW.programme_id;
      IF v_person IS DISTINCT FROM NEW.person_id THEN RAISE EXCEPTION 'An education expense must be for the student of that programme'; END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- A paid expense changes once more: when it is posted to the books.
  IF OLD.status = 'paid' THEN
    IF OLD.journal_id IS NULL AND NEW.journal_id IS NOT NULL
       AND (to_jsonb(NEW) - ARRAY['amount_kes_minor','journal_id','posted_at','posted_by'])
         = (to_jsonb(OLD) - ARRAY['amount_kes_minor','journal_id','posted_at','posted_by']) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'A paid welfare expense cannot change%', CASE WHEN OLD.journal_id IS NOT NULL THEN '; it is posted (reverse the journal to correct it)' ELSE '' END;
  END IF;
  IF OLD.status IN ('rejected','cancelled','recorded') THEN
    RAISE EXCEPTION 'A % welfare expense cannot change', OLD.status;
  END IF;
  IF NEW.journal_id IS NOT NULL THEN RAISE EXCEPTION 'A welfare expense is posted after it is paid'; END IF;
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

-- ---------------------------------------------------------------------------
-- Leases: the books and journal that posted the income
-- ---------------------------------------------------------------------------
ALTER TABLE vehicle_leases
  ADD COLUMN financial_entity_id uuid,
  ADD COLUMN journal_id uuid,
  ADD COLUMN posted_at  timestamptz,
  ADD COLUMN posted_by  uuid,
  ADD CONSTRAINT vehicle_leases_journal FOREIGN KEY (tenant_id, financial_entity_id, journal_id) REFERENCES journals (tenant_id, financial_entity_id, id),
  ADD CONSTRAINT vehicle_leases_posted CHECK ((journal_id IS NULL) = (posted_at IS NULL) AND (journal_id IS NULL) = (posted_by IS NULL)
    AND (journal_id IS NULL) = (financial_entity_id IS NULL)),
  ADD CONSTRAINT vehicle_leases_posted_closed CHECK (journal_id IS NULL OR status = 'closed');
CREATE UNIQUE INDEX vehicle_leases_one_journal ON vehicle_leases (journal_id) WHERE journal_id IS NOT NULL;

CREATE OR REPLACE FUNCTION vehicle_leases_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c record; v_day date; v_clash text; v_got bigint; v_due bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A lease is never deleted; cancel it instead'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'requested' THEN RAISE EXCEPTION 'A lease starts as a request'; END IF;
    IF NEW.journal_id IS NOT NULL OR NEW.financial_entity_id IS NOT NULL THEN RAISE EXCEPTION 'A lease is posted after it is closed'; END IF;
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
  -- A closed lease changes once more: when it is posted to the books.
  IF OLD.status = 'closed' THEN
    IF OLD.journal_id IS NULL AND NEW.journal_id IS NOT NULL
       AND (to_jsonb(NEW) - ARRAY['distance_km','amount_due_minor','financial_entity_id','journal_id','posted_at','posted_by'])
         = (to_jsonb(OLD) - ARRAY['distance_km','amount_due_minor','financial_entity_id','journal_id','posted_at','posted_by']) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'A closed lease cannot change%', CASE WHEN OLD.journal_id IS NOT NULL THEN '; it is posted (reverse the journal to correct it)' ELSE '' END;
  END IF;
  IF OLD.status IN ('rejected','cancelled') THEN RAISE EXCEPTION 'A % lease cannot change', OLD.status; END IF;
  IF NEW.journal_id IS NOT NULL THEN RAISE EXCEPTION 'A lease is posted after it is closed'; END IF;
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

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------
INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM roles r
  JOIN (VALUES
    -- Parish FA: the parish's vehicles, including those its institutions hold (read only, no live locations).
    ('parish_financial_administrator', 'fleet.vehicle.view'), ('parish_financial_administrator', 'fleet.insurance.view'),
    -- Accountants see leases so they can post closed ones.
    ('diocesan_accountant', 'fleet.lease.view'), ('parish_accountant', 'fleet.lease.view')
  ) AS p(role_code, code) ON p.role_code = r.code
ON CONFLICT DO NOTHING;
