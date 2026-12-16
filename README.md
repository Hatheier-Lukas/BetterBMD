# BetterBMD

Ein lokal ausführbares Buchhaltungs-MVP mit Anmeldung, Mandantenwechsel, Beispielkontenplan, steuerbasierter Belegerfassung und Journal. Der Kontenplan und die Steuerkennzeichen sind ausdrücklich Start-/Beispieldaten, keine geprüfte vollständige ÖEKR- oder Rechtskonformität.

## Aufbau

- **Oberfläche:** responsives HTML, CSS und JavaScript-Module in `index.html`, `styles.css` und `src/app.js`.
- **API und Anmeldung:** lokaler Node.js-HTTP-Server in `server/http.mjs`. Anmeldung nutzt ein nur lokal konfiguriertes Konto, zufällige opake Sitzungs-Cookies (`HttpOnly`, `SameSite=Strict`) und sitzungsgebundene HMAC-Hashes.
- **Fachlogik:** `src/ledger.js` validiert Ein- und Ausgangsbelege, berechnet Steuerbeträge in Cent und erzeugt ausgeglichene Soll-/Haben-Zeilen.
- **Datenzugriff:** `server/database.mjs` und `server/schema.sql` verwenden SQLite. Mandantenmitgliedschaft wird serverseitig bei jedem mandantenbezogenen Abruf und jeder Buchung geprüft. Zusammengesetzte Fremdschlüssel binden Belege, Perioden, Konten und Buchungszeilen an denselben Mandanten.
- **Buchungsintegrität:** offene Buchungsperiode erforderlich, fortlaufender Belegnummernkreis je Mandant und Jahr, transaktionales Speichern, und Datenbank-Trigger verhindern Änderungen/Löschungen gebuchter Belege. Korrekturen/Stornos sind noch nicht implementiert.

Die lokale Variante ist ein Entwicklungsmodus mit einem konfigurierten Benutzer und zwei isolierten Beispielsmandanten. Sie ist nicht als produktionsreife Mehrbenutzer-Authentifizierung oder als Cloud-Betrieb gedacht. Die lokale SQLite-Datei wird nicht verschlüsselt; verwende den Modus nur mit unvertraulichen Beispieldaten auf einem geschützten Rechner. Es wird keine Neon-Ressource angelegt oder kontaktiert.

## Lokal starten

Voraussetzung ist Node.js **22.5 oder neuer** (`node:sqlite` wird ohne zusätzliche Pakete verwendet). In PowerShell im Projektverzeichnis:

```powershell
Copy-Item .env.example .env
```

In `.env` `LOCAL_LOGIN_EMAIL` und `LOCAL_LOGIN_PASSWORD` für das lokale Login setzen (Passwort: mindestens 12 Zeichen). `SESSION_SECRET` durch einen eigenen zufälligen Wert mit mindestens 32 Bytes ersetzen; generieren lässt er sich so:

```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

Dann starten:

```powershell
npm.cmd start
```

Die Web-App ist unter <http://127.0.0.1:3000> erreichbar. Die Datenbank wird beim ersten Start unter `data/betterbmd.sqlite` angelegt. `.env` und `data/` sind von Git ausgeschlossen. Für einen frischen lokalen Beispieldatenbestand die App beenden und ausschließlich die Datei `data/betterbmd.sqlite` löschen; sie wird beim nächsten Start neu erstellt.

## Tests

```powershell
npm.cmd test
```

## Cloud-Ausbau (noch nicht angeschlossen)

Der aktuelle lokale Server nutzt absichtlich kein Neon und keine Cloud-Anmeldung. Für den geplanten Hosting-Ausbau sind mindestens eine Neon-PostgreSQL-Verbindung (`DATABASE_URL`, gepoolt für App-Anfragen; `DATABASE_URL_UNPOOLED`, direkt für Migrationen) sowie der Managed-Neon-Auth-Endpunkt (`NEON_AUTH_BASE_URL`) erforderlich. Die Werte gehören nur in lokale/Deployment-Umgebungsvariablen, nie ins Repository. Vor dem Produktivbetrieb müssen Auth, PostgreSQL-/Drizzle-Schema und Migrationen, tenant-scoped Datenzugriff samt RLS, Rollen/Rechte, Stornoabläufe, Backups und Steuer-/Kontenrahmenprüfung noch implementiert und getestet werden. Die Variablen in `.env.example` für Neon sind Dokumentationshinweise und werden von der lokalen App derzeit nicht gelesen.

## Fachlicher Umfang und Grenzen

Das MVP bucht einfache Einkaufs- und Verkaufsbelege mit Beispiel-Steuerkennzeichen von 20 %, 13 %, 10 % und 0 %. Für einen steuerpflichtigen Beleg entstehen Netto-, Steuer- und Bruttozeilen. Steuerkennzeichen und Kontenbezeichnungen dienen nur als Ausgangspunkt; ihre steuerliche Anwendbarkeit hängt vom konkreten Geschäftsvorfall ab und ist nicht geprüft. Perioden werden beim Start für das aktuelle Kalenderjahr als offen angelegt. Kontenpflege, Anlagenbuchhaltung, Zahlungsabgleich, Mahnwesen, Stornos und produktive Benutzer-/Rollenverwaltung fehlen noch.
