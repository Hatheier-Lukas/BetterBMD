# BetterBMD

Ein kleiner, browserbasierter MVP für eine moderne Buchhaltung: Kontenplan ansehen, ausgeglichene Buchungen erfassen und das Journal durchsuchen.

## Architekturvorschlag

Für den ersten MVP verwenden wir bewusst eine schlanke Browser-Anwendung ohne zusätzliche Abhängigkeiten:

- **UI:** semantisches HTML, CSS und JavaScript-Module
- **Geschäftslogik:** eigenständiges Modul mit validierten, ausgeglichenen Soll-/Haben-Buchungen
- **Datenhaltung:** zunächst `localStorage` für einen lokalen Prototyp
- **Ausbau:** bei geklärtem Mehrbenutzerbetrieb/API-Bedarf kann die Geschäftslogik in einen Backend-Service mit relationaler Datenbank (z. B. PostgreSQL) überführt werden.

Damit bleibt der Kernworkflow direkt ausführbar und die Buchungsregeln sind unabhängig von der Oberfläche testbar. Das MVP enthält noch keine Steuerberechnung, Periodenabschlüsse oder produktive Mehrmandanten-/Mehrbenutzerfähigkeit.

## Start

Im Projektverzeichnis einen statischen Server starten, zum Beispiel:

```sh
python3 -m http.server 8000
```

Danach <http://localhost:8000> im Browser öffnen. Buchungen werden nur lokal im Browser gespeichert.

## Tests

Die Tests verwenden den eingebauten Node.js-Test-Runner:

```sh
node --test
```

## Produktentscheidungen für den nächsten Schritt

1. Soll die Anwendung primär als Web-App, Desktop-App oder beides laufen?
2. Für welches Land und Steuerrecht (AT, DE oder ein anderes) soll sie ausgelegt werden?
3. Reicht für das MVP ein lokaler Prototyp, oder werden Anmeldung, gemeinsame Datenhaltung und mehrere Mandanten sofort benötigt?
