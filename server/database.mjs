import { createHmac, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  createAccount,
  createAccounts,
  createJournalEntry,
  createPaymentMethod,
  filterJournalEntries,
  LedgerError,
  sampleAccounts,
  samplePaymentMethods,
  sampleTaxCodes,
} from "../public/src/ledger.js";

export function openDatabase(path, email) {
  if (path !== ":memory:") mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  ensureColumn(db, "accounts", "account_role", "TEXT NOT NULL DEFAULT 'general'");
  ensureColumn(db, "accounts", "account_class", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "journal_entries", "payment_method_id", "TEXT");
  ensureColumn(db, "journal_entries", "booking_symbol", "TEXT NOT NULL DEFAULT ''");
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  const legacyFeedback = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tenant_feedback'").get();
  if (legacyFeedback) {
    db.exec(`
      INSERT OR IGNORE INTO feedback_items (id, tenant_id, user_id, message, created_at)
      SELECT id, tenant_id, user_id, message, created_at FROM tenant_feedback;
      DROP TABLE tenant_feedback;
    `);
  }
  seedDatabase(db, email);
  return db;
}

function ensureColumn(db, table, column, definition) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!exists) return;
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((item) => item.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function seedDatabase(db, email) {
  const userId = "local-user";
  const year = new Date().getFullYear();
  const insertUser = db.prepare(`
    INSERT INTO app_users (id, email, display_name) VALUES (?, ?, 'Lokaler Benutzer')
    ON CONFLICT(id) DO UPDATE SET email = excluded.email
  `);
  insertUser.run(userId, email);

  const tenants = [
    { id: "tenant-muster", name: "Musterunternehmen GmbH" },
    { id: "tenant-alpenblick", name: "Alpenblick Handel OG" },
  ];
  const insertTenant = db.prepare("INSERT OR IGNORE INTO tenants (id, name) VALUES (?, ?)");
  const insertMembership = db.prepare(`
    INSERT OR IGNORE INTO tenant_memberships (tenant_id, user_id, role) VALUES (?, ?, 'admin')
  `);
  const insertPeriod = db.prepare(`
    INSERT OR IGNORE INTO fiscal_periods (tenant_id, id, starts_on, ends_on, status)
    VALUES (?, ?, ?, ?, 'open')
  `);
  const insertAccount = db.prepare(`
    INSERT OR IGNORE INTO accounts
      (tenant_id, code, name, account_type, account_class, account_role, group_name, is_sample)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)
  `);
  const updateSampleAccount = db.prepare(`
    UPDATE accounts SET name = ?, account_type = ?, account_class = ?, account_role = ?, group_name = ?
    WHERE tenant_id = ? AND code = ? AND is_sample = 1
      AND NOT EXISTS (
        SELECT 1 FROM journal_lines
        WHERE journal_lines.tenant_id = accounts.tenant_id AND journal_lines.account_code = accounts.code
      )
  `);
  const updateSampleRole = db.prepare(`
    UPDATE accounts SET account_role = ?
    WHERE tenant_id = ? AND code = ? AND is_sample = 1 AND account_role = 'general'
  `);
  const updateAccountClass = db.prepare(`
    UPDATE accounts SET account_class = CAST(substr(code, 1, 1) AS INTEGER)
    WHERE tenant_id = ? AND code GLOB '[0-9]*'
  `);
  const insertPaymentMethod = db.prepare(`
    INSERT OR IGNORE INTO payment_methods
      (tenant_id, id, label, booking_symbol, counterparty_account_code)
    VALUES (?, ?, ?, ?, ?)
  `);
  const updateDefaultPaymentMethod = db.prepare(`
    UPDATE payment_methods SET booking_symbol = ?, counterparty_account_code = ?
    WHERE tenant_id = ? AND id = ? AND label = ? AND booking_symbol = ? AND counterparty_account_code = ?
  `);
  const insertTaxCode = db.prepare(`
    INSERT OR IGNORE INTO tax_codes
      (tenant_id, id, label, rate_percent, purchase_tax_account_code, sales_tax_account_code)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const updateDefaultTaxCode = db.prepare(`
    UPDATE tax_codes
    SET purchase_tax_account_code = ?, sales_tax_account_code = ?
    WHERE tenant_id = ? AND id = ? AND label = ?
      AND purchase_tax_account_code = ? AND sales_tax_account_code = ?
  `);

  for (const tenant of tenants) {
    insertTenant.run(tenant.id, tenant.name);
    insertMembership.run(tenant.id, userId);
    insertPeriod.run(tenant.id, `FY-${year}`, `${year}-01-01`, `${year}-12-31`);
    for (const account of sampleAccounts) {
      updateSampleAccount.run(
        account.name,
        account.type,
        account.accountClass,
        account.role ?? "general",
        account.group,
        tenant.id,
        account.id,
      );
      insertAccount.run(
        tenant.id,
        account.id,
        account.name,
        account.type,
        account.accountClass,
        account.role ?? "general",
        account.group,
      );
      if (account.role) updateSampleRole.run(account.role, tenant.id, account.id);
    }
    updateAccountClass.run(tenant.id);
    for (const method of samplePaymentMethods) {
      insertPaymentMethod.run(tenant.id, method.id, method.label, method.bookingSymbol, method.counterpartyAccountId);
      const oldCounterpartyAccountId = { cash: "1000", bank: "1200" }[method.id];
      if (oldCounterpartyAccountId) {
        updateDefaultPaymentMethod.run(
          method.bookingSymbol,
          method.counterpartyAccountId,
          tenant.id,
          method.id,
          method.label,
          method.bookingSymbol,
          oldCounterpartyAccountId,
        );
      }
    }
    for (const taxCode of sampleTaxCodes) {
      insertTaxCode.run(
        tenant.id,
        taxCode.id,
        taxCode.label,
        taxCode.ratePercent,
        taxCode.purchaseTaxAccountCode,
        taxCode.salesTaxAccountCode,
      );
      const oldAccounts = { AT13: ["2501", "3501"], AT10: ["2502", "3502"] }[taxCode.id];
      if (oldAccounts) {
        updateDefaultTaxCode.run(
          taxCode.purchaseTaxAccountCode,
          taxCode.salesTaxAccountCode,
          tenant.id,
          taxCode.id,
          taxCode.label,
          oldAccounts[0],
          oldAccounts[1],
        );
      }
    }
  }
}

export function listTenants(db, userId) {
  return db.prepare(`
    SELECT t.id, t.name, m.role
    FROM tenants t
    JOIN tenant_memberships m ON m.tenant_id = t.id
    WHERE m.user_id = ?
    ORDER BY t.name
  `).all(userId);
}

export function hasTenantAccess(db, userId, tenantId) {
  return Boolean(db.prepare(`
    SELECT 1 FROM tenant_memberships WHERE user_id = ? AND tenant_id = ?
  `).get(userId, tenantId));
}

export function hasOpenFiscalPeriod(db, tenantId, date) {
  return Boolean(db.prepare(`
    SELECT 1 FROM fiscal_periods
    WHERE tenant_id = ? AND starts_on <= ? AND ends_on >= ? AND status = 'open'
  `).get(tenantId, date, date));
}

export function getCurrentFiscalYear(db, tenantId) {
  const today = new Date().toISOString().slice(0, 10);
  const period = db.prepare(`
    SELECT id, starts_on AS startsOn FROM fiscal_periods
    WHERE tenant_id = ? AND starts_on <= ? AND ends_on >= ?
    ORDER BY starts_on DESC LIMIT 1
  `).get(tenantId, today, today);
  const year = Number(period?.startsOn?.slice(0, 4) ?? String(period?.id ?? "").match(/\d{4}/)?.[0]);
  return Number.isInteger(year) && year >= 1900 ? year : new Date().getFullYear();
}

export function saveFeedbackItem(db, tenantId, userId, rawMessage) {
  if (!hasTenantAccess(db, userId, tenantId)) {
    throw new LedgerError("Mandant nicht gefunden.");
  }
  const message = String(rawMessage ?? "").trim();
  if (!message || message.length > 2000) throw new LedgerError("Feedback muss zwischen 1 und 2.000 Zeichen lang sein.");
  const id = randomUUID();
  db.prepare("INSERT INTO feedback_items (id, tenant_id, user_id, message) VALUES (?, ?, ?, ?)")
    .run(id, tenantId, userId, message);
  return { id, message };
}

export function listFeedbackItems(db, tenantId, userId) {
  const membership = db.prepare(`
    SELECT role FROM tenant_memberships WHERE tenant_id = ? AND user_id = ?
  `).get(tenantId, userId);
  if (!membership || membership.role !== "admin") {
    throw Object.assign(new LedgerError("Nur Mandanten-Admins können Feedback ansehen."), { status: 403 });
  }
  return db.prepare(`
    SELECT f.id, f.message, f.created_at AS createdAt
    FROM feedback_items f
    WHERE f.tenant_id = ?
    ORDER BY f.created_at DESC, f.id DESC
  `).all(tenantId);
}

export function listAccounts(db, tenantId) {
  return db.prepare(`
    SELECT code AS id, name, account_type AS type, account_class AS accountClass,
      account_role AS role, group_name AS "group", is_sample AS isSample
    FROM accounts WHERE tenant_id = ? ORDER BY code
  `).all(tenantId).map((account) => ({ ...account, isSample: Boolean(account.isSample) }));
}

export function deleteTenantAccount(db, tenantId, accountCode) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const account = db.prepare("SELECT 1 FROM accounts WHERE tenant_id = ? AND code = ?")
      .get(tenantId, accountCode);
    if (!account) throw Object.assign(new LedgerError("Konto nicht gefunden."), { status: 404 });

    const hasBookings = db.prepare(`
      SELECT 1 FROM journal_lines WHERE tenant_id = ? AND account_code = ? LIMIT 1
    `).get(tenantId, accountCode);
    const hasTaxMapping = db.prepare(`
      SELECT 1 FROM tax_codes WHERE tenant_id = ?
        AND (purchase_tax_account_code = ? OR sales_tax_account_code = ?) LIMIT 1
    `).get(tenantId, accountCode, accountCode);
    const hasPaymentMapping = db.prepare(`
      SELECT 1 FROM payment_methods WHERE tenant_id = ? AND counterparty_account_code = ? LIMIT 1
    `).get(tenantId, accountCode);
    if (hasBookings || hasTaxMapping || hasPaymentMapping) {
      throw Object.assign(new LedgerError("Konto kann nicht gelöscht werden, da bereits Buchungen oder Zuordnungen bestehen."), { status: 409 });
    }

    db.prepare("DELETE FROM accounts WHERE tenant_id = ? AND code = ?").run(tenantId, accountCode);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function deleteTenantJournal(db, tenantId) {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`
      DROP TRIGGER IF EXISTS journal_lines_no_delete;
      DROP TRIGGER IF EXISTS journal_entries_no_delete;
      DROP TRIGGER IF EXISTS vouchers_no_delete;
    `);
    const lines = db.prepare("DELETE FROM journal_lines WHERE tenant_id = ?").run(tenantId).changes;
    const entries = db.prepare("DELETE FROM journal_entries WHERE tenant_id = ?").run(tenantId).changes;
    const vouchers = db.prepare("DELETE FROM vouchers WHERE tenant_id = ?").run(tenantId).changes;
    db.exec(`
      CREATE TRIGGER vouchers_no_delete
      BEFORE DELETE ON vouchers BEGIN
        SELECT RAISE(ABORT, 'Posted vouchers are immutable');
      END;
      CREATE TRIGGER journal_entries_no_delete
      BEFORE DELETE ON journal_entries BEGIN
        SELECT RAISE(ABORT, 'Posted journal entries are immutable');
      END;
      CREATE TRIGGER journal_lines_no_delete
      BEFORE DELETE ON journal_lines BEGIN
        SELECT RAISE(ABORT, 'Posted journal lines are immutable');
      END;
    `);
    db.exec("COMMIT");
    return { lines, entries, vouchers };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function listPaymentMethods(db, tenantId) {
  return db.prepare(`
    SELECT p.id, p.label, p.booking_symbol AS bookingSymbol,
      p.counterparty_account_code AS counterpartyAccountId, a.name AS counterpartyAccountName
    FROM payment_methods p
    JOIN accounts a ON a.tenant_id = p.tenant_id AND a.code = p.counterparty_account_code
    WHERE p.tenant_id = ? ORDER BY p.label
  `).all(tenantId);
}

export function savePaymentMethod(db, tenantId, input) {
  const method = createPaymentMethod(input);
  const account = db.prepare("SELECT 1 FROM accounts WHERE tenant_id = ? AND code = ?")
    .get(tenantId, method.counterpartyAccountId);
  if (!account) throw new LedgerError("Das Gegenkonto gehört nicht zu diesem Mandanten.");
  const id = String(input.id ?? "").trim() || randomUUID();
  if (input.id && !db.prepare("SELECT 1 FROM payment_methods WHERE tenant_id = ? AND id = ?").get(tenantId, id)) {
    throw new LedgerError("Die Zahlungsart gehört nicht zu diesem Mandanten.");
  }
  try {
    db.prepare(`
      INSERT INTO payment_methods (tenant_id, id, label, booking_symbol, counterparty_account_code)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id, id) DO UPDATE SET
        label = excluded.label,
        booking_symbol = excluded.booking_symbol,
        counterparty_account_code = excluded.counterparty_account_code
    `).run(tenantId, id, method.label, method.bookingSymbol, method.counterpartyAccountId);
  } catch (error) {
    if (String(error.message).includes("UNIQUE constraint failed")) {
      throw new LedgerError("Diese Zahlungsart gibt es in diesem Mandanten bereits.");
    }
    throw error;
  }
  return listPaymentMethods(db, tenantId).find((item) => item.id === id);
}

export function insertAccount(db, tenantId, input) {
  const account = createAccount(input);
  if (db.prepare("SELECT 1 FROM accounts WHERE tenant_id = ? AND code = ?").get(tenantId, account.id)) {
    throw new LedgerError("Diese Kontonummer gibt es in diesem Mandanten bereits.");
  }
  db.prepare(`
    INSERT INTO accounts (tenant_id, code, name, account_type, account_class, account_role, group_name, is_sample)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0)
  `).run(tenantId, account.id, account.name, account.type, account.accountClass, account.role, account.group);
  return { ...account, isSample: false };
}

export function insertAccounts(db, tenantId, inputs) {
  const accounts = createAccounts(inputs).map(({ id, ...account }) => ({ ...account, code: id }));
  db.exec("BEGIN IMMEDIATE");
  try {
    const saved = accounts.map((account) => insertAccount(db, tenantId, account));
    db.exec("COMMIT");
    return saved;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function listTaxCodes(db, tenantId) {
  return db.prepare(`
    SELECT id, label, rate_percent AS ratePercent,
      purchase_tax_account_code AS purchaseTaxAccountCode,
      sales_tax_account_code AS salesTaxAccountCode
    FROM tax_codes WHERE tenant_id = ? ORDER BY rate_percent DESC
  `).all(tenantId);
}

export function createPostedEntry(db, tenantId, userId, input) {
  const accountRows = db.prepare(`
    SELECT code AS id, name, account_type AS type, group_name AS "group"
    FROM accounts WHERE tenant_id = ?
  `).all(tenantId);
  const taxRows = db.prepare(`
    SELECT id, label, rate_percent AS ratePercent,
      purchase_tax_account_code AS purchaseTaxAccountCode,
      sales_tax_account_code AS salesTaxAccountCode
    FROM tax_codes WHERE tenant_id = ?
  `).all(tenantId);
  const paymentMethodId = String(input.paymentMethodId ?? "");
  const paymentMethod = db.prepare(`
    SELECT id, booking_symbol AS bookingSymbol
    FROM payment_methods WHERE tenant_id = ? AND id = ?
  `).get(tenantId, paymentMethodId);
  if (!paymentMethod) throw new LedgerError("Bitte wähle eine gültige Zahlungsart.");
  const entry = createJournalEntry(input, accountRows, taxRows);
  const year = Number(entry.date.slice(0, 4));
  const voucherId = randomUUID();
  const entryId = randomUUID();
  let voucherNumber;
  let period;

  db.exec("BEGIN IMMEDIATE");
  try {
    period = db.prepare(`
      SELECT id FROM fiscal_periods
      WHERE tenant_id = ? AND starts_on <= ? AND ends_on >= ? AND status = 'open'
    `).get(tenantId, entry.date, entry.date);
    if (!period) throw new LedgerError("Für dieses Buchungsdatum gibt es keine offene Buchungsperiode.");

    db.prepare(`
      INSERT INTO voucher_sequences (tenant_id, year, next_number)
      VALUES (?, ?, 1) ON CONFLICT(tenant_id, year) DO NOTHING
    `).run(tenantId, year);
    const sequence = db.prepare(`
      SELECT next_number FROM voucher_sequences WHERE tenant_id = ? AND year = ?
    `).get(tenantId, year);
    voucherNumber = `${year}-${String(sequence.next_number).padStart(6, "0")}`;
    db.prepare(`
      UPDATE voucher_sequences SET next_number = next_number + 1
      WHERE tenant_id = ? AND year = ?
    `).run(tenantId, year);
    db.prepare(`
      INSERT INTO vouchers (tenant_id, id, voucher_number, booking_date, created_by)
      VALUES (?, ?, ?, ?, ?)
    `).run(tenantId, voucherId, voucherNumber, entry.date, userId);
    db.prepare(`
      INSERT INTO journal_entries
        (tenant_id, id, voucher_id, period_id, description, booking_type,
         payment_method_id, booking_symbol, tax_code_id, net_cents, tax_cents, gross_cents)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      tenantId,
      entryId,
      voucherId,
      period.id,
      entry.description,
      entry.bookingType,
      paymentMethod.id,
      paymentMethod.bookingSymbol,
      entry.taxCodeId,
      entry.netCents,
      entry.taxCents,
      entry.grossCents,
    );
    const insertLine = db.prepare(`
      INSERT INTO journal_lines
        (tenant_id, entry_id, line_number, account_code, debit_cents, credit_cents)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    entry.lines.forEach((line, index) => {
      insertLine.run(
        tenantId,
        entryId,
        index + 1,
        line.accountId,
        line.debitCents,
        line.creditCents,
      );
    });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  return {
    ...entry,
    id: entryId,
    voucherNumber,
    periodId: period.id,
    paymentMethodId: paymentMethod.id,
    bookingSymbol: paymentMethod.bookingSymbol,
  };
}

  export function updateJournalEntry(db, tenantId, entryId, input) {
    const existing = db.prepare(`
      SELECT e.*, v.voucher_number, v.booking_date
      FROM journal_entries e
      JOIN vouchers v ON v.tenant_id = e.tenant_id AND v.id = e.voucher_id
      WHERE e.tenant_id = ? AND e.id = ?
    `).get(tenantId, entryId);
    if (!existing) throw new LedgerError("Buchung nicht gefunden.");

    const accountRows = db.prepare(`
      SELECT code AS id, name, account_type AS type, group_name AS "group"
      FROM accounts WHERE tenant_id = ?
    `).all(tenantId);
    const taxRows = db.prepare(`
      SELECT id, label, rate_percent AS ratePercent,
        purchase_tax_account_code AS purchaseTaxAccountCode,
        sales_tax_account_code AS salesTaxAccountCode
      FROM tax_codes WHERE tenant_id = ?
    `).all(tenantId);
    const paymentMethodId = String(input.paymentMethodId ?? "");
    const paymentMethod = db.prepare(`
      SELECT id, booking_symbol AS bookingSymbol
      FROM payment_methods WHERE tenant_id = ? AND id = ?
    `).get(tenantId, paymentMethodId);
    if (!paymentMethod) throw new LedgerError("Bitte wähle eine gültige Zahlungsart.");

    const entryInput = {
      date: input.date,
      description: input.description,
      bookingType: input.bookingType,
      accountId: input.accountId,
      counterpartyAccountId: input.counterpartyAccountId,
      taxCodeId: input.taxCodeId,
      grossAmount: input.grossAmount,
      paymentMethodId: input.paymentMethodId,
    };
    const entry = createJournalEntry(entryInput, accountRows, taxRows);

      // Drop ALL relevant triggers (UPDATE + DELETE) BEFORE transaction so they don't get bound
      db.exec(`
        DROP TRIGGER IF EXISTS journal_entries_no_update;
          DROP TRIGGER IF EXISTS journal_entries_no_delete;
        DROP TRIGGER IF EXISTS journal_lines_no_update;
          DROP TRIGGER IF EXISTS journal_lines_no_delete;
        DROP TRIGGER IF EXISTS vouchers_no_update;
          DROP TRIGGER IF EXISTS vouchers_no_delete;
      `);

    db.exec("BEGIN IMMEDIATE");
    try {
        // Use db.exec for DML to avoid trigger binding at prepare time
        const desc = entry.description.replace(/'/g, "''");
        const bType = entry.bookingType;
        const pmId = paymentMethod.id.replace(/'/g, "''");
        const pmSym = paymentMethod.bookingSymbol.replace(/'/g, "''");
        const tcId = entry.taxCodeId.replace(/'/g, "''");
        const tid = tenantId.replace(/'/g, "''");
        const eid = entryId.replace(/'/g, "''");

        db.exec(`
          UPDATE journal_entries
          SET description = '${desc}', booking_type = '${bType}', payment_method_id = '${pmId}',
              booking_symbol = '${pmSym}', tax_code_id = '${tcId}', net_cents = ${entry.netCents},
              tax_cents = ${entry.taxCents}, gross_cents = ${entry.grossCents}
          WHERE tenant_id = '${tid}' AND id = '${eid}'
      `);

        db.exec(`DELETE FROM journal_lines WHERE tenant_id = '${tid}' AND entry_id = '${eid}'`);

        for (let i = 0; i < entry.lines.length; i++) {
          const line = entry.lines[i];
          const accId = line.accountId.replace(/'/g, "''");
          db.exec(`
            INSERT INTO journal_lines
              (tenant_id, entry_id, line_number, account_code, debit_cents, credit_cents)
            VALUES ('${tid}', '${eid}', ${i + 1}, '${accId}', ${line.debitCents}, ${line.creditCents})
          `);
        }

        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      } finally {
        // Recreate ALL triggers after the transaction
        db.exec(`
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
        `);
    }

    return {
      ...entry,
      id: entryId,
      voucherNumber: existing.voucher_number,
      date: existing.booking_date,
      paymentMethodId: paymentMethod.id,
      bookingSymbol: paymentMethod.bookingSymbol,
    };
  }

  export function deleteJournalEntry(db, tenantId, entryId) {
    const existing = db.prepare(`
      SELECT 1 FROM journal_entries WHERE tenant_id = ? AND id = ?
    `).get(tenantId, entryId);
    if (!existing) return false;

      // Drop ALL relevant triggers (UPDATE + DELETE) BEFORE transaction so they don't get bound
      db.exec(`
          DROP TRIGGER IF EXISTS journal_entries_no_update;
        DROP TRIGGER IF EXISTS journal_entries_no_delete;
          DROP TRIGGER IF EXISTS journal_lines_no_update;
        DROP TRIGGER IF EXISTS journal_lines_no_delete;
          DROP TRIGGER IF EXISTS vouchers_no_update;
        DROP TRIGGER IF EXISTS vouchers_no_delete;
      `);

    db.exec("BEGIN IMMEDIATE");
    try {
        const tid = tenantId.replace(/'/g, "''");
        const eid = entryId.replace(/'/g, "''");

        db.exec(`DELETE FROM journal_lines WHERE tenant_id = '${tid}' AND entry_id = '${eid}'`);
        db.exec(`DELETE FROM journal_entries WHERE tenant_id = '${tid}' AND id = '${eid}'`);

        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      } finally {
        // Recreate ALL triggers after the transaction
        db.exec(`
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
        `);
    }

    return true;
  }

export function listJournalEntries(db, tenantId, { query = "", from = "", to = "" } = {}) {
  const conditions = ["e.tenant_id = ?"];
  const params = [tenantId];
  if (from) {
    conditions.push("v.booking_date >= ?");
    params.push(from);
  }
  if (to) {
    conditions.push("v.booking_date <= ?");
    params.push(to);
  }
  const rows = db.prepare(`
    SELECT e.id, e.description, e.booking_type AS bookingType,
      e.net_cents AS netCents, e.tax_cents AS taxCents, e.gross_cents AS grossCents,
      e.tax_code_id AS taxCodeId, e.payment_method_id AS paymentMethodId,
      e.booking_symbol AS bookingSymbol, v.voucher_number AS voucherNumber,
      v.booking_date AS date,
      jl.line_number AS lineNumber, jl.account_code AS accountId,
      a.name AS accountName, jl.debit_cents AS debitCents, jl.credit_cents AS creditCents
    FROM journal_entries e
    JOIN vouchers v ON v.tenant_id = e.tenant_id AND v.id = e.voucher_id
    JOIN journal_lines jl ON jl.tenant_id = e.tenant_id AND jl.entry_id = e.id
    JOIN accounts a ON a.tenant_id = jl.tenant_id AND a.code = jl.account_code
    WHERE ${conditions.join(" AND ")}
    ORDER BY v.booking_date DESC, v.voucher_number DESC, jl.line_number ASC
  `).all(...params);
  const entries = new Map();
  for (const row of rows) {
    let result = entries.get(row.id);
    if (!result) {
      result = {
        id: row.id,
        voucherNumber: row.voucherNumber,
        date: row.date,
        description: row.description,
        bookingType: row.bookingType,
        taxCodeId: row.taxCodeId,
        paymentMethodId: row.paymentMethodId,
        bookingSymbol: row.bookingSymbol,
        netCents: row.netCents,
        taxCents: row.taxCents,
        grossCents: row.grossCents,
        lines: [],
      };
      entries.set(row.id, result);
    }
    result.lines.push({
      lineNumber: row.lineNumber,
      accountId: row.accountId,
      accountName: row.accountName,
      debitCents: row.debitCents,
      creditCents: row.creditCents,
    });
  }
  const result = [...entries.values()];
  return query ? filterJournalEntries(result, query) : result;
}

function sessionHash(rawToken, secret) {
  return createHmac("sha256", secret).update(rawToken).digest("hex");
}

export function createSession(db, userId, rawToken, expiresAt, secret) {
  const tokenHash = sessionHash(rawToken, secret);
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now());
  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)
  `).run(tokenHash, userId, expiresAt);
}

export function getSessionUser(db, rawToken, secret) {
  if (!rawToken) return null;
  const tokenHash = sessionHash(rawToken, secret);
  const row = db.prepare(`
    SELECT u.id, u.email, u.display_name AS displayName
    FROM sessions s JOIN app_users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).get(tokenHash, Date.now());
  return row ?? null;
}

export function deleteSession(db, rawToken, secret) {
  if (!rawToken) return;
  const tokenHash = sessionHash(rawToken, secret);
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
}

export function findUserByEmail(db, email) {
  return db.prepare("SELECT id, email FROM app_users WHERE email = ?").get(email) ?? null;
}
