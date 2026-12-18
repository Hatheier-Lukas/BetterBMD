import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createPostedEntry,
  deleteTenantAccount,
  deleteTenantJournal,
  hasTenantAccess,
  insertAccount,
  insertAccounts,
  listAccounts,
  listJournalEntries,
  listPaymentMethods,
  listTenants,
  openDatabase,
  savePaymentMethod,
} from "../server/database.mjs";

test("scopes postings by tenant, numbers vouchers and keeps posted data immutable", (context) => {
  const db = openDatabase(":memory:", "local@example.test");
  context.after(() => db.close());
  const userId = "local-user";
  const tenants = listTenants(db, userId);
  assert.equal(tenants.length, 2);
  assert.equal(hasTenantAccess(db, userId, tenants[0].id), true);
  assert.equal(hasTenantAccess(db, userId, "tenant-not-a-member"), false);
  assert.equal(listPaymentMethods(db, tenants[0].id).length, 4);
  assert.equal(listAccounts(db, tenants[0].id).length, 150);
  assert.equal(listAccounts(db, tenants[0].id).find((account) => account.id === "2800").name,
    "Bank (Guthaben bei Kreditinstituten)");
  const customAccount = insertAccount(db, tenants[0].id, {
    code: "2200",
    name: "Kundenforderungen",
    type: "asset",
    role: "receivable",
    group: "Vermögen",
  });
  assert.equal(listAccounts(db, tenants[0].id).some((account) => account.id === customAccount.id), true);
  assert.equal(listAccounts(db, tenants[1].id).some((account) => account.id === customAccount.id), false);
  assert.throws(() => insertAccounts(db, tenants[0].id, [
    { code: "2101", name: "Neues Konto", type: "asset", group: "Vermögen" },
    { code: "2100", name: "Bereits vorhanden", type: "asset", group: "Vermögen" },
  ]), /gibt es/);
  assert.equal(listAccounts(db, tenants[0].id).some((account) => account.id === "2101"), false);
  const customMethod = savePaymentMethod(db, tenants[0].id, {
    label: "Kundenforderung",
    bookingSymbol: "KF",
    counterpartyAccountId: customAccount.id,
  });
  assert.equal(listPaymentMethods(db, tenants[0].id).some((method) => method.id === customMethod.id), true);
  assert.equal(listPaymentMethods(db, tenants[1].id).some((method) => method.id === customMethod.id), false);

  const input = {
    date: `${new Date().getFullYear()}-02-10`,
    description: "Beispielbeleg",
    bookingType: "purchase",
    accountId: "5000",
    counterpartyAccountId: "2800",
    paymentMethodId: "bank",
    taxCodeId: "AT20",
    grossAmount: "120.00",
  };
  const entry = createPostedEntry(db, tenants[0].id, userId, input);
  assert.match(entry.voucherNumber, new RegExp(`^${new Date().getFullYear()}-000001$`));
  assert.equal(entry.bookingSymbol, "BA");
  assert.equal(listJournalEntries(db, tenants[0].id).length, 1);
  assert.equal(listJournalEntries(db, tenants[1].id).length, 0);
  assert.equal(listJournalEntries(db, tenants[0].id, { query: "Beispielbeleg" }).length, 1);
  assert.equal(listJournalEntries(db, tenants[0].id, { query: "not-found" }).length, 0);

  assert.throws(() => db.prepare(`
    UPDATE journal_entries SET description = 'überschrieben' WHERE id = ?
  `).run(entry.id), /immutable/);
  assert.throws(() => db.prepare(`
    DELETE FROM journal_entries WHERE id = ?
  `).run(entry.id), /immutable/);
});

test("rejects dates outside an open fiscal period without creating a voucher", (context) => {
  const db = openDatabase(":memory:", "local@example.test");
  context.after(() => db.close());
  assert.throws(() => createPostedEntry(db, "tenant-muster", "local-user", {
    date: "1900-01-01",
    description: "Außerhalb der Periode",
    bookingType: "purchase",
    accountId: "5000",
    counterpartyAccountId: "2800",
    paymentMethodId: "bank",
    taxCodeId: "AT20",
    grossAmount: "10.00",
  }), /keine offene Buchungsperiode/);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM vouchers").get().count, 0);
});

test("clears only the requested tenant journal while preserving sequences and immutability", (context) => {
  const db = openDatabase(":memory:", "local@example.test");
  context.after(() => db.close());
  const [firstTenant, secondTenant] = listTenants(db, "local-user");
  const booking = {
    date: `${new Date().getFullYear()}-02-10`,
    description: "Löschtest",
    bookingType: "purchase",
    accountId: "5000",
    counterpartyAccountId: "2800",
    paymentMethodId: "bank",
    taxCodeId: "AT20",
    grossAmount: "12.00",
  };
  createPostedEntry(db, firstTenant.id, "local-user", booking);
  createPostedEntry(db, secondTenant.id, "local-user", booking);

  assert.deepEqual(deleteTenantJournal(db, firstTenant.id), { lines: 3, entries: 1, vouchers: 1 });
  assert.equal(listJournalEntries(db, firstTenant.id).length, 0);
  assert.equal(listJournalEntries(db, secondTenant.id).length, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM vouchers WHERE tenant_id = ?").get(firstTenant.id).count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM fiscal_periods WHERE tenant_id = ?").get(firstTenant.id).count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM accounts WHERE tenant_id = ?").get(firstTenant.id).count, 150);

  const next = createPostedEntry(db, firstTenant.id, "local-user", booking);
  assert.match(next.voucherNumber, new RegExp(`^${new Date().getFullYear()}-000002$`));
  assert.throws(() => db.prepare("DELETE FROM journal_entries WHERE tenant_id = ? AND id = ?")
    .run(firstTenant.id, next.id), /immutable/);
});

test("deletes only unused accounts and reports all referenced accounts as conflicts", (context) => {
  const db = openDatabase(":memory:", "local@example.test");
  context.after(() => db.close());
  const [firstTenant, secondTenant] = listTenants(db, "local-user");
  insertAccount(db, firstTenant.id, {
    code: "2101",
    name: "Freies Testkonto",
    type: "asset",
    group: "Vermögen",
  });
  insertAccount(db, secondTenant.id, {
    code: "2101",
    name: "Mandantenzweites Konto",
    type: "asset",
    group: "Vermögen",
  });
  createPostedEntry(db, firstTenant.id, "local-user", {
    date: `${new Date().getFullYear()}-02-10`,
    description: "Referenzierte Buchung",
    bookingType: "purchase",
    accountId: "5000",
    counterpartyAccountId: "2800",
    paymentMethodId: "bank",
    taxCodeId: "AT20",
    grossAmount: "12.00",
  });

  deleteTenantAccount(db, firstTenant.id, "2101");
  assert.equal(listAccounts(db, firstTenant.id).some((account) => account.id === "2101"), false);
  assert.equal(listAccounts(db, secondTenant.id).some((account) => account.id === "2101"), true);

  const conflictMessage = "Konto kann nicht gelöscht werden, da bereits Buchungen oder Zuordnungen bestehen.";
  for (const accountCode of ["5000", "2500", "2700"]) {
    assert.throws(() => deleteTenantAccount(db, firstTenant.id, accountCode), (error) => {
      assert.equal(error.status, 409);
      assert.equal(error.message, conflictMessage);
      return true;
    });
  }
  assert.equal(listAccounts(db, firstTenant.id).some((account) => account.id === "5000"), true);
});

test("seeds standard expense accounts for existing tenants idempotently without overwriting custom accounts", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "betterbmd-expense-seed-"));
  const databasePath = join(directory, "betterbmd.sqlite");
  let db = openDatabase(databasePath, "local@example.test");
  context.after(() => {
    db?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const tenantId = listTenants(db, "local-user")[0].id;
  const expected = [
    ["6700", "Freiwilliger Sozialaufwand"],
    ["7340", "Reise- und Fahrtspesen"],
    ["7380", "Telefon, Internet und Kommunikation"],
    ["7400", "Miet- und Pachtaufwand"],
    ["7600", "Büromaterial und Drucksorten"],
    ["7660", "Werbe- und Repräsentationsaufwand (Bewirtung)"],
  ];
  let selectAccount = db.prepare(`
    SELECT name, account_type AS type, account_class AS accountClass
    FROM accounts WHERE tenant_id = ? AND code = ?
  `);
  for (const [code, name] of expected) {
    assert.deepEqual({ ...selectAccount.get(tenantId, code) }, {
      name,
      type: "expense",
      accountClass: Number(code[0]),
    });
  }

  db.prepare("UPDATE accounts SET name = 'Mandanteneigenes Konto', is_sample = 0 WHERE tenant_id = ? AND code = '6700'")
    .run(tenantId);
  db.close();
  db = openDatabase(databasePath, "local@example.test");
  selectAccount = db.prepare(`
    SELECT name, account_type AS type, account_class AS accountClass
    FROM accounts WHERE tenant_id = ? AND code = ?
  `);
  assert.equal(selectAccount.get(tenantId, "6700").name, "Mandanteneigenes Konto");
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM accounts WHERE tenant_id = ? AND code IN ('6700','7340','7380','7400','7600','7660')")
    .get(tenantId).count, 6);
});

test("migrates existing local tenant feedback into feedback_items", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "betterbmd-feedback-"));
  const databasePath = join(directory, "betterbmd.sqlite");
  let db = openDatabase(databasePath, "local@example.test");
  context.after(() => {
    db?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  db.exec(`
    CREATE TABLE tenant_feedback (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  db.prepare("INSERT INTO tenant_feedback (id, tenant_id, user_id, message) VALUES (?, ?, ?, ?)")
    .run("legacy-feedback", "tenant-muster", "local-user", "Vorhandenes Feedback");
  db.close();
  db = openDatabase(databasePath, "local@example.test");

  assert.equal(db.prepare("SELECT message FROM feedback_items WHERE id = ?").get("legacy-feedback").message,
    "Vorhandenes Feedback");
  assert.equal(Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tenant_feedback'").get()), false);
});
