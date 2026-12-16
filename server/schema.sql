PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS app_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenant_memberships (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'accountant', 'viewer')),
  PRIMARY KEY (tenant_id, user_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (user_id) REFERENCES app_users(id)
);

CREATE TABLE IF NOT EXISTS fiscal_periods (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  starts_on TEXT NOT NULL,
  ends_on TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  PRIMARY KEY (tenant_id, id),
  CHECK (starts_on <= ends_on),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
);

CREATE TABLE IF NOT EXISTS accounts (
  tenant_id TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('asset', 'liability', 'income', 'expense', 'tax')),
  account_class INTEGER NOT NULL DEFAULT 0 CHECK (account_class BETWEEN 0 AND 9),
  account_role TEXT NOT NULL DEFAULT 'general' CHECK (account_role IN ('general', 'receivable', 'payable')),
  group_name TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 1 CHECK (is_sample IN (0, 1)),
  CHECK ((account_role != 'receivable' OR account_type = 'asset') AND (account_role != 'payable' OR account_type = 'liability')),
  PRIMARY KEY (tenant_id, code),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
);

CREATE TABLE IF NOT EXISTS payment_methods (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  label TEXT NOT NULL,
  booking_symbol TEXT NOT NULL,
  counterparty_account_code TEXT NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, label),
  CHECK (length(booking_symbol) BETWEEN 1 AND 12),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (tenant_id, counterparty_account_code) REFERENCES accounts(tenant_id, code)
);

CREATE TABLE IF NOT EXISTS tax_codes (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  label TEXT NOT NULL,
  rate_percent INTEGER NOT NULL CHECK (rate_percent IN (0, 10, 13, 20)),
  purchase_tax_account_code TEXT,
  sales_tax_account_code TEXT,
  PRIMARY KEY (tenant_id, id),
  CHECK (
    (rate_percent = 0 AND purchase_tax_account_code IS NULL AND sales_tax_account_code IS NULL)
    OR (rate_percent > 0 AND purchase_tax_account_code IS NOT NULL AND sales_tax_account_code IS NOT NULL)
  ),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (tenant_id, purchase_tax_account_code) REFERENCES accounts(tenant_id, code),
  FOREIGN KEY (tenant_id, sales_tax_account_code) REFERENCES accounts(tenant_id, code)
);

CREATE TABLE IF NOT EXISTS vouchers (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  voucher_number TEXT NOT NULL,
  booking_date TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, voucher_number),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (created_by) REFERENCES app_users(id)
);

CREATE TABLE IF NOT EXISTS voucher_sequences (
  tenant_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  next_number INTEGER NOT NULL CHECK (next_number > 0),
  PRIMARY KEY (tenant_id, year),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
);

CREATE TABLE IF NOT EXISTS journal_entries (
  tenant_id TEXT NOT NULL,
  id TEXT NOT NULL,
  voucher_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  description TEXT NOT NULL,
  booking_type TEXT NOT NULL CHECK (booking_type IN ('purchase', 'sale')),
  payment_method_id TEXT,
  booking_symbol TEXT NOT NULL DEFAULT '',
  tax_code_id TEXT NOT NULL,
  net_cents INTEGER NOT NULL CHECK (net_cents > 0),
  tax_cents INTEGER NOT NULL CHECK (tax_cents >= 0),
  gross_cents INTEGER NOT NULL CHECK (gross_cents = net_cents + tax_cents),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, voucher_id),
  FOREIGN KEY (tenant_id, voucher_id) REFERENCES vouchers(tenant_id, id),
  FOREIGN KEY (tenant_id, period_id) REFERENCES fiscal_periods(tenant_id, id),
  FOREIGN KEY (tenant_id, payment_method_id) REFERENCES payment_methods(tenant_id, id),
  FOREIGN KEY (tenant_id, tax_code_id) REFERENCES tax_codes(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS journal_lines (
  tenant_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  line_number INTEGER NOT NULL CHECK (line_number > 0),
  account_code TEXT NOT NULL,
  debit_cents INTEGER NOT NULL DEFAULT 0 CHECK (debit_cents >= 0),
  credit_cents INTEGER NOT NULL DEFAULT 0 CHECK (credit_cents >= 0),
  PRIMARY KEY (tenant_id, entry_id, line_number),
  CHECK ((debit_cents > 0 AND credit_cents = 0) OR (credit_cents > 0 AND debit_cents = 0)),
  FOREIGN KEY (tenant_id, entry_id) REFERENCES journal_entries(tenant_id, id),
  FOREIGN KEY (tenant_id, account_code) REFERENCES accounts(tenant_id, code)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES app_users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tenant_feedback (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  message TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (user_id) REFERENCES app_users(id)
);

CREATE INDEX IF NOT EXISTS journal_entries_tenant_period_date
  ON journal_entries(tenant_id, period_id);
CREATE INDEX IF NOT EXISTS vouchers_tenant_date
  ON vouchers(tenant_id, booking_date DESC);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS tenant_feedback_tenant_created
  ON tenant_feedback(tenant_id, created_at DESC);

CREATE TRIGGER IF NOT EXISTS vouchers_no_update
BEFORE UPDATE ON vouchers BEGIN
  SELECT RAISE(ABORT, 'Posted vouchers are immutable');
END;
CREATE TRIGGER IF NOT EXISTS vouchers_no_delete
BEFORE DELETE ON vouchers BEGIN
  SELECT RAISE(ABORT, 'Posted vouchers are immutable');
END;
CREATE TRIGGER IF NOT EXISTS journal_entries_no_update
BEFORE UPDATE ON journal_entries BEGIN
  SELECT RAISE(ABORT, 'Posted journal entries are immutable');
END;
CREATE TRIGGER IF NOT EXISTS journal_entries_no_delete
BEFORE DELETE ON journal_entries BEGIN
  SELECT RAISE(ABORT, 'Posted journal entries are immutable');
END;
CREATE TRIGGER IF NOT EXISTS journal_lines_no_update
BEFORE UPDATE ON journal_lines BEGIN
  SELECT RAISE(ABORT, 'Posted journal lines are immutable');
END;
CREATE TRIGGER IF NOT EXISTS journal_lines_no_delete
BEFORE DELETE ON journal_lines BEGIN
  SELECT RAISE(ABORT, 'Posted journal lines are immutable');
END;

CREATE TRIGGER IF NOT EXISTS journal_entries_payment_method_matches_tenant
BEFORE INSERT ON journal_entries
WHEN NEW.payment_method_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM payment_methods
  WHERE tenant_id = NEW.tenant_id AND id = NEW.payment_method_id
)
BEGIN
  SELECT RAISE(ABORT, 'Payment method must belong to the same tenant');
END;
