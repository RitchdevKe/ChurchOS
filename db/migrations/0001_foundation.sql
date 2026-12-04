-- =============================================================================
-- Church OS - Migration 0001: Phase 1 Foundation
-- Blueprint v0.1 sections 5, 6, 9 and 14.
--
-- Rules enforced here (see church-os-build-rules):
--   * Every tenant-owned table has tenant_id + FORCE ROW LEVEL SECURITY.
--   * The application connects as churchos_app (no BYPASSRLS, not owner).
--   * Tenant, org unit, legal owner and financial entity are separate tables.
--   * Org relationships are effective-dated; history is closed, never rewritten.
--   * Person is separate from user login.
--   * audit_events is append-only and hash-chained (tamper-evident).
--   * UUID surrogate keys everywhere; names are never keys.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------------------
-- Session context helpers. The app sets these per transaction with
-- set_config(..., true) so they reset at COMMIT/ROLLBACK.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------------------
-- Platform level (not tenant-owned)
-- ---------------------------------------------------------------------------
CREATE TABLE tenants (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  short_code      text NOT NULL UNIQUE CHECK (short_code ~ '^[a-z0-9-]{2,32}$'),
  jurisdiction    text NOT NULL CHECK (jurisdiction IN ('diocese','archdiocese','military_ordinariate','other')),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('provisioning','active','suspended','closed')),
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Permission catalogue: module.resource.action. Global, read-only to the app.
CREATE TABLE permissions (
  code        text PRIMARY KEY CHECK (code ~ '^[a-z_]+\.[a-z_]+\.[a-z_]+$'),
  module      text NOT NULL,
  resource    text NOT NULL,
  action      text NOT NULL CHECK (action IN (
                'view','create','edit_draft','submit','verify','approve','reject',
                'post','pay','reverse','export','configure','administer')),
  description text NOT NULL,
  sensitive   boolean NOT NULL DEFAULT false
);

-- ---------------------------------------------------------------------------
-- Tenant settings (Settings > General). One row per tenant.
-- ---------------------------------------------------------------------------
CREATE TABLE tenant_settings (
  tenant_id         uuid PRIMARY KEY REFERENCES tenants(id),
  timezone          text NOT NULL DEFAULT 'Africa/Nairobi',
  base_currency     char(3) NOT NULL DEFAULT 'KES',
  date_format       text NOT NULL DEFAULT 'dd/MM/yyyy',
  fy_start_month    smallint NOT NULL DEFAULT 1 CHECK (fy_start_month BETWEEN 1 AND 12),
  -- Terminology varies by diocese (Outstation vs Local Church vs Mass Centre).
  labels            jsonb NOT NULL DEFAULT '{}'::jsonb,
  mfa_required_for_privileged boolean NOT NULL DEFAULT true,
  session_hours     smallint NOT NULL DEFAULT 8 CHECK (session_hours BETWEEN 1 AND 24),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid
);

-- ---------------------------------------------------------------------------
-- Organisational units: identity only. Parentage lives in
-- org_unit_relationships so transfers keep history.
-- ---------------------------------------------------------------------------
CREATE TABLE org_units (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  kind        text NOT NULL CHECK (kind IN (
                'diocese','deanery','parish','outstation','scc','department','project','cost_centre')),
  name        text NOT NULL,
  code        text NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','closed')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);
-- Exactly one diocese root per tenant.
CREATE UNIQUE INDEX org_units_one_root ON org_units (tenant_id) WHERE kind = 'diocese';

CREATE TABLE org_unit_status_history (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  org_unit_id uuid NOT NULL,
  from_status text,
  to_status   text NOT NULL,
  reason      text NOT NULL,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  changed_by  uuid,
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_units (tenant_id, id)
);

CREATE TABLE org_unit_relationships (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  child_id    uuid NOT NULL,
  parent_id   uuid NOT NULL,
  valid_from  date NOT NULL,
  valid_to    date,              -- exclusive; NULL = current
  reason      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  FOREIGN KEY (tenant_id, child_id)  REFERENCES org_units (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES org_units (tenant_id, id),
  CHECK (child_id <> parent_id),
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  -- A unit has at most one parent at any moment.
  EXCLUDE USING gist (child_id WITH =, daterange(valid_from, valid_to, '[)') WITH &&)
);

-- Allowed parent kinds. Outstations always sit under a parish.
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
  ELSIF c_kind = 'parish' AND p_kind NOT IN ('diocese','deanery') THEN
    RAISE EXCEPTION 'A parish must sit under the diocese or a deanery (got %)', p_kind;
  ELSIF c_kind = 'outstation' AND p_kind <> 'parish' THEN
    RAISE EXCEPTION 'An outstation must sit under a parish (got %)', p_kind;
  ELSIF c_kind = 'scc' AND p_kind NOT IN ('parish','outstation') THEN
    RAISE EXCEPTION 'An SCC must sit under a parish or outstation (got %)', p_kind;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER org_rel_kinds BEFORE INSERT ON org_unit_relationships
  FOR EACH ROW EXECUTE FUNCTION org_rel_check_kinds();

-- History is never rewritten: the only permitted update is closing an open
-- relationship (setting valid_to once). Deletes are blocked.
CREATE OR REPLACE FUNCTION org_rel_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Org relationships cannot be deleted; close them with valid_to';
  END IF;
  IF OLD.valid_to IS NOT NULL
     OR NEW.child_id <> OLD.child_id OR NEW.parent_id <> OLD.parent_id
     OR NEW.valid_from <> OLD.valid_from OR NEW.tenant_id <> OLD.tenant_id
     OR NEW.reason <> OLD.reason OR NEW.valid_to IS NULL THEN
    RAISE EXCEPTION 'Org relationship history is immutable; only closing an open relationship is allowed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER org_rel_immutable BEFORE UPDATE OR DELETE ON org_unit_relationships
  FOR EACH ROW EXECUTE FUNCTION org_rel_guard();

-- Ancestors of a unit as at a date (includes the unit itself, depth 0).
CREATE OR REPLACE FUNCTION org_unit_ancestors(p_unit uuid, p_as_of date DEFAULT current_date)
RETURNS TABLE (org_unit_id uuid, depth int)
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE up AS (
    SELECT p_unit AS org_unit_id, 0 AS depth
    UNION ALL
    SELECT r.parent_id, up.depth + 1
    FROM up
    JOIN org_unit_relationships r
      ON r.child_id = up.org_unit_id
     AND r.valid_from <= p_as_of
     AND (r.valid_to IS NULL OR r.valid_to > p_as_of)
    WHERE up.depth < 20
  )
  SELECT org_unit_id, depth FROM up
$$;

-- Transfer a unit to a new parent: closes the open relationship and opens a
-- new one in the same transaction. SECURITY INVOKER so RLS still applies.
CREATE OR REPLACE FUNCTION transfer_org_unit(
  p_child uuid, p_new_parent uuid, p_effective date, p_reason text
) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_tenant uuid; v_new uuid;
BEGIN
  IF coalesce(trim(p_reason), '') = '' THEN
    RAISE EXCEPTION 'A transfer reason is required';
  END IF;
  SELECT tenant_id INTO v_tenant FROM org_units WHERE id = p_child;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'Unknown org unit'; END IF;

  UPDATE org_unit_relationships
     SET valid_to = p_effective
   WHERE child_id = p_child AND valid_to IS NULL AND valid_from < p_effective;

  INSERT INTO org_unit_relationships (tenant_id, child_id, parent_id, valid_from, reason, created_by)
  VALUES (v_tenant, p_child, p_new_parent, p_effective, p_reason, app_user_id())
  RETURNING id INTO v_new;
  RETURN v_new;
END $$;

-- ---------------------------------------------------------------------------
-- Legal / canonical owners (who owns property or funds). Never inferred from
-- the org chart. ASSUMPTION: kinds are a starting list pending decision D-02.
-- ---------------------------------------------------------------------------
CREATE TABLE legal_entities (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  name             text NOT NULL,
  kind             text NOT NULL CHECK (kind IN (
                     'public_juridic_person','registered_trustees','company',
                     'religious_institute','society','other')),
  registration_ref text,
  canonical_ref    text,
  notes            text,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  UNIQUE (tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Financial entities: whose books, bank accounts and statements.
-- Accounting basis is configurable and may be unconfirmed (decision D-07).
-- ---------------------------------------------------------------------------
CREATE TABLE financial_entities (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  name                text NOT NULL,
  code                text NOT NULL,
  legal_entity_id     uuid,
  reporting_org_unit_id uuid,
  entity_type         text NOT NULL CHECK (entity_type IN (
                        'diocesan_curia','parish','institution','project','other')),
  reporting_currency  char(3) NOT NULL DEFAULT 'KES',
  accounting_basis    text CHECK (accounting_basis IN ('cash','accrual','modified_cash')),
  fy_start_month      smallint CHECK (fy_start_month BETWEEN 1 AND 12),
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES legal_entities (tenant_id, id),
  FOREIGN KEY (tenant_id, reporting_org_unit_id) REFERENCES org_units (tenant_id, id)
);

-- Which financial entity keeps the books for an org unit, effective-dated.
-- Outstations normally map to their parish's financial entity.
CREATE TABLE org_unit_financial_entities (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  org_unit_id         uuid NOT NULL,
  financial_entity_id uuid NOT NULL,
  valid_from          date NOT NULL,
  valid_to            date,
  reason              text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_units (tenant_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id) REFERENCES financial_entities (tenant_id, id),
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  EXCLUDE USING gist (org_unit_id WITH =, daterange(valid_from, valid_to, '[)') WITH &&)
);

-- ---------------------------------------------------------------------------
-- Fund registry (identity only; balances come from Accounting later).
-- ---------------------------------------------------------------------------
CREATE TABLE funds (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  financial_entity_id uuid NOT NULL,
  name                text NOT NULL,
  code                text NOT NULL,
  restriction         text NOT NULL CHECK (restriction IN ('unrestricted','restricted','designated')),
  purpose             text NOT NULL,
  permitted_uses      text,
  donor_restriction   text,
  -- Canon 1267 §3: when false, no general deduction/allocation may apply.
  allows_general_allocation boolean NOT NULL DEFAULT false,
  valid_from          date NOT NULL DEFAULT current_date,
  valid_to            date,
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  UNIQUE (tenant_id, financial_entity_id, code),
  FOREIGN KEY (tenant_id, financial_entity_id) REFERENCES financial_entities (tenant_id, id),
  CHECK (restriction = 'unrestricted' OR allows_general_allocation = false OR permitted_uses IS NOT NULL)
);

-- ---------------------------------------------------------------------------
-- People and users (separate: not every person needs a login).
-- Data minimisation: no religious-practice fields, no broad parishioner data.
-- ---------------------------------------------------------------------------
CREATE TABLE persons (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  full_name   text NOT NULL,
  -- Configurable personnel category; clergy/religious are NOT lay employees.
  category    text NOT NULL CHECK (category IN ('clergy','religious','lay','other')),
  title       text,
  phone       text,
  email       text,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','deceased')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  UNIQUE (tenant_id, id)
);

CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  person_id         uuid,
  email             text NOT NULL CHECK (email = lower(email) AND email LIKE '%_@_%'),
  display_name      text NOT NULL,
  password_hash     text NOT NULL,
  status            text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','active','suspended','disabled')),
  -- TOTP secret, AES-256-GCM encrypted by the app (key from env, never in DB).
  mfa_secret_enc    text,
  mfa_enrolled_at   timestamptz,
  last_sign_in_at   timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id)
);
-- Email is globally unique so sign-in does not need a tenant picker.
CREATE UNIQUE INDEX users_email_unique ON users (email);

-- ---------------------------------------------------------------------------
-- Roles, permissions, scoped assignments, delegations
-- ---------------------------------------------------------------------------
CREATE TABLE roles (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  code          text NOT NULL CHECK (code ~ '^[a-z_]+$'),
  name          text NOT NULL,
  description   text NOT NULL DEFAULT '',
  -- Finance, HR/payroll, admin and privileged roles require MFA.
  requires_mfa  boolean NOT NULL DEFAULT false,
  is_system     boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);

CREATE TABLE role_permissions (
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  role_id         uuid NOT NULL,
  permission_code text NOT NULL REFERENCES permissions(code),
  PRIMARY KEY (role_id, permission_code),
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id)
);

-- A role is never enough on its own: every assignment carries a scope.
CREATE TABLE role_assignments (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenants(id),
  user_id               uuid NOT NULL,
  role_id               uuid NOT NULL,
  scope_type            text NOT NULL CHECK (scope_type IN ('tenant','org_unit','financial_entity')),
  scope_org_unit_id     uuid,
  scope_financial_entity_id uuid,
  include_descendants   boolean NOT NULL DEFAULT true,
  -- Approval limit in minor units (cents) of the tenant base currency.
  approval_limit_minor  bigint CHECK (approval_limit_minor IS NULL OR approval_limit_minor >= 0),
  valid_from            timestamptz NOT NULL DEFAULT now(),
  valid_to              timestamptz,
  reason                text NOT NULL,
  granted_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id),
  FOREIGN KEY (tenant_id, scope_org_unit_id) REFERENCES org_units (tenant_id, id),
  FOREIGN KEY (tenant_id, scope_financial_entity_id) REFERENCES financial_entities (tenant_id, id),
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  CHECK (
    (scope_type = 'tenant' AND scope_org_unit_id IS NULL AND scope_financial_entity_id IS NULL) OR
    (scope_type = 'org_unit' AND scope_org_unit_id IS NOT NULL AND scope_financial_entity_id IS NULL) OR
    (scope_type = 'financial_entity' AND scope_financial_entity_id IS NOT NULL AND scope_org_unit_id IS NULL)
  )
);

CREATE TABLE delegations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  delegator_user_id   uuid NOT NULL,
  delegate_user_id    uuid NOT NULL,
  -- The delegated authority is exactly one of the delegator's assignments.
  role_assignment_id  uuid NOT NULL REFERENCES role_assignments(id),
  valid_from          timestamptz NOT NULL,
  valid_to            timestamptz NOT NULL,
  reason              text NOT NULL,
  revoked_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  FOREIGN KEY (tenant_id, delegator_user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, delegate_user_id)  REFERENCES users (tenant_id, id),
  CHECK (delegator_user_id <> delegate_user_id),
  CHECK (valid_to > valid_from)
);

-- ---------------------------------------------------------------------------
-- Governance (Registration > Governance)
-- ---------------------------------------------------------------------------
CREATE TABLE appointments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  person_id       uuid NOT NULL,
  office          text NOT NULL CHECK (office IN (
                    'bishop','vicar_general','episcopal_vicar','chancellor','financial_administrator',
                    'dean','parish_priest','parish_administrator','assistant_priest',
                    'parish_financial_administrator','other')),
  office_title    text,
  org_unit_id     uuid NOT NULL,
  valid_from      date NOT NULL,
  valid_to        date,
  appointment_ref text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  FOREIGN KEY (tenant_id, person_id)   REFERENCES persons (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_units (tenant_id, id),
  CHECK (valid_to IS NULL OR valid_to > valid_from)
);

CREATE TABLE councils (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  org_unit_id uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN (
                'diocesan_finance_council','parish_finance_council','presbyteral_council',
                'college_of_consultors','other')),
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_units (tenant_id, id)
);

CREATE TABLE council_members (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  council_id  uuid NOT NULL,
  person_id   uuid NOT NULL,
  member_role text NOT NULL DEFAULT 'member',
  valid_from  date NOT NULL,
  valid_to    date,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  FOREIGN KEY (tenant_id, council_id) REFERENCES councils (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id)  REFERENCES persons (tenant_id, id),
  CHECK (valid_to IS NULL OR valid_to > valid_from)
);

-- ---------------------------------------------------------------------------
-- Sessions. Token is stored only as a SHA-256 hash.
-- ---------------------------------------------------------------------------
CREATE TABLE sessions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  user_id          uuid NOT NULL,
  token_hash       text NOT NULL UNIQUE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  mfa_verified_at  timestamptz,
  revoked_at       timestamptz,
  ip               text,
  user_agent       text,
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Audit log: append-only, hash-chained per tenant.
-- ---------------------------------------------------------------------------
CREATE TABLE audit_events (
  id            bigserial PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  occurred_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_user_id uuid,
  action        text NOT NULL,
  entity_type   text NOT NULL,
  entity_id     text,
  outcome       text NOT NULL DEFAULT 'success' CHECK (outcome IN ('success','failure','denied')),
  details       jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip            text,
  user_agent    text,
  prev_hash     text,
  hash          text NOT NULL
);
CREATE INDEX audit_events_tenant_time ON audit_events (tenant_id, occurred_at DESC);

-- Timezone-independent timestamp text for hashing.
CREATE OR REPLACE FUNCTION audit_ts(t timestamptz) RETURNS text
LANGUAGE sql STABLE AS $$ SELECT to_char(t AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') $$;

CREATE OR REPLACE FUNCTION audit_chain() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_prev text;
BEGIN
  -- Serialise per tenant so the chain has no forks.
  PERFORM pg_advisory_xact_lock(hashtext('audit:' || NEW.tenant_id::text));
  SELECT hash INTO v_prev FROM audit_events
   WHERE tenant_id = NEW.tenant_id ORDER BY id DESC LIMIT 1;
  NEW.prev_hash := v_prev;
  NEW.hash := encode(digest(
    coalesce(v_prev,'') || '|' || NEW.tenant_id::text || '|' || audit_ts(NEW.occurred_at) || '|' ||
    coalesce(NEW.actor_user_id::text,'') || '|' || NEW.action || '|' || NEW.entity_type || '|' ||
    coalesce(NEW.entity_id,'') || '|' || NEW.outcome || '|' || NEW.details::text, 'sha256'), 'hex');
  RETURN NEW;
END $$;
CREATE TRIGGER audit_events_chain BEFORE INSERT ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_chain();

CREATE OR REPLACE FUNCTION audit_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Audit events are append-only';
END $$;
CREATE TRIGGER audit_events_no_change BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_immutable();

-- ---------------------------------------------------------------------------
-- Row-level security on every tenant-owned table.
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tenant_settings','org_units','org_unit_status_history','org_unit_relationships',
    'legal_entities','financial_entities','org_unit_financial_entities','funds',
    'persons','users','roles','role_permissions','role_assignments','delegations',
    'appointments','councils','council_members','sessions','audit_events'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

-- Tenants table: the app may only see its own tenant row.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenants USING (id = app_tenant_id());

-- ---------------------------------------------------------------------------
-- Pre-tenant auth lookups. These run before the tenant is known, so they are
-- SECURITY DEFINER, return the minimum needed, and are the only bypass.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION auth_find_user_by_email(p_email text)
RETURNS TABLE (user_id uuid, tenant_id uuid, password_hash text, status text, tenant_status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u.id, u.tenant_id, u.password_hash, u.status, t.status
  FROM users u JOIN tenants t ON t.id = u.tenant_id
  WHERE u.email = lower(trim(p_email))
$$;

CREATE OR REPLACE FUNCTION auth_find_session(p_token_hash text)
RETURNS TABLE (session_id uuid, tenant_id uuid, user_id uuid, expires_at timestamptz, mfa_verified_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, s.tenant_id, s.user_id, s.expires_at, s.mfa_verified_at
  FROM sessions s
  JOIN users u ON u.id = s.user_id AND u.status = 'active'
  JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active'
  WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL AND s.expires_at > now()
$$;

-- Descendants of a unit as at a date (includes the unit itself).
CREATE OR REPLACE FUNCTION org_unit_descendants(p_unit uuid, p_as_of date DEFAULT current_date)
RETURNS TABLE (org_unit_id uuid, depth int)
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE down AS (
    SELECT p_unit AS org_unit_id, 0 AS depth
    UNION ALL
    SELECT r.child_id, down.depth + 1
    FROM down
    JOIN org_unit_relationships r
      ON r.parent_id = down.org_unit_id
     AND r.valid_from <= p_as_of
     AND (r.valid_to IS NULL OR r.valid_to > p_as_of)
    WHERE down.depth < 20
  )
  SELECT org_unit_id, depth FROM down
$$;

-- Recompute the current tenant's audit hash chain. Returns the first event
-- whose stored hash does not match (NULL broken_id = chain intact).
CREATE OR REPLACE FUNCTION verify_audit_chain()
RETURNS TABLE (checked bigint, broken_id bigint)
LANGUAGE sql STABLE AS $$
  WITH ordered AS (
    SELECT id, hash, prev_hash,
           lag(hash) OVER (ORDER BY id) AS actual_prev,
           encode(digest(
             coalesce(lag(hash) OVER (ORDER BY id),'') || '|' || tenant_id::text || '|' || audit_ts(occurred_at) || '|' ||
             coalesce(actor_user_id::text,'') || '|' || action || '|' || entity_type || '|' ||
             coalesce(entity_id,'') || '|' || outcome || '|' || details::text, 'sha256'), 'hex') AS expected
      FROM audit_events
     WHERE tenant_id = app_tenant_id()
  )
  SELECT (SELECT count(*) FROM ordered),
         (SELECT min(id) FROM ordered
           WHERE hash <> expected OR coalesce(prev_hash,'') <> coalesce(actual_prev,''))
$$;
