# STAGE INVENTORY

STAGE INVENTORY verwaltet privates und gemeinsames Equipment. Der Entwicklungsstand für v0.1.0 ist in [TASKS.md](TASKS.md) festgehalten. Für eine Veröffentlichung gilt die Abnahme in [TESTING.md](TESTING.md).

## Lokal unter Windows starten

1. Node aus [.node-version](.node-version) und PostgreSQL 18 installieren. Eine leere Entwicklungsdatenbank mit einem eigenen Datenbankbenutzer anlegen.
2. PowerShell im Projektordner öffnen. pnpm in der gepinnten Version installieren und die Abhängigkeiten auflösen.

   ```powershell
   npm.cmd install --global pnpm@10.34.9
   pnpm.cmd install --frozen-lockfile
   ```

3. `.env.example` nach `.env` kopieren. `DATABASE_URL` für die Entwicklungsdatenbank eintragen. Mit dem folgenden PowerShell-Befehl drei getrennte Werte für `SETUP_TOKEN`, `SESSION_SECRET` und `ENCRYPTION_KEY` erzeugen und lokal eintragen.

   ```powershell
   node -e "for (const name of ['SETUP_TOKEN','SESSION_SECRET','ENCRYPTION_KEY']) console.log(name + '=' + require('node:crypto').randomBytes(32).toString('hex'))"
   ```

4. Migrationen anwenden und die Entwicklung starten.

   ```powershell
   pnpm.cmd --filter @stage/database migrate
   pnpm.cmd dev
   ```

5. `http://localhost:5173` öffnen und den Einrichtungsassistenten mit `SETUP_TOKEN` abschließen. Beim Setup entstehen das Administrationskonto, ein privater Bereich und der gewählte gemeinsame Bereich. Setze `OPENAPI_UI=true`, um in der lokalen Entwicklung die API-Dokumentation unter `/api/dokumentation` zu öffnen.

Für einen lokalen Smoke-Test des produktionsnahen Builds `pnpm.cmd build` ausführen, `PUBLIC_BASE_URL=http://127.0.0.1:3000` für den Start setzen und `pnpm.cmd --filter @stage/server start` ausführen. Fastify liefert Web-App und API gemeinsam aus. Für den produktiven Betrieb verlangt der Server eine HTTPS-Origin.

## Prüfen

`pnpm.cmd verify` führt Lint, Build, Typecheck und Vitest aus. Mit `STAGE_TEST_DATABASE_URL` laufen zusätzlich PostgreSQL-Integrationstests. Diese erzeugen pro Suite ein eigenes Schema und wenden die Migrationen an. Verwende dafür eine separate Testdatenbank mit dem Recht zum Anlegen von Schemas.

`pnpm.cmd test:e2e` startet den gebauten lokalen Server und nutzt ebenfalls `STAGE_TEST_DATABASE_URL`. Der Browser lässt sich mit `pnpm.cmd exec playwright install chromium` installieren. Auf einem Windows-Host mit Edge kann `STAGE_E2E_BROWSER=msedge` verwendet werden.

Für den Restore-Test setze `STAGE_TEST_PG_BIN` auf das Verzeichnis von PostgreSQL 18 mit `pg_dump` und `pg_restore`. Der Testbenutzer braucht im isolierten Cluster das Recht, zwei Testdatenbanken anzulegen. `STAGE_PERF=1` aktiviert die Messung mit 10.000 synthetischen Gegenständen.

## Clients bauen

| Paket | Befehl | Ausgabe |
|---|---|---|
| Windows 64 Bit | `pnpm.cmd --filter @stage/desktop package:win` | `apps/desktop/release/StageInventory-Setup.exe` |
| Android | `pnpm.cmd --filter @stage/android package:debug` | `apps/android/release/StageInventory-Android-debug.apk` |
| STAGE Print Agent | `./apps/print-agent/package.ps1 -Dotnet <dotnet.exe> -MakeNsis <makensis.exe>` | `apps/print-agent/release/StagePrintAgent-Setup.exe` |
| Server-ZIP | `pnpm.cmd build`, danach `./deploy/server-package.ps1` | `release/StageInventory-Server.zip` |

Der APK-Build nutzt JDK 21, `ANDROID_HOME`, SDK-Plattform 36 und Build Tools 35.0.0 und 36.0.0. Die Debug-APK trägt einen Entwicklungsschlüssel. Windows-Testinstaller entstehen ohne Authenticode-Signatur. Nur der manuell gestartete private Workflow erzeugt mit Betreiber-Schlüsseln signierte Freigabepakete. [Betriebsanleitung](docs/operations.md)

Nach Installation des Brother-Treibers zeigt `StagePrintAgent.exe printers` die erkannten QL-800-Warteschlangen. Erzeuge im Label Studio einen Kopplungscode. Gib ihn bei `StagePrintAgent.exe pair https://<server>` an der verdeckten Eingabe ein und starte den Agent im gleichen Windows-Benutzerkonto mit `StagePrintAgent.exe run`.

## Projektdokumentation

- [Masterkonzept](MASTERKONZEPT.md), [Anforderungen](REQUIREMENTS.md) und [Roadmap](ROADMAP.md)
- [Technische Entscheidungen](docs/decisions.md), [Architektur](ARCHITECTURE.md), [Datenbank](DATABASE.md) und [API](API.md)
- [Betrieb und Wiederherstellung](docs/operations.md), [Prüfmatrix](docs/traceability.md) und [Leistungsmessung](docs/performance.md)
- [Fortschritt](TASKS.md), [Changelog](CHANGELOG.md) und [offene Abnahmen](BLOCKERS.md)
