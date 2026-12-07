# STAGE INVENTORY betreiben

## Windows Server

Der Installationspfad wurde auf Windows Server 2025 mit getrennten lokalen Diensten für Web/API und Worker geprüft. Installiere Node 24 aus `.node-version`, pnpm 10.34.9, PostgreSQL 18 und den passenden PostgreSQL-Client. Die Anwendungsdatenbank braucht einen eigenen Datenbankbenutzer mit Eigentumsrechten für die Migrationen. Datenbank und API bleiben lokal erreichbar.

1. Entpacke `StageInventory-Server.zip` in einen eigenen Release-Ordner, den nur Administratoren beschreiben können. Führe dort `pnpm.cmd --filter @stage/server... --filter @stage/web... install --frozen-lockfile` aus.
2. Lade WinSW 2.12.0 für x64 aus dem Projekt-Release. Das Installationsskript prüft den SHA-256-Wert `05B82D46AD331CC16BDC00DE5C6332C1EF818DF8CEEFCD49C726553209B3A0DA`. [WinSW 2.12.0](https://github.com/winsw/winsw/releases/tag/v2.12.0)
3. Rufe das Skript in einer erhöhten PowerShell auf. Die PostgreSQL-Verbindung gibst du verdeckt ein. Mit `-WhatIf` kannst du den Aufruf vorab prüfen.

   ```powershell
   ./deploy/windows/install.ps1 -ReleasePath 'C:\StageInventory\0.1.0' `
     -WinSWPath 'C:\StageInventory\WinSW-x64.exe' `
     -PostgresBin 'C:\Program Files\PostgreSQL\18\bin' `
     -PublicBaseUrl 'https://inventar.example.org'
   ```

4. Richte im Reverse Proxy einen HTTPS-Host ein, der einschließlich WebSocket-Upgrades auf `127.0.0.1:3000` weiterleitet. Ersetze den Beispielhost durch deine Domain. Begrenze die öffentliche Firewall-Freigabe auf HTTPS. Der Proxy muss JSON- und Multipart-Uploads innerhalb des konfigurierten `MAX_UPLOAD_BYTES` zulassen. Ersetzt der Proxy eingehende Weiterleitungsheader durch die tatsächliche Client-IP, kann die API diese für IP-Limits verwenden. Trage dafür unter `TRUST_PROXY_ADDRESSES` nur die direkten, vertrauenswürdigen Proxy-IP-Adressen ein.
5. Öffne den Einrichtungsassistenten über HTTPS. Nutze das Setup-Token aus dem geschützten `settings.env` unter `ProgramData\StageInventory`. Behalte Zugriff auf die vertraulichen Schlüssel für Sicherungen und spätere Wiederherstellung.

`status.ps1 -Tail 30` zeigt Dienstzustand und lokale Protokolle. `uninstall.ps1` entfernt beide Dienste nach Bestätigung. Sicherungen, Einstellungen und Daten bleiben im Datenordner. Die Dienste laufen unter virtuellen, niedrig privilegierten Windows-Konten mit ACLs für den Release- und Datenpfad. [Microsoft-Dienstkonten](https://learn.microsoft.com/en-us/windows/security/identity-protection/access-control/service-accounts)

## Compose in einer Linux-VM

Die Compose-Datei verwendet PostgreSQL 18.7, einen Migrationslauf, API und Worker. PostgreSQL hängt am internen Netz. Der API-Port ist innerhalb der VM an Loopback gebunden und für einen lokalen Reverse Proxy vorgesehen. Erzeuge lokale Dateien unter `deploy/secrets` für `database_password`, `database_url`, `session_secret`, `encryption_key`, `backup_key` und `setup_token`. Verwende für die Datenbank-URL den Hostnamen `db`. Die Dienst-ID 10001 benötigt Leserechte an den eingebundenen App-Secrets, PostgreSQL Leserechte am Passwort. Schütze die Dateien über Linux-Dateirechte.

```sh
PUBLIC_BASE_URL=https://inventar.example.org docker compose config --quiet
PUBLIC_BASE_URL=https://inventar.example.org docker compose up -d --build
```

## Datensicherung, Restore und Update

Der Worker erstellt standardmäßig ab 03:00 Serverzeit eine tägliche Sicherung. `BACKUP_HOUR` wählt eine andere Stunde. Das Backup-Center und `backup.ps1` unterstützen manuelle Sicherungen und die Prüfsummenkontrolle. Eine Sicherung enthält einen konsistenten PostgreSQL-Dump, die referenzierten Inventardateien und ein verschlüsseltes Manifest mit Prüfsummen. Geschützte Betreiberschlüssel und externe Konfigurationen wie Firebase werden separat gesichert. Für eine manuelle Aufbewahrungsregel eignen sich 30 Tages-, 12 Wochen- und 12 Monatssicherungen. Das Skript löscht keine fertiggestellten Sicherungen.

1. Prüfe die Sicherung mit `./deploy/windows/backup.ps1 -Verify <ID>`.
2. Stelle eine leere separate PostgreSQL-Datenbank und einen neuen Datenordner bereit.
3. Führe `./deploy/windows/restore.ps1 -BackupId <ID> -TargetDataDir <neuer-Pfad>` aus. Gib nach der Bestätigung die Zielverbindung verdeckt ein. Die Wiederherstellung prüft Dateien, Migrationstabellen und Referenzen. Alte Sitzungen werden im Restore widerrufen und der Synchronisationsstand startet mit einer neuen Epoche.
4. Prüfe die wiederhergestellte Installation im Wartungsfenster. Stoppe vor der Umschaltung API und Worker. Sichere die vorherige `settings.env` separat. Stelle `DATABASE_URL` und `DATA_DIR` auf die geprüften Ziele um, übertrage die notwendigen ACLs und prüfe die Betriebsbereitschaft nach dem Start. Zum Rückwechsel dienen die vorherigen Pfade und Einstellungen.

Für ein Versionsupdate entpackst du das neue Release in einen eigenen Ordner und installierst die gepinnten Abhängigkeiten. `update.ps1 -ReleasePath <Pfad>` stoppt beide Dienste, erstellt und prüft das Backup, migriert und startet die neue Version. Bei einem Fehler nach Beginn der Migration bleiben die Dienste gestoppt. Überprüfe den Schema-Stand oder nutze die isolierte Wiederherstellung der protokollierten Sicherung für den Rückwechsel.

## Print Agent und Updates

Der Print Agent läuft als Benutzerprozess. Druckerqueue und DPAPI-geschützte Kopplung sind an den verwendeten Windows-Benutzer gebunden. Falls der Agent beim Anmelden starten soll, richte eine Windows-Aufgabe im selben Benutzerkonto mit `StagePrintAgent.exe run` ein. Druckwarteschlange und Agent-Status stehen im Label Studio zur Verfügung. Nach einer unsicheren Übergabe kann ein berechtigter Nutzer im Druckcenter die physische Ausgabe bestätigen oder einen bewusst neuen Versuch starten.

Der private GitHub-Workflow benötigt Betreiber-Zertifikate für Windows, den Android-Release-Keystore und den privaten Ed25519-Schlüssel für das Manifest. Er erzeugt Download-Artefakte einschließlich SHA-256-Werten. Nach Freigabe kopiert die Serveradministration das geprüfte Artefaktverzeichnis in den privaten Release-Spiegel. Mit `RELEASE_DIR` und `RELEASE_PUBLIC_KEY` findet der Server das Manifest und den öffentlichen PEM-Schlüssel. Die Clients suchen bei Anmeldung und danach stündlich nach Updates. Der Benutzer startet Download und Installation bewusst. Das Release-Verzeichnis sollte nach Bereitstellung für die Serverdienste nur lesbar sein.

Für Push müssen das Betreiberprojekt, die App-Konfiguration `google-services.json` beim APK-Build und `FCM_CONFIG_PATH` auf dem Server zusammenpassen. Verwendet die App kein FCM, bleiben WebSocket und In-App-Erinnerungen verfügbar.
