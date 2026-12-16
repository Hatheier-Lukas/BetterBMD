import test from "node:test";
import assert from "node:assert/strict";
import { createJournalEntry, filterJournalEntries, sampleAccounts, sampleTaxCodes } from "../src/ledger.js";

const validInput = {
  date: "2026-12-16",
  description: "  Büromaterial  ",
  bookingType: "purchase",
  accountId: "5000",
  counterpartyAccountId: "1200",
  taxCodeId: "AT20",
  grossAmount: "120,00",
};

test("creates balanced purchase postings with net, input tax and gross amounts in cents", () => {
  const entry = createJournalEntry(validInput);

  assert.equal(entry.description, "Büromaterial");
  assert.equal(entry.netCents, 10000);
  assert.equal(entry.taxCents, 2000);
  assert.equal(entry.grossCents, 12000);
  assert.equal(entry.debitCents, entry.creditCents);
  assert.deepEqual(entry.lines.map(({ accountId, debitCents, creditCents }) => [accountId, debitCents, creditCents]), [
    ["5000", 10000, 0],
    ["2500", 2000, 0],
    ["1200", 0, 12000],
  ]);
});

test("creates balanced sales postings and omits the tax line for a zero-rate code", () => {
  const sale = createJournalEntry({
    ...validInput,
    bookingType: "sale",
    accountId: "4000",
    counterpartyAccountId: "2000",
    taxCodeId: "AT13",
    grossAmount: "113.00",
  });
  assert.equal(sale.netCents, 10000);
  assert.equal(sale.taxCents, 1300);
  assert.deepEqual(sale.lines.map((line) => [line.accountId, line.debitCents, line.creditCents]), [
    ["2000", 11300, 0],
    ["4000", 0, 10000],
    ["3501", 0, 1300],
  ]);

  const zeroRated = createJournalEntry({ ...validInput, taxCodeId: "AT0" });
  assert.equal(zeroRated.taxCents, 0);
  assert.equal(zeroRated.lines.length, 2);
  assert.equal(zeroRated.debitCents, zeroRated.creditCents);
});

test("rejects malformed entries, invalid tax accounts, wrong account classes and non-cent amounts", () => {
  for (const input of [
    { ...validInput, description: " " },
    { ...validInput, date: "2026-02-30" },
    { ...validInput, bookingType: "unknown" },
    { ...validInput, accountId: "4000" },
    { ...validInput, counterpartyAccountId: "5000" },
    { ...validInput, taxCodeId: "UNKNOWN" },
    { ...validInput, grossAmount: "1.001" },
    { ...validInput, grossAmount: "-2" },
    { ...validInput, grossAmount: "0" },
    { ...validInput, grossAmount: "1e2" },
  ]) {
    assert.throws(() => createJournalEntry(input));
  }

  const missingTaxAccount = sampleAccounts.filter((account) => account.id !== "2500");
  assert.throws(() => createJournalEntry(validInput, missingTaxAccount, sampleTaxCodes), /Steuerkonto/);
});

test("filters entries by voucher, description and account name without mutating input", () => {
  const entries = [
    { ...createJournalEntry(validInput), id: "one", voucherNumber: "2026-000001" },
    { ...createJournalEntry({ ...validInput, description: "Miete", accountId: "5100" }), id: "two", voucherNumber: "2026-000002" },
  ];

  assert.deepEqual(filterJournalEntries(entries, "büromaterial").map((entry) => entry.id), ["one"]);
  assert.deepEqual(filterJournalEntries(entries, "Miete").map((entry) => entry.id), ["two"]);
  assert.deepEqual(filterJournalEntries(entries, "000002").map((entry) => entry.id), ["two"]);
  assert.deepEqual(filterJournalEntries(entries, "Bank", sampleAccounts).map((entry) => entry.id), ["one", "two"]);
  assert.equal(entries.length, 2);
});
