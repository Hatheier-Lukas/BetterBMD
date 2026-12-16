export const sampleAccounts = [
  { id: "1000", name: "Kassa", type: "asset", group: "Vermögen" },
  { id: "1200", name: "Bank", type: "asset", group: "Vermögen" },
  { id: "2000", name: "Forderungen aus Lieferungen", type: "asset", group: "Vermögen" },
  { id: "2500", name: "Vorsteuer 20 %", type: "tax", group: "Steuerkonten" },
  { id: "2501", name: "Vorsteuer 13 %", type: "tax", group: "Steuerkonten" },
  { id: "2502", name: "Vorsteuer 10 %", type: "tax", group: "Steuerkonten" },
  { id: "3300", name: "Verbindlichkeiten aus Lieferungen", type: "liability", group: "Verbindlichkeiten" },
  { id: "3500", name: "Umsatzsteuer 20 %", type: "tax", group: "Steuerkonten" },
  { id: "3501", name: "Umsatzsteuer 13 %", type: "tax", group: "Steuerkonten" },
  { id: "3502", name: "Umsatzsteuer 10 %", type: "tax", group: "Steuerkonten" },
  { id: "4000", name: "Umsatzerlöse", type: "income", group: "Erträge" },
  { id: "5000", name: "Büroaufwand", type: "expense", group: "Aufwendungen" },
  { id: "5100", name: "Miete", type: "expense", group: "Aufwendungen" },
  { id: "5200", name: "Wareneinkauf", type: "expense", group: "Aufwendungen" },
];

export const sampleTaxCodes = [
  { id: "AT20", label: "20 % · Normalsteuersatz (Beispiel)", ratePercent: 20, purchaseTaxAccountCode: "2500", salesTaxAccountCode: "3500" },
  { id: "AT13", label: "13 % · ermäßigter Satz (Beispiel)", ratePercent: 13, purchaseTaxAccountCode: "2501", salesTaxAccountCode: "3501" },
  { id: "AT10", label: "10 % · ermäßigter Satz (Beispiel)", ratePercent: 10, purchaseTaxAccountCode: "2502", salesTaxAccountCode: "3502" },
  { id: "AT0", label: "0 % · ohne Steuerbetrag", ratePercent: 0, purchaseTaxAccountCode: null, salesTaxAccountCode: null },
];

export class LedgerError extends Error {}

function parseAmountCents(value) {
  const raw = String(value ?? "").trim().replace(",", ".");
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(raw)) {
    throw new LedgerError("Der Bruttobetrag muss ein positiver Euro-Betrag mit höchstens zwei Nachkommastellen sein.");
  }
  const [whole, fraction = ""] = raw.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents < 1) {
    throw new LedgerError("Der Bruttobetrag muss mindestens 0,01 € betragen.");
  }
  return cents;
}

function isValidDate(value) {
  const parsed = new Date(`${value}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(parsed.getTime())
    && parsed.toISOString().slice(0, 10) === value;
}

export function createJournalEntry(input, availableAccounts = sampleAccounts, availableTaxCodes = sampleTaxCodes) {
  const description = String(input.description ?? "").trim();
  if (!description) throw new LedgerError("Bitte gib einen Buchungstext ein.");
  if (description.length > 120) throw new LedgerError("Der Buchungstext darf höchstens 120 Zeichen lang sein.");

  const date = String(input.date ?? "");
  if (!isValidDate(date)) throw new LedgerError("Bitte gib ein gültiges Buchungsdatum ein.");

  const bookingType = String(input.bookingType ?? "");
  if (!["purchase", "sale"].includes(bookingType)) {
    throw new LedgerError("Bitte wähle einen gültigen Belegtyp.");
  }
  const accountId = String(input.accountId ?? "");
  const counterpartyAccountId = String(input.counterpartyAccountId ?? "");
  const account = availableAccounts.find((item) => item.id === accountId);
  const counterpartyAccount = availableAccounts.find((item) => item.id === counterpartyAccountId);
  const expectedType = bookingType === "purchase" ? "expense" : "income";
  if (!account || !counterpartyAccount) throw new LedgerError("Bitte wähle gültige Konten aus.");
  if (account.type !== expectedType) {
    throw new LedgerError(bookingType === "purchase"
      ? "Für einen Eingangsbeleg muss das Buchungskonto ein Aufwandskonto sein."
      : "Für einen Ausgangsbeleg muss das Buchungskonto ein Ertragskonto sein.");
  }
  if (!["asset", "liability"].includes(counterpartyAccount.type)) {
    throw new LedgerError("Das Gegenkonto muss ein Bestandskonto sein.");
  }

  const taxCodeId = String(input.taxCodeId ?? "");
  const taxCode = availableTaxCodes.find((item) => item.id === taxCodeId);
  if (!taxCode) throw new LedgerError("Bitte wähle ein gültiges Steuerkennzeichen aus.");

  const grossCents = parseAmountCents(input.grossAmount);
  const denominator = BigInt(100 + taxCode.ratePercent);
  const netCents = Number((BigInt(grossCents) * 100n + denominator / 2n) / denominator);
  const taxCents = grossCents - netCents;
  const taxAccountId = bookingType === "purchase"
    ? taxCode.purchaseTaxAccountCode
    : taxCode.salesTaxAccountCode;
  if (taxCents > 0 && !availableAccounts.some((item) => item.id === taxAccountId && item.type === "tax")) {
    throw new LedgerError("Für dieses Steuerkennzeichen fehlt ein gültiges Steuerkonto.");
  }

  const lines = bookingType === "purchase"
    ? [
      { accountId, debitCents: netCents, creditCents: 0 },
      ...(taxCents > 0 ? [{ accountId: taxAccountId, debitCents: taxCents, creditCents: 0 }] : []),
      { accountId: counterpartyAccountId, debitCents: 0, creditCents: grossCents },
    ]
    : [
      { accountId: counterpartyAccountId, debitCents: grossCents, creditCents: 0 },
      { accountId, debitCents: 0, creditCents: netCents },
      ...(taxCents > 0 ? [{ accountId: taxAccountId, debitCents: 0, creditCents: taxCents }] : []),
    ];
  const debitCents = lines.reduce((total, line) => total + line.debitCents, 0);
  const creditCents = lines.reduce((total, line) => total + line.creditCents, 0);
  if (debitCents !== creditCents) throw new LedgerError("Die Buchung ist nicht ausgeglichen.");

  return {
    date,
    description,
    bookingType,
    accountId,
    counterpartyAccountId,
    taxCodeId,
    grossCents,
    netCents,
    taxCents,
    debitCents,
    creditCents,
    lines,
  };
}

export function filterJournalEntries(entries, query, availableAccounts = sampleAccounts) {
  const normalizedQuery = String(query ?? "").trim().toLocaleLowerCase("de");
  if (!normalizedQuery) return [...entries];
  const accountNames = new Map(availableAccounts.map((account) => [account.id, account.name]));
  return entries.filter((entry) => [
    entry.date,
    entry.voucherNumber,
    entry.description,
    entry.bookingType,
    ...entry.lines.flatMap((line) => [line.accountId, line.accountName, accountNames.get(line.accountId)]),
  ].some((value) => String(value ?? "").toLocaleLowerCase("de").includes(normalizedQuery)));
}
