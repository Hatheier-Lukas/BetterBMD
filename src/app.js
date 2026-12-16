import { accounts, createJournalEntry, filterJournalEntries } from "./ledger.js";

const pageContent = document.querySelector("#page-content");
const entryDialog = document.querySelector("#entry-dialog");
const commandDialog = document.querySelector("#command-dialog");
const entryForm = document.querySelector("#entry-form");
const currency = new Intl.NumberFormat("de-AT", { style: "currency", currency: "EUR" });
const dateFormatter = new Intl.DateTimeFormat("de-AT", { day: "2-digit", month: "2-digit", year: "numeric" });
const weekdayFormatter = new Intl.DateTimeFormat("de-AT", { weekday: "long" });
const today = new Date();
const state = { page: "dashboard", query: "", entries: loadEntries() };

function loadEntries() {
  try {
    const savedEntries = JSON.parse(localStorage.getItem("betterbmd.entries") ?? "[]");
    if (!Array.isArray(savedEntries)) return [];
    return savedEntries.filter((entry) =>
      entry && typeof entry.id === "string" &&
      typeof entry.date === "string" &&
      typeof entry.description === "string" &&
      typeof entry.debitAccountId === "string" &&
      typeof entry.creditAccountId === "string" &&
      Number.isSafeInteger(entry.debitCents) &&
      entry.debitCents > 0 &&
      entry.debitCents === entry.creditCents &&
      entry.debitAccountId !== entry.creditAccountId
    );
  } catch {
    return [];
  }
}

function saveEntries() {
  try {
    localStorage.setItem("betterbmd.entries", JSON.stringify(state.entries));
    return true;
  } catch {
    return false;
  }
}

function accountName(id) {
  return accounts.find((account) => account.id === id)?.name ?? id;
}

function formatMoney(cents) {
  return currency.format(cents / 100);
}

function formatDate(date) {
  const [year, month, day] = date.split("-").map(Number);
  return dateFormatter.format(new Date(year, month - 1, day));
}

function sortedEntries(entries = state.entries) {
  return [...entries].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}

function entryRows(entries) {
  if (!entries.length) {
    return `<tr><td class="table-empty" colspan="6"><strong>${state.query ? "Keine Treffer gefunden" : "Noch keine Buchungen"}</strong>${state.query ? "Passe deine Suche an oder versuche einen anderen Begriff." : "Erfasse deine erste Buchung, um das Journal zu füllen."}</td></tr>`;
  }
  return entries.map((entry) => `
    <tr>
      <td>${formatDate(entry.date)}</td>
      <td class="entry-description">${escapeHtml(entry.description)}</td>
      <td class="account-cell">${escapeHtml(accountName(entry.debitAccountId))}</td>
      <td class="account-cell">${escapeHtml(accountName(entry.creditAccountId))}</td>
      <td class="amount-cell">${formatMoney(entry.debitCents)}</td>
      <td><span class="status-pill">Gebucht</span></td>
    </tr>`).join("");
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function renderTable(entries, compact = false) {
  const visibleEntries = sortedEntries(entries);
  return `<div class="table-wrap"><table>
    <thead><tr><th>DATUM</th><th>BUCHUNGSTEXT</th><th>SOLL</th><th>HABEN</th><th class="amount-cell">BETRAG</th><th>STATUS</th></tr></thead>
    <tbody>${entryRows(compact ? visibleEntries.slice(0, 5) : visibleEntries)}</tbody>
  </table></div>`;
}

function renderDashboard() {
  const bookedCents = state.entries.reduce((total, entry) => total + entry.debitCents, 0);
  const newestEntry = sortedEntries()[0];
  pageContent.innerHTML = `
    <div class="page-heading">
      <div><span class="eyebrow">${weekdayFormatter.format(today).toLocaleUpperCase("de-AT")}, ${dateFormatter.format(today)}</span><h1>Guten Tag, Max <span aria-hidden="true">✦</span></h1><p class="page-subtitle">Hier ist die Übersicht deiner Buchhaltung.</p></div>
      <button class="button button-primary" data-action="new-entry" type="button"><span aria-hidden="true">＋</span> Neue Buchung</button>
    </div>
    <div class="metric-grid">
      <article class="metric-card"><div class="metric-top"><span>Buchungen</span><span class="metric-icon" aria-hidden="true">▤</span></div><p class="metric-value">${state.entries.length}</p><p class="metric-detail">Einträge im Journal</p></article>
      <article class="metric-card"><div class="metric-top"><span>Buchungsvolumen</span><span class="metric-icon" aria-hidden="true">↗</span></div><p class="metric-value">${formatMoney(bookedCents)}</p><p class="metric-detail">Summe der Soll-Buchungen</p></article>
      <article class="metric-card"><div class="metric-top"><span>Letzte Buchung</span><span class="metric-icon" aria-hidden="true">◷</span></div><p class="metric-value">${newestEntry ? formatDate(newestEntry.date) : "—"}</p><p class="metric-detail">${newestEntry ? escapeHtml(newestEntry.description) : "Noch keine Buchungen erfasst"}</p></article>
    </div>
    <section class="panel">
      <div class="panel-heading"><div><h2>Letzte Buchungen</h2><p>Deine zuletzt erfassten Journal-Einträge</p></div><button class="text-button" data-page="journal" type="button">Zum Journal&nbsp; →</button></div>
      ${renderTable(sortedEntries(), true)}
    </section>`;
}

function renderJournal() {
  const filteredEntries = filterJournalEntries(state.entries, state.query, accounts);
  pageContent.innerHTML = `
    <div class="page-heading">
      <div><span class="eyebrow">BUCHHALTUNG</span><h1>Journal</h1><p class="page-subtitle">Alle Buchungen an einem Ort. ${state.entries.length} ${state.entries.length === 1 ? "Eintrag" : "Einträge"} insgesamt.</p></div>
      <div class="journal-toolbar"><input class="table-search" id="journal-search" type="search" placeholder="Buchung suchen …" aria-label="Buchungen durchsuchen" value="${escapeHtml(state.query)}"><button class="button button-primary" data-action="new-entry" type="button"><span aria-hidden="true">＋</span> Neue Buchung</button></div>
    </div>
    <section class="panel">
      <div class="panel-heading"><div><h2>Buchungen</h2><p>${filteredEntries.length} ${filteredEntries.length === 1 ? "Ergebnis" : "Ergebnisse"}</p></div><button class="button button-secondary" type="button" aria-label="Journal exportieren" disabled title="Export ist noch nicht verfügbar">Exportieren&nbsp; ↗</button></div>
      ${renderTable(filteredEntries)}
    </section>`;
  const search = document.querySelector("#journal-search");
  search.addEventListener("input", () => {
    const cursor = search.selectionStart;
    state.query = search.value;
    renderJournal();
    const nextSearch = document.querySelector("#journal-search");
    nextSearch.focus();
    nextSearch.setSelectionRange(cursor, cursor);
  });
}

function renderAccounts() {
  const groups = [...new Set(accounts.map((account) => account.group))];
  pageContent.innerHTML = `
    <div class="page-heading"><div><span class="eyebrow">STAMMDATEN</span><h1>Konten</h1><p class="page-subtitle">Der Kontenplan deines lokalen Prototyps.</p></div><button class="button button-secondary" type="button" disabled title="Kontenverwaltung ist noch nicht verfügbar">＋ Konto hinzufügen</button></div>
    <div class="accounts-grid">${groups.map((group) => {
      const groupAccounts = accounts.filter((account) => account.group === group);
      return `<section class="account-group"><header class="account-group-header"><span class="account-group-icon" aria-hidden="true">▦</span><div><h2>${escapeHtml(group)}</h2><p>${groupAccounts.length} ${groupAccounts.length === 1 ? "Konto" : "Konten"}</p></div></header>
        ${groupAccounts.map((account) => `<div class="account-row"><span class="account-number">${account.id}</span><span class="account-name">${escapeHtml(account.name)}</span><span class="account-type">${escapeHtml(account.type)}</span></div>`).join("")}</section>`;
    }).join("")}</div>`;
}

function render() {
  document.querySelector("#breadcrumb-current").textContent = { dashboard: "Übersicht", journal: "Journal", accounts: "Konten" }[state.page];
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("is-active", item.dataset.page === state.page));
  if (state.page === "journal") renderJournal();
  else if (state.page === "accounts") renderAccounts();
  else renderDashboard();
}

function setPage(page) {
  if (!["dashboard", "journal", "accounts"].includes(page)) return;
  state.page = page;
  render();
}

function populateAccountOptions() {
  for (const select of [document.querySelector("#entry-debit"), document.querySelector("#entry-credit")]) {
    select.innerHTML = `<option value="" disabled selected>Konto auswählen</option>${accounts.map((account) => `<option value="${account.id}">${account.id} · ${escapeHtml(account.name)}</option>`).join("")}`;
  }
}

function openEntryDialog() {
  document.querySelector("#form-error").textContent = "";
  entryForm.reset();
  const now = new Date();
  document.querySelector("#entry-date").value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  entryDialog.showModal();
  document.querySelector("#entry-description").focus();
}

document.addEventListener("click", (event) => {
  const pageButton = event.target.closest("[data-page]");
  if (pageButton) setPage(pageButton.dataset.page);
  if (event.target.closest("[data-action='new-entry']") || event.target.closest("#command-new-entry")) {
    commandDialog.close();
    openEntryDialog();
  }
});

document.querySelectorAll("[data-command-page]").forEach((button) => {
  button.addEventListener("click", () => {
    commandDialog.close();
    setPage(button.dataset.commandPage);
  });
});

document.querySelector(".close-dialog").addEventListener("click", () => entryDialog.close());
document.querySelector("#open-command").addEventListener("click", () => {
  commandDialog.showModal();
  document.querySelector("#command-input").focus();
});
document.querySelector("#command-input").addEventListener("input", (event) => {
  const query = event.target.value.toLocaleLowerCase("de").trim();
  document.querySelectorAll(".command-option").forEach((option) => {
    option.classList.toggle("hidden", !option.textContent.toLocaleLowerCase("de").includes(query));
  });
});
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (!commandDialog.open) commandDialog.showModal();
    document.querySelector("#command-input").focus();
  }
});

entryForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const formData = new FormData(entryForm);
  try {
    const entry = createJournalEntry({
      ...Object.fromEntries(formData),
      id: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    });
    state.entries.push(entry);
    if (!saveEntries()) {
      state.entries.pop();
      throw new Error("Speichern nicht möglich. Prüfe den verfügbaren Speicherplatz deines Browsers.");
    }
    entryDialog.close();
    state.query = "";
    setPage("journal");
  } catch (error) {
    document.querySelector("#form-error").textContent = error.message;
  }
});

populateAccountOptions();
render();
