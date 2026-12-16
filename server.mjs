import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { openDatabase } from "./server/database.mjs";
import { createHttpServer } from "./server/http.mjs";

function loadLocalEnv(path = resolve(".env")) {
  if (!existsSync(path)) return;
  const contents = readFileSync(path, "utf8");
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match || match[2].startsWith("#") || process.env[match[1]] !== undefined) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[match[1]] = value;
  }
}

loadLocalEnv();
const loginEmail = process.env.LOCAL_LOGIN_EMAIL ?? "";
const loginPassword = process.env.LOCAL_LOGIN_PASSWORD ?? "";
const sessionSecret = process.env.SESSION_SECRET ?? "";
if (!loginEmail.includes("@")) throw new Error("LOCAL_LOGIN_EMAIL muss eine gültige E-Mail-Adresse sein.");
if (loginPassword.length < 12 || loginPassword.startsWith("replace-with-")) {
  throw new Error("LOCAL_LOGIN_PASSWORD muss ein eigenes Passwort mit mindestens 12 Zeichen sein.");
}
if (Buffer.byteLength(sessionSecret) < 32 || sessionSecret.startsWith("replace-with-")) {
  throw new Error("SESSION_SECRET muss ein eigener zufälliger Wert mit mindestens 32 Bytes sein.");
}

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT ist ungültig.");
const host = process.env.HOST ?? "127.0.0.1";
if (!["127.0.0.1", "::1", "localhost"].includes(host)) {
  throw new Error("Der lokale Entwicklungsserver darf nur an localhost gebunden werden.");
}

const db = openDatabase(process.env.DATABASE_PATH ?? "./data/betterbmd.sqlite", loginEmail);
const server = createHttpServer({ db, loginEmail, loginPassword, sessionSecret });
server.listen(port, host, () => {
  console.log(`BetterBMD läuft lokal unter http://${host}:${port}`);
  console.log("Lokaler Entwicklungsmodus: SQLite, ein konfigurierter Benutzer, Beispieldaten.");
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  });
}
