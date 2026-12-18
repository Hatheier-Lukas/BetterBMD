import accountPlan from "../data/kontenplan-hak-at.json" with { type: "json" };

const accountTypesByClass = {
  0: "asset",
  1: "asset",
  2: "asset",
  3: "liability",
  4: "income",
  5: "expense",
  6: "expense",
  7: "expense",
};
const taxAccountCodes = new Set(["2500", "3500"]);

export const sampleAccounts = [
  ...accountPlan.map(({ konto, klasse, bezeichnung }) => ({
    id: konto,
    name: bezeichnung,
    type: taxAccountCodes.has(konto) ? "tax" : accountTypesByClass[klasse],
    accountClass: klasse,
    group: `Klasse ${klasse}`,
    ...(konto === "2000" ? { role: "receivable" } : {}),
    ...(konto === "3300" ? { role: "payable" } : {}),
  })),
];

export const sampleTaxCodes = [
  { id: "AT20", label: "20 % · Normalsteuersatz (Beispiel)", ratePercent: 20, purchaseTaxAccountCode: "2500", salesTaxAccountCode: "3500" },
  { id: "AT13", label: "13 % · ermäßigter Satz (Beispiel)", ratePercent: 13, purchaseTaxAccountCode: "2500", salesTaxAccountCode: "3500" },
  { id: "AT10", label: "10 % · ermäßigter Satz (Beispiel)", ratePercent: 10, purchaseTaxAccountCode: "2500", salesTaxAccountCode: "3500" },
  { id: "AT0", label: "0 % · ohne Steuerbetrag", ratePercent: 0, purchaseTaxAccountCode: null, salesTaxAccountCode: null },
];

export const samplePaymentMethods = [
  { id: "cash", label: "Bar", bookingSymbol: "KA", counterpartyAccountId: "2700" },
  { id: "bank", label: "Bank", bookingSymbol: "BA", counterpartyAccountId: "2800" },
  { id: "receivable", label: "Offene Forderung", bookingSymbol: "FO", counterpartyAccountId: "2000" },
  { id: "payable", label: "Offene Verbindlichkeit", bookingSymbol: "VB", counterpartyAccountId: "3300" },
];

export class LedgerError extends Error {}

/**
 * @typedef {{ id: string, label: string, ratePercent: number, purchaseTaxAccountCode: string | null, salesTaxAccountCode: string | null }} AvailableTaxCode
 * @typedef {{ id: string, name: string, type: string, group: string, accountClass?: number }} AvailableAccount
 */

function parseAmountCents(value) {
  const raw = String(value ?? "").trim();
  const normalized = raw.includes(",")
    ? (/^(?:\d{1,3}(?:\.\d{3})+|\d+),\d{1,2}$/.test(raw)
      ? raw.replace(/\./g, "").replace(",", ".")
      : "")
    : (/^\d{1,3}(?:\.\d{3})+$/.test(raw)
      ? raw.replace(/\./g, "")
      : raw);
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(normalized)) {
    throw new LedgerError("Der Bruttobetrag muss ein positiver Euro-Betrag mit höchstens zwei Nachkommastellen sein.");
  }
  const [whole, fraction = ""] = normalized.split(".");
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

/**
 * @param {Record<string, unknown>} input
 * @param {AvailableAccount[]} availableAccounts
 * @param {AvailableTaxCode[]} availableTaxCodes
 */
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
  if (!account || !counterpartyAccount) throw new LedgerError("Bitte wähle gültige Konten aus.");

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
  if (taxCents > 0 && (!taxAccountId || !availableAccounts.some((item) => item.id === taxAccountId && item.type === "tax"))) {
    throw new LedgerError("Für dieses Steuerkennzeichen fehlt ein gültiges Steuerkonto.");
  }
  const validTaxAccountId = taxAccountId ?? "";

  const lines = bookingType === "purchase"
    ? [
      { accountId, debitCents: netCents, creditCents: 0 },
      ...(taxCents > 0 ? [{ accountId: validTaxAccountId, debitCents: taxCents, creditCents: 0 }] : []),
      { accountId: counterpartyAccountId, debitCents: 0, creditCents: grossCents },
    ]
    : [
      { accountId: counterpartyAccountId, debitCents: grossCents, creditCents: 0 },
      { accountId, debitCents: 0, creditCents: netCents },
      ...(taxCents > 0 ? [{ accountId: validTaxAccountId, debitCents: 0, creditCents: taxCents }] : []),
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

export function suggestCounterpartyForAccount(account, bookingType, accounts, paymentMethods, selectedPaymentMethodId = "") {
  if (!account) return null;
  const accountClass = Number(account.accountClass ?? String(account.id).slice(0, 1));
  const direction = account.type === "income" || accountClass === 4
    ? "sale"
    : account.type === "expense" || accountClass === 5
      ? "purchase"
      : bookingType;
  const selectedMethod = paymentMethods.find((method) => method.id === selectedPaymentMethodId);
  const selectedMethodId = selectedMethod?.id ?? "";
  const preferredMethodId = direction === "sale"
    ? (["cash", "bank"].includes(selectedMethodId) ? selectedMethodId : "receivable")
    : (["cash", "bank"].includes(selectedMethodId) ? selectedMethodId : "payable");
  const method = paymentMethods.find((item) => item.id === preferredMethodId) ?? selectedMethod;
  if (!method) return { bookingType: direction, paymentMethodId: "", counterpartyAccountId: "", bookingSymbol: "" };
  const counterpartyAccount = accounts.find((item) => item.id === method.counterpartyAccountId);
  if (!counterpartyAccount) return null;
  return {
    bookingType: direction,
    paymentMethodId: method.id,
    counterpartyAccountId: counterpartyAccount.id,
    bookingSymbol: method.bookingSymbol,
  };
}

export function preserveManualCounterparty(currentAccountId, suggestedAccountId, manuallySelected) {
  return manuallySelected ? currentAccountId : suggestedAccountId;
}

export function calculateCashAndBankBalanceCents(entries, accounts) {
  const cashAndBankAccountCodes = new Set(accounts
    .filter((account) => account.type === "asset" && (account.id === "2700" || /^28\d{2}$/.test(account.id)))
    .map((account) => account.id));
  return entries.reduce((balance, entry) => balance + entry.lines.reduce((entryBalance, line) => {
    if (!cashAndBankAccountCodes.has(line.accountId)) return entryBalance;
    return entryBalance + line.debitCents - line.creditCents;
  }, 0), 0);
}

export function createAccount(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new LedgerError("Die Kontendaten sind ungültig.");
  }
  const id = String(input.code ?? "").trim();
  const name = String(input.name ?? "").trim();
  const type = String(input.type ?? "");
  const group = String(input.group ?? "").trim();
  const role = String(input.role ?? "general");
  const accountClass = Number(input.accountClass ?? id[0]);
  if (!/^\d{1,12}$/.test(id)) throw new LedgerError("Die Kontonummer muss aus 1 bis 12 Ziffern bestehen.");
  if (!name || name.length > 120) throw new LedgerError("Der Kontoname muss zwischen 1 und 120 Zeichen lang sein.");
  if (!["asset", "liability", "income", "expense", "tax"].includes(type)) {
    throw new LedgerError("Bitte wähle eine gültige Kontenklasse.");
  }
  if (!group || group.length > 80) throw new LedgerError("Die Kontengruppe muss zwischen 1 und 80 Zeichen lang sein.");
  if (!["general", "receivable", "payable"].includes(role)) {
    throw new LedgerError("Bitte wähle eine gültige Kontoart.");
  }
  if (!Number.isInteger(accountClass) || accountClass < 0 || accountClass > 9 || String(accountClass) !== id[0]) {
    throw new LedgerError("Die Kontenklasse muss mit der ersten Ziffer der Kontonummer übereinstimmen.");
  }
  if (role === "receivable" && type !== "asset") {
    throw new LedgerError("Ein Forderungskonto muss der Kontenklasse Aktiva angehören.");
  }
  if (role === "payable" && type !== "liability") {
    throw new LedgerError("Ein Verbindlichkeitskonto muss der Kontenklasse Passiva angehören.");
  }
  return { id, name, type, accountClass, group, role, isSample: false };
}

export function createAccounts(inputs) {
  if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > 1000) {
    throw new LedgerError("Der Import muss zwischen 1 und 1.000 Konten enthalten.");
  }
  const accounts = inputs.map((input) => createAccount(input));
  const codes = new Set();
  for (const account of accounts) {
    if (codes.has(account.id)) throw new LedgerError(`Die Kontonummer ${account.id} ist im Import doppelt enthalten.`);
    codes.add(account.id);
  }
  return accounts;
}

export function parseAccountCsv(value) {
  const text = String(value ?? "").replace(/^\uFEFF/, "");
  if (!text.trim() || text.length > 1_000_000) {
    throw new LedgerError("Die CSV-Datei muss Inhalt haben und darf höchstens 1 MB groß sein.");
  }
  let commas = 0;
  let semicolons = 0;
  let quoted = false;
  for (let index = 0; index < text.length && text[index] !== "\n" && text[index] !== "\r"; index += 1) {
    if (text[index] === '"' && text[index + 1] === '"') index += 1;
    else if (text[index] === '"') quoted = !quoted;
    else if (!quoted && text[index] === ",") commas += 1;
    else if (!quoted && text[index] === ";") semicolons += 1;
  }
  const delimiter = semicolons > commas ? ";" : ",";
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let quoteClosed = false;

  const addRow = () => {
    row.push(field.trim());
    if (row.some((cell) => cell !== "")) rows.push(row);
    row = [];
    field = "";
    quoteClosed = false;
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inQuotes) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        inQuotes = false;
        quoteClosed = true;
      } else {
        field += character;
      }
    } else if (character === delimiter) {
      row.push(field.trim());
      field = "";
      quoteClosed = false;
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      addRow();
    } else if (character === '"' && field.trim() === "" && !quoteClosed) {
      field = "";
      inQuotes = true;
    } else if (quoteClosed && character.trim() !== "") {
      throw new LedgerError("Die CSV-Datei enthält ungültige Zeichen nach einem Anführungszeichen.");
    } else if (!quoteClosed) {
      field += character;
    }
  }
  if (inQuotes) throw new LedgerError("Die CSV-Datei enthält ein nicht geschlossenes Anführungszeichen.");
  if (field || row.length) addRow();
  if (rows.length < 2) throw new LedgerError("Die CSV-Datei braucht eine Kopfzeile und mindestens ein Konto.");

  const headers = rows.shift().map((header) => header.toLocaleLowerCase("de"));
  const allowedHeaders = new Set(["code", "name", "type", "role", "group"]);
  if (headers.some((header) => !allowedHeaders.has(header))
    || new Set(headers).size !== headers.length
    || ["code", "name", "type"].some((header) => !headers.includes(header))) {
    throw new LedgerError("Erwartete CSV-Spalten: code, name, type; role und group sind optional.");
  }
  const indexes = Object.fromEntries(headers.map((header, index) => [header, index]));
  return createAccounts(rows.map((cells) => {
    if (cells.length !== headers.length) throw new LedgerError("Eine CSV-Zeile hat eine abweichende Anzahl an Spalten.");
    return {
      code: cells[indexes.code],
      name: cells[indexes.name],
      type: cells[indexes.type],
      role: indexes.role === undefined ? "general" : cells[indexes.role] || "general",
      group: indexes.group === undefined ? "Import" : cells[indexes.group] || "Import",
    };
  })).map(({ id, name, type, accountClass, role, group }) => ({
    code: id,
    name,
    type,
    accountClass,
    role,
    group,
  }));
}

export function createPaymentMethod(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new LedgerError("Die Zahlungsart ist ungültig.");
  }
  const label = String(input.label ?? "").trim();
  const bookingSymbol = String(input.bookingSymbol ?? "").trim();
  const counterpartyAccountId = String(input.counterpartyAccountId ?? "").trim();
  if (!label || label.length > 60) throw new LedgerError("Die Zahlungsart muss zwischen 1 und 60 Zeichen lang sein.");
  if (!bookingSymbol || bookingSymbol.length > 12 || /[\u0000-\u001f]/.test(bookingSymbol)) {
    throw new LedgerError("Das Buchungssymbol muss zwischen 1 und 12 druckbaren Zeichen lang sein.");
  }
  if (!counterpartyAccountId) throw new LedgerError("Bitte wähle ein Gegenkonto für diese Zahlungsart.");
  return { label, bookingSymbol, counterpartyAccountId };
}

export function filterJournalEntries(entries, query, availableAccounts = sampleAccounts) {
  const normalizedQuery = String(query ?? "").trim().toLocaleLowerCase("de");
  if (!normalizedQuery) return [...entries];
  const accountNames = new Map(availableAccounts.map((account) => [account.id, account.name]));
  return entries.filter((entry) => {
    const [year, month, day] = String(entry.date ?? "").split("-");
    const localizedDate = year && month && day ? `${day}.${month}.${year}` : "";
    return [
      entry.date,
      localizedDate,
      entry.voucherNumber,
      entry.description,
      entry.bookingType,
      ...entry.lines.flatMap((line) => [line.accountId, line.accountName, accountNames.get(line.accountId)]),
    ].some((value) => String(value ?? "").toLocaleLowerCase("de").includes(normalizedQuery));
  });
}
