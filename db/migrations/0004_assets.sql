-- =============================================================================
-- Church OS - 0004 Assets
--   * Properties (land & buildings): title holder (legal owner), books
--     (financial entity) and custodian (org unit) are separate fields.
--   * Institutions (schools, health facilities, other works): owner, sponsor,
--     operator and reporting unit are separate fields. Register and oversee
--     only: indicators are aggregate counts, never student/patient records.
--   * Valuations append-only; title evidence and compliance documents are
--     never deleted (a renewal is a new record that supersedes the old one).
-- =============================================================================

INSERT INTO permissions (code, module, resource, action, description, sensitive) VALUES
  ('assets.register.view',      'assets', 'register',    'view',   'View property and institution registers', false),
  ('assets.property.create',    'assets', 'property',    'create', 'Register and update properties and record valuations', false),
  ('assets.lease.create',       'assets', 'lease',       'create', 'Record leases and tenancies', false),
  ('assets.institution.create', 'assets', 'institution', 'create', 'Register and update schools, health facilities and other institutions', false),
  ('assets.compliance.create',  'assets', 'compliance',  'create', 'Record title evidence, licences and compliance documents', false),
  ('assets.indicator.create',   'assets', 'indicator',   'create', 'Record aggregate institution indicators', false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM roles r
  JOIN (VALUES
    ('diocesan_fleet_officer', 'assets.register.view'), ('diocesan_fleet_officer', 'assets.property.create'),
    ('diocesan_fleet_officer', 'assets.lease.create'), ('diocesan_fleet_officer', 'assets.institution.create'),
    ('diocesan_fleet_officer', 'assets.compliance.create'), ('diocesan_fleet_officer', 'assets.indicator.create'),
    ('institution_administrator', 'assets.register.view'), ('institution_administrator', 'assets.compliance.create'),
    ('institution_administrator', 'assets.indicator.create'),
    ('parish_priest', 'assets.register.view'), ('parish_financial_administrator', 'assets.register.view'),
    ('tenant_administrator', 'assets.register.view'),
    ('bishop', 'assets.register.view'), ('vicar_general', 'assets.register.view'),
    ('diocesan_financial_administrator', 'assets.register.view'), ('auditor', 'assets.register.view')
  ) AS p(role_code, code) ON p.role_code = r.code
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Properties
-- ---------------------------------------------------------------------------
CREATE TABLE properties (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES tenants(id),
  code                   text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9\-]{1,19}$'),
  name                   text NOT NULL CHECK (length(name) BETWEEN 2 AND 160),
  use_type               text NOT NULL CHECK (use_type IN ('church','rectory','convent','school','health','institution','office',
                           'commercial','residential','agricultural','cemetery','vacant','mixed')),
  title_status           text NOT NULL CHECK (title_status IN ('freehold_title','leasehold_title','allotment_letter','sale_agreement',
                           'transfer_pending','community_land','no_documents','disputed')),
  title_number           text,   -- e.g. LOC.4/KANGEMA/1234 or L.R. No. 209/1234
  lease_expiry           date,   -- leasehold term end
  county                 text NOT NULL,
  sub_county             text,
  location               text,
  lat                    numeric(9,6) CHECK (lat IS NULL OR lat BETWEEN -5.5 AND 5.5),
  lng                    numeric(9,6) CHECK (lng IS NULL OR lng BETWEEN 33.5 AND 42.5),
  area                   numeric(12,4) CHECK (area IS NULL OR area > 0),
  area_unit              text CHECK (area_unit IN ('acres','hectares','sq_m')),
  -- Title holder (civil-law owner). Never inferred from custody.
  legal_owner_id         uuid,
  financial_entity_id    uuid,
  custodian_org_unit_id  uuid NOT NULL,
  acquisition            text CHECK (acquisition IN ('purchase','donation','government_allotment','bequest','community_grant','other')),
  acquired_on            date,
  acquisition_cost_minor bigint CHECK (acquisition_cost_minor IS NULL OR acquisition_cost_minor >= 0),
  encumbrances           text,   -- charges, cautions, easements, court orders
  status                 text NOT NULL DEFAULT 'active' CHECK (status IN ('active','under_development','idle','encroached','disposed')),
  disposed_on            date,
  notes                  text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  updated_by             uuid,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_owner_id) REFERENCES legal_entities (tenant_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id) REFERENCES financial_entities (tenant_id, id),
  FOREIGN KEY (tenant_id, custodian_org_unit_id) REFERENCES org_units (tenant_id, id),
  CHECK ((area IS NULL) = (area_unit IS NULL)),
  CHECK ((lat IS NULL) = (lng IS NULL)),
  CHECK ((status = 'disposed') = (disposed_on IS NOT NULL)),
  CHECK (title_status <> 'leasehold_title' OR lease_expiry IS NOT NULL)
);
CREATE UNIQUE INDEX properties_title_unique ON properties (tenant_id, upper(title_number)) WHERE title_number IS NOT NULL;

CREATE TABLE property_valuations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  property_id     uuid NOT NULL,
  valuation_date  date NOT NULL,
  value_minor     bigint NOT NULL CHECK (value_minor > 0),
  land_value_minor bigint CHECK (land_value_minor IS NULL OR land_value_minor >= 0),
  method          text NOT NULL CHECK (method IN ('registered_valuer','government_valuation','acquisition_cost','estimate')),
  valuer          text,
  reference       text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  FOREIGN KEY (tenant_id, property_id) REFERENCES properties (tenant_id, id),
  CHECK (land_value_minor IS NULL OR land_value_minor <= value_minor),
  CHECK (method <> 'registered_valuer' OR coalesce(valuer, '') <> '')
);
CREATE INDEX property_valuations_latest ON property_valuations (property_id, valuation_date DESC, created_at DESC);

CREATE TABLE property_leases (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  property_id       uuid NOT NULL,
  -- let_out: the Church is landlord (income); leased_in: the Church is tenant.
  direction         text NOT NULL CHECK (direction IN ('let_out','leased_in')),
  counterparty      text NOT NULL CHECK (length(counterparty) BETWEEN 2 AND 160),
  premises          text,
  purpose           text,
  start_date        date NOT NULL,
  end_date          date,
  rent_minor        bigint NOT NULL CHECK (rent_minor >= 0),
  rent_frequency    text NOT NULL CHECK (rent_frequency IN ('monthly','quarterly','annual')),
  deposit_minor     bigint CHECK (deposit_minor IS NULL OR deposit_minor >= 0),
  escalation_bp     int CHECK (escalation_bp IS NULL OR escalation_bp BETWEEN 0 AND 10000),
  agreement_ref     text,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended','terminated')),
  terminated_on     date,
  termination_reason text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  FOREIGN KEY (tenant_id, property_id) REFERENCES properties (tenant_id, id),
  CHECK (end_date IS NULL OR end_date > start_date),
  CHECK ((status = 'terminated') = (terminated_on IS NOT NULL))
);

-- ---------------------------------------------------------------------------
-- Institutions: schools, health facilities and other works
-- ---------------------------------------------------------------------------
CREATE TABLE institutions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenants(id),
  kind                  text NOT NULL CHECK (kind IN ('school','health','other')),
  category              text NOT NULL,
  code                  text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9\-]{1,19}$'),
  name                  text NOT NULL CHECK (length(name) BETWEEN 2 AND 160),
  ownership             text NOT NULL CHECK (ownership IN ('public_sponsored','church_owned','congregation_owned','partnership','other')),
  -- Kept apart on purpose (blueprint): who owns, who sponsors, who runs, who it reports to.
  owner_legal_entity_id uuid,
  owner_name            text,
  sponsor_legal_entity_id uuid,
  sponsor_name          text,
  operator_name         text,
  reporting_org_unit_id uuid NOT NULL,
  property_id           uuid,
  registration_number   text,
  regulator             text,
  county                text NOT NULL,
  location              text,
  lat                   numeric(9,6) CHECK (lat IS NULL OR lat BETWEEN -5.5 AND 5.5),
  lng                   numeric(9,6) CHECK (lng IS NULL OR lng BETWEEN 33.5 AND 42.5),
  head_title            text,     -- e.g. Principal, Medical Superintendent, Director
  head_name             text,
  phone                 text,
  email                 text CHECK (email IS NULL OR email LIKE '%_@_%'),
  established_year      smallint CHECK (established_year IS NULL OR established_year BETWEEN 1800 AND 2100),
  status                text NOT NULL DEFAULT 'operational' CHECK (status IN ('operational','under_construction','suspended','closed')),
  -- School attributes
  gender                text CHECK (gender IN ('mixed','boys','girls')),
  boarding              text CHECK (boarding IN ('day','boarding','day_boarding')),
  curriculum            text CHECK (curriculum IN ('cbc','844','international','tvet')),
  -- Health attributes
  keph_level            smallint CHECK (keph_level BETWEEN 1 AND 6),
  beds                  int CHECK (beds IS NULL OR beds BETWEEN 0 AND 5000),
  sha_status            text CHECK (sha_status IN ('contracted','accredited','pending','not_accredited')),
  notes                 text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_legal_entity_id) REFERENCES legal_entities (tenant_id, id),
  FOREIGN KEY (tenant_id, sponsor_legal_entity_id) REFERENCES legal_entities (tenant_id, id),
  FOREIGN KEY (tenant_id, reporting_org_unit_id) REFERENCES org_units (tenant_id, id),
  FOREIGN KEY (tenant_id, property_id) REFERENCES properties (tenant_id, id),
  CHECK ((lat IS NULL) = (lng IS NULL)),
  CHECK (kind = 'school' OR (gender IS NULL AND boarding IS NULL AND curriculum IS NULL)),
  CHECK (kind = 'health' OR (keph_level IS NULL AND beds IS NULL AND sha_status IS NULL)),
  CHECK (
    (kind = 'school' AND category IN ('ecde','primary','junior','senior','comprehensive','special_needs','tvet','college','university')) OR
    (kind = 'health' AND category IN ('dispensary','health_centre','mission_hospital','sub_county_hospital','county_referral',
                                      'national_referral','medical_clinic','nursing_home','rehabilitation')) OR
    (kind = 'other'  AND category IN ('childrens_home','seminary','retreat_centre','social_centre','elderly_home','media','hostel',
                                      'farm_enterprise','other')))
);

-- Aggregate indicators per period: counts only, never individuals.
CREATE TABLE institution_indicators (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  institution_id uuid NOT NULL,
  period         text NOT NULL CHECK (period ~ '^[0-9]{4}(-(T[1-3]|Q[1-4]|[0-1][0-9]))?$'),  -- 2026, 2026-T1, 2026-Q2, 2026-03
  metric         text NOT NULL CHECK (metric ~ '^[a-z_]{2,40}$'),
  value          numeric(14,2) NOT NULL CHECK (value >= 0),
  source         text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  FOREIGN KEY (tenant_id, institution_id) REFERENCES institutions (tenant_id, id),
  UNIQUE (institution_id, period, metric)
);

-- Title evidence, licences and certificates for a property OR an institution.
CREATE TABLE asset_documents (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  property_id    uuid,
  institution_id uuid,
  doc_type       text NOT NULL CHECK (doc_type IN ('title_deed','certificate_of_lease','allotment_letter','sale_agreement','official_search',
                   'survey_map','rates_clearance','land_rent','building_approval','occupation_certificate','insurance_policy','valuation_report',
                   'moe_registration','sponsorship_instrument','public_health','fire_safety','food_handling','transport_inspection','nema_licence',
                   'kmpdc_licence','ppb_licence','sha_contract','nck_licence','knra_licence','nema_waste','registration_certificate',
                   'cci_registration','ca_licence')),
  reference_no   text,
  issuer         text,
  issued_on      date,
  expires_on     date,
  amount_minor   bigint CHECK (amount_minor IS NULL OR amount_minor >= 0),  -- e.g. sum insured, rates paid
  custody        text,   -- where the original is kept (e.g. Curia strongroom, bank safe custody)
  notes          text,
  superseded_by  uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, property_id) REFERENCES properties (tenant_id, id),
  FOREIGN KEY (tenant_id, institution_id) REFERENCES institutions (tenant_id, id),
  FOREIGN KEY (tenant_id, superseded_by) REFERENCES asset_documents (tenant_id, id),
  CHECK ((property_id IS NULL) <> (institution_id IS NULL)),
  CHECK (expires_on IS NULL OR issued_on IS NULL OR expires_on > issued_on)
);
CREATE INDEX asset_documents_expiry ON asset_documents (tenant_id, expires_on) WHERE superseded_by IS NULL;

-- ---------------------------------------------------------------------------
-- Immutability guards
-- ---------------------------------------------------------------------------
CREATE TRIGGER property_valuations_append_only BEFORE UPDATE OR DELETE ON property_valuations
  FOR EACH ROW EXECUTE FUNCTION fleet_append_only();

-- Documents: never deleted; only "superseded_by" may be set, once.
CREATE OR REPLACE FUNCTION asset_documents_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Title evidence and compliance documents are never deleted; record a newer one instead';
  END IF;
  IF OLD.superseded_by IS NOT NULL OR NEW.superseded_by IS NULL
     OR (to_jsonb(NEW) - 'superseded_by') IS DISTINCT FROM (to_jsonb(OLD) - 'superseded_by') THEN
    RAISE EXCEPTION 'A document record is immutable; record a newer one instead';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER asset_documents_guard BEFORE UPDATE OR DELETE ON asset_documents
  FOR EACH ROW EXECUTE FUNCTION asset_documents_guard();

-- No hard deletes of registers, leases or indicators.
CREATE OR REPLACE FUNCTION assets_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Records in % are never deleted; change their status instead', TG_TABLE_NAME;
END $$;
CREATE TRIGGER properties_no_delete BEFORE DELETE ON properties FOR EACH ROW EXECUTE FUNCTION assets_no_delete();
CREATE TRIGGER property_leases_no_delete BEFORE DELETE ON property_leases FOR EACH ROW EXECUTE FUNCTION assets_no_delete();
CREATE TRIGGER institutions_no_delete BEFORE DELETE ON institutions FOR EACH ROW EXECUTE FUNCTION assets_no_delete();
CREATE TRIGGER institution_indicators_no_delete BEFORE DELETE ON institution_indicators FOR EACH ROW EXECUTE FUNCTION assets_no_delete();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['properties','property_valuations','property_leases','institutions','institution_indicators','asset_documents'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;
