export const accounts = [
  { id: "1000", name: "Kassa", type: "Aktiva", group: "Vermögen" },
  { id: "1200", name: "Bank", type: "Aktiva", group: "Vermögen" },
  { id: "2000", name: "Forderungen", type: "Aktiva", group: "Vermögen" },
  { id: "3300", name: "Verbindlichkeiten", type: "Passiva", group: "Verbindlichkeiten" },
  { id: "4000", name: "Umsatzerlöse", type: "Ertrag", group: "Erträge" },
  { id: "5000", name: "Büroaufwand", type: "Aufwand", group: "Aufwendungen" },
  { id: "5100", name: "Miete", type: "Aufwand", group: "Aufwendungen" },
];

export function createJournalEntry(input, availableAccounts = accounts) {
  const description = String(input.description ?? "").trim();
  if (!description) throw new Error("Bitte gib einen Buchungstext ein.");

  const date = String(input.date ?? "");
  const parsedDate = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
    throw new Error("Bitte gib ein gültiges Buchungsdatum ein.");
  }

  const debitAccountId = String(input.debitAccountId ?? "");
  const creditAccountId = String(input.creditAccountId ?? "");
  const accountIds = new Set(availableAccounts.map((account) => account.id));
  if (!accountIds.has(debitAccountId) || !accountIds.has(creditAccountId)) {
    throw new Error("Bitte wähle gültige Konten aus.");
  }
  if (debitAccountId === creditAccountId) {
    throw new Error("Soll- und Habenkonto müssen verschieden sein.");
  }

  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > Number.MAX_SAFE_INTEGER / 100) {
    throw new Error("Der Betrag muss größer als 0 sein.");
  }
  const amountCents = Math.round(amount * 100);
  if (amountCents < 1) throw new Error("Der Betrag muss mindestens 0,01 € betragen.");

  return {
    id: String(input.id ?? ""),
    date,
    description,
    debitAccountId,
    creditAccountId,
    debitCents: amountCents,
    creditCents: amountCents,
  };
}

export function filterJournalEntries(entries, query, availableAccounts = accounts) {
  const normalizedQuery = String(query ?? "").trim().toLocaleLowerCase("de");
  if (!normalizedQuery) return [...entries];
  const accountNames = new Map(availableAccounts.map((account) => [account.id, account.name]));

  return entries.filter((entry) => [
    entry.date,
    entry.description,
    entry.debitAccountId,
    entry.creditAccountId,
    accountNames.get(entry.debitAccountId),
    accountNames.get(entry.creditAccountId),
  ].some((value) => String(value ?? "").toLocaleLowerCase("de").includes(normalizedQuery)));
}
