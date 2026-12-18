import test from "node:test";
import assert from "node:assert/strict";
import {
  createAccount,
  createJournalEntry,
  createPaymentMethod,
  calculateCashAndBankBalanceCents,
  preserveManualCounterparty,
  parseAccountCsv,
  filterJournalEntries,
  sampleAccounts,
  samplePaymentMethods,
  sampleTaxCodes,
  suggestCounterpartyForAccount,
} from "../public/src/ledger.js";

const validInput = {
  date: "2026-12-16",
  description: "  Büromaterial  ",
  bookingType: "purchase",
  accountId: "5000",
  counterpartyAccountId: "2800",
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
    ["2800", 0, 12000],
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
    ["3500", 0, 1300],
  ]);

  const zeroRated = createJournalEntry({ ...validInput, taxCodeId: "AT0" });
  assert.equal(zeroRated.taxCents, 0);
  assert.equal(zeroRated.lines.length, 2);
  assert.equal(zeroRated.debitCents, zeroRated.creditCents);
});

test("calculates cash and bank balance from debit less credit and excludes unrelated accounts", () => {
  const bankCredit = createJournalEntry(validInput);
  const bankDebit = createJournalEntry({
    ...validInput,
    bookingType: "sale",
    accountId: "4000",
    counterpartyAccountId: "2800",
  });
  const cashCredit = createJournalEntry({
    ...validInput,
    counterpartyAccountId: "2700",
  });
  const cashDebit = createJournalEntry({
    ...validInput,
    bookingType: "sale",
    accountId: "4000",
    counterpartyAccountId: "2700",
  });
  const secondBankAccount = createAccount({
    code: "2899",
    name: "Zusätzliche Bank",
    type: "asset",
    group: "Klasse 2",
  });
  const extraBankDebit = { lines: [{ accountId: "2899", debitCents: 500, creditCents: 0 }] };
  const unrelatedDebit = { lines: [{ accountId: "2100", debitCents: 900, creditCents: 0 }] };
  const accounts = [...sampleAccounts, secondBankAccount];
  const balance = (entries) => calculateCashAndBankBalanceCents(entries, accounts);

  assert.equal(balance([bankDebit]), 12000);
  assert.equal(balance([bankCredit]), -12000);
  assert.equal(balance([cashDebit]), 12000);
  assert.equal(balance([cashCredit]), -12000);
  assert.equal(balance([bankDebit, bankCredit]), 0);
  assert.equal(balance([bankDebit, cashCredit]), 0);
  assert.equal(balance([bankDebit, extraBankDebit]), 12500);
  assert.equal(balance([bankDebit, unrelatedDebit]), 12000);
});

test("suggests tenant payment counteraccounts by direction and preserves manual override", () => {
  const cashExpense = suggestCounterpartyForAccount(
    sampleAccounts.find((account) => account.id === "5410"),
    "purchase",
    sampleAccounts,
    samplePaymentMethods,
  );
  assert.deepEqual(cashExpense, {
    bookingType: "purchase",
    paymentMethodId: "payable",
    counterpartyAccountId: "3300",
    bookingSymbol: "VB",
  });
  const cashExpenseMapping = suggestCounterpartyForAccount(
    sampleAccounts.find((account) => account.id === "5410"),
    "purchase",
    sampleAccounts,
    samplePaymentMethods,
    "cash",
  );
  assert.equal(cashExpenseMapping.counterpartyAccountId, "2700");
  const bankExpense = suggestCounterpartyForAccount(
    sampleAccounts.find((account) => account.id === "5410"),
    "purchase",
    sampleAccounts,
    samplePaymentMethods,
    "bank",
  );
  assert.equal(bankExpense.counterpartyAccountId, "2800");

  const sale = suggestCounterpartyForAccount(
    sampleAccounts.find((account) => account.id === "4000"),
    "purchase",
    sampleAccounts,
    samplePaymentMethods,
  );
  assert.equal(sale.bookingType, "sale");
  assert.equal(sale.paymentMethodId, "receivable");
  assert.equal(sale.counterpartyAccountId, "2000");
  assert.equal(preserveManualCounterparty("1200", sale.counterpartyAccountId, true), "1200");
  assert.equal(preserveManualCounterparty("", sale.counterpartyAccountId, false), "2000");
});

test("parses Austrian grouped euro amounts for manual and AI bookings", () => {
  const entry = createJournalEntry({ ...validInput, grossAmount: "1.200,00" });
  assert.equal(entry.grossCents, 120000);
});

test("rejects malformed entries, unknown accounts, invalid tax accounts and non-cent amounts", () => {
  for (const input of [
    { ...validInput, description: " " },
    { ...validInput, date: "2026-02-30" },
    { ...validInput, bookingType: "unknown" },
    { ...validInput, accountId: "missing" },
    { ...validInput, counterpartyAccountId: "missing" },
    { ...validInput, taxCodeId: "UNKNOWN" },
    { ...validInput, grossAmount: "1,001" },
    { ...validInput, grossAmount: "-2" },
    { ...validInput, grossAmount: "0" },
    { ...validInput, grossAmount: "1e2" },
  ]) {
    assert.throws(() => createJournalEntry(input));
  }

  const missingTaxAccount = sampleAccounts.filter((account) => account.id !== "2500");
  assert.throws(() => createJournalEntry(validInput, missingTaxAccount, sampleTaxCodes), /Steuerkonto/);
});

test("allows a manual counter-account from any account class while keeping the posting balanced", () => {
  const entry = createJournalEntry({
    ...validInput,
    accountId: "1200",
    counterpartyAccountId: "4000",
  });
  assert.equal(entry.debitCents, entry.creditCents);
  assert.equal(entry.lines.some((line) => line.accountId === "4000"), true);
});

test("validates tenant-specific account roles and payment mapping fields", () => {
  assert.deepEqual(createAccount({
    code: "2100",
    name: "Kundenforderungen",
    type: "asset",
    role: "receivable",
    group: "Vermögen",
  }), {
    id: "2100",
    name: "Kundenforderungen",
    type: "asset",
    accountClass: 2,
    role: "receivable",
    group: "Vermögen",
    isSample: false,
  });
  assert.throws(() => createAccount({
    code: "2101",
    name: "Forderungen falsch klassifiziert",
    type: "liability",
    role: "receivable",
    group: "Passiva",
  }), /Aktiva/);
  assert.deepEqual(createPaymentMethod({
    label: "Karte",
    bookingSymbol: "CARD",
    counterpartyAccountId: "1200",
  }), {
    label: "Karte",
    bookingSymbol: "CARD",
    counterpartyAccountId: "1200",
  });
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
  assert.deepEqual(filterJournalEntries(entries, "16.12.2026").map((entry) => entry.id), ["one", "two"]);
  assert.deepEqual(filterJournalEntries(entries, "5000", sampleAccounts).map((entry) => entry.id), ["one"]);
  assert.equal(entries.length, 2);
});

test("loads the supplied chart with preserved account numbers and classes", () => {
  assert.equal(sampleAccounts.length, 150);
  const expectedExpenses = [
    ["6700", "Freiwilliger Sozialaufwand", 6],
    ["7340", "Reise- und Fahrtspesen", 7],
    ["7380", "Telefon, Internet und Kommunikation", 7],
    ["7400", "Miet- und Pachtaufwand", 7],
    ["7600", "Büromaterial und Drucksorten", 7],
    ["7660", "Werbe- und Repräsentationsaufwand (Bewirtung)", 7],
  ];
  for (const [id, name, accountClass] of expectedExpenses) {
    const account = sampleAccounts.find((item) => item.id === id);
    assert.deepEqual([account.name, account.accountClass, account.type], [name, accountClass, "expense"]);
  }
  assert.deepEqual([...new Set(sampleAccounts.map((account) => account.accountClass))], [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(sampleAccounts.every((account) => account.id[0] === String(account.accountClass)), true);
  assert.equal(sampleAccounts.find((account) => account.id === "2000").name,
    "Lieferforderungen (Forderungen aus Lieferungen und Leistungen Inland, Kundensammelkonto)");
  assert.equal(sampleAccounts.find((account) => account.id === "2000").role, "receivable");
  assert.equal(sampleAccounts.find((account) => account.id === "3300").role, "payable");
  assert.equal(sampleAccounts.some((account) => account.id === "2800" && account.name.startsWith("Bank")), true);
});

test("parses quoted comma and semicolon CSV account imports and validates the whole batch", () => {
  const accounts = parseAccountCsv('\uFEFFcode;name;type;role;group\r\n2100;"Forderungen, Inland";asset;receivable;Klasse 2\r\n3301;Lieferanten;liability;payable;Klasse 3\r\n');
  assert.deepEqual(accounts.map(({ code, name, accountClass }) => [code, name, accountClass]), [
    ["2100", "Forderungen, Inland", 2],
    ["3301", "Lieferanten", 3],
  ]);
  assert.throws(() => parseAccountCsv("code,name,type\n2100,Duplikat,asset\n2100,Duplikat,asset"), /doppelt/);
  assert.throws(() => parseAccountCsv('code,name,type\n2100,"Offen,asset'), /nicht geschlossenes/);
});
