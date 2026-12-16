import { filterJournalEntries } from "./ledger.js";

const appShell = document.querySelector("#app-shell");
const loginScreen = document.querySelector("#login-screen");
const pageContent = document.querySelector("#page-content");
const entryDialog = document.querySelector("#entry-dialog");
const commandDialog = document.querySelector("#command-dialog");
const entryForm = document.querySelector("#entry-form");
const currency = new Intl.NumberFormat("de-AT", { style: "currency", currency: "EUR" });
const dateFormatter = new Intl.DateTimeFormat("de-AT", { day: "2-digit", month: "2-digit", year: "numeric" });
const weekdayFormatter = new Intl.DateTimeFormat("de-AT", { weekday: "long" });
const today = new Date();
const state = {
  page: "dashboard",
  query: "",
  accountQuery: "",
  tenants: [],
  tenantId: "",
  user: null,
  accounts: [],
  taxCodes: [],
  entries: [],
  journalRequestId: 0,
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function formatMoney(cents) {
  return currency.format(cents / 100);
}

function formatDate(date) {
  const [year, month, day] = date.split("-").map(Number);
  return dateFormatter.format(new Date(year, month - 1, day));
}

function activeTenant() {
  return state.tenants.find((tenant) => tenant.id === state.tenantId);
}

async function apiRequest(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...options.headers },
    ...options,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && path !== "/api/login") showLogin();
    throw new Error(result.error ?? "Die Anfrage ist fehlgeschlagen.");
  }
  return result;
}

function showLogin() {
  appShell.classList.add("hidden");
  loginScreen.classList.remove("hidden");
  document.querySelector("#login-email").focus();
}

function showApp() {
  loginScreen.classList.add("hidden");
  appShell.classList.remove("hidden");
}

function renderTenantSelector() {
  const selector = document.querySelector("#tenant-selector");
  selector.innerHTML = state.tenants.map((tenant) =>
    `<option value="${escapeHtml(tenant.id)}">${escapeHtml(tenant.name)}</option>`
  ).join("");
  selector.value = state.tenantId;
  document.querySelector("#tenant-initial").textContent = activeTenant()?.name.slice(0, 1) ?? "M";
  document.querySelector("#user-name").textContent = state.user?.displayName ?? "Lokaler Benutzer";
  document.querySelector("#user-email").textContent = state.user?.email ?? "";
  document.querySelector(".breadcrumb > span:first-child").textContent = activeTenant()?.name ?? "";
}

async function loadTenantData() {
  const tenantQuery = `tenantId=${encodeURIComponent(state.tenantId)}`;
  const [accountsResult, taxCodesResult, journalResult] = await Promise.all([
    apiRequest(`/api/accounts?${tenantQuery}`),
    apiRequest(`/api/tax-codes?${tenantQuery}`),
    apiRequest(`/api/journal?${tenantQuery}`),
  ]);
  state.accounts = accountsResult.accounts;
  state.taxCodes = taxCodesResult.taxCodes;
  state.entries = journalResult.entries;
  render();
}

function sortedEntries(entries = state.entries) {
  return [...entries].sort((a, b) => b.date.localeCompare(a.date) || b.voucherNumber.localeCompare(a.voucherNumber));
}

function entryRows(entries) {
  if (!entries.length) {
    const emptyTitle = state.query ? "Keine Treffer gefunden" : "Noch keine Buchungen";
    const emptyText = state.query
      ? "Passe deine Suche an oder versuche einen anderen Begriff."
      : "Erfasse deinen ersten Beleg, um das Journal zu füllen.";
    return `<tr><td class="table-empty" colspan="7"><strong>${emptyTitle}</strong>${emptyText}</td></tr>`;
  }
  return entries.map((entry) => {
    const debitAccounts = entry.lines.filter((line) => line.debitCents > 0);
    const creditAccounts = entry.lines.filter((line) => line.creditCents > 0);
    return `
      <tr>
        <td class="voucher-cell">${escapeHtml(entry.voucherNumber)}</td>
        <td>${formatDate(entry.date)}</td>
        <td class="entry-description">${escapeHtml(entry.description)}</td>
        <td class="account-cell">${debitAccounts.map((line) => `${escapeHtml(line.accountId)} · ${escapeHtml(line.accountName)}`).join("<br>")}</td>
        <td class="account-cell">${creditAccounts.map((line) => `${escapeHtml(line.accountId)} · ${escapeHtml(line.accountName)}`).join("<br>")}</td>
        <td class="amount-cell">${formatMoney(entry.grossCents)}</td>
        <td><span class="status-pill">Gebucht</span></td>
      </tr>`;
  }).join("");
}

function renderTable(entries, compact = false) {
  const visibleEntries = sortedEntries(entries);
  return `<div class="table-wrap"><table>
    <thead><tr><th>BELEG-NR.</th><th>DATUM</th><th>BUCHUNGSTEXT</th><th>SOLL</th><th>HABEN</th><th class="amount-cell">BRUTTO</th><th>STATUS</th></tr></thead>
    <tbody>${entryRows(compact ? visibleEntries.slice(0, 5) : visibleEntries)}</tbody>
  </table></div>`;
}

function renderDashboard() {
  const bookedCents = state.entries.reduce((total, entry) => total + entry.grossCents, 0);
  const newestEntry = sortedEntries()[0];
  pageContent.innerHTML = `
    <div class="page-heading">
      <div><span class="eyebrow">${weekdayFormatter.format(today).toLocaleUpperCase("de-AT")}, ${dateFormatter.format(today)}</span><h1>Buchhaltung im Überblick <span aria-hidden="true">✦</span></h1><p class="page-subtitle">Deine Belege und Journal-Einträge für ${escapeHtml(activeTenant()?.name ?? "")}.</p></div>
      <button class="button button-primary" data-action="new-entry" type="button"><span aria-hidden="true">＋</span> Neuer Beleg</button>
    </div>
    <div class="metric-grid">
      <article class="metric-card"><div class="metric-top"><span>Buchungen</span><span class="metric-icon" aria-hidden="true">▤</span></div><p class="metric-value">${state.entries.length}</p><p class="metric-detail">Einträge im Journal</p></article>
      <article class="metric-card"><div class="metric-top"><span>Buchungsvolumen</span><span class="metric-icon" aria-hidden="true">↗</span></div><p class="metric-value">${formatMoney(bookedCents)}</p><p class="metric-detail">Summe der Bruttobelege</p></article>
      <article class="metric-card"><div class="metric-top"><span>Letzter Beleg</span><span class="metric-icon" aria-hidden="true">◷</span></div><p class="metric-value">${newestEntry ? formatDate(newestEntry.date) : "—"}</p><p class="metric-detail">${newestEntry ? escapeHtml(newestEntry.description) : "Noch keine Buchungen erfasst"}</p></article>
    </div>
    <section class="panel">
      <div class="panel-heading"><div><h2>Letzte Buchungen</h2><p>Die zuletzt erfassten Journal-Einträge</p></div><button class="text-button" data-page="journal" type="button">Zum Journal&nbsp; →</button></div>
      ${renderTable(state.entries, true)}
    </section>`;
}

async function renderJournal(restoreCursor = null) {
  const requestId = ++state.journalRequestId;
  const tenantQuery = `tenantId=${encodeURIComponent(state.tenantId)}&q=${encodeURIComponent(state.query)}`;
  const { entries } = await apiRequest(`/api/journal?${tenantQuery}`);
  if (state.page !== "journal" || requestId !== state.journalRequestId) return;
  const filteredEntries = sortedEntries(entries);
  pageContent.innerHTML = `
    <div class="page-heading">
      <div><span class="eyebrow">BUCHHALTUNG</span><h1>Journal</h1><p class="page-subtitle">Alle Buchungen für ${escapeHtml(activeTenant()?.name ?? "")}.</p></div>
      <div class="journal-toolbar"><input class="table-search" id="journal-search" type="search" placeholder="Buchung suchen …" aria-label="Buchungen durchsuchen" value="${escapeHtml(state.query)}"><button class="button button-primary" data-action="new-entry" type="button"><span aria-hidden="true">＋</span> Neuer Beleg</button></div>
    </div>
    <section class="panel">
      <div class="panel-heading"><div><h2>Buchungen</h2><p>${filteredEntries.length} ${filteredEntries.length === 1 ? "Ergebnis" : "Ergebnisse"}</p></div><span class="sample-notice">Buchungen sind nach dem Speichern unveränderlich.</span></div>
      ${renderTable(filteredEntries)}
    </section>`;
  const search = document.querySelector("#journal-search");
  search.addEventListener("input", () => {
    const cursor = search.selectionStart;
    state.query = search.value;
    renderJournal(cursor).catch(showPageError);
  });
  if (restoreCursor !== null) {
    search.focus();
    search.setSelectionRange(restoreCursor, restoreCursor);
  }
}

function renderAccounts() {
  const normalizedQuery = state.accountQuery.toLocaleLowerCase("de").trim();
  const visibleAccounts = state.accounts.filter((account) =>
    `${account.id} ${account.name} ${account.group}`.toLocaleLowerCase("de").includes(normalizedQuery)
  );
  const groups = [...new Set(visibleAccounts.map((account) => account.group))];
  const accountTypeLabels = {
    asset: "Aktiva",
    liability: "Passiva",
    income: "Ertrag",
    expense: "Aufwand",
    tax: "Steuer",
  };
  pageContent.innerHTML = `
    <div class="page-heading">
      <div><span class="eyebrow">STAMMDATEN</span><h1>Konten</h1><p class="page-subtitle">ÖEKR-orientierter Start- und Beispielbestand für ${escapeHtml(activeTenant()?.name ?? "")}.</p></div>
      <div class="accounts-toolbar"><input class="table-search" id="account-search" type="search" placeholder="Konto suchen …" aria-label="Konten durchsuchen" value="${escapeHtml(state.accountQuery)}"><span class="sample-notice">Beispielkontenplan · keine vollständige Kontenrahmen- oder Rechtsprüfung</span></div>
    </div>
    <div class="accounts-grid">${groups.length ? groups.map((group) => {
      const groupAccounts = visibleAccounts.filter((account) => account.group === group);
      return `<section class="account-group"><header class="account-group-header"><span class="account-group-icon" aria-hidden="true">▦</span><div><h2>${escapeHtml(group)}</h2><p>${groupAccounts.length} ${groupAccounts.length === 1 ? "Konto" : "Konten"}</p></div></header>
        ${groupAccounts.map((account) => `<div class="account-row"><span class="account-number">${escapeHtml(account.id)}</span><span class="account-name">${escapeHtml(account.name)}</span><span class="account-type">${accountTypeLabels[account.type] ?? escapeHtml(account.type)}</span></div>`).join("")}</section>`;
    }).join("") : `<section class="panel table-empty"><strong>Keine Konten gefunden</strong>Ändere den Suchbegriff oder setze den Filter zurück.</section>`}</div>`;
  const search = document.querySelector("#account-search");
  search.addEventListener("input", () => {
    const cursor = search.selectionStart;
    state.accountQuery = search.value;
    renderAccounts();
    const nextSearch = document.querySelector("#account-search");
    nextSearch.focus();
    nextSearch.setSelectionRange(cursor, cursor);
  });
}

function render() {
  renderTenantSelector();
  document.querySelector("#breadcrumb-current").textContent = { dashboard: "Übersicht", journal: "Journal", accounts: "Konten" }[state.page];
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("is-active", item.dataset.page === state.page));
  if (state.page === "journal") renderJournal().catch(showPageError);
  else {
    state.journalRequestId += 1;
    if (state.page === "accounts") renderAccounts();
    else renderDashboard();
  }
}

function showPageError(error) {
  pageContent.innerHTML = `<section class="panel error-panel" role="alert">${escapeHtml(error.message)}</section>`;
}

function setPage(page) {
  if (!["dashboard", "journal", "accounts"].includes(page)) return;
  state.page = page;
  render();
}

function populateAccountOptions() {
  const bookingType = document.querySelector("#entry-type").value;
  const accountSelect = document.querySelector("#entry-account");
  const accountType = bookingType === "purchase" ? "expense" : "income";
  const counterpartAccounts = state.accounts.filter((account) => ["asset", "liability"].includes(account.type));
  accountSelect.innerHTML = state.accounts
    .filter((account) => account.type === accountType)
    .map((account) => `<option value="${escapeHtml(account.id)}">${escapeHtml(account.id)} · ${escapeHtml(account.name)}</option>`).join("");
  document.querySelector("#entry-account-label").textContent = bookingType === "purchase" ? "Aufwandskonto" : "Ertragskonto";
  document.querySelector("#entry-counterparty").innerHTML = counterpartAccounts
    .map((account) => `<option value="${escapeHtml(account.id)}">${escapeHtml(account.id)} · ${escapeHtml(account.name)}</option>`).join("");
}

function populateTaxOptions() {
  document.querySelector("#entry-tax-code").innerHTML = state.taxCodes.map((taxCode) =>
    `<option value="${escapeHtml(taxCode.id)}">${escapeHtml(taxCode.label)}</option>`
  ).join("");
}

function openEntryDialog() {
  document.querySelector("#form-error").textContent = "";
  entryForm.reset();
  const now = new Date();
  document.querySelector("#entry-date").value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  populateAccountOptions();
  populateTaxOptions();
  entryDialog.showModal();
  document.querySelector("#entry-description").focus();
}

function renderCommandResults(query) {
  const container = document.querySelector("#command-dynamic");
  const normalizedQuery = query.toLocaleLowerCase("de").trim();
  if (!normalizedQuery) {
    container.innerHTML = "";
    return;
  }
  const matchingAccounts = state.accounts.filter((account) =>
    `${account.id} ${account.name}`.toLocaleLowerCase("de").includes(normalizedQuery)
  ).slice(0, 5);
  const matchingEntries = filterJournalEntries(state.entries, query, state.accounts).slice(0, 5);
  container.innerHTML = `
    ${matchingAccounts.length ? `<div class="command-caption">KONTEN</div>${matchingAccounts.map((account) =>
      `<button class="command-option" data-command-account="${escapeHtml(account.id)}" type="button"><span class="command-option-icon" aria-hidden="true">▦</span><span><strong>${escapeHtml(account.id)} · ${escapeHtml(account.name)}</strong><small>Kontenplan öffnen und Konto anzeigen</small></span></button>`
    ).join("")}` : ""}
    ${matchingEntries.length ? `<div class="command-caption">BELEGE</div>${matchingEntries.map((entry) =>
      `<button class="command-option" data-command-entry="${escapeHtml(entry.id)}" type="button"><span class="command-option-icon" aria-hidden="true">▤</span><span><strong>${escapeHtml(entry.voucherNumber)} · ${escapeHtml(entry.description)}</strong><small>${formatDate(entry.date)} · ${formatMoney(entry.grossCents)}</small></span></button>`
    ).join("")}` : ""}
    ${!matchingAccounts.length && !matchingEntries.length ? `<p class="command-no-results">Keine Konten oder Belege gefunden.</p>` : ""}`;
}

function resetToLogin() {
  state.user = null;
  state.tenants = [];
  state.tenantId = "";
  state.accounts = [];
  state.taxCodes = [];
  state.entries = [];
  state.query = "";
  state.accountQuery = "";
  showLogin();
}

document.querySelector("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const errorMessage = document.querySelector("#login-error");
  errorMessage.textContent = "";
  const data = Object.fromEntries(new FormData(form));
  try {
    const result = await apiRequest("/api/login", { method: "POST", body: JSON.stringify(data) });
    state.user = result.user;
    state.tenants = result.tenants;
    state.tenantId = result.tenants[0]?.id ?? "";
    if (!state.tenantId) throw new Error("Für diesen Benutzer ist kein Mandant freigeschaltet.");
    form.reset();
    showApp();
    await loadTenantData();
  } catch (error) {
    errorMessage.textContent = error.message;
  }
});

document.querySelector("#logout").addEventListener("click", async () => {
  try {
    await apiRequest("/api/logout", { method: "POST", body: "{}" });
  } finally {
    resetToLogin();
  }
});

document.querySelector("#tenant-selector").addEventListener("change", async (event) => {
  state.tenantId = event.target.value;
  state.query = "";
  state.accountQuery = "";
  try {
    await loadTenantData();
  } catch (error) {
    showPageError(error);
  }
});

document.addEventListener("click", (event) => {
  const pageButton = event.target.closest("[data-page]");
  if (pageButton) setPage(pageButton.dataset.page);
  const accountResult = event.target.closest("[data-command-account]");
  if (accountResult) {
    state.accountQuery = accountResult.dataset.commandAccount;
    commandDialog.close();
    setPage("accounts");
  }
  const entryResult = event.target.closest("[data-command-entry]");
  if (entryResult) {
    const entry = state.entries.find((item) => item.id === entryResult.dataset.commandEntry);
    state.query = entry?.voucherNumber ?? "";
    commandDialog.close();
    setPage("journal");
  }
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
    if (option.dataset.commandAccount || option.dataset.commandEntry) return;
    option.classList.toggle("hidden", !option.textContent.toLocaleLowerCase("de").includes(query));
  });
  renderCommandResults(query);
  commandDialog.addEventListener("close", () => {
    document.querySelector("#command-input").value = "";
    document.querySelectorAll(".command-option").forEach((option) => option.classList.remove("hidden"));
  });
});
document.querySelector("#entry-type").addEventListener("change", populateAccountOptions);
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (!commandDialog.open) commandDialog.showModal();
    document.querySelector("#command-input").focus();
  }
  if (commandDialog.open && event.key === "Enter") {
    const firstOption = [...document.querySelectorAll(".command-option")].find((option) => !option.classList.contains("hidden"));
    if (firstOption) {
      event.preventDefault();
      firstOption.click();
    }
  }
  const isEditingText = event.target instanceof HTMLElement
    && (event.target.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(event.target.tagName));
  if (!commandDialog.open && !isEditingText && !event.metaKey && !event.ctrlKey && !event.altKey) {
    if (event.key.toLocaleLowerCase("en") === "j") setPage("journal");
    if (event.key.toLocaleLowerCase("en") === "k") setPage("accounts");
  }
  if (event.key === "Escape" && commandDialog.open) {
    commandDialog.close();
    document.querySelector("#command-input").value = "";
    document.querySelectorAll(".command-option").forEach((option) => option.classList.remove("hidden"));
  }
});

entryForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const formData = Object.fromEntries(new FormData(entryForm));
  try {
    await apiRequest(`/api/entries?tenantId=${encodeURIComponent(state.tenantId)}`, {
      method: "POST",
      body: JSON.stringify(formData),
    });
    entryDialog.close();
    state.query = "";
    state.page = "journal";
    await loadTenantData();
  } catch (error) {
    document.querySelector("#form-error").textContent = error.message;
  }
});

async function restoreSession() {
  try {
    const result = await apiRequest("/api/session");
    state.user = result.user;
    state.tenants = result.tenants;
    state.tenantId = result.tenants[0]?.id ?? "";
    if (!state.tenantId) throw new Error("Für diesen Benutzer ist kein Mandant freigeschaltet.");
    showApp();
    await loadTenantData();
  } catch {
    showLogin();
  }
}

restoreSession();
