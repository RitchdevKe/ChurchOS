-- Church OS 0017: registration end to end.
--
--  * Login invitations: a login is created for a registered person and starts 'invited' with no usable
--    password. The person opens a one-time link (valid 7 days) and sets their own password; the
--    invitation is then spent. Only the token's hash is stored, and it never reaches the change log.
--  * Appointments and council memberships keep their history: who, which office and from when never
--    change; an end date is set once, with a reason. Offices with one holder at a time cannot overlap.

CREATE TABLE user_invitations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  user_id     uuid NOT NULL,
  token_hash  text NOT NULL UNIQUE,
  created_by  uuid,          -- NULL: issued by the platform when the diocese was set up (first administrator)
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  revoked_at  timestamptz,
  revoked_by  uuid,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, revoked_by) REFERENCES users (tenant_id, id),
  CHECK (expires_at > created_at),
  CHECK (used_at IS NULL OR revoked_at IS NULL),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
-- One open invitation per login: issuing a new one withdraws the old.
CREATE UNIQUE INDEX user_invitations_one_open ON user_invitations (user_id) WHERE used_at IS NULL AND revoked_at IS NULL;

ALTER TABLE user_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_invitations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON user_invitations USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());

CREATE OR REPLACE FUNCTION user_invitations_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['used_at','revoked_at','revoked_by']) <> (to_jsonb(OLD) - ARRAY['used_at','revoked_at','revoked_by']) THEN
    RAISE EXCEPTION 'An invitation cannot be changed';
  END IF;
  IF OLD.used_at IS NOT NULL OR OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'This invitation has already been used or withdrawn';
  END IF;
  IF NEW.used_at IS NOT NULL AND OLD.expires_at <= now() THEN
    RAISE EXCEPTION 'This invitation has expired';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER user_invitations_guard BEFORE UPDATE ON user_invitations
  FOR EACH ROW EXECUTE FUNCTION user_invitations_guard();

-- Pre-sign-in lookup (the person has no session yet): the open invitation for a token, or nothing.
CREATE OR REPLACE FUNCTION auth_find_invitation(p_token_hash text)
RETURNS TABLE (invitation_id uuid, tenant_id uuid, user_id uuid, email text, display_name text, diocese text, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i.id, i.tenant_id, i.user_id, u.email, u.display_name, coalesce(p.display_name, t.name), i.expires_at
    FROM user_invitations i
    JOIN users u ON u.id = i.user_id AND u.status = 'invited'
    JOIN tenants t ON t.id = i.tenant_id AND t.status = 'active'
    LEFT JOIN tenant_profiles p ON p.tenant_id = t.id
   WHERE i.token_hash = p_token_hash AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
$$;

-- ---------------------------------------------------------------------------
-- Appointments and council memberships: history is kept, never rewritten.
-- ---------------------------------------------------------------------------
ALTER TABLE appointments ADD COLUMN end_reason text;
ALTER TABLE appointments ADD COLUMN ended_by uuid;
ALTER TABLE appointments ADD CONSTRAINT appointments_ended_by_fk FOREIGN KEY (tenant_id, ended_by) REFERENCES users (tenant_id, id);
ALTER TABLE council_members ADD COLUMN end_reason text;
ALTER TABLE council_members ADD COLUMN ended_by uuid;
ALTER TABLE council_members ADD CONSTRAINT council_members_ended_by_fk FOREIGN KEY (tenant_id, ended_by) REFERENCES users (tenant_id, id);

-- One holder at a time for these offices in a unit (others, such as assistant priest, may have several).
ALTER TABLE appointments ADD CONSTRAINT appointments_single_holder EXCLUDE USING gist (
  org_unit_id WITH =, office WITH =, daterange(valid_from, valid_to, '[)') WITH &&)
  WHERE (office IN ('bishop','chancellor','financial_administrator','dean','parish_priest','parish_administrator','parish_financial_administrator'));
-- A person sits on a council once at a time.
ALTER TABLE council_members ADD CONSTRAINT council_members_no_overlap EXCLUDE USING gist (
  council_id WITH =, person_id WITH =, daterange(valid_from, valid_to, '[)') WITH &&);

CREATE OR REPLACE FUNCTION term_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['valid_to','end_reason','ended_by']) <> (to_jsonb(OLD) - ARRAY['valid_to','end_reason','ended_by']) THEN
    RAISE EXCEPTION 'Who, what and from when cannot change: end this one and record a new one';
  END IF;
  IF OLD.valid_to IS NOT NULL THEN
    RAISE EXCEPTION 'This has already ended';
  END IF;
  IF NEW.valid_to IS NOT NULL AND (NEW.end_reason IS NULL OR length(trim(NEW.end_reason)) < 5) THEN
    RAISE EXCEPTION 'Give a reason for ending it';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER appointments_term_guard BEFORE UPDATE ON appointments FOR EACH ROW EXECUTE FUNCTION term_guard();
CREATE TRIGGER council_members_term_guard BEFORE UPDATE ON council_members FOR EACH ROW EXECUTE FUNCTION term_guard();
