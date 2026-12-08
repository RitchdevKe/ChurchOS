-- Church OS 0016: hash the audit chain with core sha256() instead of pgcrypto's digest().
--
-- On Supabase, pgcrypto lives in schema "extensions", which the app role cannot use, so the audit
-- trigger (running as the app role) would fail. sha256(convert_to(x, 'UTF8')) produces exactly the
-- same bytes as digest(x, 'sha256') in a UTF8 database, so existing chains still verify.

CREATE OR REPLACE FUNCTION audit_chain() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_prev text;
BEGIN
  -- Serialise per tenant so the chain has no forks.
  PERFORM pg_advisory_xact_lock(hashtext('audit:' || NEW.tenant_id::text));
  SELECT hash INTO v_prev FROM audit_events
   WHERE tenant_id = NEW.tenant_id ORDER BY id DESC LIMIT 1;
  NEW.prev_hash := v_prev;
  NEW.hash := encode(sha256(convert_to(
    coalesce(v_prev,'') || '|' || NEW.tenant_id::text || '|' || audit_ts(NEW.occurred_at) || '|' ||
    coalesce(NEW.actor_user_id::text,'') || '|' || NEW.action || '|' || NEW.entity_type || '|' ||
    coalesce(NEW.entity_id,'') || '|' || NEW.outcome || '|' || NEW.details::text, 'UTF8')), 'hex');
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION verify_audit_chain()
RETURNS TABLE (checked bigint, broken_id bigint)
LANGUAGE sql STABLE AS $$
  WITH ordered AS (
    SELECT id, hash, prev_hash,
           lag(hash) OVER (ORDER BY id) AS actual_prev,
           encode(sha256(convert_to(
             coalesce(lag(hash) OVER (ORDER BY id),'') || '|' || tenant_id::text || '|' || audit_ts(occurred_at) || '|' ||
             coalesce(actor_user_id::text,'') || '|' || action || '|' || entity_type || '|' ||
             coalesce(entity_id,'') || '|' || outcome || '|' || details::text, 'UTF8')), 'hex') AS expected
      FROM audit_events
     WHERE tenant_id = app_tenant_id()
  )
  SELECT (SELECT count(*) FROM ordered),
         (SELECT min(id) FROM ordered
           WHERE hash <> expected OR coalesce(prev_hash,'') <> coalesce(actual_prev,''))
$$;
