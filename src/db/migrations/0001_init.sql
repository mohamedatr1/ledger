-- Ledger PostgreSQL schema (PostgreSQL 16+).
-- Money is BIGINT minor units in one functional currency per organization.

CREATE TABLE organizations (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  slug           TEXT NOT NULL UNIQUE,
  base_currency  TEXT NOT NULL CHECK (length(base_currency) = 3),
  timezone       TEXT NOT NULL DEFAULT 'UTC',
  invoice_prefix TEXT NOT NULL DEFAULT 'INV',
  webhook_secret TEXT NOT NULL,
  settings_json  TEXT NOT NULL DEFAULT '{}',
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  archived_at    TEXT
);

CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  last_login_at TEXT,
  disabled_at   TEXT
);

CREATE TABLE memberships (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL REFERENCES organizations(id),
  user_id    TEXT NOT NULL REFERENCES users(id),
  role       TEXT NOT NULL CHECK (role IN ('owner','admin','controller','analyst','viewer')),
  created_at TEXT NOT NULL,
  UNIQUE (org_id, user_id)
);

CREATE TABLE sessions (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id),
  token_hash    TEXT NOT NULL UNIQUE,
  csrf_token    TEXT NOT NULL,
  active_org_id TEXT REFERENCES organizations(id),
  created_at    TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  ip            TEXT,
  user_agent    TEXT,
  revoked_at    TEXT
);

CREATE INDEX ix_sessions_user ON sessions(user_id);
CREATE INDEX ix_sessions_expiry ON sessions(expires_at);

CREATE TABLE customers (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id),
  name            TEXT NOT NULL,
  email           TEXT,
  phone           TEXT,
  external_ref    TEXT,
  billing_address TEXT,
  notes           TEXT,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE UNIQUE INDEX ux_customers_external_ref ON customers(org_id, external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX ix_customers_org_name ON customers(org_id, name);
CREATE INDEX ix_customers_org_status ON customers(org_id, status);

CREATE TABLE accounts (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES organizations(id),
  code           TEXT NOT NULL,
  name           TEXT NOT NULL,
  type           TEXT NOT NULL CHECK (type IN ('asset','liability','equity','revenue','expense')),
  normal_balance TEXT NOT NULL CHECK (normal_balance IN ('debit','credit')),
  is_system      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TEXT NOT NULL,
  UNIQUE (org_id, code)
);

CREATE INDEX ix_accounts_org_type ON accounts(org_id, type);

CREATE TABLE invoices (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES organizations(id),
  customer_id    TEXT NOT NULL REFERENCES customers(id),
  number         TEXT NOT NULL,
  issue_date     TEXT NOT NULL,
  due_date       TEXT NOT NULL,
  currency       TEXT NOT NULL,
  subtotal_minor BIGINT NOT NULL CHECK (subtotal_minor >= 0),
  tax_minor      BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  total_minor    BIGINT NOT NULL CHECK (total_minor >= 0),
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','cancelled')),
  notes          TEXT,
  created_by     TEXT NOT NULL REFERENCES users(id),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  issued_at      TEXT,
  cancelled_at   TEXT,
  cancel_reason  TEXT,
  UNIQUE (org_id, number),
  CHECK (total_minor = subtotal_minor + tax_minor),
  CHECK (due_date >= issue_date),
  CHECK (status <> 'issued' OR issued_at IS NOT NULL),
  CHECK (status <> 'cancelled' OR cancelled_at IS NOT NULL)
);

CREATE INDEX ix_invoices_org_status_due ON invoices(org_id, status, due_date);
CREATE INDEX ix_invoices_org_customer ON invoices(org_id, customer_id);
CREATE INDEX ix_invoices_org_issue ON invoices(org_id, issue_date);

CREATE TABLE invoice_lines (
  id               TEXT PRIMARY KEY,
  org_id           TEXT NOT NULL REFERENCES organizations(id),
  invoice_id       TEXT NOT NULL REFERENCES invoices(id),
  line_no          INTEGER NOT NULL,
  description      TEXT NOT NULL,
  quantity         BIGINT NOT NULL CHECK (quantity > 0),
  unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor >= 0),
  amount_minor     BIGINT NOT NULL CHECK (amount_minor >= 0),
  UNIQUE (invoice_id, line_no)
);

CREATE INDEX ix_invoice_lines_invoice ON invoice_lines(invoice_id);

CREATE TABLE invoice_adjustments (
  id                  TEXT PRIMARY KEY,
  org_id              TEXT NOT NULL REFERENCES organizations(id),
  invoice_id          TEXT NOT NULL REFERENCES invoices(id),
  amount_minor        BIGINT NOT NULL CHECK (amount_minor > 0),
  reason              TEXT NOT NULL,
  journal_id          TEXT NOT NULL,
  created_by          TEXT NOT NULL REFERENCES users(id),
  created_at          TEXT NOT NULL,
  reversed_at         TEXT,
  reversed_by         TEXT REFERENCES users(id),
  reversal_reason     TEXT,
  reversal_journal_id TEXT,
  CHECK ((reversed_at IS NULL) = (reversed_by IS NULL))
);

CREATE INDEX ix_adjustments_invoice ON invoice_adjustments(invoice_id);

CREATE TABLE statement_imports (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id),
  filename        TEXT NOT NULL,
  size_bytes      BIGINT NOT NULL,
  sha256          TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('uploaded','preview_ready','confirmed','failed','cancelled')),
  row_count       INTEGER NOT NULL DEFAULT 0,
  valid_count     INTEGER NOT NULL DEFAULT 0,
  invalid_count   INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  imported_count  INTEGER NOT NULL DEFAULT 0,
  mapping_json    TEXT NOT NULL DEFAULT '{}',
  error_message   TEXT,
  created_by      TEXT NOT NULL REFERENCES users(id),
  created_at      TEXT NOT NULL,
  confirmed_at    TEXT,
  confirmed_by    TEXT REFERENCES users(id),
  UNIQUE (org_id, sha256)
);

CREATE INDEX ix_imports_org_created ON statement_imports(org_id, created_at);

CREATE TABLE payments (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id),
  customer_id     TEXT REFERENCES customers(id),
  source          TEXT NOT NULL CHECK (source IN ('manual','import','provider','bank_statement')),
  method          TEXT NOT NULL CHECK (method IN ('bank_transfer','card','cash','check','direct_debit','other')),
  amount_minor    BIGINT NOT NULL CHECK (amount_minor > 0),
  currency        TEXT NOT NULL,
  received_at     TEXT NOT NULL,
  reference       TEXT,
  external_id     TEXT,
  provider        TEXT NOT NULL DEFAULT 'ledger',
  status          TEXT NOT NULL DEFAULT 'unallocated'
                  CHECK (status IN ('unallocated','partially_allocated','allocated','partially_refunded','refunded','reversed')),
  notes           TEXT,
  import_id       TEXT REFERENCES statement_imports(id),
  idempotency_key TEXT,
  created_by      TEXT NOT NULL REFERENCES users(id),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE UNIQUE INDEX ux_payments_external ON payments(org_id, provider, external_id) WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX ux_payments_idempotency ON payments(org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX ix_payments_org_received ON payments(org_id, received_at);
CREATE INDEX ix_payments_org_customer ON payments(org_id, customer_id);
CREATE INDEX ix_payments_org_status ON payments(org_id, status);

CREATE TABLE allocations (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id),
  payment_id      TEXT NOT NULL REFERENCES payments(id),
  invoice_id      TEXT NOT NULL REFERENCES invoices(id),
  amount_minor    BIGINT NOT NULL CHECK (amount_minor > 0),
  created_by      TEXT NOT NULL REFERENCES users(id),
  created_at      TEXT NOT NULL,
  reversed_at     TEXT,
  reversed_by     TEXT REFERENCES users(id),
  reversal_reason TEXT,
  CHECK ((reversed_at IS NULL) = (reversed_by IS NULL))
);

CREATE INDEX ix_allocations_active_pair ON allocations(payment_id, invoice_id) WHERE reversed_at IS NULL;
CREATE INDEX ix_allocations_payment ON allocations(payment_id, reversed_at);
CREATE INDEX ix_allocations_invoice ON allocations(invoice_id, reversed_at);
CREATE INDEX ix_allocations_org_created ON allocations(org_id, created_at);

CREATE TABLE refunds (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id),
  payment_id    TEXT NOT NULL REFERENCES payments(id),
  amount_minor  BIGINT NOT NULL CHECK (amount_minor > 0),
  reason        TEXT NOT NULL,
  journal_id    TEXT NOT NULL,
  created_by    TEXT NOT NULL REFERENCES users(id),
  created_at    TEXT NOT NULL
);

CREATE INDEX ix_refunds_payment ON refunds(payment_id);

CREATE TABLE journal_entries (
  id                     TEXT PRIMARY KEY,
  org_id                 TEXT NOT NULL REFERENCES organizations(id),
  number                 BIGINT NOT NULL,
  entry_date             TEXT NOT NULL,
  memo                   TEXT NOT NULL,
  currency               TEXT NOT NULL,
  status                 TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted')),
  source_type            TEXT NOT NULL,
  source_id              TEXT NOT NULL,
  total_debit_minor      BIGINT NOT NULL DEFAULT 0 CHECK (total_debit_minor >= 0),
  total_credit_minor     BIGINT NOT NULL DEFAULT 0 CHECK (total_credit_minor >= 0),
  reversal_of            TEXT REFERENCES journal_entries(id),
  reversed_by_journal_id TEXT REFERENCES journal_entries(id),
  created_by             TEXT NOT NULL REFERENCES users(id),
  created_at             TEXT NOT NULL,
  posted_at              TEXT,
  UNIQUE (org_id, number),
  CHECK (total_debit_minor = total_credit_minor),
  CHECK (status <> 'posted' OR posted_at IS NOT NULL)
);

CREATE UNIQUE INDEX ux_journals_reversal_of ON journal_entries(reversal_of) WHERE reversal_of IS NOT NULL;
CREATE INDEX ix_journals_org_date ON journal_entries(org_id, entry_date);
CREATE INDEX ix_journals_org_source ON journal_entries(org_id, source_type, source_id);

CREATE TABLE journal_lines (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES organizations(id),
  journal_id   TEXT NOT NULL REFERENCES journal_entries(id),
  account_id   TEXT NOT NULL REFERENCES accounts(id),
  line_no      INTEGER NOT NULL,
  debit_minor  BIGINT NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor BIGINT NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  memo         TEXT,
  UNIQUE (journal_id, line_no),
  CHECK ((debit_minor > 0 AND credit_minor = 0) OR (credit_minor > 0 AND debit_minor = 0))
);

CREATE INDEX ix_journal_lines_journal ON journal_lines(journal_id);
CREATE INDEX ix_journal_lines_account ON journal_lines(account_id);
CREATE INDEX ix_journal_lines_org ON journal_lines(org_id);

CREATE TABLE import_rows (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id),
  import_id   TEXT NOT NULL REFERENCES statement_imports(id),
  row_number  INTEGER NOT NULL,
  raw_json    TEXT NOT NULL,
  parsed_json TEXT,
  errors_json TEXT,
  status      TEXT NOT NULL CHECK (status IN ('valid','invalid','duplicate')),
  fingerprint TEXT,
  created_at  TEXT NOT NULL,
  UNIQUE (import_id, row_number)
);

CREATE INDEX ix_import_rows_import ON import_rows(import_id, status);

CREATE TABLE statement_transactions (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id),
  import_id       TEXT NOT NULL REFERENCES statement_imports(id),
  row_number      INTEGER NOT NULL,
  txn_date        TEXT NOT NULL,
  description     TEXT NOT NULL,
  amount_minor    BIGINT NOT NULL,
  currency        TEXT NOT NULL,
  external_ref    TEXT,
  counterparty    TEXT,
  fingerprint     TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'unmatched'
                  CHECK (status IN ('unmatched','matched','excluded')),
  duplicate_of_id TEXT REFERENCES statement_transactions(id),
  raw_json        TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  matched_at      TEXT,
  UNIQUE (org_id, import_id, row_number)
);

CREATE INDEX ix_statement_org_status ON statement_transactions(org_id, status, txn_date);
CREATE INDEX ix_statement_org_fingerprint ON statement_transactions(org_id, fingerprint);
CREATE INDEX ix_statement_org_amount ON statement_transactions(org_id, amount_minor);

CREATE TABLE reconciliation_attempts (
  id                       TEXT PRIMARY KEY,
  org_id                   TEXT NOT NULL REFERENCES organizations(id),
  statement_transaction_id TEXT NOT NULL REFERENCES statement_transactions(id),
  status                   TEXT NOT NULL CHECK (status IN ('confirmed','rejected','reversed')),
  match_type               TEXT NOT NULL CHECK (match_type IN ('single','split')),
  total_amount_minor       BIGINT NOT NULL CHECK (total_amount_minor >= 0),
  score                    INTEGER NOT NULL CHECK (score >= 0 AND score <= 100),
  origin                   TEXT NOT NULL CHECK (origin IN ('manual','auto')),
  explanation_json         TEXT NOT NULL DEFAULT '{}',
  notes                    TEXT,
  created_by               TEXT NOT NULL REFERENCES users(id),
  created_at               TEXT NOT NULL,
  decided_at               TEXT NOT NULL,
  reversed_at              TEXT
);

CREATE UNIQUE INDEX ux_recon_one_confirmed ON reconciliation_attempts(statement_transaction_id) WHERE status = 'confirmed';
CREATE INDEX ix_recon_org_status ON reconciliation_attempts(org_id, status);

CREATE TABLE reconciliation_matches (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES organizations(id),
  attempt_id   TEXT NOT NULL REFERENCES reconciliation_attempts(id),
  payment_id   TEXT NOT NULL REFERENCES payments(id),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  UNIQUE (attempt_id, payment_id)
);

CREATE INDEX ix_recon_matches_payment ON reconciliation_matches(payment_id);
CREATE INDEX ix_recon_matches_attempt ON reconciliation_matches(attempt_id);

CREATE TABLE exceptions (
  id               TEXT PRIMARY KEY,
  org_id           TEXT NOT NULL REFERENCES organizations(id),
  type             TEXT NOT NULL CHECK (type IN (
                     'unmatched_transaction','ambiguous_match','duplicate_candidate',
                     'import_validation','overpayment','underpayment','reversal','suspicious_activity')),
  severity         TEXT NOT NULL CHECK (severity IN ('low','medium','high','critical')),
  status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_review','resolved','dismissed')),
  title            TEXT NOT NULL,
  description      TEXT NOT NULL,
  subject_type     TEXT,
  subject_id       TEXT,
  assignee_user_id TEXT REFERENCES users(id),
  created_by       TEXT NOT NULL REFERENCES users(id),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  resolved_at      TEXT,
  resolution_note  TEXT
);

CREATE INDEX ix_exceptions_org_status ON exceptions(org_id, status, severity);
CREATE INDEX ix_exceptions_org_subject ON exceptions(org_id, subject_type, subject_id);

CREATE TABLE exception_comments (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES organizations(id),
  exception_id   TEXT NOT NULL REFERENCES exceptions(id),
  author_user_id TEXT NOT NULL REFERENCES users(id),
  kind           TEXT NOT NULL CHECK (kind IN ('comment','status_change','resolution')),
  body           TEXT NOT NULL,
  created_at     TEXT NOT NULL
);

CREATE INDEX ix_exception_comments_exception ON exception_comments(exception_id, created_at);

CREATE TABLE audit_events (
  seq            BIGSERIAL,
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES organizations(id),
  actor_user_id  TEXT REFERENCES users(id),
  actor_label    TEXT NOT NULL,
  action         TEXT NOT NULL,
  entity_type    TEXT NOT NULL,
  entity_id      TEXT NOT NULL,
  summary        TEXT NOT NULL,
  metadata_json  TEXT NOT NULL DEFAULT '{}',
  ip             TEXT,
  created_at     TEXT NOT NULL,
  prev_hash      TEXT,
  hash           TEXT NOT NULL,
  UNIQUE (org_id, hash)
);

CREATE INDEX ix_audit_org_created ON audit_events(org_id, created_at);
CREATE INDEX ix_audit_org_entity ON audit_events(org_id, entity_type, entity_id);
CREATE INDEX ix_audit_org_seq ON audit_events(org_id, seq);

CREATE TABLE outbox_events (
  seq            BIGSERIAL,
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES organizations(id),
  event_type     TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id   TEXT NOT NULL,
  dedupe_key     TEXT NOT NULL,
  payload_json   TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','failed')),
  attempts       INTEGER NOT NULL DEFAULT 0,
  available_at   TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  delivered_at   TEXT,
  last_error     TEXT,
  UNIQUE (org_id, dedupe_key)
);

CREATE INDEX ix_outbox_status ON outbox_events(status, available_at);
CREATE INDEX ix_outbox_org ON outbox_events(org_id, created_at);

CREATE TABLE outbox_deliveries (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES organizations(id),
  event_id     TEXT NOT NULL REFERENCES outbox_events(id),
  consumer     TEXT NOT NULL,
  delivered_at TEXT NOT NULL,
  UNIQUE (event_id, consumer)
);

CREATE TABLE webhook_events (
  id                TEXT PRIMARY KEY,
  org_id            TEXT NOT NULL REFERENCES organizations(id),
  provider          TEXT NOT NULL,
  external_event_id TEXT NOT NULL,
  received_at       TEXT NOT NULL,
  payload_hash      TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('processed','duplicate','rejected')),
  error_message     TEXT,
  UNIQUE (org_id, external_event_id)
);

CREATE TABLE sequences (
  org_id TEXT NOT NULL REFERENCES organizations(id),
  key    TEXT NOT NULL,
  value  BIGINT NOT NULL,
  PRIMARY KEY (org_id, key)
);

CREATE VIEW v_invoice_balances AS
SELECT
  i.id, i.org_id, i.customer_id, i.number, i.issue_date, i.due_date, i.currency, i.status,
  i.subtotal_minor, i.tax_minor, i.total_minor,
  COALESCE(p.paid_minor, 0) AS paid_minor,
  COALESCE(a.adjusted_minor, 0) AS adjusted_minor,
  i.total_minor - COALESCE(p.paid_minor, 0) - COALESCE(a.adjusted_minor, 0) AS outstanding_minor
FROM invoices i
LEFT JOIN (
  SELECT invoice_id, SUM(amount_minor) AS paid_minor
  FROM allocations WHERE reversed_at IS NULL GROUP BY invoice_id
) p ON p.invoice_id = i.id
LEFT JOIN (
  SELECT invoice_id, SUM(amount_minor) AS adjusted_minor
  FROM invoice_adjustments WHERE reversed_at IS NULL GROUP BY invoice_id
) a ON a.invoice_id = i.id;

CREATE VIEW v_payment_balances AS
SELECT
  p.id, p.org_id, p.customer_id, p.amount_minor, p.currency, p.status, p.received_at, p.source,
  COALESCE(al.allocated_minor, 0) AS allocated_minor,
  COALESCE(rf.refunded_minor, 0) AS refunded_minor,
  p.amount_minor - COALESCE(al.allocated_minor, 0) - COALESCE(rf.refunded_minor, 0) AS unallocated_minor
FROM payments p
LEFT JOIN (
  SELECT payment_id, SUM(amount_minor) AS allocated_minor
  FROM allocations WHERE reversed_at IS NULL GROUP BY payment_id
) al ON al.payment_id = p.id
LEFT JOIN (
  SELECT payment_id, SUM(amount_minor) AS refunded_minor
  FROM refunds GROUP BY payment_id
) rf ON rf.payment_id = p.id;

CREATE VIEW v_account_balances AS
SELECT
  a.id AS account_id,
  a.org_id,
  a.code,
  a.name,
  a.type,
  a.normal_balance,
  COALESCE(SUM(jl.debit_minor) FILTER (WHERE je.status = 'posted'), 0) AS debit_minor,
  COALESCE(SUM(jl.credit_minor) FILTER (WHERE je.status = 'posted'), 0) AS credit_minor,
  COALESCE(SUM(jl.debit_minor) FILTER (WHERE je.status = 'posted'), 0)
    - COALESCE(SUM(jl.credit_minor) FILTER (WHERE je.status = 'posted'), 0) AS signed_balance_minor
FROM accounts a
LEFT JOIN journal_lines jl ON jl.account_id = a.id
LEFT JOIN journal_entries je ON je.id = jl.journal_id
GROUP BY a.id, a.org_id, a.code, a.name, a.type, a.normal_balance;

-- ---------------------------------------------------------------------------
-- Trigger functions
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION fn_invoice_issued_immutable() RETURNS trigger AS $$
BEGIN
  IF OLD.status <> 'draft' THEN
    IF NEW.org_id IS DISTINCT FROM OLD.org_id
       OR NEW.number IS DISTINCT FROM OLD.number
       OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
       OR NEW.issue_date IS DISTINCT FROM OLD.issue_date
       OR NEW.due_date IS DISTINCT FROM OLD.due_date
       OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.subtotal_minor IS DISTINCT FROM OLD.subtotal_minor
       OR NEW.tax_minor IS DISTINCT FROM OLD.tax_minor
       OR NEW.total_minor IS DISTINCT FROM OLD.total_minor THEN
      RAISE EXCEPTION 'invoice_immutable: issued invoices cannot be financially modified';
    END IF;
    IF OLD.status = 'cancelled' AND NEW.status <> 'cancelled' THEN
      RAISE EXCEPTION 'invalid_transition: cancelled invoice is final';
    END IF;
    IF OLD.status = 'issued' AND NEW.status = 'draft' THEN
      RAISE EXCEPTION 'invalid_transition: issued invoice cannot return to draft';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_invoice_issued_immutable
BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION fn_invoice_issued_immutable();

CREATE OR REPLACE FUNCTION fn_invoice_issued_lines_immutable() RETURNS trigger AS $$
DECLARE
  s TEXT;
BEGIN
  SELECT status INTO s FROM invoices WHERE id = OLD.invoice_id;
  IF s <> 'draft' THEN
    RAISE EXCEPTION 'invoice_immutable: issued invoice lines cannot be modified or deleted';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_invoice_issued_lines_update
BEFORE UPDATE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION fn_invoice_issued_lines_immutable();
CREATE TRIGGER trg_invoice_issued_lines_delete
BEFORE DELETE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION fn_invoice_issued_lines_immutable();

CREATE OR REPLACE FUNCTION fn_invoice_delete_guard() RETURNS trigger AS $$
BEGIN
  IF OLD.status <> 'draft' THEN
    RAISE EXCEPTION 'invoice_immutable: issued invoices cannot be deleted';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_invoice_delete_guard
BEFORE DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION fn_invoice_delete_guard();

CREATE OR REPLACE FUNCTION fn_allocation_insert_guard() RETURNS trigger AS $$
DECLARE
  p_org TEXT; p_amount BIGINT; p_currency TEXT; p_status TEXT;
  i_org TEXT; i_status TEXT; i_currency TEXT; i_total BIGINT;
  used BIGINT; refunded BIGINT; adjusted BIGINT; allocated_to_invoice BIGINT;
BEGIN
  SELECT org_id, amount_minor, currency, status INTO p_org, p_amount, p_currency, p_status
  FROM payments WHERE id = NEW.payment_id;
  SELECT org_id, status, currency, total_minor INTO i_org, i_status, i_currency, i_total
  FROM invoices WHERE id = NEW.invoice_id;

  IF p_org IS DISTINCT FROM NEW.org_id THEN
    RAISE EXCEPTION 'tenant_mismatch: payment belongs to another organization';
  END IF;
  IF i_org IS DISTINCT FROM NEW.org_id THEN
    RAISE EXCEPTION 'tenant_mismatch: invoice belongs to another organization';
  END IF;
  IF p_status = 'reversed' THEN
    RAISE EXCEPTION 'payment_not_allocatable: payment has been reversed';
  END IF;
  IF i_status <> 'issued' THEN
    RAISE EXCEPTION 'invoice_not_allocatable: invoice is not issued';
  END IF;
  IF p_currency <> i_currency THEN
    RAISE EXCEPTION 'currency_mismatch: payment and invoice currencies differ';
  END IF;

  SELECT COALESCE(SUM(amount_minor), 0) INTO used FROM allocations
  WHERE payment_id = NEW.payment_id AND reversed_at IS NULL;
  SELECT COALESCE(SUM(amount_minor), 0) INTO refunded FROM refunds WHERE payment_id = NEW.payment_id;
  IF NEW.amount_minor + used + refunded > p_amount THEN
    RAISE EXCEPTION 'payment_over_allocated: allocation exceeds available payment amount';
  END IF;

  SELECT COALESCE(SUM(amount_minor), 0) INTO adjusted FROM invoice_adjustments
  WHERE invoice_id = NEW.invoice_id AND reversed_at IS NULL;
  SELECT COALESCE(SUM(amount_minor), 0) INTO allocated_to_invoice FROM allocations
  WHERE invoice_id = NEW.invoice_id AND reversed_at IS NULL;
  IF NEW.amount_minor > i_total - adjusted - allocated_to_invoice THEN
    RAISE EXCEPTION 'invoice_over_allocated: allocation exceeds invoice outstanding amount';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_allocation_insert_guard
BEFORE INSERT ON allocations FOR EACH ROW EXECUTE FUNCTION fn_allocation_insert_guard();

CREATE OR REPLACE FUNCTION fn_allocation_update_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.amount_minor <> OLD.amount_minor
     OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
     OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'allocation_immutable: allocations can only be reversed, not edited';
  END IF;
  IF OLD.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'allocation_immutable: allocation is already reversed';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_allocation_update_guard
BEFORE UPDATE ON allocations FOR EACH ROW EXECUTE FUNCTION fn_allocation_update_guard();

CREATE OR REPLACE FUNCTION fn_allocation_delete_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'allocation_immutable: allocations cannot be deleted';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_allocation_delete_guard
BEFORE DELETE ON allocations FOR EACH ROW EXECUTE FUNCTION fn_allocation_delete_guard();

CREATE OR REPLACE FUNCTION fn_refund_guard() RETURNS trigger AS $$
DECLARE
  p_org TEXT; p_amount BIGINT; p_status TEXT;
  used BIGINT; refunded BIGINT;
BEGIN
  SELECT org_id, amount_minor, status INTO p_org, p_amount, p_status
  FROM payments WHERE id = NEW.payment_id;
  IF p_org IS DISTINCT FROM NEW.org_id THEN
    RAISE EXCEPTION 'tenant_mismatch: payment belongs to another organization';
  END IF;
  IF p_status = 'reversed' THEN
    RAISE EXCEPTION 'payment_not_refundable: payment has been reversed';
  END IF;
  SELECT COALESCE(SUM(amount_minor), 0) INTO used FROM allocations
  WHERE payment_id = NEW.payment_id AND reversed_at IS NULL;
  SELECT COALESCE(SUM(amount_minor), 0) INTO refunded FROM refunds WHERE payment_id = NEW.payment_id;
  IF NEW.amount_minor + refunded + used > p_amount THEN
    RAISE EXCEPTION 'refund_exceeds_unallocated: refund exceeds unallocated funds';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_refund_guard
BEFORE INSERT ON refunds FOR EACH ROW EXECUTE FUNCTION fn_refund_guard();

CREATE OR REPLACE FUNCTION fn_refund_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'refund_immutable: refunds cannot be edited or deleted';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_refund_update_guard
BEFORE UPDATE ON refunds FOR EACH ROW EXECUTE FUNCTION fn_refund_immutable();
CREATE TRIGGER trg_refund_delete_guard
BEFORE DELETE ON refunds FOR EACH ROW EXECUTE FUNCTION fn_refund_immutable();

CREATE OR REPLACE FUNCTION fn_adjustment_guard() RETURNS trigger AS $$
DECLARE
  i_org TEXT; i_status TEXT; i_total BIGINT;
  adjusted BIGINT; allocated BIGINT;
BEGIN
  SELECT org_id, status, total_minor INTO i_org, i_status, i_total FROM invoices WHERE id = NEW.invoice_id;
  IF i_org IS DISTINCT FROM NEW.org_id THEN
    RAISE EXCEPTION 'tenant_mismatch: invoice belongs to another organization';
  END IF;
  IF i_status <> 'issued' THEN
    RAISE EXCEPTION 'invoice_not_adjustable: invoice is not issued';
  END IF;
  SELECT COALESCE(SUM(amount_minor), 0) INTO adjusted FROM invoice_adjustments
  WHERE invoice_id = NEW.invoice_id AND reversed_at IS NULL;
  SELECT COALESCE(SUM(amount_minor), 0) INTO allocated FROM allocations
  WHERE invoice_id = NEW.invoice_id AND reversed_at IS NULL;
  IF NEW.amount_minor > i_total - adjusted - allocated THEN
    RAISE EXCEPTION 'adjustment_exceeds_outstanding: adjustment exceeds outstanding balance';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_adjustment_guard
BEFORE INSERT ON invoice_adjustments FOR EACH ROW EXECUTE FUNCTION fn_adjustment_guard();

CREATE OR REPLACE FUNCTION fn_adjustment_update_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.amount_minor <> OLD.amount_minor
     OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.journal_id IS DISTINCT FROM OLD.journal_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'adjustment_immutable: adjustments can only be reversed, not edited';
  END IF;
  IF OLD.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'adjustment_immutable: adjustment is already reversed';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_adjustment_update_guard
BEFORE UPDATE ON invoice_adjustments FOR EACH ROW EXECUTE FUNCTION fn_adjustment_update_guard();

CREATE OR REPLACE FUNCTION fn_adjustment_delete_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'adjustment_immutable: adjustments cannot be deleted';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_adjustment_delete_guard
BEFORE DELETE ON invoice_adjustments FOR EACH ROW EXECUTE FUNCTION fn_adjustment_delete_guard();

CREATE OR REPLACE FUNCTION fn_journal_line_insert_guard() RETURNS trigger AS $$
DECLARE
  j_org TEXT; j_status TEXT; j_currency TEXT; base TEXT; a_org TEXT;
BEGIN
  SELECT org_id, status, currency INTO j_org, j_status, j_currency FROM journal_entries WHERE id = NEW.journal_id;
  SELECT org_id INTO a_org FROM accounts WHERE id = NEW.account_id;
  SELECT base_currency INTO base FROM organizations WHERE id = NEW.org_id;
  IF j_org IS DISTINCT FROM NEW.org_id THEN
    RAISE EXCEPTION 'tenant_mismatch: journal belongs to another organization';
  END IF;
  IF a_org IS DISTINCT FROM NEW.org_id THEN
    RAISE EXCEPTION 'tenant_mismatch: account belongs to another organization';
  END IF;
  IF j_status <> 'draft' THEN
    RAISE EXCEPTION 'journal_immutable: lines cannot be added to a posted journal';
  END IF;
  IF j_currency <> base THEN
    RAISE EXCEPTION 'currency_mismatch: journal currency does not match functional currency';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_journal_line_insert_guard
BEFORE INSERT ON journal_lines FOR EACH ROW EXECUTE FUNCTION fn_journal_line_insert_guard();

CREATE OR REPLACE FUNCTION fn_journal_post_validation() RETURNS trigger AS $$
DECLARE
  n INTEGER; dr BIGINT; cr BIGINT; bad INTEGER; base TEXT;
BEGIN
  IF NEW.status = 'posted' AND OLD.status <> 'posted' THEN
    SELECT COUNT(*), COALESCE(SUM(debit_minor),0), COALESCE(SUM(credit_minor),0)
      INTO n, dr, cr FROM journal_lines WHERE journal_id = NEW.id;
    IF n < 2 THEN
      RAISE EXCEPTION 'journal_unbalanced: at least two journal lines are required';
    END IF;
    IF dr <> cr THEN
      RAISE EXCEPTION 'journal_unbalanced: total debits must equal total credits';
    END IF;
    IF NEW.total_debit_minor <> dr OR NEW.total_credit_minor <> cr THEN
      RAISE EXCEPTION 'journal_unbalanced: journal totals do not match journal lines';
    END IF;
    IF dr = 0 THEN
      RAISE EXCEPTION 'journal_unbalanced: journal must have a non-zero value';
    END IF;
    SELECT base_currency INTO base FROM organizations WHERE id = NEW.org_id;
    IF NEW.currency <> base THEN
      RAISE EXCEPTION 'currency_mismatch: journal currency does not match functional currency';
    END IF;
    SELECT COUNT(*) INTO bad FROM journal_lines WHERE journal_id = NEW.id AND org_id <> NEW.org_id;
    IF bad > 0 THEN
      RAISE EXCEPTION 'tenant_mismatch: journal lines cross organization boundary';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_journal_post_validation
BEFORE UPDATE OF status ON journal_entries FOR EACH ROW EXECUTE FUNCTION fn_journal_post_validation();

CREATE OR REPLACE FUNCTION fn_journal_posted_immutable() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'posted' THEN
    IF NEW.org_id IS DISTINCT FROM OLD.org_id
       OR NEW.number IS DISTINCT FROM OLD.number
       OR NEW.entry_date IS DISTINCT FROM OLD.entry_date
       OR NEW.memo IS DISTINCT FROM OLD.memo
       OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.total_debit_minor IS DISTINCT FROM OLD.total_debit_minor
       OR NEW.total_credit_minor IS DISTINCT FROM OLD.total_credit_minor
       OR NEW.source_type IS DISTINCT FROM OLD.source_type
       OR NEW.source_id IS DISTINCT FROM OLD.source_id
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.posted_at IS DISTINCT FROM OLD.posted_at
       OR NEW.reversal_of IS DISTINCT FROM OLD.reversal_of
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'journal_immutable: posted journals cannot be modified';
    END IF;
    IF OLD.reversed_by_journal_id IS NOT NULL
       AND NEW.reversed_by_journal_id IS DISTINCT FROM OLD.reversed_by_journal_id THEN
      RAISE EXCEPTION 'journal_immutable: reversal link is final';
    END IF;
    IF NEW.reversed_by_journal_id IS NOT NULL THEN
      IF NEW.reversed_by_journal_id = OLD.id THEN
        RAISE EXCEPTION 'journal_invalid_reversal: journal cannot reverse itself';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM journal_entries r
        WHERE r.id = NEW.reversed_by_journal_id AND r.status = 'posted' AND r.reversal_of = NEW.id
      ) THEN
        RAISE EXCEPTION 'journal_invalid_reversal: reversal journal is not a posted reversal of this journal';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_journal_posted_immutable
BEFORE UPDATE ON journal_entries FOR EACH ROW EXECUTE FUNCTION fn_journal_posted_immutable();

CREATE OR REPLACE FUNCTION fn_journal_delete_guard() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'posted' THEN
    RAISE EXCEPTION 'journal_immutable: posted journals cannot be deleted';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_journal_delete_guard
BEFORE DELETE ON journal_entries FOR EACH ROW EXECUTE FUNCTION fn_journal_delete_guard();

CREATE OR REPLACE FUNCTION fn_journal_lines_immutable() RETURNS trigger AS $$
DECLARE s TEXT;
BEGIN
  SELECT status INTO s FROM journal_entries WHERE id = OLD.journal_id;
  IF s = 'posted' THEN
    RAISE EXCEPTION 'journal_immutable: posted journal lines cannot be modified or deleted';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_journal_lines_update_guard
BEFORE UPDATE ON journal_lines FOR EACH ROW EXECUTE FUNCTION fn_journal_lines_immutable();
CREATE TRIGGER trg_journal_lines_delete_guard
BEFORE DELETE ON journal_lines FOR EACH ROW EXECUTE FUNCTION fn_journal_lines_immutable();

CREATE OR REPLACE FUNCTION fn_payment_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR (OLD.customer_id IS NOT NULL AND NEW.customer_id IS DISTINCT FROM OLD.customer_id)
     OR NEW.received_at IS DISTINCT FROM OLD.received_at
     OR NEW.source IS DISTINCT FROM OLD.source
     OR NEW.external_id IS DISTINCT FROM OLD.external_id
     OR NEW.provider IS DISTINCT FROM OLD.provider
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'payment_immutable: core payment fields cannot be modified';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_payment_immutable_fields
BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION fn_payment_immutable();

CREATE OR REPLACE FUNCTION fn_statement_matched_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'matched' AND OLD.status <> 'matched' THEN
    IF NOT EXISTS (
      SELECT 1 FROM reconciliation_attempts
      WHERE statement_transaction_id = NEW.id AND status = 'confirmed'
    ) THEN
      RAISE EXCEPTION 'reconciliation_required: statement cannot be matched without a confirmed reconciliation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_statement_matched_guard
BEFORE UPDATE OF status ON statement_transactions FOR EACH ROW EXECUTE FUNCTION fn_statement_matched_guard();

CREATE OR REPLACE FUNCTION fn_recon_attempt_immutable() RETURNS trigger AS $$
BEGIN
  IF OLD.status <> 'confirmed' THEN
    RAISE EXCEPTION 'reconciliation_immutable: decided reconciliation attempts cannot be modified';
  END IF;
  IF NEW.status <> 'reversed'
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.statement_transaction_id IS DISTINCT FROM OLD.statement_transaction_id
     OR NEW.total_amount_minor IS DISTINCT FROM OLD.total_amount_minor
     OR NEW.score IS DISTINCT FROM OLD.score
     OR NEW.reversed_at IS NULL THEN
    RAISE EXCEPTION 'reconciliation_immutable: confirmed reconciliations can only be reversed';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_recon_attempt_decision_immutable
BEFORE UPDATE ON reconciliation_attempts FOR EACH ROW EXECUTE FUNCTION fn_recon_attempt_immutable();

CREATE OR REPLACE FUNCTION fn_recon_match_guard() RETURNS trigger AS $$
DECLARE a_org TEXT; p_org TEXT;
BEGIN
  SELECT org_id INTO a_org FROM reconciliation_attempts WHERE id = NEW.attempt_id;
  SELECT org_id INTO p_org FROM payments WHERE id = NEW.payment_id;
  IF a_org IS DISTINCT FROM NEW.org_id THEN
    RAISE EXCEPTION 'tenant_mismatch: reconciliation attempt belongs to another organization';
  END IF;
  IF p_org IS DISTINCT FROM NEW.org_id THEN
    RAISE EXCEPTION 'tenant_mismatch: payment belongs to another organization';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_recon_match_guard
BEFORE INSERT ON reconciliation_matches FOR EACH ROW EXECUTE FUNCTION fn_recon_match_guard();

CREATE OR REPLACE FUNCTION fn_recon_match_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'reconciliation_immutable: reconciliation matches cannot be modified or deleted';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_recon_match_update_guard
BEFORE UPDATE ON reconciliation_matches FOR EACH ROW EXECUTE FUNCTION fn_recon_match_immutable();
CREATE TRIGGER trg_recon_match_delete_guard
BEFORE DELETE ON reconciliation_matches FOR EACH ROW EXECUTE FUNCTION fn_recon_match_immutable();

CREATE OR REPLACE FUNCTION fn_audit_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_immutable: audit events are append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_update_guard
BEFORE UPDATE ON audit_events FOR EACH ROW EXECUTE FUNCTION fn_audit_immutable();
CREATE TRIGGER trg_audit_delete_guard
BEFORE DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION fn_audit_immutable();

CREATE OR REPLACE FUNCTION fn_invoice_tenant_guard() RETURNS trigger AS $$
DECLARE c_org TEXT;
BEGIN
  SELECT org_id INTO c_org FROM customers WHERE id = NEW.customer_id;
  IF c_org IS DISTINCT FROM NEW.org_id THEN
    RAISE EXCEPTION 'tenant_mismatch: customer belongs to another organization';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_invoice_tenant_guard
BEFORE INSERT ON invoices FOR EACH ROW EXECUTE FUNCTION fn_invoice_tenant_guard();

CREATE OR REPLACE FUNCTION fn_invoice_line_tenant_guard() RETURNS trigger AS $$
DECLARE i_org TEXT;
BEGIN
  SELECT org_id INTO i_org FROM invoices WHERE id = NEW.invoice_id;
  IF i_org IS DISTINCT FROM NEW.org_id THEN
    RAISE EXCEPTION 'tenant_mismatch: invoice belongs to another organization';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_invoice_line_tenant_guard
BEFORE INSERT ON invoice_lines FOR EACH ROW EXECUTE FUNCTION fn_invoice_line_tenant_guard();

CREATE OR REPLACE FUNCTION fn_payment_tenant_guard() RETURNS trigger AS $$
DECLARE c_org TEXT;
BEGIN
  IF NEW.customer_id IS NOT NULL THEN
    SELECT org_id INTO c_org FROM customers WHERE id = NEW.customer_id;
    IF c_org IS DISTINCT FROM NEW.org_id THEN
      RAISE EXCEPTION 'tenant_mismatch: customer belongs to another organization';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_payment_tenant_guard
BEFORE INSERT ON payments FOR EACH ROW EXECUTE FUNCTION fn_payment_tenant_guard();
