-- Bank statements: loaded from the bank's file, matched to the books, then signed off by a second person.
--   * Lines are kept exactly as the bank gave them. Only matches change, and only while a statement is open.
--   * A match ties one statement line to one or more posted ledger entries of the same bank account that add up to it.
--   * Sign-off needs every line matched and the books to agree with the bank's closing balance.
--   * Nothing here moves money or posts to the books. A missing entry is a manual journal with its own approval.

ALTER TABLE registration_bank_accounts ADD CONSTRAINT registration_bank_accounts_books UNIQUE (tenant_id, financial_entity_id, id);
ALTER TABLE journal_lines ADD CONSTRAINT journal_lines_tenant_id UNIQUE (tenant_id, id);

CREATE TABLE bank_statements (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  financial_entity_id uuid NOT NULL,
  bank_account_id     uuid NOT NULL,
  from_date           date NOT NULL,
  to_date             date NOT NULL,
  opening_minor       bigint NOT NULL,           -- negative = overdrawn
  closing_minor       bigint NOT NULL,
  file_name           text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),
  file_sha256         text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open','submitted','reconciled','withdrawn')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid NOT NULL,
  submitted_at        timestamptz,
  submitted_by        uuid,
  returned_note       text,
  reconciled_at       timestamptz,
  reconciled_by       uuid,
  book_minor          bigint,                    -- balance in the books on to_date, as at sign-off
  withdrawn_at        timestamptz,
  withdrawn_by        uuid,
  withdrawn_reason    text,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, bank_account_id) REFERENCES registration_bank_accounts (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, submitted_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, reconciled_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, withdrawn_by) REFERENCES users (tenant_id, id),
  CHECK (to_date >= from_date),
  CHECK ((status IN ('submitted','reconciled')) = (submitted_at IS NOT NULL AND submitted_by IS NOT NULL)),
  CHECK ((status = 'reconciled') = (reconciled_at IS NOT NULL AND reconciled_by IS NOT NULL AND book_minor IS NOT NULL)),
  CHECK ((status = 'withdrawn') = (withdrawn_at IS NOT NULL AND withdrawn_by IS NOT NULL AND withdrawn_reason IS NOT NULL)),
  CONSTRAINT bank_statements_two_people CHECK (reconciled_by <> submitted_by AND reconciled_by <> created_by),
  CONSTRAINT bank_statements_no_overlap EXCLUDE USING gist (bank_account_id WITH =, daterange(from_date, to_date, '[]') WITH &&) WHERE (status <> 'withdrawn')
);

CREATE TABLE bank_statement_lines (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  statement_id  uuid NOT NULL,
  line_no       int NOT NULL CHECK (line_no > 0),
  line_date     date NOT NULL,
  description   text NOT NULL CHECK (length(description) <= 500),
  reference     text CHECK (length(reference) <= 100),
  amount_minor  bigint NOT NULL CHECK (amount_minor <> 0),   -- positive = money in
  UNIQUE (tenant_id, id),
  UNIQUE (statement_id, line_no),
  FOREIGN KEY (tenant_id, statement_id) REFERENCES bank_statements (tenant_id, id)
);

CREATE TABLE bank_matches (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  statement_line_id uuid NOT NULL,
  journal_line_id   uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid NOT NULL,
  removed_at        timestamptz,
  removed_by        uuid,
  FOREIGN KEY (tenant_id, statement_line_id) REFERENCES bank_statement_lines (tenant_id, id),
  FOREIGN KEY (tenant_id, journal_line_id) REFERENCES journal_lines (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, removed_by) REFERENCES users (tenant_id, id),
  CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
CREATE UNIQUE INDEX bank_matches_entry_once ON bank_matches (journal_line_id) WHERE removed_at IS NULL;
CREATE INDEX bank_matches_line ON bank_matches (statement_line_id) WHERE removed_at IS NULL;

-- Entries from before the first statement count as already through the bank, unless listed here
-- (for example a cheque written the month before and not yet cashed).
CREATE TABLE bank_opening_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  bank_account_id  uuid NOT NULL REFERENCES registration_bank_accounts(id),
  journal_line_id  uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid NOT NULL,
  removed_at       timestamptz,
  removed_by       uuid,
  FOREIGN KEY (tenant_id, journal_line_id) REFERENCES journal_lines (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, removed_by) REFERENCES users (tenant_id, id),
  CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
CREATE UNIQUE INDEX bank_opening_items_once ON bank_opening_items (journal_line_id) WHERE removed_at IS NULL;

-- ---------------------------------------------------------------------------
-- What the books say has gone through the bank by the end of a statement
-- ---------------------------------------------------------------------------
CREATE FUNCTION bank_cleared_minor(p_statement uuid) RETURNS bigint LANGUAGE sql STABLE AS $$
  WITH s AS (SELECT st.*, ba.ledger_account_id,
                    (SELECT min(f.from_date) FROM bank_statements f WHERE f.bank_account_id = st.bank_account_id AND f.status <> 'withdrawn') AS start_date
               FROM bank_statements st JOIN registration_bank_accounts ba ON ba.id = st.bank_account_id WHERE st.id = p_statement)
  SELECT coalesce(sum(l.debit_minor - l.credit_minor), 0)::bigint
    FROM s JOIN journal_lines l ON l.account_id = s.ledger_account_id
    JOIN journals j ON j.id = l.journal_id AND j.status = 'posted'
    LEFT JOIN bank_matches m ON m.journal_line_id = l.id AND m.removed_at IS NULL
    LEFT JOIN bank_statement_lines sl ON sl.id = m.statement_line_id
    LEFT JOIN bank_statements ms ON ms.id = sl.statement_id
   WHERE CASE WHEN m.id IS NOT NULL THEN ms.to_date <= s.to_date
              ELSE j.journal_date < s.start_date
                   AND NOT EXISTS (SELECT 1 FROM bank_opening_items o WHERE o.journal_line_id = l.id AND o.removed_at IS NULL) END
$$;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------
CREATE FUNCTION bank_statements_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  prev record; n int; v_sum numeric;
  workflow text[] := ARRAY['status','submitted_at','submitted_by','returned_note','reconciled_at','reconciled_by','book_minor','withdrawn_at','withdrawn_by','withdrawn_reason'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A bank statement is never deleted; withdraw it instead'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'open' THEN RAISE EXCEPTION 'A bank statement starts open'; END IF;
    PERFORM 1 FROM registration_bank_accounts WHERE id = NEW.bank_account_id FOR KEY SHARE;
    SELECT to_date, closing_minor INTO prev FROM bank_statements
     WHERE bank_account_id = NEW.bank_account_id AND status <> 'withdrawn' ORDER BY to_date DESC LIMIT 1;
    IF FOUND AND NEW.from_date <= prev.to_date THEN RAISE EXCEPTION 'A bank statement must start after the last one, which ends on %', prev.to_date; END IF;
    IF FOUND AND NEW.opening_minor <> prev.closing_minor THEN RAISE EXCEPTION 'A bank statement must open with the last one''s closing balance'; END IF;
    RETURN NEW;
  END IF;

  IF OLD.status IN ('reconciled','withdrawn') THEN RAISE EXCEPTION 'A signed-off or withdrawn bank statement cannot change'; END IF;
  IF (to_jsonb(NEW) - workflow) <> (to_jsonb(OLD) - workflow) THEN RAISE EXCEPTION 'A bank statement cannot be edited; withdraw it and load the right file'; END IF;
  IF NEW.status = OLD.status THEN RAISE EXCEPTION 'A bank statement changes only by a step in its review'; END IF;
  IF (OLD.status, NEW.status) NOT IN (('open','submitted'), ('open','withdrawn'), ('submitted','open'), ('submitted','reconciled')) THEN
    RAISE EXCEPTION 'A bank statement cannot go from % to %', OLD.status, NEW.status;
  END IF;

  IF NEW.status = 'withdrawn' THEN
    SELECT count(*) INTO n FROM bank_statements WHERE bank_account_id = NEW.bank_account_id AND status <> 'withdrawn' AND from_date > NEW.to_date;
    IF n > 0 THEN RAISE EXCEPTION 'A later bank statement follows this one; withdraw that first'; END IF;
    SELECT count(*) INTO n FROM bank_matches m JOIN bank_statement_lines l ON l.id = m.statement_line_id WHERE l.statement_id = NEW.id AND m.removed_at IS NULL;
    IF n > 0 THEN RAISE EXCEPTION 'A bank statement with matches cannot be withdrawn; remove the matches first'; END IF;
  END IF;

  IF NEW.status IN ('submitted','reconciled') THEN
    SELECT count(*) INTO n FROM bank_statements WHERE bank_account_id = NEW.bank_account_id AND status IN ('open','submitted') AND to_date < NEW.from_date;
    IF n > 0 THEN RAISE EXCEPTION 'An earlier bank statement must be signed off first'; END IF;
    SELECT coalesce(sum(amount_minor), 0) INTO v_sum FROM bank_statement_lines WHERE statement_id = NEW.id;
    IF NEW.opening_minor + v_sum <> NEW.closing_minor THEN RAISE EXCEPTION 'A bank statement''s lines must add up to its closing balance'; END IF;
    SELECT count(*) INTO n FROM bank_statement_lines l WHERE l.statement_id = NEW.id
       AND l.amount_minor IS DISTINCT FROM (SELECT sum(jl.debit_minor - jl.credit_minor) FROM bank_matches m JOIN journal_lines jl ON jl.id = m.journal_line_id
                                             WHERE m.statement_line_id = l.id AND m.removed_at IS NULL);
    IF n > 0 THEN RAISE EXCEPTION 'A bank statement needs every line matched first (% left)', n; END IF;
    IF bank_cleared_minor(NEW.id) <> NEW.closing_minor THEN RAISE EXCEPTION 'A bank statement must agree with the books before sign-off'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bank_statements_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_statements FOR EACH ROW EXECUTE FUNCTION bank_statements_guard();

CREATE FUNCTION bank_statement_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s record;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'A bank statement''s lines are kept as the bank gave them'; END IF;
  SELECT * INTO s FROM bank_statements WHERE id = NEW.statement_id;
  IF s.status IS DISTINCT FROM 'open' THEN RAISE EXCEPTION 'A bank statement must be open to load its lines'; END IF;
  IF NEW.line_date NOT BETWEEN s.from_date AND s.to_date THEN RAISE EXCEPTION 'A bank statement line is dated outside the statement (%)', NEW.line_date; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bank_statement_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_statement_lines FOR EACH ROW EXECUTE FUNCTION bank_statement_lines_guard();

CREATE FUNCTION bank_matches_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s record; e record;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A match is never deleted; it is removed with a record of who did it'; END IF;
  SELECT st.id, st.status, ba.ledger_account_id INTO s FROM bank_statement_lines l
    JOIN bank_statements st ON st.id = l.statement_id JOIN registration_bank_accounts ba ON ba.id = st.bank_account_id WHERE l.id = NEW.statement_line_id;
  -- Hold the statement so it cannot be sent for sign-off while a match changes.
  PERFORM 1 FROM bank_statements WHERE id = s.id FOR SHARE;
  IF (SELECT status FROM bank_statements WHERE id = s.id) IS DISTINCT FROM 'open' THEN RAISE EXCEPTION 'A bank statement must be open to change its matches'; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.removed_at IS NOT NULL OR NEW.removed_at IS NULL
       OR (to_jsonb(NEW) - ARRAY['removed_at','removed_by']) <> (to_jsonb(OLD) - ARRAY['removed_at','removed_by']) THEN
      RAISE EXCEPTION 'A match can only be removed, once';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.removed_at IS NOT NULL THEN RAISE EXCEPTION 'A match starts in place'; END IF;
  SELECT l.account_id, j.status INTO e FROM journal_lines l JOIN journals j ON j.id = l.journal_id WHERE l.id = NEW.journal_line_id;
  IF e.status IS DISTINCT FROM 'posted' THEN RAISE EXCEPTION 'A match needs an entry that is posted in the books'; END IF;
  IF e.account_id <> s.ledger_account_id THEN RAISE EXCEPTION 'A match needs an entry on the same bank account'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bank_matches_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_matches FOR EACH ROW EXECUTE FUNCTION bank_matches_guard();

-- At the end of the change, a line's matches add up to it, or there are none.
CREATE FUNCTION bank_matches_add_up() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_matched numeric; v_amount bigint;
BEGIN
  SELECT sum(l.debit_minor - l.credit_minor) INTO v_matched FROM bank_matches m JOIN journal_lines l ON l.id = m.journal_line_id
   WHERE m.statement_line_id = NEW.statement_line_id AND m.removed_at IS NULL;
  SELECT amount_minor INTO v_amount FROM bank_statement_lines WHERE id = NEW.statement_line_id;
  IF v_matched IS NOT NULL AND v_matched <> v_amount THEN RAISE EXCEPTION 'A match must add up to the amount on the bank statement'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER bank_matches_add_up AFTER INSERT OR UPDATE ON bank_matches DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION bank_matches_add_up();

CREATE FUNCTION bank_opening_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e record; v_start date;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'An opening item is never deleted; it is removed with a record of who did it'; END IF;
  IF NOT EXISTS (SELECT 1 FROM bank_statements WHERE bank_account_id = NEW.bank_account_id AND status = 'open') THEN
    RAISE EXCEPTION 'A bank statement must be open to change what was outstanding at the start';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.removed_at IS NOT NULL OR NEW.removed_at IS NULL
       OR (to_jsonb(NEW) - ARRAY['removed_at','removed_by']) <> (to_jsonb(OLD) - ARRAY['removed_at','removed_by']) THEN
      RAISE EXCEPTION 'An opening item can only be removed, once';
    END IF;
    RETURN NEW;
  END IF;
  SELECT l.account_id, j.status, j.journal_date INTO e FROM journal_lines l JOIN journals j ON j.id = l.journal_id WHERE l.id = NEW.journal_line_id;
  SELECT min(from_date) INTO v_start FROM bank_statements WHERE bank_account_id = NEW.bank_account_id AND status <> 'withdrawn';
  IF e.status IS DISTINCT FROM 'posted' OR e.account_id IS DISTINCT FROM (SELECT ledger_account_id FROM registration_bank_accounts WHERE id = NEW.bank_account_id)
     OR e.journal_date >= v_start THEN
    RAISE EXCEPTION 'An opening item is a posted entry on this bank account from before the first statement';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bank_opening_items_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_opening_items FOR EACH ROW EXECUTE FUNCTION bank_opening_items_guard();

-- ---------------------------------------------------------------------------
-- Row-level security, permissions
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bank_statements','bank_statement_lines','bank_matches','bank_opening_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;

-- Sensitive: a statement names the people who paid the church.
INSERT INTO permissions (code, module, resource, action, description, sensitive) VALUES
  ('accounting.bank_statement.view', 'accounting', 'bank_statement', 'view', 'View bank statements and what they match in the books', true),
  ('accounting.bank_statement.create', 'accounting', 'bank_statement', 'create', 'Load bank statements and match them to the books', false),
  ('accounting.bank_statement.approve', 'accounting', 'bank_statement', 'approve', 'Sign off bank statements (not ones you loaded or prepared)', false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code FROM roles r JOIN (VALUES
  ('diocesan_financial_administrator', 'accounting.bank_statement.view'), ('diocesan_financial_administrator', 'accounting.bank_statement.approve'),
  ('diocesan_accountant', 'accounting.bank_statement.view'), ('diocesan_accountant', 'accounting.bank_statement.create'), ('diocesan_accountant', 'accounting.bank_statement.approve'),
  ('parish_priest', 'accounting.bank_statement.view'), ('parish_priest', 'accounting.bank_statement.approve'),
  ('parish_financial_administrator', 'accounting.bank_statement.view'), ('parish_financial_administrator', 'accounting.bank_statement.approve'),
  ('parish_accountant', 'accounting.bank_statement.view'), ('parish_accountant', 'accounting.bank_statement.create'),
  ('auditor', 'accounting.bank_statement.view')
) AS p(role, code) ON p.role = r.code
WHERE r.is_system
ON CONFLICT DO NOTHING;

SELECT attach_change_log();
GRANT SELECT, INSERT, UPDATE ON bank_statements, bank_statement_lines, bank_matches, bank_opening_items TO churchos_app;
