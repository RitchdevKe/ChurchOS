-- Church OS 0015: close the public schema to Supabase's Data API roles.
--
-- On Supabase, every table, sequence and function created in schema public is granted by default to
-- anon, authenticated and service_role, and is then reachable through the Data API (REST/RPC) with the
-- project's publishable or secret key. Church OS does not use the Data API: the app connects to
-- Postgres directly as churchos_app, under row-level security. Left open, tables without RLS (such as
-- the permission catalogue) and the SECURITY DEFINER sign-in helpers would be reachable from the web,
-- and service_role (the secret key) bypasses RLS entirely.
--
-- So on Supabase: no schema usage, no object grants, and no default grants for those roles, now or for
-- objects created later. Does nothing outside Supabase (the roles do not exist).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON SCHEMA public FROM PUBLIC;
    REVOKE ALL ON SCHEMA public FROM anon, authenticated, service_role;
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated, service_role;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated, service_role;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated, service_role;
  END IF;
END $$;
