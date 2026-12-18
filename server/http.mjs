import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import {
  createPostedEntry,
  createSession,
  deleteSession,
  deleteJournalEntry,
  deleteTenantAccount,
  deleteTenantJournal,
  getCurrentFiscalYear,
  findUserByEmail,
  getSessionUser,
  hasOpenFiscalPeriod,
  hasTenantAccess,
  insertAccount,
  insertAccounts,
  listAccounts,
  listJournalEntries,
  listPaymentMethods,
  listTaxCodes,
  listFeedbackItems,
  listTenants,
  saveFeedbackItem,
  savePaymentMethod,
  updateJournalEntry,
} from "./database.mjs";
import { LedgerError } from "../public/src/ledger.js";
import { AssistantError, generateGeminiResponse, processAssistantMessage } from "./assistant.mjs";

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_ASSISTANT_BODY_BYTES = 14 * 1024 * 1024;
const MAX_ASSISTANT_IMAGE_BYTES = 10 * 1024 * 1024;
const loginAttempts = new Map();

function json(response, status, value, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  response.end(JSON.stringify(value));
}

function cookies(request) {
  return Object.fromEntries((request.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim().split("="))
    .filter(([name, value]) => name && value));
}

function parseJson(request, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const declaredLength = Number(request.headers["content-length"] ?? 0);
    if (declaredLength > maxBytes) {
      reject(Object.assign(new Error("Anfrage ist zu groß."), { status: 413 }));
      request.resume();
      return;
    }
    let body = "";
    let receivedBytes = 0;
    let exceeded = false;
    request.on("data", (chunk) => {
      if (exceeded) return;
      receivedBytes += Buffer.byteLength(chunk);
      if (receivedBytes > maxBytes) {
        exceeded = true;
        reject(Object.assign(new Error("Anfrage ist zu groß."), { status: 413 }));
        return;
      }
      body += chunk;
    });
    request.on("end", () => {
      if (exceeded) return;
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        reject(Object.assign(new Error("Ungültige JSON-Anfrage."), { status: 400 }));
      }
    });
    request.on("error", reject);
  });
}

export function validateAssistantImage(image) {
  if (!image || typeof image !== "object" || Array.isArray(image)
    || typeof image.mimeType !== "string" || typeof image.data !== "string") {
    throw new AssistantError("Der Beleganhang ist ungültig.", 400);
  }
  const { mimeType, data } = image;
  const maxEncodedLength = Math.ceil(MAX_ASSISTANT_IMAGE_BYTES / 3) * 4;
  const paddingLength = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const decodedSize = Math.floor(data.length / 4) * 3 - paddingLength;
  if (!data || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    throw new AssistantError("Der Beleganhang enthält ungültige Base64-Daten.", 400);
  }
  if (data.length > maxEncodedLength || decodedSize > MAX_ASSISTANT_IMAGE_BYTES) {
    throw new AssistantError("Der Beleg darf höchstens 10 MiB groß sein.", 413);
  }
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > MAX_ASSISTANT_IMAGE_BYTES) {
    throw new AssistantError("Der Beleg darf höchstens 10 MiB groß sein.", 413);
  }
  if (!bytes.length || bytes.toString("base64") !== data) {
    throw new AssistantError("Der Beleganhang enthält ungültige Base64-Daten.", 400);
  }
  const signatures = [
    { mimeType: "image/jpeg", valid: bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff },
    { mimeType: "image/png", valid: bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
    { mimeType: "image/webp", valid: bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP" },
    { mimeType: "application/pdf", valid: bytes.length >= 5 && bytes.toString("ascii", 0, 5) === "%PDF-" },
  ];
  const detected = signatures.find((signature) => signature.valid)?.mimeType;
  if (!detected || mimeType !== detected) {
    throw new AssistantError("Unterstützt werden gültige JPEG-, PNG-, WebP- und PDF-Belege.", 415);
  }
  return { mimeType: detected, data };
}

function requireSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) throw Object.assign(new Error("Die Anfrage benötigt eine gültige Herkunft."), { status: 403 });
  let url;
  try {
    url = new URL(origin);
  } catch {
    throw Object.assign(new Error("Ungültige Herkunft der Anfrage."), { status: 403 });
  }
  const host = request.headers.host;
  if (!host || url.host !== host || !["http:", "https:"].includes(url.protocol)) {
    throw Object.assign(new Error("Ungültige Herkunft der Anfrage."), { status: 403 });
  }
}

function getSessionToken(request) {
  return cookies(request).betterbmd_session;
}

function setSessionCookie(response, token, secure) {
  response.setHeader("Set-Cookie", `betterbmd_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${secure ? "; Secure" : ""}`);
}

function clearSessionCookie(response, secure) {
  response.setHeader("Set-Cookie", `betterbmd_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? "; Secure" : ""}`);
}

function loginIsLimited(ip) {
  const now = Date.now();
  const recent = (loginAttempts.get(ip) ?? []).filter((timestamp) => now - timestamp < 15 * 60 * 1000);
  loginAttempts.set(ip, recent);
  return recent.length >= 10;
}

function recordLoginFailure(ip) {
  const attempts = loginAttempts.get(ip) ?? [];
  attempts.push(Date.now());
  loginAttempts.set(ip, attempts);
}

function passwordMatches(configuredPassword, suppliedPassword) {
  const salt = createHash("sha256").update("betterbmd-local-login").digest();
  const configuredHash = scryptSync(configuredPassword, salt, 64);
  const suppliedHash = scryptSync(suppliedPassword, salt, 64);
  return timingSafeEqual(configuredHash, suppliedHash);
}

function tenantIdFrom(url) {
  const id = url.searchParams.get("tenantId") ?? "";
  if (!/^[a-z0-9-]{1,80}$/.test(id)) {
    throw Object.assign(new Error("Bitte wähle einen gültigen Mandanten."), { status: 400 });
  }
  return id;
}

function checkedDate(value, label) {
  if (!value) return "";
  const date = String(value);
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw Object.assign(new Error(`${label} ist ungültig.`), { status: 400 });
  }
  return date;
}

export function createHttpServer({ db, loginEmail, loginPassword, sessionSecret, assistantGenerate = generateGeminiResponse }) {
  const expectedEmail = loginEmail.toLocaleLowerCase("de");

  const server = createServer(async (request, response) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const secure = Boolean(request.socket.encrypted);
    try {
      const url = new URL(request.url, `http://${request.headers.host ?? "localhost"}`);
      const token = getSessionToken(request);

      if (request.method === "GET" && url.pathname === "/api/runtime") {
        json(response, 200, { mode: "local" });
        return;
      }

      if (url.pathname === "/api/login" && request.method === "POST") {
        requireSameOrigin(request);
        const ip = request.socket.remoteAddress ?? "local";
        if (loginIsLimited(ip)) {
          json(response, 429, { error: "Zu viele Anmeldeversuche. Bitte warte 15 Minuten." });
          return;
        }
        const body = await parseJson(request);
        const submittedEmail = String(body.email ?? "").trim().toLocaleLowerCase("de");
        const submittedPassword = String(body.password ?? "");
        const user = findUserByEmail(db, expectedEmail);
        const validPassword = passwordMatches(loginPassword, submittedPassword);
        if (submittedEmail !== expectedEmail || !user || !validPassword) {
          recordLoginFailure(ip);
          json(response, 401, { error: "E-Mail-Adresse oder Passwort ist nicht korrekt." });
          return;
        }
        loginAttempts.delete(ip);
        const sessionToken = randomBytes(32).toString("base64url");
        createSession(db, user.id, sessionToken, Date.now() + SESSION_TTL_MS, sessionSecret);
        setSessionCookie(response, sessionToken, secure);
        json(response, 200, { user, tenants: listTenants(db, user.id) });
        return;
      }

      if (url.pathname === "/api/session" && request.method === "GET") {
        const user = getSessionUser(db, token, sessionSecret);
        if (!user) {
          json(response, 401, { error: "Bitte melde dich an." });
          return;
        }
        json(response, 200, { user, tenants: listTenants(db, user.id) });
        return;
      }

      if (url.pathname === "/api/logout" && request.method === "POST") {
        requireSameOrigin(request);
        deleteSession(db, token, sessionSecret);
        clearSessionCookie(response, secure);
        json(response, 200, { ok: true });
        return;
      }

      if (url.pathname.startsWith("/api/")) {
        const user = getSessionUser(db, token, sessionSecret);
        if (!user) {
          json(response, 401, { error: "Bitte melde dich an." });
          return;
        }
        const tenantId = tenantIdFrom(url);
        if (!hasTenantAccess(db, user.id, tenantId)) {
          json(response, 404, { error: "Mandant nicht gefunden." });
          return;
        }
        if (request.method === "POST" && ["/api/ai/assistant", "/api/assistant"].includes(url.pathname)) {
          requireSameOrigin(request);
          const body = await parseJson(request, MAX_ASSISTANT_BODY_BYTES);
          const prompt = String(body.prompt ?? "").trim();
          if (prompt.length > 2000) throw new AssistantError("Die Nachricht darf höchstens 2.000 Zeichen lang sein.");
          const image = body.image === undefined || body.image === null ? undefined : validateAssistantImage(body.image);
          if (!prompt && !image) throw new AssistantError("Schreibe eine Nachricht oder wähle einen Beleganhang aus.");
          const context = {
            accounts: listAccounts(db, tenantId),
            taxCodes: listTaxCodes(db, tenantId),
            paymentMethods: listPaymentMethods(db, tenantId),
            currentFiscalYear: getCurrentFiscalYear(db, tenantId),
          };
          const result = await processAssistantMessage({
            prompt,
            image,
            context,
            generate: (input) => assistantGenerate({ ...input, image }),
            hasOpenPeriod: (date) => hasOpenFiscalPeriod(db, tenantId, date),
            post: (entry) => createPostedEntry(db, tenantId, user.id, entry),
            saveFeedback: (message) => saveFeedbackItem(db, tenantId, user.id, message),
          });
          json(response, 200, result);
          return;
        }
        if (request.method === "POST" && ["/api/feedback", "/api/assistant/feedback"].includes(url.pathname)) {
          requireSameOrigin(request);
          const body = await parseJson(request);
          const feedback = saveFeedbackItem(db, tenantId, user.id, body.message);
          json(response, 201, { feedback });
          return;
        }
        if (request.method === "GET" && ["/api/feedback", "/api/assistant/feedback"].includes(url.pathname)) {
          json(response, 200, { feedback: listFeedbackItems(db, tenantId, user.id) });
          return;
        }
        if (request.method === "GET" && url.pathname === "/api/accounts") {
          json(response, 200, { accounts: listAccounts(db, tenantId) });
          return;
        }
        if (request.method === "POST" && url.pathname === "/api/accounts") {
          requireSameOrigin(request);
          const account = insertAccount(db, tenantId, await parseJson(request));
          json(response, 201, { account });
          return;
        }
        if (request.method === "POST" && url.pathname === "/api/accounts/import") {
          requireSameOrigin(request);
          const body = await parseJson(request);
          const accounts = insertAccounts(db, tenantId, body.accounts);
          json(response, 201, { accounts });
          return;
        }
        if (request.method === "GET" && url.pathname === "/api/payment-methods") {
          json(response, 200, { paymentMethods: listPaymentMethods(db, tenantId) });
          return;
        }
        if (request.method === "POST" && url.pathname === "/api/payment-methods") {
          requireSameOrigin(request);
          const paymentMethod = savePaymentMethod(db, tenantId, await parseJson(request));
          json(response, 200, { paymentMethod });
          return;
        }
        if (request.method === "GET" && url.pathname === "/api/tax-codes") {
          json(response, 200, { taxCodes: listTaxCodes(db, tenantId) });
          return;
        }
        if (request.method === "GET" && url.pathname === "/api/journal") {
          const from = checkedDate(url.searchParams.get("from"), "Startdatum");
          const to = checkedDate(url.searchParams.get("to"), "Enddatum");
          json(response, 200, {
            entries: listJournalEntries(db, tenantId, {
              query: (url.searchParams.get("q") ?? "").trim().slice(0, 100),
              from,
              to,
            }),
          });
          return;
        }
                const journalEntryMatch = url.pathname.match(/^\/api\/journal\/([^/]+)$/);
                if (journalEntryMatch) {
                  const entryId = decodeURIComponent(journalEntryMatch[1]);
                  if (request.method === "PUT") {
                    requireSameOrigin(request);
                    const body = await parseJson(request);
                    const entry = updateJournalEntry(db, tenantId, entryId, body);
                    json(response, 200, { entry });
                    return;
                  }
                  if (request.method === "DELETE") {
                    requireSameOrigin(request);
                    const deleted = deleteJournalEntry(db, tenantId, entryId);
                    if (!deleted) {
                      json(response, 404, { error: "Buchung nicht gefunden." });
                      return;
                    }
                    json(response, 200, { deleted: entryId });
                    return;
                  }
                }
        if (request.method === "DELETE" && url.pathname === "/api/journal") {
          requireSameOrigin(request);
          const body = await parseJson(request);
          if (body.confirm !== true) {
            throw Object.assign(new Error("Bitte bestätige das Löschen aller Buchungen."), { status: 400 });
          }
          const deleted = deleteTenantJournal(db, tenantId);
          json(response, 200, { deleted });
          return;
        }
        const accountDeleteMatch = url.pathname.match(/^\/api\/accounts\/([^/]+)$/);
        if (request.method === "DELETE" && accountDeleteMatch) {
          requireSameOrigin(request);
          const accountCode = decodeURIComponent(accountDeleteMatch[1]);
          if (!/^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$/.test(accountCode)) {
            throw Object.assign(new Error("Ungültige Kontonummer."), { status: 400 });
          }
          const body = await parseJson(request);
          if (body.confirm !== true) {
            throw Object.assign(new Error("Bitte bestätige das Löschen des Kontos."), { status: 400 });
          }
          deleteTenantAccount(db, tenantId, accountCode);
          json(response, 200, { deleted: accountCode });
          return;
        }
        if (request.method === "POST" && url.pathname === "/api/entries") {
          requireSameOrigin(request);
          const body = await parseJson(request);
          const entry = createPostedEntry(db, tenantId, user.id, body);
          json(response, 201, { entry });
          return;
        }
        json(response, 404, { error: "Endpunkt nicht gefunden." });
        return;
      }

      if (request.method === "GET" && url.pathname === "/") {
        response.writeHead(302, { Location: "/index.html", "Cache-Control": "no-store" });
        response.end();
        return;
      }

      if (request.method === "GET" && [
        "/index.html",
        "/styles.css",
        "/src/app.js",
        "/src/assistant-ui.js",
        "/src/ledger.js",
        "/data/kontenplan-hak-at.json",
      ].includes(url.pathname)) {
        const root = new URL("../public/", import.meta.url);
        const fileUrl = new URL(`.${url.pathname}`, root);
        const file = await import("node:fs/promises").then((fs) => fs.readFile(fileUrl));
        const contentType = url.pathname.endsWith(".css") ? "text/css; charset=utf-8"
          : url.pathname.endsWith(".js") ? "text/javascript; charset=utf-8"
            : url.pathname.endsWith(".json") ? "application/json; charset=utf-8"
              : "text/html; charset=utf-8";
        response.writeHead(200, {
          "Content-Type": contentType,
          "Cache-Control": "no-store",
        });
        response.end(file);
        return;
      }
      json(response, 404, { error: "Nicht gefunden." });
    } catch (error) {
      if (response.headersSent || response.destroyed) return;
      const status = error.status ?? (error instanceof LedgerError || error instanceof AssistantError ? 400 : 500);
      json(response, status, { error: status === 500 ? "Interner Fehler. Bitte Serverprotokoll prüfen." : error.message });
      if (status === 500) console.error(error);
    }
  });
  return server;
}
