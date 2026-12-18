import {
  calculateCashAndBankBalanceCents,
  filterJournalEntries,
  parseAccountCsv,
  preserveManualCounterparty,
  suggestCounterpartyForAccount,
} from "./ledger.js";
import { assistantPostedConfirmation, createAssistantSubmitter, shouldSubmitAssistantOnEnter } from "./assistant-ui.js";

const appShell = document.querySelector("#app-shell");
const loginScreen = document.querySelector("#login-screen");
const pageContent = document.querySelector("#page-content");
const entryDialog = document.querySelector("#entry-dialog");
const commandDialog = document.querySelector("#command-dialog");
const entryForm = document.querySelector("#entry-form");
const assistantOverlay = document.querySelector("#assistant-overlay");
const assistantDrawerContent = document.querySelector("#assistant-drawer-content");
const dateFormatter = new Intl.DateTimeFormat("de-AT", { day: "2-digit", month: "2-digit", year: "numeric" });
const weekdayFormatter = new Intl.DateTimeFormat("de-AT", { weekday: "long" });
const numberFormat = new Intl.NumberFormat("de-AT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function formatMoney(cents) {
  const euros = cents / 100;
  const formatted = numberFormat.format(Math.abs(euros));
  const sign = euros < 0 ? "-" : "";
  return `${sign}${formatted} €`;
}

function formatMoneyWithSign(cents) {
  const euros = cents / 100;
  const formatted = numberFormat.format(Math.abs(euros));
  const sign = euros < 0 ? "-" : "+";
  return `${sign}${formatted} €`;
}
const today = new Date();
const state = {
  page: "dashboard",
  query: "",
  accountQuery: "",
  tenants: [],
  tenantId: "",
  cloudMode: false,
  user: null,
  accounts: [],
  taxCodes: [],
  paymentMethods: [],
  entries: [],
  counterpartyManuallySelected: false,
  assistantMessages: [],
  assistantMode: "booking",
  assistantOpen: false,
  assistantBusy: false,
  feedbackEntries: null,
  feedbackError: "",
  accountMessage: "",
  settingsMessage: "",
  mobileMenuOpen: false,
  selectedAssistantFile: null,
};
const submitAssistantPrompt = createAssistantSubmitter(loadTenantData);

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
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
    if (response.status === 401 && path !== "/api/login") {
      if (state.cloudMode) window.location.assign("/auth/sign-in");
      else showLogin();
    }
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
  document.querySelector(".workspace-copy small").textContent = state.cloudMode
    ? "Zentrale PostgreSQL-Datenbank"
    : "Lokale Beispieldaten";
}

async function loadTenantData() {
  const tenantQuery = `tenantId=${encodeURIComponent(state.tenantId)}`;
  const [accountsResult, taxCodesResult, paymentMethodsResult, journalResult] = await Promise.all([
    apiRequest(`/api/accounts?${tenantQuery}`),
    apiRequest(`/api/tax-codes?${tenantQuery}`),
    apiRequest(`/api/payment-methods?${tenantQuery}`),
    apiRequest(`/api/journal?${tenantQuery}`),
  ]);
  state.accounts = accountsResult.accounts;
  state.taxCodes = taxCodesResult.taxCodes;
  state.paymentMethods = paymentMethodsResult.paymentMethods;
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
    return `<tr><td class="table-empty" colspan="8"><strong>${emptyTitle}</strong>${emptyText}</td></tr>`;
  }
  return entries.map((entry) => {
    const debitAccounts = entry.lines.filter((line) => line.debitCents > 0);
    const creditAccounts = entry.lines.filter((line) => line.creditCents > 0);
    const debitHtml = debitAccounts.map((line) => {
      const label = `${escapeHtml(line.accountId)} · ${escapeHtml(line.accountName)}`;
      return `<span class="account-line" title="${escapeHtml(label)}">${label}</span>`;
    }).join("");
    const creditHtml = creditAccounts.map((line) => {
      const label = `${escapeHtml(line.accountId)} · ${escapeHtml(line.accountName)}`;
      return `<span class="account-line" title="${escapeHtml(label)}">${label}</span>`;
    }).join("");
    return `
        <tr data-entry-id="${escapeHtml(entry.id)}">
        <td class="voucher-cell">${escapeHtml(entry.voucherNumber)}</td>
        <td>${entry.bookingSymbol ? `<span class="booking-symbol">${escapeHtml(entry.bookingSymbol)}</span>` : "—"}</td>
        <td>${formatDate(entry.date)}</td>
        <td class="entry-description">${escapeHtml(entry.description)}</td>
        <td class="account-cell">${debitHtml}</td>
        <td class="account-cell">${creditHtml}</td>
        <td class="amount-cell">${formatMoney(entry.grossCents)}</td>
        <td><span class="status-pill">Gebucht</span></td>
          <td class="actions-cell">
            <button class="icon-button edit-entry" data-entry-id="${escapeHtml(entry.id)}" type="button" aria-label="Bearbeiten" title="Bearbeiten">✎</button>
            <button class="icon-button delete-entry" data-entry-id="${escapeHtml(entry.id)}" type="button" aria-label="Löschen" title="Löschen">🗑</button>
          </td>
      </tr>`;
  }).join("");
}

function renderTable(entries, compact = false) {
  const visibleEntries = sortedEntries(entries);
  return `<div class="table-wrap"><table>
    <thead><tr><th>BELEG-NR.</th><th>SYMBOL</th><th>DATUM</th><th>BUCHUNGSTEXT</th><th>SOLL</th><th>HABEN</th><th class="amount-cell">BRUTTO</th><th>STATUS</th><th class="actions-cell">AKTIONEN</th></tr></thead>
    <tbody>${entryRows(compact ? visibleEntries.slice(0, 5) : visibleEntries)}</tbody>
  </table></div>`;
}

function renderDashboard() {
  const cashAndBankBalanceCents = calculateCashAndBankBalanceCents(state.entries, state.accounts);
  const newestEntry = sortedEntries()[0];
  const isNegative = bankBalanceCents < 0;
  pageContent.innerHTML = `
    <div class="page-heading">
      <div><span class="eyebrow">${weekdayFormatter.format(today).toLocaleUpperCase("de-AT")}, ${dateFormatter.format(today)}</span><h1>Buchhaltung im Überblick <span aria-hidden="true">✦</span></h1><p class="page-subtitle">Deine Belege und Journal-Einträge für ${escapeHtml(activeTenant()?.name ?? "")}.</p></div>
      <button class="button button-primary" data-action="new-entry" type="button"><span aria-hidden="true">＋</span> Neuer Beleg</button>
    </div>
    <div class="metric-grid">
      <article class="metric-card"><div class="metric-top"><span>Buchungen</span><span class="metric-icon" aria-hidden="true">▤</span></div><p class="metric-value">${state.entries.length}</p><p class="metric-detail">Einträge im Journal</p></article>
      <article class="metric-card ${isNegative ? "metric-card-negative" : ""}">
        <div class="metric-top"><span>Bankguthaben</span><span class="metric-icon" aria-hidden="true">${isNegative ? "↘" : "↗"}</span></div>
        <p class="metric-value">${formatMoney(bankBalanceCents)}</p>
        <p class="metric-detail">Kontostand · Bankkonten 2800–2899</p>
      </article>
      <article class="metric-card"><div class="metric-top"><span>Letzter Beleg</span><span class="metric-icon" aria-hidden="true">◷</span></div><p class="metric-value">${newestEntry ? formatDate(newestEntry.date) : "—"}</p><p class="metric-detail">${newestEntry ? escapeHtml(newestEntry.description) : "Noch keine Buchungen erfasst"}</p></article>
    </div>
    <section class="panel">
      <div class="panel-heading"><div><h2>Letzte Buchungen</h2><p>Die zuletzt erfassten Journal-Einträge</p></div><button class="text-button" data-page="journal" type="button">Zum Journal&nbsp; →</button></div>
      ${renderTable(state.entries, true)}
    </section>`;
}

function renderJournal(restoreCursor = null) {
  const filteredEntries = sortedEntries(filterJournalEntries(state.entries, state.query, state.accounts));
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
    renderJournal(cursor);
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
  const accountRoleLabels = {
    general: "Allgemein",
    receivable: "Forderung · AR",
    payable: "Verbindlichkeit · AP",
  };
  pageContent.innerHTML = `
    <div class="page-heading">
      <div><span class="eyebrow">STAMMDATEN</span><h1>Konten</h1><p class="page-subtitle">Konten aus dem bereitgestellten HAK-Kontenplan und mandantenspezifische Ergänzungen für ${escapeHtml(activeTenant()?.name ?? "")}.</p></div>
      <div class="accounts-toolbar"><input class="table-search" id="account-search" type="search" placeholder="Konto suchen …" aria-label="Konten durchsuchen" value="${escapeHtml(state.accountQuery)}"><button class="button button-primary account-add-button" data-action="new-account" type="button">＋ Konto anlegen</button><span class="sample-notice">Beispielkontenplan · keine vollständige Kontenrahmen- oder Rechtsprüfung</span></div>
    </div>
    <form class="account-import" id="account-import-form">
      <div><strong>Konten aus CSV importieren</strong><small>Spalten: code, name, type; optional: role, group. Typen: asset, liability, income, expense, tax. Bis zu 1.000 Konten.</small></div>
      <input type="file" name="file" accept=".csv,text/csv" required aria-label="CSV-Datei mit Konten auswählen">
      <button class="button" type="submit">Importieren</button>
      <p id="account-import-status" role="status" aria-live="polite"></p>
    </form>
    ${state.accountMessage ? `<p class="action-status" role="status">${escapeHtml(state.accountMessage)}</p>` : ""}
    <div class="account-list-scroll"><div class="accounts-grid">${groups.length ? groups.map((group) => {
      const groupAccounts = visibleAccounts.filter((account) => account.group === group);
      return `<section class="account-group"><header class="account-group-header"><span class="account-group-icon" aria-hidden="true">▦</span><div><h2>${escapeHtml(group)}</h2><p>${groupAccounts.length} ${groupAccounts.length === 1 ? "Konto" : "Konten"}</p></div></header>
        ${groupAccounts.map((account) => `<div class="account-row"><span class="account-number">${escapeHtml(account.id)}</span><span class="account-name">${escapeHtml(account.name)}</span><span class="account-role-pill">${escapeHtml(accountRoleLabels[account.role] ?? "Allgemein")}</span><span class="account-type">${accountTypeLabels[account.type] ?? escapeHtml(account.type)}</span><button class="button button-danger-quiet account-delete-button" data-delete-account="${escapeHtml(account.id)}" data-account-name="${escapeHtml(account.name)}" type="button" aria-label="Konto ${escapeHtml(account.id)} löschen">Löschen</button></div>`).join("")}</section>`;
    }).join("") : `<section class="panel table-empty"><strong>Keine Konten gefunden</strong>Ändere den Suchbegriff oder setze den Filter zurück.</section>`}</div></div>`;
  const search = document.querySelector("#account-search");
  search.addEventListener("input", () => {
    const cursor = search.selectionStart;
    state.accountQuery = search.value;
    renderAccounts();
    const nextSearch = document.querySelector("#account-search");
    nextSearch.focus();
    nextSearch.setSelectionRange(cursor, cursor);
  });
  document.querySelector("#account-import-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const status = document.querySelector("#account-import-status");
    const file = form.querySelector('input[type="file"]').files?.[0];
    status.textContent = "";
    try {
      if (!file) throw new Error("Wähle zuerst eine CSV-Datei aus.");
      const accounts = parseAccountCsv(await file.text());
      const result = await apiRequest(`/api/accounts/import?tenantId=${encodeURIComponent(state.tenantId)}`, {
        method: "POST",
        body: JSON.stringify({ accounts }),
      });
      state.accounts = [...state.accounts, ...result.accounts];
      state.accountQuery = "";
      renderAccounts();
      document.querySelector("#account-import-status").textContent = `${result.accounts.length} Konten wurden importiert.`;
      document.querySelector("#account-import-status").classList.add("is-success");
    } catch (error) {
      status.textContent = error.message;
      status.classList.remove("is-success");
    }
  });
}

function renderSettings() {
  const accountOptions = state.accounts.map((account) =>
    `<option value="${escapeHtml(account.id)}">${escapeHtml(account.id)} · ${escapeHtml(account.name)}</option>`
  ).join("");
  const paymentMethodRow = (method) => `
    <form class="payment-method-row" data-payment-method-form>
      <input type="hidden" name="id" value="${escapeHtml(method?.id ?? "")}">
      <label>Zahlungsart<input name="label" maxlength="60" required value="${escapeHtml(method?.label ?? "")}" placeholder="z. B. Bank"></label>
      <label>Buchungssymbol<input name="bookingSymbol" maxlength="12" required value="${escapeHtml(method?.bookingSymbol ?? "")}" placeholder="z. B. BA"></label>
      <label>Gegenkonto<select name="counterpartyAccountId" required>${accountOptions.replace(
        `value="${escapeHtml(method?.counterpartyAccountId ?? "")}"`,
        `value="${escapeHtml(method?.counterpartyAccountId ?? "")}" selected`,
      )}</select></label>
      <button class="button button-secondary" type="submit">${method ? "Speichern" : "Zahlungsart anlegen"}</button>
      <p class="form-error" role="alert"></p>
    </form>`;
  pageContent.innerHTML = `
    <div class="page-heading">
      <div><span class="eyebrow">MANDANTENEINSTELLUNGEN</span><h1>Einstellungen</h1><p class="page-subtitle">Zahlungsarten und Datenverwaltung für ${escapeHtml(activeTenant()?.name ?? "")}.</p></div>
    </div>
    <section class="panel">
      <div class="panel-heading"><div><h2>Zahlungsart-Zuordnung</h2><p>Beim Belegerfassen werden diese Werte vorgeschlagen; manuelle Gegenkonten bleiben erhalten.</p></div></div>
      <div class="payment-method-list">
        ${state.paymentMethods.map((method) => paymentMethodRow(method)).join("")}
        ${paymentMethodRow(null)}
      </div>
      <div class="panel-heading"><span class="sample-notice">Buchungssymbole sind mandantenspezifische Kürzel, keine normierten ÖEKR-Codes.</span></div>
    </section>`;
  pageContent.insertAdjacentHTML("beforeend", `
    <section class="panel danger-zone">
      <div class="panel-heading"><div><span class="eyebrow">DATENVERWALTUNG</span><h2>Gefahrenzone</h2><p>Diese Aktion entfernt alle Buchungen und Belegnummern dieses Mandanten. Konten, Steuerkennzeichen, Zahlungsarten, Perioden und Nummernkreise bleiben erhalten. Die Aktion kann nicht rückgängig gemacht werden.</p></div></div>
      ${state.settingsMessage ? `<p class="action-status" role="status">${escapeHtml(state.settingsMessage)}</p>` : ""}
      <button class="button button-danger" data-delete-journal type="button">Alle Buchungen löschen</button>
    </section>`);
}

function bookingCard(booking, voucherNumber = "") {
  if (!booking) return "";
  const accountName = (id) => state.accounts.find((account) => account.id === id)?.name ?? id ?? "–";
  const taxLabel = state.taxCodes.find((taxCode) => taxCode.id === booking.taxCodeId)?.label ?? booking.taxCodeId ?? "–";
  const date = String(booking.date ?? "");
  const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null;
  const dateLabel = parsedDate && !Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === date
    ? formatDate(date)
    : date || "–";
  const details = [
    ["Datum", dateLabel],
    ["Betrag", booking.grossAmount ? `${booking.grossAmount} EUR` : "–"],
    ["Konto", accountName(booking.accountId)],
    ["Gegenkonto", accountName(booking.counterpartyAccountId)],
    ["Steuercode", taxLabel],
    ["Text", booking.description || "–"],
  ];
  return `<section class="assistant-booking-card">
    <div class="assistant-card-title"><strong>${voucherNumber ? "Buchung bestätigt" : "Buchungsentwurf"}</strong>${voucherNumber ? `<span>${escapeHtml(voucherNumber)}</span>` : `<span>Nicht gebucht</span>`}</div>
    <dl>${details.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("")}</dl>
  </section>`;
}

function renderAssistant() {
  const isAdmin = activeTenant()?.role === "admin";
  const transcript = state.assistantMessages.map((message) => `
    <article class="assistant-message is-${message.role}">
      <span class="assistant-message-role">${message.role === "user" ? "Du" : "BetterBMD"}</span>
      ${message.source === "gemini" ? `<small class="assistant-source is-gemini">Gemini</small>` : message.source === "fallback" ? `<small class="assistant-source is-fallback">Fallback${message.reason ? ` · ${escapeHtml(message.reason)}` : ""}</small>` : ""}
      <p>${escapeHtml(message.text)}</p>
      ${bookingCard(message.booking ?? message.draft, message.entry?.voucherNumber)}
    </article>`).join("");
  const feedbackRows = state.feedbackEntries?.length
    ? state.feedbackEntries.map((item) => `<article class="feedback-row"><p>${escapeHtml(item.message)}</p><small>${escapeHtml(String(item.createdAt).slice(0, 10))}</small></article>`).join("")
    : `<p class="assistant-muted">${escapeHtml(state.feedbackError || (state.feedbackEntries === null ? "Lade Mandantenfeedback, um Einträge anzusehen." : "Noch kein Feedback für diesen Mandanten."))}</p>`;
  assistantDrawerContent.innerHTML = `
    <header class="assistant-drawer-header">
      <div class="assistant-brand"><span class="assistant-spark" aria-hidden="true">✦</span><div><h2 id="assistant-drawer-title">KI-Assistent</h2><small>${escapeHtml(activeTenant()?.name ?? "Aktiver Mandant")}</small></div></div>
      <button class="assistant-close" data-close-ai type="button" aria-label="Schließen">×</button>
    </header>
    <div class="assistant-tabs" role="tablist" aria-label="Assistentenmodus">
      <button class="assistant-tab ${state.assistantMode === "booking" ? "is-active" : ""}" data-assistant-mode="booking" type="button" role="tab" aria-selected="${state.assistantMode === "booking"}">Chat</button>
      <button class="assistant-tab ${state.assistantMode === "feedback" ? "is-active" : ""}" data-assistant-mode="feedback" type="button" role="tab" aria-selected="${state.assistantMode === "feedback"}">Feedback</button>
    </div>
    ${state.assistantMode === "booking" ? `
      <div class="assistant-conversation" id="assistant-conversation" role="log" aria-live="polite">
        ${transcript || `<article class="assistant-message is-assistant"><span class="assistant-message-role">BetterBMD</span><p>Beschreibe einen Ein- oder Ausgangsbeleg in eigenen Worten. Wenn alle Angaben sicher erkannt und geprüft sind, buche ich direkt; bei fehlenden Angaben erstelle ich einen Entwurf und frage nach. Enter sendet, Shift+Enter fügt eine neue Zeile ein.</p></article>`}
      </div>
      <form class="assistant-form" data-assistant-form>
        <label class="sr-only" for="assistant-prompt">Nachricht an den KI-Assistenten</label>
        <textarea id="assistant-prompt" name="prompt" rows="3" maxlength="2000" placeholder="Buchung beschreiben oder Beleg scannen …"></textarea>
        ${!state.cloudMode ? `<div class="assistant-attachment"><label class="button button-secondary" for="assistant-file"><span aria-hidden="true">▧</span> Beleg scannen</label><input id="assistant-file" name="image" type="file" accept="image/*,application/pdf" capture="environment"><small>${escapeHtml(state.selectedAssistantFile?.name ?? "Foto oder PDF · max. 10 MB")}</small></div>` : ""}
        <div class="assistant-form-footer"><small>Nur die Nachricht und nötige Mandanten-Stammdaten werden verarbeitet.</small><button class="button button-primary" type="submit" ${state.assistantBusy ? "disabled" : ""}>${state.assistantBusy ? "Prüfe …" : "Senden"}</button></div>
      </form>` : `
      <section class="assistant-feedback-panel">
        <p class="assistant-feedback-intro">Vorschläge werden separat und nur im aktiven Mandanten gespeichert. Feedback ansehen können Mandanten-Admins.</p>
        ${isAdmin ? `<div class="feedback-list">${feedbackRows}</div><button class="button button-secondary" data-load-feedback type="button">${state.feedbackEntries === null ? "Feedback laden" : "Aktualisieren"}</button>` : ""}
        <form class="assistant-form" data-assistant-form>
          <label class="field-label" for="assistant-prompt">Vorschlag oder Feedback</label>
          <textarea id="assistant-prompt" name="prompt" rows="4" maxlength="2000" placeholder="Was möchtest du verbessern?" required></textarea>
          <div class="assistant-form-footer"><small>Wird nicht als Buchung gespeichert.</small><button class="button button-primary" type="submit" ${state.assistantBusy ? "disabled" : ""}>${state.assistantBusy ? "Speichere …" : "Feedback senden"}</button></div>
        </form>
      </section>`}
  `;
  const conversation = assistantDrawerContent.querySelector("#assistant-conversation");
  if (conversation) conversation.scrollTop = conversation.scrollHeight;
}

function openAssistant() {
  state.assistantOpen = true;
  assistantOverlay.classList.remove("hidden");
  renderAssistant();
  assistantDrawerContent.querySelector("#assistant-prompt").focus();
}

function closeAssistant() {
  state.assistantOpen = false;
  assistantOverlay.classList.add("hidden");
  document.querySelector("[data-open-ai]")?.focus();
}

function readAssistantFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const result = String(reader.result ?? "");
      const separator = result.indexOf(",");
      if (separator < 0) {
        reject(new Error("Der Beleg konnte nicht gelesen werden."));
        return;
      }
      const extensionMimeTypes = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", pdf: "application/pdf" };
      const extension = file.name.split(".").pop()?.toLowerCase();
      resolve({ mimeType: file.type || extensionMimeTypes[extension] || "", data: result.slice(separator + 1) });
    });
    reader.addEventListener("error", () => reject(new Error("Der Beleg konnte nicht gelesen werden.")));
    reader.readAsDataURL(file);
  });
}

async function loadFeedbackItems() {
  const tenantId = state.tenantId;
  state.feedbackError = "";
  try {
    const result = await apiRequest(`/api/feedback?tenantId=${encodeURIComponent(tenantId)}`);
    if (tenantId === state.tenantId) state.feedbackEntries = result.feedback;
  } catch (error) {
    if (tenantId === state.tenantId) state.feedbackError = error.message;
  }
  if (state.assistantOpen && state.assistantMode === "feedback") renderAssistant();
}

function render() {
  renderTenantSelector();
  document.querySelector("#breadcrumb-current").textContent = {
    dashboard: "Übersicht",
    journal: "Journal",
    accounts: "Konten",
    settings: "Einstellungen",
    assistant: "Assistent",
  }[state.page];
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("is-active", item.dataset.page === state.page));
  if (state.page === "journal") renderJournal();
  else {
    if (state.page === "accounts") renderAccounts();
    else if (state.page === "settings") renderSettings();
    else renderDashboard();
  }
  if (state.assistantOpen) renderAssistant();
}

function showPageError(error) {
  pageContent.innerHTML = `<section class="panel error-panel" role="alert">${escapeHtml(error.message)}</section>`;
}

function setPage(page) {
  if (!["dashboard", "journal", "accounts", "settings"].includes(page)) return;
  setMobileMenuOpen(false);
  state.page = page;
  render();
}

function setMobileMenuOpen(open) {
  state.mobileMenuOpen = open;
  appShell.classList.toggle("is-menu-open", open);
  const toggle = document.querySelector("#mobile-menu-toggle");
  toggle.setAttribute("aria-expanded", String(open));
  toggle.setAttribute("aria-label", open ? "Navigation schließen" : "Navigation öffnen");
}

function populateAccountOptions() {
  const defaultType = document.querySelector("#entry-type").value === "purchase" ? "expense" : "income";
  document.querySelector("#entry-account-label").textContent = "Buchungskonto";
  const defaultAccount = state.accounts.find((account) => account.type === defaultType) ?? state.accounts[0];
  if (defaultAccount) selectAccount("entry-account", defaultAccount.id);
  else {
    document.querySelector("#entry-account").value = "";
    document.querySelector("#entry-account-input").value = "";
  }
  populatePaymentOptions();
}

function populateTaxOptions() {
  document.querySelector("#entry-tax-code").innerHTML = state.taxCodes.map((taxCode) =>
    `<option value="${escapeHtml(taxCode.id)}">${escapeHtml(taxCode.label)}</option>`
  ).join("");
}

function populatePaymentOptions() {
  const select = document.querySelector("#entry-payment-method");
  select.innerHTML = state.paymentMethods.map((method) =>
    `<option value="${escapeHtml(method.id)}">${escapeHtml(method.label)}</option>`
  ).join("");
  state.counterpartyManuallySelected = false;
  const defaultMethodId = document.querySelector("#entry-type").value === "sale" ? "receivable" : "payable";
  if (state.paymentMethods.some((method) => method.id === defaultMethodId)) select.value = defaultMethodId;
  applyPaymentMethodMapping();
}

function updateManualCounterpartyState() {
  document.querySelector("#counterparty-manual-state")
    .classList.toggle("hidden", !state.counterpartyManuallySelected);
  document.querySelector("#counterparty-suggestion-state")
    .classList.toggle("hidden", state.counterpartyManuallySelected || !document.querySelector("#entry-counterparty").value);
}

function selectAccount(field, accountId, manual = false) {
  const account = state.accounts.find((item) => item.id === accountId);
  const picker = document.querySelector(`[data-account-picker="${field}"]`);
  const input = picker.querySelector("[data-account-search]");
  const hidden = document.getElementById(field);
  const results = document.getElementById(input.getAttribute("aria-controls"));
  input.value = account ? `${account.id} · ${account.name}` : "";
  hidden.value = account?.id ?? "";
  results.classList.add("hidden");
  input.setAttribute("aria-expanded", "false");
  input.removeAttribute("aria-activedescendant");
  if (field === "entry-counterparty") {
    state.counterpartyManuallySelected = manual;
    updateManualCounterpartyState();
  } else if (field === "entry-account") {
    applyAccountSelectionSuggestion(account);
  }
}

function applyAccountSelectionSuggestion(account = state.accounts.find((item) => item.id === document.querySelector("#entry-account").value)) {
  if (!account) return;
  const methodSelect = document.querySelector("#entry-payment-method");
  const suggestion = suggestCounterpartyForAccount(
    account,
    document.querySelector("#entry-type").value,
    state.accounts,
    state.paymentMethods,
    methodSelect.value,
  );
  if (!suggestion) return;
  document.querySelector("#entry-type").value = suggestion.bookingType;
  if (suggestion.paymentMethodId) methodSelect.value = suggestion.paymentMethodId;
  document.querySelector("#entry-booking-symbol").value = suggestion.bookingSymbol;
  const counterpartyId = preserveManualCounterparty(
    document.querySelector("#entry-counterparty").value,
    suggestion.counterpartyAccountId,
    state.counterpartyManuallySelected,
  );
  if (counterpartyId !== document.querySelector("#entry-counterparty").value) {
    selectAccount("entry-counterparty", counterpartyId);
  }
}

function applyPaymentMethodMapping() {
  const method = state.paymentMethods.find((item) => item.id === document.querySelector("#entry-payment-method").value);
  document.querySelector("#entry-booking-symbol").value = method?.bookingSymbol ?? "";
  if (method && !state.counterpartyManuallySelected) {
    selectAccount("entry-counterparty", method.counterpartyAccountId);
  }
}

function renderAccountPicker(field, query = "") {
  const input = document.querySelector(`[data-account-picker="${field}"] [data-account-search]`);
  const results = document.getElementById(input.getAttribute("aria-controls"));
  const normalizedQuery = query.toLocaleLowerCase("de").trim();
  const matches = state.accounts.filter((account) =>
    `${account.id} ${account.name} ${account.group} ${account.role ?? ""}`
      .toLocaleLowerCase("de")
      .includes(normalizedQuery)
  );
  results.innerHTML = matches.length
    ? matches.map((account, index) => `
      <button class="account-picker-option" id="${field}-option-${index}" data-account-option="${escapeHtml(account.id)}" data-account-field="${field}" role="option" aria-selected="false" type="button">
        <strong>${escapeHtml(account.id)}</strong><span>${escapeHtml(account.name)}</span>
      </button>`).join("")
    : `<div class="account-picker-empty">Kein passendes Konto gefunden.</div>`;
  results.dataset.activeIndex = "-1";
  results.classList.remove("hidden");
  input.setAttribute("aria-expanded", "true");
}

function moveAccountPickerHighlight(input, direction) {
  const results = document.getElementById(input.getAttribute("aria-controls"));
  const options = [...results.querySelectorAll("[role=option]")];
  if (!options.length) return;
  const current = Number(results.dataset.activeIndex ?? -1);
  const next = Math.max(0, Math.min(options.length - 1, current + direction));
  results.dataset.activeIndex = String(next);
  options.forEach((option, index) => {
    const active = index === next;
    option.classList.toggle("is-highlighted", active);
    option.setAttribute("aria-selected", String(active));
  });
  input.setAttribute("aria-activedescendant", options[next].id);
  options[next].scrollIntoView({ block: "nearest" });
}

function openEntryDialog(entryToEdit = null) {
  document.querySelector("#form-error").textContent = "";
  entryForm.reset();
  state.counterpartyManuallySelected = false;
  entryForm.dataset.editId = "";
  document.querySelector("#entry-title").textContent = "Neue Buchung";
  document.querySelector(".dialog-footer .button-primary").textContent = "Beleg buchen ";
  document.querySelector(".dialog-footer .button-primary").insertAdjacentHTML("beforeend", '<span aria-hidden="true">↗</span>');

  if (entryToEdit) {
    entryForm.dataset.editId = entryToEdit.id;
    document.querySelector("#entry-title").textContent = "Buchung bearbeiten";
    document.querySelector(".dialog-footer .button-primary").textContent = "Änderungen speichern ";
    document.querySelector(".dialog-footer .button-primary").insertAdjacentHTML("beforeend", '<span aria-hidden="true">↗</span>');
    document.querySelector("#entry-date").value = entryToEdit.date;
    document.querySelector("#entry-description").value = entryToEdit.description;
    document.querySelector("#entry-type").value = entryToEdit.bookingType;
    document.querySelector("#entry-tax-code").value = entryToEdit.taxCodeId;
    document.querySelector("#entry-payment-method").value = entryToEdit.paymentMethodId;
    document.querySelector("#entry-booking-symbol").value = entryToEdit.bookingSymbol;

    // Extract account and counterparty from lines
    const debitLines = entryToEdit.lines.filter((line) => line.debitCents > 0);
    const creditLines = entryToEdit.lines.filter((line) => line.creditCents > 0);
    let accountLine, counterpartyLine;
    if (entryToEdit.bookingType === "purchase") {
      // Purchase: debit = expense account, credit = payment account
      accountLine = debitLines[0];
      counterpartyLine = creditLines[creditLines.length - 1];
    } else {
      // Sale: debit = payment account, credit = income account
      accountLine = creditLines[creditLines.length - 1];
      counterpartyLine = debitLines[0];
    }
    if (accountLine) {
      document.querySelector("#entry-account").value = accountLine.accountId;
      document.querySelector("#entry-account-input").value = `${accountLine.accountId} · ${accountLine.accountName}`;
    }
    if (counterpartyLine) {
      document.querySelector("#entry-counterparty").value = counterpartyLine.accountId;
      document.querySelector("#entry-counterparty-input").value = `${counterpartyLine.accountId} · ${counterpartyLine.accountName}`;
    }
    state.counterpartyManuallySelected = true;
  } else {
    const now = new Date();
    document.querySelector("#entry-date").value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  }
  populateAccountOptions();
  populateTaxOptions();
  applyAccountSelectionSuggestion();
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
  state.paymentMethods = [];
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

document.querySelector("#account-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const formData = Object.fromEntries(new FormData(event.currentTarget));
  const error = document.querySelector("#account-form-error");
  error.textContent = "";
  try {
    await apiRequest(`/api/accounts?tenantId=${encodeURIComponent(state.tenantId)}`, {
      method: "POST",
      body: JSON.stringify(formData),
    });
    document.querySelector("#account-dialog").close();
    await loadTenantData();
  } catch (cause) {
    error.textContent = cause.message;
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
  state.accountMessage = "";
  state.settingsMessage = "";
  state.assistantMessages = [];
  state.feedbackEntries = null;
  state.feedbackError = "";
  try {
    await loadTenantData();
  } catch (error) {
    showPageError(error);
  }
});

document.addEventListener("click", (event) => {
  if (event.target.closest("#mobile-menu-toggle")) {
    setMobileMenuOpen(!state.mobileMenuOpen);
    return;
  }
  if (event.target.closest("[data-close-menu]")) {
    setMobileMenuOpen(false);
    return;
  }
  if (event.target.closest("[data-open-ai]")) {
    setMobileMenuOpen(false);
    openAssistant();
    return;
  }
  if (event.target.closest("[data-close-ai]")) {
    closeAssistant();
    return;
  }
  const accountOption = event.target.closest("[data-account-option]");
  if (accountOption) {
    const field = accountOption.dataset.accountField;
    selectAccount(field, accountOption.dataset.accountOption, field === "entry-counterparty");
  }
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
  if (event.target.closest("[data-action='new-account']")) {
    document.querySelector("#account-form").reset();
    document.querySelector("#account-form-error").textContent = "";
    document.querySelector("#account-dialog").showModal();
    document.querySelector("#new-account-code").focus();
  }
});

document.addEventListener("input", (event) => {
  const input = event.target.closest("[data-account-search]");
  if (!input) return;
  const field = input.dataset.accountSearch;
  document.getElementById(field).value = "";
  if (field === "entry-counterparty") {
    state.counterpartyManuallySelected = false;
    updateManualCounterpartyState();
  }
  renderAccountPicker(field, input.value);
});

document.addEventListener("focusin", (event) => {
  const input = event.target.closest("[data-account-search]");
  if (input) renderAccountPicker(input.dataset.accountSearch, input.value);
});

document.addEventListener("focusout", (event) => {
  const input = event.target.closest("[data-account-search]");
  if (!input) return;
  const results = document.getElementById(input.getAttribute("aria-controls"));
  setTimeout(() => {
    if (!results.contains(document.activeElement)) {
      results.classList.add("hidden");
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    }
  }, 120);
});

pageContent.addEventListener("submit", async (event) => {
  const form = event.target.closest("[data-payment-method-form]");
  if (!form) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  if (!data.id) delete data.id;
  try {
    await apiRequest(`/api/payment-methods?tenantId=${encodeURIComponent(state.tenantId)}`, {
      method: "POST",
      body: JSON.stringify(data),
    });
    await loadTenantData();
  } catch (error) {
    form.querySelector(".form-error").textContent = error.message;
  }
});

pageContent.addEventListener("click", async (event) => {
  const editEntryButton = event.target.closest(".edit-entry");
  if (editEntryButton) {
    const entryId = editEntryButton.dataset.entryId;
    const entry = state.entries.find((e) => e.id === entryId);
    if (entry) {
      openEntryDialog(entry);
    }
    return;
  }
  const deleteEntryButton = event.target.closest(".delete-entry");
  if (deleteEntryButton) {
    const entryId = deleteEntryButton.dataset.entryId;
    const entry = state.entries.find((e) => e.id === entryId);
    if (!entry) return;
    if (!window.confirm(`Buchung ${entry.voucherNumber} · ${entry.description} wirklich löschen?`)) return;
    deleteEntryButton.disabled = true;
    try {
      await apiRequest(`/api/journal/${encodeURIComponent(entryId)}?tenantId=${encodeURIComponent(state.tenantId)}`, {
        method: "DELETE",
      });
      await loadTenantData();
    } catch (error) {
      alert(error.message);
      deleteEntryButton.disabled = false;
    }
    return;
  }
  const deleteAccountButton = event.target.closest("[data-delete-account]");
  if (deleteAccountButton) {
    const accountCode = deleteAccountButton.dataset.deleteAccount;
    const accountName = deleteAccountButton.dataset.accountName;
    if (!window.confirm(`Konto ${accountCode} · ${accountName} wirklich löschen? Nicht verwendete Konten werden entfernt.`)) return;
    deleteAccountButton.disabled = true;
    try {
      await apiRequest(`/api/accounts/${encodeURIComponent(accountCode)}?tenantId=${encodeURIComponent(state.tenantId)}`, {
        method: "DELETE",
        body: JSON.stringify({ confirm: true }),
      });
      state.accountMessage = `Konto ${accountCode} wurde gelöscht.`;
      await loadTenantData();
    } catch (error) {
      state.accountMessage = error.message;
      renderAccounts();
    }
    return;
  }
  if (event.target.closest("[data-delete-journal]")) {
    const tenantName = activeTenant()?.name ?? "aktiven Mandanten";
    if (!window.confirm(`Alle Buchungen von „${tenantName}“ unwiderruflich löschen? Konten und Einstellungen bleiben bestehen.`)) return;
    const button = event.target.closest("[data-delete-journal]");
    button.disabled = true;
    try {
      const result = await apiRequest(`/api/journal?tenantId=${encodeURIComponent(state.tenantId)}`, {
        method: "DELETE",
        body: JSON.stringify({ confirm: true }),
      });
      state.settingsMessage = `${result.deleted.entries} Buchungen und ${result.deleted.lines} Buchungszeilen wurden gelöscht.`;
      await loadTenantData();
    } catch (error) {
      state.settingsMessage = error.message;
      renderSettings();
    }
  }
});

assistantDrawerContent.addEventListener("submit", async (event) => {
  const form = event.target.closest("[data-assistant-form]");
  if (!form) return;
  event.preventDefault();
  const prompt = String(new FormData(form).get("prompt") ?? "").trim();
  const file = state.assistantMode === "booking" ? state.selectedAssistantFile : null;
  if ((!prompt && !file) || state.assistantBusy) return;
  if (file && file.size > 10 * 1024 * 1024) {
    state.assistantMessages.push({ role: "assistant", text: "Der Beleg darf höchstens 10 MiB groß sein." });
    renderAssistant();
    return;
  }
  const fileExtension = file?.name.split(".").pop()?.toLowerCase();
  const fileMimeType = file?.type || ({ jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", pdf: "application/pdf" })[fileExtension];
  if (file && !["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(fileMimeType)) {
    state.assistantMessages.push({ role: "assistant", text: "Unterstützt werden JPEG-, PNG-, WebP- und PDF-Belege." });
    renderAssistant();
    return;
  }
  state.assistantMessages.push({ role: "user", text: prompt || `Beleg angehängt: ${file.name}` });
  state.assistantBusy = true;
  renderAssistant();
  try {
    const image = file ? await readAssistantFile(file) : undefined;
    const submitPrompt = prompt || "Bitte analysiere den angehängten Beleg.";
    const outcome = await submitAssistantPrompt(submitPrompt, async (normalizedPrompt) => {
      if (state.assistantMode === "feedback") {
        await apiRequest(`/api/feedback?tenantId=${encodeURIComponent(state.tenantId)}`, {
          method: "POST",
          body: JSON.stringify({ message: normalizedPrompt }),
        });
        state.feedbackEntries = null;
        return { status: "feedback_saved", message: "Danke, dein Feedback wurde für diesen Mandanten gespeichert." };
      }
      const response = await apiRequest(`/api/ai/assistant?tenantId=${encodeURIComponent(state.tenantId)}`, {
        method: "POST",
        body: JSON.stringify({ prompt: file ? prompt : normalizedPrompt, ...(image ? { image } : {}) }),
      });
      if (response.status === "posted" || !file) state.selectedAssistantFile = null;
      return response;
    });
    if (!outcome) return;
    const { result, refreshError } = outcome;
    const posted = result.status === "posted";
    const accountName = (id) => {
      const account = state.accounts.find((item) => item.id === id);
      return account ? `${account.id} · ${account.name}` : id;
    };
    state.assistantMessages.push({
      role: "assistant",
      text: posted
        ? `${assistantPostedConfirmation(result, accountName)}${refreshError ? " Bitte Ansicht neu laden; die Buchung wurde gespeichert." : ""}`
        : result.message,
      entry: result.entry,
      booking: result.booking,
      draft: result.draft,
      source: result.source,
      reason: result.reason,
    });
  } catch (error) {
    state.assistantMessages.push({ role: "assistant", text: error.message });
  } finally {
    state.assistantBusy = false;
    renderAssistant();
  }
});

assistantDrawerContent.addEventListener("click", async (event) => {
  const modeButton = event.target.closest("[data-assistant-mode]");
  if (modeButton) {
    state.assistantMode = modeButton.dataset.assistantMode;
    renderAssistant();
    if (state.assistantMode === "feedback" && activeTenant()?.role === "admin" && state.feedbackEntries === null) {
      await loadFeedbackItems();
    }
    return;
  }
  if (event.target.closest("[data-load-feedback]")) await loadFeedbackItems();
});

assistantDrawerContent.addEventListener("change", (event) => {
  if (event.target.matches("#assistant-file")) {
    state.selectedAssistantFile = event.target.files?.[0] ?? null;
    renderAssistant();
    assistantDrawerContent.querySelector("#assistant-prompt")?.focus();
  }
});

document.querySelectorAll("[data-command-page]").forEach((button) => {
  button.addEventListener("click", () => {
    commandDialog.close();
    setPage(button.dataset.commandPage);
  });
});

document.querySelector(".close-dialog").addEventListener("click", () => entryDialog.close());
document.querySelector("#account-dialog .close-dialog").addEventListener("click", () => {
  document.querySelector("#account-dialog").close();
});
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
document.querySelector("#entry-payment-method").addEventListener("change", () => {
  state.counterpartyManuallySelected = false;
  applyPaymentMethodMapping();
});
document.querySelector("#entry-type").addEventListener("change", () => {
  const desiredType = document.querySelector("#entry-type").value === "sale" ? "income" : "expense";
  const selectedAccount = state.accounts.find((account) => account.id === document.querySelector("#entry-account").value);
  if (!selectedAccount || selectedAccount.type !== desiredType) {
    const defaultAccount = state.accounts.find((account) => account.type === desiredType);
    if (defaultAccount) selectAccount("entry-account", defaultAccount.id);
  }
  if (!state.counterpartyManuallySelected) applyAccountSelectionSuggestion();
});
assistantDrawerContent.addEventListener("keydown", (event) => {
  if (!event.target.matches("textarea[name='prompt']") || !shouldSubmitAssistantOnEnter(event)) return;
  event.preventDefault();
  if (!state.assistantBusy) event.target.form.requestSubmit();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.assistantOpen) {
    closeAssistant();
    return;
  }
  const accountInput = event.target.closest("[data-account-search]");
  if (accountInput) {
    const results = document.getElementById(accountInput.getAttribute("aria-controls"));
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (results.classList.contains("hidden")) renderAccountPicker(accountInput.dataset.accountSearch, accountInput.value);
      moveAccountPickerHighlight(accountInput, event.key === "ArrowDown" ? 1 : -1);
      event.preventDefault();
      return;
    }
    if (event.key === "Enter" && !results.classList.contains("hidden")) {
      const activeIndex = Number(results.dataset.activeIndex ?? -1);
      if (activeIndex >= 0) {
        const option = results.querySelectorAll("[data-account-option]")[activeIndex];
        if (option) {
          selectAccount(accountInput.dataset.accountSearch, option.dataset.accountOption, accountInput.dataset.accountSearch === "entry-counterparty");
          event.preventDefault();
          return;
        }
      }
    }
    if (event.key === "Escape") {
      results.classList.add("hidden");
      accountInput.setAttribute("aria-expanded", "false");
    }
  }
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
  if (!formData.accountId || !formData.counterpartyAccountId) {
    document.querySelector("#form-error").textContent = "Bitte wähle beide Konten aus der Kontenliste.";
    return;
  }
  const editId = entryForm.dataset.editId;
  const method = editId ? "PUT" : "POST";
  const url = editId
    ? `/api/journal/${encodeURIComponent(editId)}?tenantId=${encodeURIComponent(state.tenantId)}`
    : `/api/entries?tenantId=${encodeURIComponent(state.tenantId)}`;
  try {
    await apiRequest(url, { method, body: JSON.stringify(formData) });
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
    const runtime = await apiRequest("/api/runtime");
    state.cloudMode = runtime.mode === "cloud";
    const result = await apiRequest("/api/session");
    state.user = result.user;
    state.tenants = result.tenants;
    state.tenantId = result.tenants[0]?.id ?? "";
    if (!state.tenantId) throw new Error("Für diesen Benutzer ist kein Mandant freigeschaltet.");
    showApp();
    await loadTenantData();
  } catch {
    if (state.cloudMode) window.location.assign("/auth/sign-in");
    else showLogin();
  }
}

restoreSession();
