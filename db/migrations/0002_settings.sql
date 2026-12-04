-- =============================================================================
-- Church OS - 0002 Settings module
--   * Diocese profile and branding (logo kept small, raster only)
--   * Per-user permission denials (restrict a person within their roles)
--   * Dashboard widget visibility per role (display only, never security)
--   * Effective-dated, versioned policy rules with maker-checker approval:
--     approval thresholds, statutory rates, document numbering
--   * Integration registry: status, environment, owner, credential REFERENCE
--     only. Secrets live in a secrets manager, never in these tables.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- New permissions (the seeder keeps descriptions in sync with the catalogue).
-- ---------------------------------------------------------------------------
INSERT INTO permissions (code, module, resource, action, description, sensitive) VALUES
  ('settings.policy.view',      'settings', 'policy', 'view',      'View approval thresholds, statutory rates and numbering', false),
  ('settings.policy.configure', 'settings', 'policy', 'configure', 'Draft new policy rule versions', false),
  ('settings.policy.approve',   'settings', 'policy', 'approve',   'Approve or reject policy rule versions (not your own)', false)
ON CONFLICT (code) DO NOTHING;

-- Existing tenants: give the new permissions to the same roles the catalogue does.
INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM roles r
  JOIN (VALUES
    ('tenant_administrator', 'settings.policy.view'),
    ('tenant_administrator', 'settings.policy.configure'),
    ('diocesan_financial_administrator', 'settings.policy.view'),
    ('diocesan_financial_administrator', 'settings.policy.approve'),
    ('bishop', 'settings.policy.view'),
    ('bishop', 'settings.policy.approve'),
    ('vicar_general', 'settings.policy.view'),
    ('auditor', 'settings.policy.view')
  ) AS p(role_code, code) ON p.role_code = r.code
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Diocese profile & branding
-- ---------------------------------------------------------------------------
CREATE TABLE tenant_profiles (
  tenant_id           uuid PRIMARY KEY REFERENCES tenants(id),
  display_name        text NOT NULL CHECK (length(display_name) BETWEEN 2 AND 120),
  legal_name          text,
  motto               text,
  physical_address    text,
  postal_address      text,
  phone               text,
  email               text CHECK (email IS NULL OR email LIKE '%_@_%'),
  website             text CHECK (website IS NULL OR website ~ '^https?://'),
  kra_pin             text CHECK (kra_pin IS NULL OR kra_pin ~ '^[A-Z][0-9]{9}[A-Z]$'),
  registration_number text,
  -- Raster images only (SVG can carry script). 512 KB cap.
  logo_mime           text CHECK (logo_mime IN ('image/png','image/jpeg','image/webp')),
  logo_data           bytea CHECK (logo_data IS NULL OR octet_length(logo_data) <= 524288),
  logo_updated_at     timestamptz,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid,
  CHECK ((logo_data IS NULL) = (logo_mime IS NULL))
);

INSERT INTO tenant_profiles (tenant_id, display_name)
SELECT id, name FROM tenants ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Per-user denials. Roles grant; a denial removes one permission from one
-- person whatever role grants it. Lifting a denial closes it (valid_to);
-- rows are never deleted.
-- ---------------------------------------------------------------------------
CREATE TABLE user_permission_denials (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  user_id         uuid NOT NULL,
  permission_code text NOT NULL REFERENCES permissions(code),
  reason          text NOT NULL,
  valid_from      timestamptz NOT NULL DEFAULT now(),
  valid_to        timestamptz,
  created_by      uuid,
  ended_by        uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id),
  CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CHECK (created_by IS NULL OR created_by <> user_id)
);
CREATE UNIQUE INDEX user_permission_denials_open
  ON user_permission_denials (user_id, permission_code) WHERE valid_to IS NULL;

-- ---------------------------------------------------------------------------
-- Dashboard widget visibility per role. No row = visible (default).
-- ---------------------------------------------------------------------------
CREATE TABLE role_widgets (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  role_id     uuid NOT NULL,
  widget_code text NOT NULL CHECK (widget_code ~ '^[a-z0-9_-]+$'),
  visible     boolean NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  PRIMARY KEY (role_id, widget_code),
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- Policy rules: one row per version. A version is drafted, then approved or
-- rejected by a DIFFERENT user. Approved versions never overlap in time and
-- their content is immutable; a newer version closes the older one's
-- valid_to (history is kept, never rewritten).
-- ---------------------------------------------------------------------------
CREATE TABLE policy_rules (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  kind              text NOT NULL CHECK (kind IN ('approval_threshold','statutory_rate','numbering')),
  code              text NOT NULL CHECK (code ~ '^[a-z0-9_]{2,40}$'),
  name              text NOT NULL,
  version           int  NOT NULL CHECK (version > 0),
  params            jsonb NOT NULL,
  valid_from        date NOT NULL,
  valid_to          date,
  status            text NOT NULL DEFAULT 'draft'
                    CONSTRAINT policy_rules_status_check CHECK (status IN ('draft','approved','rejected','withdrawn')),
  source_reference  text,
  notes             text,
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  decided_by        uuid,
  decided_at        timestamptz,
  decision_note     text,
  UNIQUE (tenant_id, kind, code, version),
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  -- Maker-checker, enforced in the database.
  CHECK (decided_by IS NULL OR decided_by <> created_by),
  -- Drafts and withdrawn drafts have no decider; approved and rejected ones do.
  CONSTRAINT policy_rules_decided_check CHECK ((status IN ('draft','withdrawn')) = (decided_by IS NULL)),
  -- Statutory rates must cite their source (gazette notice, Finance Act, etc).
  CHECK (kind <> 'statutory_rate' OR status <> 'approved' OR coalesce(source_reference, '') <> ''),
  EXCLUDE USING gist (
    tenant_id WITH =, kind WITH =, code WITH =,
    daterange(valid_from, valid_to) WITH &&
  ) WHERE (status = 'approved')
);

CREATE OR REPLACE FUNCTION policy_rules_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'draft' THEN
    RETURN NEW;  -- drafts may be edited and decided
  END IF;
  -- Decided versions: only an approved version's valid_to may be closed.
  IF NEW.kind IS DISTINCT FROM OLD.kind OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.version IS DISTINCT FROM OLD.version OR NEW.params IS DISTINCT FROM OLD.params
     OR NEW.valid_from IS DISTINCT FROM OLD.valid_from OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.name IS DISTINCT FROM OLD.name OR NEW.source_reference IS DISTINCT FROM OLD.source_reference
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.decided_by IS DISTINCT FROM OLD.decided_by
     OR NEW.decided_at IS DISTINCT FROM OLD.decided_at OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'A decided policy version is immutable; draft a new version instead';
  END IF;
  IF OLD.status <> 'approved' OR (OLD.valid_to IS NOT NULL AND NEW.valid_to IS DISTINCT FROM OLD.valid_to)
     OR (NEW.valid_to IS NULL AND OLD.valid_to IS NOT NULL) THEN
    RAISE EXCEPTION 'A decided policy version is immutable; draft a new version instead';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER policy_rules_guard BEFORE UPDATE ON policy_rules
  FOR EACH ROW EXECUTE FUNCTION policy_rules_guard();

-- ---------------------------------------------------------------------------
-- Integrations (blueprint §11): one row per kind per tenant.
-- ---------------------------------------------------------------------------
CREATE TABLE integrations (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenants(id),
  kind                  text NOT NULL CHECK (kind IN ('mpesa','bank_feed','sms','email','whatsapp')),
  status                text NOT NULL DEFAULT 'not_configured'
                        CHECK (status IN ('not_configured','configured','active','paused','error')),
  environment           text NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox','production')),
  owner_user_id         uuid,
  -- Pointer to the secret in the secrets manager, e.g. vault://churchos/murang-a/mpesa
  credential_ref        text CHECK (credential_ref IS NULL OR credential_ref ~ '^(vault|secret|env)://[A-Za-z0-9/_.\-]+$'),
  settings              jsonb NOT NULL DEFAULT '{}'::jsonb,
  retry_max             smallint NOT NULL DEFAULT 5 CHECK (retry_max BETWEEN 0 AND 20),
  retry_backoff_seconds int NOT NULL DEFAULT 60 CHECK (retry_backoff_seconds BETWEEN 5 AND 86400),
  last_success_at       timestamptz,
  last_error            text,
  last_error_at         timestamptz,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid,
  UNIQUE (tenant_id, kind),
  FOREIGN KEY (tenant_id, owner_user_id) REFERENCES users (tenant_id, id),
  -- Never store secrets here.
  CHECK (NOT (settings ?| ARRAY['password','secret','consumer_key','consumer_secret','passkey',
                               'api_key','apikey','token','access_token','private_key','pin'])),
  -- Going live needs a credential reference and an accountable owner.
  CHECK (status NOT IN ('active','configured') OR (credential_ref IS NOT NULL AND owner_user_id IS NOT NULL))
);

-- ---------------------------------------------------------------------------
-- Row-level security for the new tenant tables.
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_profiles','user_permission_denials','role_widgets','policy_rules','integrations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;
