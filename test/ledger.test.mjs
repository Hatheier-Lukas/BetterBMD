import test from "node:test";
import assert from "node:assert/strict";
import { accounts, createJournalEntry, filterJournalEntries } from "../src/ledger.js";

const validInput = {
  id: "entry-1",
  date: "2026-12-16",
  description: "  Büromaterial  ",
  debitAccountId: "5000",
  creditAccountId: "1200",
  amount: "12.34",
};

test("creates a trimmed, balanced journal entry with cents precision", () => {
  const entry = createJournalEntry(validInput);

  assert.deepEqual(entry, {
    id: "entry-1",
    date: "2026-12-16",
    description: "Büromaterial",
    debitAccountId: "5000",
    creditAccountId: "1200",
    debitCents: 1234,
    creditCents: 1234,
  });
});

test("rejects empty descriptions, invalid dates, unknown accounts and same-account entries", () => {
  for (const input of [
    { ...validInput, description: " " },
    { ...validInput, date: "2026-02-30" },
    { ...validInput, debitAccountId: "9999" },
    { ...validInput, creditAccountId: "5000" },
  ]) {
    assert.throws(() => createJournalEntry(input));
  }
});

test("rejects zero, negative and sub-cent amounts", () => {
  for (const amount of ["0", "-1", "0.001", "not a number"]) {
    assert.throws(() => createJournalEntry({ ...validInput, amount }));
  }
});

test("filters the journal by description, date and account name without mutating entries", () => {
  const entries = [
    createJournalEntry(validInput),
    createJournalEntry({ ...validInput, id: "entry-2", date: "2026-12-15", description: "Miete", debitAccountId: "5100" }),
  ];

  assert.deepEqual(filterJournalEntries(entries, "büromaterial", accounts).map((entry) => entry.id), ["entry-1"]);
  assert.deepEqual(filterJournalEntries(entries, "Miete", accounts).map((entry) => entry.id), ["entry-2"]);
  assert.deepEqual(filterJournalEntries(entries, "2026-12-15", accounts).map((entry) => entry.id), ["entry-2"]);
  assert.deepEqual(filterJournalEntries(entries, "", accounts), entries);
  assert.equal(entries.length, 2);
});
