import test from "node:test";
import assert from "node:assert/strict";
import {
  createPostedEntry,
  hasTenantAccess,
  listJournalEntries,
  listTenants,
  openDatabase,
} from "../server/database.mjs";

test("scopes postings by tenant, numbers vouchers and keeps posted data immutable", (context) => {
  const db = openDatabase(":memory:", "local@example.test");
  context.after(() => db.close());
  const userId = "local-user";
  const tenants = listTenants(db, userId);
  assert.equal(tenants.length, 2);
  assert.equal(hasTenantAccess(db, userId, tenants[0].id), true);
  assert.equal(hasTenantAccess(db, userId, "tenant-not-a-member"), false);

  const input = {
    date: `${new Date().getFullYear()}-02-10`,
    description: "Beispielbeleg",
    bookingType: "purchase",
    accountId: "5000",
    counterpartyAccountId: "1200",
    taxCodeId: "AT20",
    grossAmount: "120.00",
  };
  const entry = createPostedEntry(db, tenants[0].id, userId, input);
  assert.match(entry.voucherNumber, new RegExp(`^${new Date().getFullYear()}-000001$`));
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
    counterpartyAccountId: "1200",
    taxCodeId: "AT20",
    grossAmount: "10.00",
  }), /keine offene Buchungsperiode/);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM vouchers").get().count, 0);
});
