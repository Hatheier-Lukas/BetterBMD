# BetterBMD

Ein Buchhaltungs-MVP mit schneller Belegerfassung, Journal und klarer Mandantentrennung. Kontenplan und Steuerkennzeichen sind ein **Start-/Beispielbestand**, keine geprüfte vollständige ÖEKR- oder Rechtskonformität. Korrekturen/Stornos und weitere produktive Buchhaltungsfunktionen fehlen noch.

## Architektur

- **Cloud-Pfad:** Next.js App Router, Neon Managed Better Auth und PostgreSQL mit Drizzle ORM. Server-Routen authentifizieren Benutzer, prüfen die Mandantenmitgliedschaft und führen Zugriffe mit Transaktions-lokalem `app.user_id`/`app.tenant_id` aus. Die Migration aktiviert PostgreSQL Row-Level Security (RLS) und schützt gebuchte Datensätze vor Änderung/Löschung. Das ausdrücklich bestätigte Löschen aller Buchungen bleibt auf den aktiven Mandanten beschränkt und hebt den Unveränderlichkeitsschutz nur innerhalb dieser autorisierten Transaktion auf.
- **Lokaler Entwicklungsmodus:** der vorhandene Node.js-HTTP-Server und SQLite bleiben als eigenständiger, cloudfreier Modus erhalten. Er verwendet ein lokales konfiguriertes Login und zwei Beispielsmandanten.
- **Fachlogik:** `public/src/ledger.js` validiert Einkaufs-/Verkaufsbelege, berechnet Centbeträge und erstellt ausgeglichene Soll-/Haben-Zeilen. Die UI liegt in `public/`; `server/` und `lib/` kapseln lokalen bzw. Cloud-API- und Datenzugriff.
- **Buchungsassistent:** Der Header-/Sidebar-Button öffnet einen rechten Drawer mit Chat und Feedback-Tab. Enter sendet eine Nachricht, Shift+Enter fügt einen Zeilenumbruch ein; doppelte Anfragen während der Verarbeitung werden verhindert. Gemini `gemini-2.5-flash` verarbeitet nur die aktuelle Nachricht und den nötigen Kontext der aktiven Mandantenkonten, Steuercodes und Zahlungsarten; der Chatverlauf wird nicht übertragen. Ohne Key oder bei API-Fehlern greift eine deterministische lokale Erkennung. Ein Herkunfts-Badge kennzeichnet Gemini-Antworten und Fallbacks. Einkaufs- und Verkaufsbelege werden nur bei eindeutigen Pflichtangaben und erfolgreicher serverseitiger Validierung gebucht; sonst folgt ein Entwurf mit Rückfrage. Erfolgreiche Buchungen aktualisieren Dashboard und Journal. Feedback wird getrennt in `feedback_items` gespeichert und ist nur für Mandanten-Admins abrufbar.
- **Kontenplan:** `public/data/kontenplan-hak-at.json` ist eine unveränderte Projektkopie der bereitgestellten Quelle und speist den gemeinsamen Konten-Seed für lokale und neue Cloud-Mandanten. Die Datei enthält 144 Konten der Klassen 0–5; Klassen 6–9 fehlen. Der Bestand ist daher ausdrücklich kein vollständiger ÖEKR-Kontenplan und keine Rechtsprüfung. Die 10-%-/13-%-/20-%-Steuerkennzeichen sind Beispiele und verwenden mangels differenzierter Konten in der Quelle dieselben generischen Vorsteuer-/Umsatzsteuerkonten.
- **Cloud-Onboarding:** Neue Neon-Auth-Benutzer erstellen ihren ersten Mandanten selbst; sie erhalten dafür eine Admin-Mitgliedschaft. Konten, Steuerkennzeichen, Zahlungsarten und die aktuelle offene Jahresperiode werden mandantenspezifisch angelegt.
- **Mandantenspezifische Stammdaten:** Konten lassen sich einzeln anlegen oder als CSV importieren (Spalten `code,name,type`, optional `role,group`; bis zu 1.000 Konten pro Import). Kontoart `receivable` ist Aktiva, `payable` Passiva. Zahlungsarten ordnen ein Buchungssymbol und Gegenkonto zu; bei der Erfassung wird ein richtungsabhängiges Gegenkonto vorgeschlagen und kann manuell überschrieben werden. Import und Erfassung bleiben auf den aktiven Mandanten beschränkt.

Die Cloud- und lokale SQLite-Daten sind getrennt. Es werden keine lokalen Demo-Buchungen in Cloud-Mandanten importiert. Für Laufzeitverbindungen sollte ein eigener PostgreSQL-Rollenbenutzer ohne `BYPASSRLS` und ohne Tabellenbesitz verwendet werden; Migrationen werden mit einer separaten direkten Verbindung ausgeführt. PostgreSQL-Superuser können RLS grundsätzlich umgehen.

## Lokal starten

Voraussetzung ist Node.js **22.5 oder neuer**. In PowerShell im Projektverzeichnis:

```powershell
npm.cmd install
Copy-Item .env.example .env
```

In `.env` `LOCAL_LOGIN_EMAIL` und `LOCAL_LOGIN_PASSWORD` setzen (Passwort: mindestens 12 Zeichen). `SESSION_SECRET` mit mindestens 32 Bytes ersetzen; generieren lässt er sich so:

```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
npm.cmd start
```

`GEMINI_API_KEY` ist optional. Ohne Schlüssel oder bei Gemini-Ausfall versucht der Assistent eine lokale, strenge Erkennung; wenn dabei nicht alle Pflichtangaben eindeutig sind, bleibt es bei Entwurf und Rückfrage. Für Gemini trage den Schlüssel nur in `.env` ein: Er wird ausschließlich serverseitig über `process.env.GEMINI_API_KEY` verwendet und nie an den Browser übertragen oder protokolliert. Das Serverterminal protokolliert pro Anfrage nur, ob der Schlüssel konfiguriert ist und welches Modell angefragt wird; bei Providerfehlern zusätzlich den HTTP-Status und die Google-Fehlermeldung. Prompts, Konten, Beträge und Schlüsselwerte werden nicht protokolliert. Niemals den Schlüssel in `public/` oder eine `NEXT_PUBLIC_*`-Variable eintragen.

Die App ist unter <http://127.0.0.1:3000> erreichbar. SQLite wird beim ersten Start unter `data/betterbmd.sqlite` angelegt. `.env` und `data/` sind von Git ausgeschlossen. Dieser Modus nutzt weder Neon noch Neon Auth.

## Neon-Cloud-Modus

Voraussetzung: ein vom Benutzer ausgewähltes und bereits eingerichtetes Neon-Projekt mit aktiviertem Managed Better Auth. Dieses Repository enthält `neon.ts` mit `auth: true`, richtet aber **keine** Cloud-Ressourcen ein. Die Cloud-E2E-Anmeldung und die Migration wurden hier nicht ausgeführt.

In `.env.local` (nicht committen) setzen:

```dotenv
DATABASE_URL=postgresql://...-pooler...  # gepoolt, für App-Anfragen
DATABASE_URL_UNPOOLED=postgresql://...   # direkte Verbindung, nur Migrationen
NEON_AUTH_BASE_URL=https://...          # Auth-URL des ausgewählten Neon-Branches
NEON_AUTH_COOKIE_SECRET=...             # zufälliger Wert, mindestens 32 Zeichen
GEMINI_API_KEY=                         # optional; nur serverseitig für den Buchungsassistenten
```

`NEON_AUTH_COOKIE_SECRET` kann z. B. mit `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"` erzeugt werden. Geheimnisse gehören ausschließlich in lokale oder Deployment-Umgebungsvariablen. Managed Auth muss für den Branch aktiviert sein und die Auth-URL muss die von Neon angegebene URL enthalten.

Vor der Migration Zielprojekt/Branch und Backup prüfen. `npm.cmd run db:migrate` ändert das Schema der durch `DATABASE_URL_UNPOOLED` bezeichneten Datenbank; es wird nicht automatisch ausgeführt. `drizzle/` enthält das versionierte Schema samt RLS- und Unveränderlichkeitstriggern. Die neue Migration `0005_tenant_journal_delete` muss vor Nutzung der Cloud-Löschfunktion auf den Zielbranch angewendet werden. Danach Cloud-App lokal starten:

```powershell
npm.cmd run dev:cloud
```

Die Cloud-App läuft standardmäßig unter <http://localhost:3000>. Registrierung/Anmeldung verwendet Neon Managed Better Auth; ein neuer Benutzer muss beim ersten Besuch einen Mandanten anlegen. Es wurden weder Neon-Projekt/Branch erstellt noch Datenbankmigrationen oder Cloud-Seeds ausgeführt. Das MVP ersetzt keine fachliche oder steuerrechtliche Prüfung vor Produktivbetrieb.

## Checks

```powershell
npm.cmd test
npm.cmd run typecheck
npm.cmd run db:check
npm.cmd run build:cloud
```
