-- 0009 Registry: every master record is registered once, has an owner, and every change is logged.
--
--   * registrations: one row per master record (unit, person, user, legal owner, financial entity,
--     fund, vehicle, property, institution, driver) with a registration number, the owning
--     organisational unit (accountable for the record) and a named steward (the accountable user).
--     The owning unit is NOT the legal/canonical owner: that stays in legal_owner_id and friends.
--   * A deferred trigger registers every new master record at commit, so a master record can never
--     exist without a registration. The app may register first with an explicit owner.
--   * registration_events: append-only history of registration, owner and steward changes, with reasons.
--   * record_changes: an append-only change log written by the database itself for every tenant
--     table (insert, update, delete), with who made the change. Secrets are never copied into it.
--     The app cannot write to it directly.

-- ---------------------------------------------------------------------------
-- Where a person is registered (their home unit). Drives the default owner.
-- ---------------------------------------------------------------------------
ALTER TABLE persons ADD COLUMN home_org_unit_id uuid;
ALTER TABLE persons ADD CONSTRAINT persons_home_unit_fk FOREIGN KEY (tenant_id, home_org_unit_id) REFERENCES org_units (tenant_id, id);

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------
INSERT INTO permissions (code, module, resource, action, description, sensitive) VALUES
  ('registration.registry.view',    'registration', 'registry', 'view',    'View registered records, their owners and their change history', false),
  ('registration.registry.approve', 'registration', 'registry', 'approve', 'Change the owning unit or steward of a registered record (with a reason)', false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, x.perm
  FROM roles r
  JOIN (VALUES
    ('bishop', 'registration.registry.view'), ('vicar_general', 'registration.registry.view'),
    ('diocesan_financial_administrator', 'registration.registry.view'), ('auditor', 'registration.registry.view'),
    ('tenant_administrator', 'registration.registry.view'), ('tenant_administrator', 'registration.registry.approve'),
    ('parish_priest', 'registration.registry.view'), ('parish_priest', 'registration.person.view'),
    ('parish_financial_administrator', 'registration.registry.view'),
    ('parish_fleet_officer', 'registration.registry.view'), ('parish_fleet_officer', 'registration.person.view'),
    ('parish_fleet_officer', 'registration.person.create'),
    ('diocesan_fleet_officer', 'registration.registry.view'), ('diocesan_fleet_officer', 'registration.person.view'),
    ('diocesan_fleet_officer', 'registration.person.create'),
    ('hr_payroll_officer', 'registration.registry.view')
  ) AS x(role_code, perm) ON x.role_code = r.code
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Registrations
-- ---------------------------------------------------------------------------
CREATE TABLE registrations (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id),
  kind               text NOT NULL CHECK (kind IN ('org_unit','person','user','legal_entity','financial_entity',
                       'fund','vehicle','property','institution','driver')),
  record_id          uuid NOT NULL,
  number             text NOT NULL,
  owner_org_unit_id  uuid NOT NULL,
  steward_user_id    uuid,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  registered_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  registered_by      uuid,
  UNIQUE (tenant_id, kind, record_id),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_org_unit_id) REFERENCES org_units (tenant_id, id),
  FOREIGN KEY (tenant_id, steward_user_id) REFERENCES users (tenant_id, id)
);
CREATE INDEX registrations_owner ON registrations (tenant_id, owner_org_unit_id);
CREATE INDEX registrations_record ON registrations (record_id);

CREATE TABLE registration_events (
  id               bigserial PRIMARY KEY,
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  registration_id  uuid NOT NULL,
  event            text NOT NULL CHECK (event IN ('registered','owner_changed','steward_changed','archived','restored')),
  from_owner_id    uuid,
  to_owner_id      uuid,
  from_steward_id  uuid,
  to_steward_id    uuid,
  reason           text,
  at               timestamptz NOT NULL DEFAULT clock_timestamp(),
  by_user_id       uuid,
  FOREIGN KEY (tenant_id, registration_id) REFERENCES registrations (tenant_id, id)
);
CREATE INDEX registration_events_reg ON registration_events (registration_id, id);

CREATE TABLE registration_sequences (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  kind        text NOT NULL,
  last_value  int NOT NULL,
  PRIMARY KEY (tenant_id, kind)
);

-- The Diocese (root unit) of a tenant.
CREATE OR REPLACE FUNCTION tenant_root_unit(p_tenant uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT id FROM org_units WHERE tenant_id = p_tenant AND kind = 'diocese' $$;

-- Default owning unit of a master record. ASSUMPTION: the Diocese owns the vehicle register,
-- legal owners and logins; parishes own what they hold or report. Changeable per record.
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
    ELSE NULL END;
  RETURN coalesce(v, tenant_root_unit(p_tenant));
END $$;

-- Default steward: the head of the owning unit or the nearest unit above it (a parish priest
-- assigned to that unit); for the Diocese, the system administrator. NULL if nobody holds it.
CREATE OR REPLACE FUNCTION registry_default_steward(p_tenant uuid, p_unit uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT ra.user_id
    FROM org_unit_ancestors(p_unit) a
    JOIN role_assignments ra ON ra.tenant_id = p_tenant AND ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())
    JOIN roles r ON r.id = ra.role_id
    JOIN users u ON u.id = ra.user_id AND u.status = 'active'
   WHERE (r.code = 'parish_priest' AND ra.scope_type = 'org_unit' AND ra.scope_org_unit_id = a.org_unit_id)
      OR (r.code = 'tenant_administrator' AND ra.scope_type = 'tenant' AND a.org_unit_id = tenant_root_unit(p_tenant))
   ORDER BY a.depth, (r.code = 'parish_priest') DESC, ra.valid_from
   LIMIT 1
$$;

-- Register a record if it is not registered yet. Returns the registration id.
CREATE OR REPLACE FUNCTION register_record(p_kind text, p_tenant uuid, p_id uuid, p_by uuid DEFAULT NULL,
                                           p_owner uuid DEFAULT NULL, p_steward uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid; v_owner uuid; v_steward uuid; v_seq int; v_by uuid;
  v_prefix text := CASE p_kind WHEN 'org_unit' THEN 'UNIT' WHEN 'person' THEN 'PER' WHEN 'user' THEN 'USR'
    WHEN 'legal_entity' THEN 'LEG' WHEN 'financial_entity' THEN 'FE' WHEN 'fund' THEN 'FUND' WHEN 'vehicle' THEN 'VEH'
    WHEN 'property' THEN 'PROP' WHEN 'institution' THEN 'INST' WHEN 'driver' THEN 'DRV' END;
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

-- Deferred: fires at commit, so the record's unit links (and an explicit registration) are in place.
CREATE OR REPLACE FUNCTION registry_on_insert() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v int;
BEGIN
  -- The row may have been rolled back to a savepoint; only register rows that still exist.
  EXECUTE format('SELECT count(*) FROM %I WHERE id = $1', TG_TABLE_NAME) INTO v USING NEW.id;
  IF v > 0 THEN
    PERFORM register_record(TG_ARGV[0], NEW.tenant_id, NEW.id, (to_jsonb(NEW) ->> 'created_by')::uuid);
  END IF;
  RETURN NULL;
END $$;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('org_units','org_unit'), ('persons','person'), ('users','user'),
      ('legal_entities','legal_entity'), ('financial_entities','financial_entity'), ('funds','fund'),
      ('vehicles','vehicle'), ('properties','property'), ('institutions','institution'), ('drivers','driver')) AS x(t, k)
  LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER zz_registry AFTER INSERT ON %I DEFERRABLE INITIALLY DEFERRED
                    FOR EACH ROW EXECUTE FUNCTION registry_on_insert(%L)', r.t, r.k);
  END LOOP;
END $$;

-- Change the owner and/or steward of a registration, with a reason. The only way they change.
CREATE OR REPLACE FUNCTION change_registration(p_id uuid, p_owner uuid, p_steward uuid, p_reason text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE r registrations;
BEGIN
  IF p_reason IS NULL OR length(trim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'A reason of at least 5 characters is required to change an owner or steward';
  END IF;
  SELECT * INTO r FROM registrations WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'A registration with that id does not exist'; END IF;
  PERFORM set_config('app.registry_change', 'on', true);
  UPDATE registrations SET owner_org_unit_id = p_owner, steward_user_id = p_steward WHERE id = p_id;
  PERFORM set_config('app.registry_change', '', true);
  IF p_owner IS DISTINCT FROM r.owner_org_unit_id THEN
    INSERT INTO registration_events (tenant_id, registration_id, event, from_owner_id, to_owner_id, from_steward_id, to_steward_id, by_user_id, reason)
    VALUES (r.tenant_id, p_id, 'owner_changed', r.owner_org_unit_id, p_owner, r.steward_user_id, p_steward, app_user_id(), trim(p_reason));
  ELSIF p_steward IS DISTINCT FROM r.steward_user_id THEN
    INSERT INTO registration_events (tenant_id, registration_id, event, from_steward_id, to_steward_id, by_user_id, reason)
    VALUES (r.tenant_id, p_id, 'steward_changed', r.steward_user_id, p_steward, app_user_id(), trim(p_reason));
  END IF;
END $$;

-- A registration's identity never changes; owner and steward change only through change_registration().
CREATE OR REPLACE FUNCTION registrations_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A registration is never deleted'; END IF;
  IF NEW.kind <> OLD.kind OR NEW.record_id <> OLD.record_id OR NEW.number <> OLD.number OR NEW.tenant_id <> OLD.tenant_id
     OR NEW.registered_at <> OLD.registered_at OR NEW.registered_by IS DISTINCT FROM OLD.registered_by THEN
    RAISE EXCEPTION 'A registration''s number, record and registration details cannot change';
  END IF;
  IF (NEW.owner_org_unit_id <> OLD.owner_org_unit_id OR NEW.steward_user_id IS DISTINCT FROM OLD.steward_user_id)
     AND coalesce(current_setting('app.registry_change', true), '') <> 'on' THEN
    RAISE EXCEPTION 'A registration''s owner or steward changes only with a recorded reason';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER registrations_guard BEFORE UPDATE OR DELETE ON registrations FOR EACH ROW EXECUTE FUNCTION registrations_guard();

CREATE OR REPLACE FUNCTION append_only() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'A % row is never changed or deleted', TG_TABLE_NAME; END $$;
CREATE TRIGGER registration_events_append_only BEFORE UPDATE OR DELETE ON registration_events FOR EACH ROW EXECUTE FUNCTION append_only();

-- ---------------------------------------------------------------------------
-- Change log written by the database
-- ---------------------------------------------------------------------------
CREATE TABLE record_changes (
  id          bigserial PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  table_name  text NOT NULL,
  record_id   text,
  op          char(1) NOT NULL CHECK (op IN ('I','U','D')),
  changed_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by  uuid,
  changes     jsonb NOT NULL
);
CREATE INDEX record_changes_record ON record_changes (tenant_id, table_name, record_id, id);
CREATE INDEX record_changes_time ON record_changes (tenant_id, changed_at DESC);
CREATE INDEX record_changes_actor ON record_changes (tenant_id, changed_by, changed_at DESC);
CREATE TRIGGER record_changes_append_only BEFORE UPDATE OR DELETE ON record_changes FOR EACH ROW EXECUTE FUNCTION append_only();

-- Columns never copied into the change log.
CREATE OR REPLACE FUNCTION change_log_redact(j jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$ SELECT j - ARRAY['password_hash','mfa_secret_enc','token_hash','secret','api_key'] $$;

-- SECURITY DEFINER: the app role cannot insert into record_changes itself, so entries cannot be forged.
CREATE OR REPLACE FUNCTION log_record_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE o jsonb; n jsonb; d jsonb := '{}'::jsonb; k text; v_actor uuid;
BEGIN
  v_actor := app_user_id();
  IF TG_OP = 'INSERT' THEN
    n := change_log_redact(to_jsonb(NEW));
    v_actor := coalesce(v_actor, (n ->> 'created_by')::uuid);
    INSERT INTO record_changes (tenant_id, table_name, record_id, op, changed_by, changes)
    VALUES ((n ->> 'tenant_id')::uuid, TG_TABLE_NAME, n ->> 'id', 'I', v_actor, n - 'tenant_id');
    RETURN NULL;
  ELSIF TG_OP = 'DELETE' THEN
    o := change_log_redact(to_jsonb(OLD));
    INSERT INTO record_changes (tenant_id, table_name, record_id, op, changed_by, changes)
    VALUES ((o ->> 'tenant_id')::uuid, TG_TABLE_NAME, o ->> 'id', 'D', v_actor, o - 'tenant_id');
    RETURN NULL;
  END IF;
  o := change_log_redact(to_jsonb(OLD));
  n := change_log_redact(to_jsonb(NEW));
  FOR k IN SELECT jsonb_object_keys(n) LOOP
    IF (o -> k) IS DISTINCT FROM (n -> k) THEN
      d := d || jsonb_build_object(k, jsonb_build_array(o -> k, n -> k));
    END IF;
  END LOOP;
  IF d = '{}'::jsonb THEN RETURN NULL; END IF;
  INSERT INTO record_changes (tenant_id, table_name, record_id, op, changed_by, changes)
  VALUES ((n ->> 'tenant_id')::uuid, TG_TABLE_NAME, n ->> 'id', 'U',
          coalesce(v_actor, (n ->> 'updated_by')::uuid), d);
  RETURN NULL;
END $$;

-- Tables the change log skips: logs themselves, counters, sessions and raw GPS positions (high volume,
-- already append-only).
CREATE OR REPLACE FUNCTION change_log_skipped() RETURNS text[]
LANGUAGE sql IMMUTABLE AS $$ SELECT ARRAY['audit_events','record_changes','registration_events','registration_sequences',
  'document_sequences','journal_sequences','sessions','vehicle_positions'] $$;

-- Attach the change log to every tenant table that lacks it. The migrator calls this after every
-- run, so tables added later are covered without anyone remembering to.
CREATE OR REPLACE FUNCTION attach_change_log() RETURNS int
LANGUAGE plpgsql AS $$
DECLARE t text; n int := 0;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
      JOIN information_schema.tables tb USING (table_schema, table_name)
     WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND tb.table_type = 'BASE TABLE'
       AND c.table_name <> ALL (change_log_skipped())
       AND NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = format('public.%I', c.table_name)::regclass
                        AND g.tgname = 'zz_record_change')
  LOOP
    EXECUTE format('CREATE TRIGGER zz_record_change AFTER INSERT OR UPDATE OR DELETE ON %I
                    FOR EACH ROW EXECUTE FUNCTION log_record_change()', t);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['registrations','registration_events','registration_sequences','record_changes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Backfill: register what already exists (owner and steward derived as above), then start the log.
-- History before this migration is in the audit trail (audit_events).
-- ---------------------------------------------------------------------------
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT 'org_unit' k, tenant_id, id, created_by, created_at FROM org_units
    UNION ALL SELECT 'legal_entity', tenant_id, id, created_by, created_at FROM legal_entities
    UNION ALL SELECT 'financial_entity', tenant_id, id, created_by, created_at FROM financial_entities
    UNION ALL SELECT 'fund', tenant_id, id, created_by, created_at FROM funds
    UNION ALL SELECT 'person', tenant_id, id, created_by, created_at FROM persons
    UNION ALL SELECT 'user', tenant_id, id, created_by, created_at FROM users
    UNION ALL SELECT 'vehicle', tenant_id, id, created_by, created_at FROM vehicles
    UNION ALL SELECT 'property', tenant_id, id, created_by, created_at FROM properties
    UNION ALL SELECT 'institution', tenant_id, id, created_by, created_at FROM institutions
    UNION ALL SELECT 'driver', tenant_id, id, created_by, created_at FROM drivers
    ORDER BY 5
  LOOP
    PERFORM register_record(r.k, r.tenant_id, r.id, r.created_by);
  END LOOP;
END $$;

-- Make each person's home unit explicit from their registration.
UPDATE persons p SET home_org_unit_id = r.owner_org_unit_id
  FROM registrations r WHERE r.kind = 'person' AND r.record_id = p.id AND p.home_org_unit_id IS NULL;

SELECT attach_change_log();
