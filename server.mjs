import { resolve } from "node:path";
import { openDatabase } from "./server/database.mjs";
import { loadLocalEnv } from "./server/env.mjs";
import { createHttpServer } from "./server/http.mjs";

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
