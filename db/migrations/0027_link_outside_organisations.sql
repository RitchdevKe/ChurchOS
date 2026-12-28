-- Outside organisations are registered once and linked, not typed again on each record.
-- registrations.id of the insurer, garage, station, school, provider, payee, tenant or dealer goes in party_id.
-- The name column stays as the name at the time. Older typed names are kept and can be linked later.

ALTER TABLE registration_partners DROP CONSTRAINT registration_partners_kind_check;
ALTER TABLE registration_partners ADD CONSTRAINT registration_partners_kind_check
  CHECK (kind IN ('supplier','donor','insurer','garage','fuel_station','school','health_provider','tenant'));

-- True when an update only links an older record to its registered organisation.
-- Computed columns are left out: they are blank in NEW at this point, and nobody can set them.
CREATE FUNCTION links_party_only(o jsonb, n jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT o ? 'party_id' AND o->>'party_id' IS NULL AND n->>'party_id' IS NOT NULL AND (o - ARRAY['party_id','amount_kes_minor','total_premium_minor']) = (n - ARRAY['party_id','amount_kes_minor','total_premium_minor'])
$$;

-- Arguments: the name column, then the kinds of organisation allowed there ('*' = any but donors, or the person helped).
CREATE FUNCTION party_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_old uuid; v_name text; v_col text := TG_ARGV[0]; v_kinds text[] := string_to_array(TG_ARGV[1], ',');
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_old := OLD.party_id;
    IF NEW.party_id IS NOT DISTINCT FROM v_old THEN
      IF v_old IS NOT NULL AND to_jsonb(NEW)->>v_col IS DISTINCT FROM to_jsonb(OLD)->>v_col THEN
        RAISE EXCEPTION 'The name comes from the registered organisation';
      END IF;
      RETURN NEW;
    END IF;
    IF v_old IS NOT NULL AND TG_TABLE_NAME <> 'vehicles' THEN
      RAISE EXCEPTION 'This record is already linked to a registered organisation';
    END IF;
  END IF;
  IF NEW.party_id IS NULL THEN
    -- The app must link. Database owners (migrations, demo data) may load older typed names.
    IF TG_OP = 'INSERT' AND current_user = 'churchos_app' AND to_jsonb(NEW)->>v_col IS NOT NULL THEN
      RAISE EXCEPTION 'Choose a registered organisation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT coalesce(le.name, pe.full_name) INTO v_name
    FROM registrations r
    LEFT JOIN legal_entities le ON r.kind = 'legal_entity' AND le.id = r.record_id
    LEFT JOIN persons pe ON r.kind = 'person' AND pe.id = r.record_id
   WHERE r.id = NEW.party_id AND r.tenant_id = NEW.tenant_id AND r.status = 'active'
     AND (EXISTS (SELECT 1 FROM registration_partners p
                   WHERE p.tenant_id = r.tenant_id AND r.record_id IN (p.person_id, p.legal_entity_id)
                     AND CASE WHEN v_kinds = ARRAY['*'] THEN p.kind <> 'donor' ELSE p.kind = ANY (v_kinds) END)
          OR (v_kinds = ARRAY['*'] AND r.kind = 'person' AND r.record_id::text = to_jsonb(NEW)->>'person_id'));
  IF v_name IS NULL THEN RAISE EXCEPTION 'That organisation is not registered for this use'; END IF;
  -- Linking an older record keeps the name as it was typed.
  IF TG_OP = 'INSERT' OR TG_TABLE_NAME = 'vehicles' AND v_old IS NOT NULL OR to_jsonb(NEW)->>v_col IS NULL THEN
    NEW := jsonb_populate_record(NEW, jsonb_build_object(v_col, v_name));
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE r record; f text; d text; n text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('insurance_policies', 'insurer', 'insurer'), ('fuel_entries', 'station', 'fuel_station'), ('service_records', 'garage', 'garage'),
      ('medical_schemes', 'provider', 'insurer,health_provider'), ('study_programmes', 'institution_name', 'school'),
      ('welfare_expenses', 'payee', '*'), ('property_leases', 'counterparty', 'tenant'), ('vehicles', 'supplier', 'supplier')) x(t, col, kinds)
  LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN party_id uuid, ADD FOREIGN KEY (tenant_id, party_id) REFERENCES registrations (tenant_id, id)', r.t);
    EXECUTE format('CREATE INDEX %I ON %I (party_id)', r.t || '_party', r.t);
    -- Named to run before each table's own guard.
    EXECUTE format('CREATE TRIGGER a_party_link BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION party_link(%L, %L)', r.t, r.col, r.kinds);
  END LOOP;

  -- Finished records stay locked, except for this one link.
  FOREACH f IN ARRAY ARRAY['fleet_void_only','insurance_policies_guard','study_programmes_guard','welfare_expenses_guard'] LOOP
    d := replace(pg_get_functiondef(f::regproc), E'\r', '');
    n := regexp_replace(d, E'\nBEGIN\n', E'\nBEGIN\n  IF TG_OP = ''UPDATE'' AND links_party_only(to_jsonb(OLD), to_jsonb(NEW)) THEN RETURN NEW; END IF;\n');
    IF n = d THEN RAISE EXCEPTION 'Could not update %', f; END IF;
    EXECUTE n;
  END LOOP;

  -- A bill can come from any registered organisation except one registered only as a donor.
  d := pg_get_functiondef('invoices_guard'::regproc);
  n := replace(replace(d, 'p.kind = ''supplier''', 'p.kind <> ''donor'''), 'only from a registered supplier', 'only from a registered supplier or service provider');
  IF n = d THEN RAISE EXCEPTION 'Could not update invoices_guard'; END IF;
  EXECUTE n;
END $$;

UPDATE permissions SET description = 'View outside organisations and donors' WHERE code = 'registration.partner.view';
UPDATE permissions SET description = 'Register outside organisations and donors' WHERE code = 'registration.partner.create';
INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code FROM roles r CROSS JOIN permissions p
 WHERE p.code IN ('registration.partner.view', 'registration.partner.create')
   AND r.code IN ('diocesan_financial_administrator', 'diocesan_accountant', 'diocesan_fleet_officer', 'clergy_welfare_officer',
                  'parish_financial_administrator', 'parish_accountant', 'parish_fleet_officer')
ON CONFLICT DO NOTHING;
