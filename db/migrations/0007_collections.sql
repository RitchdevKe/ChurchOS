-- Collections (Phase 2): outstation and parish capture, parish verification,
-- posting to the parish books through configurable posting mappings.
--
-- Batch states: draft -> submitted -> verified -> posted, or submitted ->
-- returned (for correction) -> submitted again. A draft can be cancelled.
-- Every transition is kept in collection_batch_events. Nothing is deleted.
-- The engine records what was collected; it never moves money.

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------
INSERT INTO permissions (code, module, resource, action, description, sensitive) VALUES
  ('finance.collection.configure', 'finance', 'collection', 'configure', 'Maintain collection categories', false)
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM roles r
  JOIN (VALUES
    ('diocesan_financial_administrator', 'finance.collection.configure'),
    -- The parish priest's own outstation and parish collections can be captured by the parish office too.
    ('parish_financial_administrator', 'finance.collection.create'),
    ('parish_financial_administrator', 'finance.collection.edit_draft'),
    ('parish_financial_administrator', 'finance.collection.submit'),
    -- It posts collections into the parish books, so it can read them (journals and ledger, not edit).
    ('parish_financial_administrator', 'accounting.journal.view')
  ) AS p(role_code, code) ON p.role_code = r.code
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Categories (diocese-wide list) and posting mappings (per set of books)
-- ---------------------------------------------------------------------------
CREATE TABLE collection_categories (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  code              text NOT NULL CHECK (code ~ '^[A-Z0-9_]{2,20}$'),
  name              text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  kind              text NOT NULL CHECK (kind IN ('offertory','tithe','thanksgiving','special','donation','harambee','other')),
  -- When set, lines of this category always go to the fund with this code in the parish's books
  -- (restricted / designated purpose, Canon 1267 §3).
  fund_code         text,
  description       text,
  sort_order        int NOT NULL DEFAULT 100,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);

-- Where a module's records post. Keys: 'category:<code>' (credit side) and
-- 'method:<cash|mpesa|bank|cheque>' (debit side) for collections.
CREATE TABLE posting_mappings (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  financial_entity_id uuid NOT NULL,
  source_module       text NOT NULL CHECK (source_module IN ('collections','remittances','expenditure','payroll')),
  mapping_key         text NOT NULL CHECK (mapping_key ~ '^[a-z]+:[A-Za-z0-9_]+$'),
  account_id          uuid NOT NULL,
  fund_id             uuid,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid,
  UNIQUE (tenant_id, financial_entity_id, source_module, mapping_key),
  FOREIGN KEY (tenant_id, financial_entity_id) REFERENCES financial_entities (tenant_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, account_id) REFERENCES ledger_accounts (tenant_id, financial_entity_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id, fund_id) REFERENCES funds (tenant_id, financial_entity_id, id)
);

-- ---------------------------------------------------------------------------
-- Document numbers (generic, per scope and year)
-- ---------------------------------------------------------------------------
CREATE TABLE document_sequences (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  document    text NOT NULL,
  scope_key   text NOT NULL,
  year        smallint NOT NULL,
  last_value  int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, document, scope_key, year)
);

-- ---------------------------------------------------------------------------
-- Batches, lines and history
-- ---------------------------------------------------------------------------
CREATE TABLE collection_batches (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  -- Generated on the device that captured it: makes offline sync idempotent.
  client_ref          uuid NOT NULL,
  number              text,                       -- assigned on first submission
  org_unit_id         uuid NOT NULL,              -- where it was collected
  financial_entity_id uuid NOT NULL,              -- whose books (from the unit, on the collection date)
  collection_date     date NOT NULL,
  service             text NOT NULL CHECK (length(service) BETWEEN 2 AND 80),   -- e.g. "Sunday 2nd Mass"
  counted_by          text CHECK (counted_by IS NULL OR length(counted_by) <= 160),
  notes               text CHECK (notes IS NULL OR length(notes) <= 500),
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','returned','verified','posted','cancelled')),
  total_minor         bigint NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  captured_offline    boolean NOT NULL DEFAULT false,
  device_saved_at     timestamptz,
  returned_note       text,
  deposit_ref         text,                       -- bank slip / M-Pesa statement reference, recorded by the verifier
  verification_note   text,
  journal_id          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid NOT NULL,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  submitted_at        timestamptz, submitted_by uuid,
  verified_at         timestamptz, verified_by uuid,
  posted_at           timestamptz, posted_by uuid,
  UNIQUE (tenant_id, client_ref),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, org_unit_id) REFERENCES org_units (tenant_id, id),
  FOREIGN KEY (tenant_id, financial_entity_id) REFERENCES financial_entities (tenant_id, id),
  FOREIGN KEY (tenant_id, journal_id) REFERENCES journals (tenant_id, id),
  CHECK ((status = 'posted') = (journal_id IS NOT NULL AND posted_at IS NOT NULL AND posted_by IS NOT NULL)),
  CHECK (status NOT IN ('verified','posted') OR (verified_at IS NOT NULL AND verified_by IS NOT NULL AND deposit_ref IS NOT NULL)),
  CHECK (status IN ('draft','cancelled') OR number IS NOT NULL),
  -- Maker-checker: whoever captured or submitted a batch cannot verify it.
  CONSTRAINT collection_batches_maker_checker CHECK (verified_by IS NULL OR (verified_by <> created_by AND verified_by <> submitted_by))
);
CREATE UNIQUE INDEX collection_batches_number ON collection_batches (tenant_id, number) WHERE number IS NOT NULL;
CREATE INDEX collection_batches_unit_date ON collection_batches (org_unit_id, collection_date);
CREATE INDEX collection_batches_entity_status ON collection_batches (financial_entity_id, status);

CREATE TABLE collection_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  batch_id            uuid NOT NULL,
  line_no             smallint NOT NULL CHECK (line_no BETWEEN 1 AND 40),
  category_id         uuid NOT NULL,
  method              text NOT NULL CHECK (method IN ('cash','mpesa','bank','cheque')),
  amount_minor        bigint NOT NULL CHECK (amount_minor > 0),
  reference           text CHECK (reference IS NULL OR length(reference) <= 80),   -- M-Pesa code, cheque no.
  UNIQUE (batch_id, line_no),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES collection_batches (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES collection_categories (tenant_id, id)
);

CREATE TABLE collection_batch_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  batch_id    uuid NOT NULL,
  action      text NOT NULL CHECK (action IN ('created','synced','updated','submitted','returned','verified','posted','cancelled')),
  from_status text,
  to_status   text NOT NULL,
  note        text,
  actor_id    uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(), -- several events in one transaction keep their order
  FOREIGN KEY (tenant_id, batch_id) REFERENCES collection_batches (tenant_id, id)
);
CREATE INDEX collection_batch_events_batch ON collection_batch_events (batch_id, created_at);

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------
-- Lines change only while the batch is editable.
CREATE OR REPLACE FUNCTION collection_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM collection_batches WHERE id = COALESCE(NEW.batch_id, OLD.batch_id);
  IF st NOT IN ('draft','returned') THEN
    RAISE EXCEPTION 'Collection lines can change only while the batch is a draft or returned (it is %)', st;
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER collection_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON collection_lines
  FOR EACH ROW EXECUTE FUNCTION collection_lines_guard();

-- Allowed transitions; posted and cancelled batches are final; totals must match the lines.
CREATE OR REPLACE FUNCTION collection_batches_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n int; s bigint; pst text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Collection batches are never deleted; cancel a draft instead';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN RAISE EXCEPTION 'A collection batch starts as a draft'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('posted','cancelled') THEN
    RAISE EXCEPTION 'A % collection batch cannot change', OLD.status;
  END IF;
  IF OLD.status NOT IN ('draft','returned') AND (NEW.org_unit_id, NEW.financial_entity_id, NEW.collection_date, NEW.service, NEW.client_ref)
       IS DISTINCT FROM (OLD.org_unit_id, OLD.financial_entity_id, OLD.collection_date, OLD.service, OLD.client_ref) THEN
    RAISE EXCEPTION 'A submitted collection batch cannot be edited; return it for correction first';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'draft'     AND NEW.status IN ('submitted','cancelled')) OR
       (OLD.status = 'returned'  AND NEW.status IN ('submitted','cancelled')) OR
       (OLD.status = 'submitted' AND NEW.status IN ('verified','returned')) OR
       (OLD.status = 'verified'  AND NEW.status IN ('posted','returned'))) THEN
    RAISE EXCEPTION 'A collection batch cannot go from % to %', OLD.status, NEW.status;
  END IF;
  IF NEW.status = 'submitted' AND OLD.status IS DISTINCT FROM 'submitted' THEN
    SELECT count(*), coalesce(sum(amount_minor), 0) INTO n, s FROM collection_lines WHERE batch_id = NEW.id;
    IF n = 0 THEN RAISE EXCEPTION 'A collection batch needs at least one line'; END IF;
    IF s <> NEW.total_minor THEN RAISE EXCEPTION 'The batch total does not match its lines'; END IF;
  END IF;
  IF NEW.status = 'posted' THEN
    SELECT status INTO pst FROM journals WHERE id = NEW.journal_id;
    IF pst IS DISTINCT FROM 'posted' THEN RAISE EXCEPTION 'A collection batch is posted only with a posted journal'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER collection_batches_guard BEFORE INSERT OR UPDATE OR DELETE ON collection_batches
  FOR EACH ROW EXECUTE FUNCTION collection_batches_guard();

CREATE TRIGGER collection_batch_events_no_change BEFORE UPDATE OR DELETE ON collection_batch_events
  FOR EACH ROW EXECUTE FUNCTION accounting_no_delete();
CREATE TRIGGER collection_categories_no_delete BEFORE DELETE ON collection_categories
  FOR EACH ROW EXECUTE FUNCTION accounting_no_delete();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['collection_categories','posting_mappings','document_sequences','collection_batches','collection_lines','collection_batch_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END $$;
