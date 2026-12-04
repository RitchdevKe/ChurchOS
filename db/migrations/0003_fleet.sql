-- =============================================================================
-- Church OS - 0003 Fleet & Logistics
--   * Vehicle register: identity kept separate from custody, valuation,
--     insurance and accounting value (blueprint asset rules).
--   * Legal owner (logbook holder), books (financial entity) and custodian
--     (org unit + person) are separate fields, never inferred from each other.
--   * Effective-dated custody history; valuations and GPS positions are
--     append-only.
--   * Motor insurance: policies, renewals, claims with full status history.
--   * Premium rates are versioned policy rules (kind 'insurance_rate') with
--     maker-checker approval; levies are data, never hardcoded.
--   * Tracking integration: positions arrive through an authenticated API;
--     the key itself lives in the secrets manager (credential_ref).
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Permissions (the seeder keeps descriptions in sync with the catalogue).
-- ---------------------------------------------------------------------------
INSERT INTO permissions (code, module, resource, action, description, sensitive) VALUES
  ('fleet.vehicle.view',        'fleet', 'vehicle',   'view',      'View the fleet register and vehicle details', false),
  ('fleet.vehicle.create',      'fleet', 'vehicle',   'create',    'Register vehicles and update vehicle details', false),
  ('fleet.custody.create',      'fleet', 'custody',   'create',    'Transfer a vehicle''s custody (unit and person)', false),
  ('fleet.valuation.create',    'fleet', 'valuation', 'create',    'Record vehicle valuations', false),
  ('fleet.tracking.view',       'fleet', 'tracking',  'view',      'View live vehicle locations and position history', true),
  ('fleet.tracking.configure',  'fleet', 'tracking',  'configure', 'Link tracking devices to vehicles', false),
  ('fleet.insurance.view',      'fleet', 'insurance', 'view',      'View insurance policies, renewals and claims', false),
  ('fleet.insurance.create',    'fleet', 'insurance', 'create',    'Record insurance policies and renewals', false),
  ('fleet.insurance.configure', 'fleet', 'insurance', 'configure', 'Draft premium rate versions', false),
  ('fleet.insurance.approve',   'fleet', 'insurance', 'approve',   'Approve or reject premium rate versions (not your own)', false),
  ('fleet.claim.create',        'fleet', 'claim',     'create',    'Report insurance claims and record their progress', false),
  ('fleet.claim.approve',       'fleet', 'claim',     'approve',   'Accept an insurer''s settlement offer (not the reporter)', false)
ON CONFLICT (code) DO NOTHING;

-- Existing tenants: grant as the catalogue does.
INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM roles r
  JOIN (VALUES
    ('diocesan_fleet_officer', 'fleet.vehicle.view'), ('diocesan_fleet_officer', 'fleet.vehicle.create'),
    ('diocesan_fleet_officer', 'fleet.custody.create'), ('diocesan_fleet_officer', 'fleet.valuation.create'),
    ('diocesan_fleet_officer', 'fleet.tracking.view'), ('diocesan_fleet_officer', 'fleet.tracking.configure'),
    ('diocesan_fleet_officer', 'fleet.insurance.view'), ('diocesan_fleet_officer', 'fleet.insurance.create'),
    ('diocesan_fleet_officer', 'fleet.insurance.configure'), ('diocesan_fleet_officer', 'fleet.claim.create'),
    ('parish_fleet_officer', 'fleet.vehicle.view'), ('parish_fleet_officer', 'fleet.tracking.view'),
    ('parish_fleet_officer', 'fleet.insurance.view'), ('parish_fleet_officer', 'fleet.claim.create'),
    ('parish_priest', 'fleet.vehicle.view'), ('parish_priest', 'fleet.insurance.view'), ('parish_priest', 'fleet.claim.create'),
    ('diocesan_financial_administrator', 'fleet.vehicle.view'), ('diocesan_financial_administrator', 'fleet.insurance.view'),
    ('diocesan_financial_administrator', 'fleet.insurance.approve'), ('diocesan_financial_administrator', 'fleet.claim.approve'),
    ('bishop', 'fleet.vehicle.view'), ('bishop', 'fleet.insurance.view'),
    ('vicar_general', 'fleet.vehicle.view'), ('vicar_general', 'fleet.insurance.view'),
    ('auditor', 'fleet.vehicle.view'), ('auditor', 'fleet.insurance.view')
  ) AS p(role_code, code) ON p.role_code = r.code
ON CONFLICT DO NOTHING;

-- Fleet officers now see live locations (sensitive personal data): MFA required.
UPDATE roles SET requires_mfa = true WHERE code IN ('diocesan_fleet_officer', 'parish_fleet_officer');

-- Fleet moved out of Operations into its own module.
DELETE FROM role_permissions WHERE permission_code = 'operations.fleet.view';
DELETE FROM user_permission_denials WHERE permission_code = 'operations.fleet.view';
DELETE FROM permissions WHERE code = 'operations.fleet.view';

-- ---------------------------------------------------------------------------
-- Vehicle register
-- ---------------------------------------------------------------------------
CREATE TABLE vehicles (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  -- Kenyan plates such as KDA 123A, GK 123A or CD 12K; stored upper-case, single-spaced.
  registration_no      text NOT NULL CHECK (registration_no ~ '^[A-Z0-9][A-Z0-9 ]{1,11}[A-Z0-9]$'),
  make                 text NOT NULL CHECK (length(make) BETWEEN 1 AND 60),
  model                text NOT NULL CHECK (length(model) BETWEEN 1 AND 60),
  body_type            text CHECK (body_type IN ('saloon','station_wagon','suv','double_cab','single_cab','van','minibus','bus','lorry','motorcycle','other')),
  colour               text,
  chassis_no           text,
  engine_no            text,
  engine_cc            int CHECK (engine_cc IS NULL OR engine_cc BETWEEN 49 AND 20000),
  fuel_type            text CHECK (fuel_type IN ('petrol','diesel','hybrid','electric','other')),
  seats                smallint CHECK (seats IS NULL OR seats BETWEEN 1 AND 90),
  usage_class          text NOT NULL DEFAULT 'private' CHECK (usage_class IN ('private','commercial','psv')),
  year_of_manufacture  smallint NOT NULL CHECK (year_of_manufacture BETWEEN 1950 AND 2100),
  purchase_date        date,
  purchase_value_minor bigint CHECK (purchase_value_minor IS NULL OR purchase_value_minor >= 0),
  supplier             text,
  -- Logbook holder (civil-law owner). Not inferred from custody.
  legal_owner_id       uuid,
  -- Whose books carry the asset.
  financial_entity_id  uuid,
  tracker_device_id    text CHECK (tracker_device_id IS NULL OR tracker_device_id ~ '^[A-Za-z0-9_.:\-]{3,64}$'),
  status               text NOT NULL DEFAULT 'active'
                       CHECK (status IN ('active','in_repair','grounded','stolen','written_off','disposed')),
  disposed_on          date,
  notes                text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           uuid,
  UNIQUE (tenant_id, registration_no),
  UNIQUE (tenant_id, tracker_device_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_owner_id) REFERENCES legal_entities (tenant_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id) REFERENCES financial_entities (tenant_id, id),
  CHECK (purchase_date IS NULL OR extract(year FROM purchase_date) >= year_of_manufacture - 1),
  CHECK ((status = 'disposed') = (disposed_on IS NOT NULL))
);
CREATE UNIQUE INDEX vehicles_chassis_unique ON vehicles (tenant_id, chassis_no) WHERE chassis_no IS NOT NULL;

-- Custody: which unit (and optionally which person) has the vehicle, effective-dated.
-- A transfer closes the old row and opens a new one; history is never rewritten.
CREATE TABLE vehicle_custodians (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  vehicle_id  uuid NOT NULL,
  org_unit_id uuid NOT NULL,
  person_id   uuid,
  valid_from  date NOT NULL,
  valid_to    date,
  reason      text NOT NULL CHECK (length(reason) BETWEEN 3 AND 300),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_units (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id),
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  EXCLUDE USING gist (vehicle_id WITH =, daterange(valid_from, valid_to) WITH &&)
);

-- Valuations: append-only. A correction is a new valuation.
CREATE TABLE vehicle_valuations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  vehicle_id      uuid NOT NULL,
  valuation_date  date NOT NULL,
  value_minor     bigint NOT NULL CHECK (value_minor >= 0),
  method          text NOT NULL CHECK (method IN ('valuer_report','insurer_assessment','purchase_price','market_estimate')),
  valuer          text,
  reference       text,
  notes           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id),
  CHECK (method NOT IN ('valuer_report','insurer_assessment') OR coalesce(valuer, '') <> '')
);
CREATE INDEX vehicle_valuations_latest ON vehicle_valuations (vehicle_id, valuation_date DESC, created_at DESC);

-- GPS positions from the tracking provider: append-only, idempotent per timestamp.
CREATE TABLE vehicle_positions (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  vehicle_id   uuid NOT NULL,
  recorded_at  timestamptz NOT NULL,
  lat          numeric(9,6) NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng          numeric(9,6) NOT NULL CHECK (lng BETWEEN -180 AND 180),
  speed_kph    numeric(5,1) CHECK (speed_kph IS NULL OR speed_kph BETWEEN 0 AND 400),
  heading      smallint CHECK (heading IS NULL OR heading BETWEEN 0 AND 359),
  ignition     boolean,
  source       text NOT NULL DEFAULT 'api' CHECK (source IN ('api','manual','seed')),
  received_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id),
  UNIQUE (vehicle_id, recorded_at)
);
CREATE INDEX vehicle_positions_latest ON vehicle_positions (vehicle_id, recorded_at DESC);

-- ---------------------------------------------------------------------------
-- Motor insurance
-- ---------------------------------------------------------------------------
CREATE TABLE insurance_policies (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  vehicle_id          uuid NOT NULL,
  insurer             text NOT NULL CHECK (length(insurer) BETWEEN 2 AND 120),
  broker              text,
  policy_number       text NOT NULL CHECK (length(policy_number) BETWEEN 2 AND 60),
  -- Comprehensive, third party fire & theft, or third party only.
  cover_type          text NOT NULL CHECK (cover_type IN ('comprehensive','tpft','tpo')),
  usage_class         text NOT NULL CHECK (usage_class IN ('private','commercial','psv')),
  sum_insured_minor   bigint CHECK (sum_insured_minor IS NULL OR sum_insured_minor >= 0),
  basic_premium_minor bigint NOT NULL CHECK (basic_premium_minor >= 0),
  extensions_minor    bigint NOT NULL DEFAULT 0 CHECK (extensions_minor >= 0),
  levies_minor        bigint NOT NULL DEFAULT 0 CHECK (levies_minor >= 0),
  stamp_duty_minor    bigint NOT NULL DEFAULT 0 CHECK (stamp_duty_minor >= 0),
  total_premium_minor bigint GENERATED ALWAYS AS (basic_premium_minor + extensions_minor + levies_minor + stamp_duty_minor) STORED,
  excess_minor        bigint CHECK (excess_minor IS NULL OR excess_minor >= 0),
  extensions          text[] NOT NULL DEFAULT '{}',
  start_date          date NOT NULL,
  end_date            date NOT NULL,
  certificate_number  text,
  status              text NOT NULL DEFAULT 'in_force' CHECK (status IN ('in_force','cancelled')),
  cancelled_on        date,
  cancel_reason       text,
  renews_policy_id    uuid,
  notes               text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, insurer, policy_number, start_date),
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id),
  FOREIGN KEY (tenant_id, renews_policy_id) REFERENCES insurance_policies (tenant_id, id),
  CHECK (end_date > start_date AND end_date <= start_date + 400),
  CHECK (cover_type = 'tpo' OR sum_insured_minor IS NOT NULL),
  CHECK ((status = 'cancelled') = (cancelled_on IS NOT NULL)),
  CHECK (extensions <@ ARRAY['pvt','excess_protector','loss_of_use','windscreen','radio','medical','towing']::text[]),
  -- A vehicle never has two policies in force for the same days.
  EXCLUDE USING gist (vehicle_id WITH =, daterange(start_date, end_date, '[]') WITH &&) WHERE (status = 'in_force')
);
CREATE INDEX insurance_policies_end ON insurance_policies (tenant_id, end_date) WHERE status = 'in_force';

-- Claims. Status moves forward only; every move is kept in claim_events.
CREATE TABLE insurance_claims (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenants(id),
  claim_no              text NOT NULL,
  vehicle_id            uuid NOT NULL,
  policy_id             uuid NOT NULL,
  incident_type         text NOT NULL CHECK (incident_type IN (
                          'own_damage','third_party_property','third_party_injury','theft','fire','windscreen','flood','other')),
  incident_at           timestamptz NOT NULL,
  location              text NOT NULL CHECK (length(location) BETWEEN 2 AND 200),
  description           text NOT NULL CHECK (length(description) BETWEEN 5 AND 2000),
  driver_name           text,
  police_station        text,
  police_abstract_no    text,
  insurer_claim_ref     text,
  estimate_minor        bigint CHECK (estimate_minor IS NULL OR estimate_minor >= 0),
  assessed_minor        bigint CHECK (assessed_minor IS NULL OR assessed_minor >= 0),
  offer_minor           bigint CHECK (offer_minor IS NULL OR offer_minor >= 0),
  excess_minor          bigint CHECK (excess_minor IS NULL OR excess_minor >= 0),
  settled_minor         bigint CHECK (settled_minor IS NULL OR settled_minor >= 0),
  total_loss            boolean NOT NULL DEFAULT false,
  documents             text[] NOT NULL DEFAULT '{}',
  status                text NOT NULL DEFAULT 'reported' CHECK (status IN (
                          'reported','submitted','assessed','offer_received','accepted','settled','rejected','withdrawn')),
  reported_by           uuid NOT NULL,
  reported_at           timestamptz NOT NULL DEFAULT now(),
  accepted_by           uuid,
  accepted_at           timestamptz,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, claim_no),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES vehicles (tenant_id, id),
  FOREIGN KEY (tenant_id, policy_id) REFERENCES insurance_policies (tenant_id, id),
  CHECK (documents <@ ARRAY['claim_form','police_abstract','driving_licence','logbook','photos','repair_estimate',
                            'assessor_report','discharge_voucher','keys','ntsa_search']::text[]),
  CHECK (incident_at <= reported_at + interval '1 day'),
  -- Maker-checker: the person who reported a claim cannot accept its settlement.
  CHECK (accepted_by IS NULL OR accepted_by <> reported_by),
  CHECK ((status IN ('accepted','settled')) = (accepted_by IS NOT NULL) OR status IN ('rejected','withdrawn')),
  CHECK (status <> 'offer_received' OR offer_minor IS NOT NULL),
  CHECK (status <> 'settled' OR settled_minor IS NOT NULL)
);

CREATE TABLE claim_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  claim_id     uuid NOT NULL,
  from_status  text,
  to_status    text NOT NULL,
  amount_minor bigint,
  note         text,
  actor_user_id uuid NOT NULL,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, claim_id) REFERENCES insurance_claims (tenant_id, id)
);

-- Append-only tables: no updates, no deletes.
CREATE OR REPLACE FUNCTION fleet_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A % record is immutable; record a new one instead', TG_TABLE_NAME;
END $$;
CREATE TRIGGER vehicle_valuations_append_only BEFORE UPDATE OR DELETE ON vehicle_valuations
  FOR EACH ROW EXECUTE FUNCTION fleet_append_only();
CREATE TRIGGER vehicle_positions_append_only BEFORE UPDATE OR DELETE ON vehicle_positions
  FOR EACH ROW EXECUTE FUNCTION fleet_append_only();
CREATE TRIGGER claim_events_append_only BEFORE UPDATE OR DELETE ON claim_events
  FOR EACH ROW EXECUTE FUNCTION fleet_append_only();

-- Custody rows: only an open row's valid_to may be closed.
CREATE OR REPLACE FUNCTION vehicle_custodians_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Custody history is immutable';
  END IF;
  IF NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id OR NEW.org_unit_id IS DISTINCT FROM OLD.org_unit_id
     OR NEW.person_id IS DISTINCT FROM OLD.person_id OR NEW.valid_from IS DISTINCT FROM OLD.valid_from
     OR NEW.reason IS DISTINCT FROM OLD.reason OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR OLD.valid_to IS NOT NULL OR NEW.valid_to IS NULL THEN
    RAISE EXCEPTION 'Custody history is immutable; only an open custody can be closed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER vehicle_custodians_guard BEFORE UPDATE OR DELETE ON vehicle_custodians
  FOR EACH ROW EXECUTE FUNCTION vehicle_custodians_guard();

-- Policies: never deleted; financial terms fixed once recorded (cancel and re-record instead).
CREATE OR REPLACE FUNCTION insurance_policies_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'An insurance policy is never deleted; cancel it instead';
  END IF;
  IF NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id OR NEW.insurer IS DISTINCT FROM OLD.insurer
     OR NEW.policy_number IS DISTINCT FROM OLD.policy_number OR NEW.cover_type IS DISTINCT FROM OLD.cover_type
     OR NEW.sum_insured_minor IS DISTINCT FROM OLD.sum_insured_minor OR NEW.basic_premium_minor IS DISTINCT FROM OLD.basic_premium_minor
     OR NEW.extensions_minor IS DISTINCT FROM OLD.extensions_minor OR NEW.levies_minor IS DISTINCT FROM OLD.levies_minor
     OR NEW.stamp_duty_minor IS DISTINCT FROM OLD.stamp_duty_minor OR NEW.start_date IS DISTINCT FROM OLD.start_date
     OR NEW.end_date IS DISTINCT FROM OLD.end_date OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR OLD.status = 'cancelled' THEN
    RAISE EXCEPTION 'An insurance policy''s terms are immutable; cancel it and record a corrected policy';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER insurance_policies_guard BEFORE UPDATE OR DELETE ON insurance_policies
  FOR EACH ROW EXECUTE FUNCTION insurance_policies_guard();

CREATE OR REPLACE FUNCTION insurance_claims_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A claim is never deleted; withdraw it instead';
  END IF;
  IF OLD.status IN ('settled','rejected','withdrawn') THEN
    RAISE EXCEPTION 'A closed claim is immutable';
  END IF;
  IF NEW.claim_no IS DISTINCT FROM OLD.claim_no OR NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id
     OR NEW.policy_id IS DISTINCT FROM OLD.policy_id OR NEW.reported_by IS DISTINCT FROM OLD.reported_by
     OR NEW.reported_at IS DISTINCT FROM OLD.reported_at OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'A claim''s identity is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER insurance_claims_guard BEFORE UPDATE OR DELETE ON insurance_claims
  FOR EACH ROW EXECUTE FUNCTION insurance_claims_guard();

-- ---------------------------------------------------------------------------
-- Premium rates as versioned policy rules; vehicle tracking as an integration.
-- ---------------------------------------------------------------------------
ALTER TABLE policy_rules DROP CONSTRAINT IF EXISTS policy_rules_kind_check;
ALTER TABLE policy_rules ADD CONSTRAINT policy_rules_kind_check
  CHECK (kind IN ('approval_threshold','statutory_rate','numbering','insurance_rate'));
-- Rates and levies must cite where they came from (insurer quote, IRA notice, Finance Act).
ALTER TABLE policy_rules ADD CONSTRAINT policy_rules_insurance_source_check
  CHECK (kind <> 'insurance_rate' OR status <> 'approved' OR coalesce(source_reference, '') <> '');

ALTER TABLE integrations DROP CONSTRAINT IF EXISTS integrations_kind_check;
ALTER TABLE integrations ADD CONSTRAINT integrations_kind_check
  CHECK (kind IN ('mpesa','bank_feed','sms','email','whatsapp','vehicle_tracking'));

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['vehicles','vehicle_custodians','vehicle_valuations','vehicle_positions',
                           'insurance_policies','insurance_claims','claim_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;
