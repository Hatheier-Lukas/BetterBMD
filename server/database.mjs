import { createHmac, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createJournalEntry, filterJournalEntries, LedgerError, sampleAccounts, sampleTaxCodes } from "../src/ledger.js";

export function openDatabase(path, email) {
  if (path !== ":memory:") mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  seedDatabase(db, email);
  return db;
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
      (tenant_id, code, name, account_type, group_name, is_sample)
    VALUES (?, ?, ?, ?, ?, 1)
  `);
  const insertTaxCode = db.prepare(`
    INSERT OR IGNORE INTO tax_codes
      (tenant_id, id, label, rate_percent, purchase_tax_account_code, sales_tax_account_code)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  for (const tenant of tenants) {
    insertTenant.run(tenant.id, tenant.name);
    insertMembership.run(tenant.id, userId);
    insertPeriod.run(tenant.id, `FY-${year}`, `${year}-01-01`, `${year}-12-31`);
    for (const account of sampleAccounts) {
      insertAccount.run(tenant.id, account.id, account.name, account.type, account.group);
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

export function listAccounts(db, tenantId) {
  return db.prepare(`
    SELECT code AS id, name, account_type AS type, group_name AS "group", is_sample AS isSample
    FROM accounts WHERE tenant_id = ? ORDER BY code
  `).all(tenantId).map((account) => ({ ...account, isSample: Boolean(account.isSample) }));
}

export function listTaxCodes(db, tenantId) {
  return db.prepare(`
    SELECT id, label, rate_percent AS ratePercent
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
         tax_code_id, net_cents, tax_cents, gross_cents)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      tenantId,
      entryId,
      voucherId,
      period.id,
      entry.description,
      entry.bookingType,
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

  return { ...entry, id: entryId, voucherNumber, periodId: period.id };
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
      e.tax_code_id AS taxCodeId, v.voucher_number AS voucherNumber,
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
