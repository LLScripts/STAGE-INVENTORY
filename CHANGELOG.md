# Changelog
## 0.1.0 – in Entwicklung

- T00: pnpm-Monorepo mit Fastify, React/Vite, TypeScript strict, ESLint, Vitest und GitHub-Actions-Konfiguration. Kompatibilitätsprüfung für Windows Server, Brother QL-800, Capacitor, FCM und Electron dokumentiert.
- T01: PostgreSQL-Migration, einmaliger Einrichtungsassistent, Web-Sitzungen mit Tokenrotation, TOTP und Wiederherstellungscodes, Arbeitsbereiche, Rollen, Einladungen, API-Schlüssel und Audit.
- T02: Deutsche Inventaroberfläche mit Erfassung, Katalog, eigenen Feldern, Vorlagen, Duplikaten, Massenerfassung mit Vorschau und privaten Dateien. Inventarnummern werden atomar vergeben und bleiben bei Präfixwechseln erhalten. Archiv und Papierkorb unterstützen Wiederherstellung.
- T03: Lagerplatzcodes, Standorthierarchie, Umlagerung, Gerätesets, Kabelprüfverlauf und ein transaktionales Bestandsjournal für Mengen- und Verbrauchsartikel.
- T04: Rackeditor mit HE-Prüfung, Vorder-/Rückseite, Drag-and-drop und Summen. Verschachtelte Cases, geerbte Standorte, Scanabgleich und druckbare Inhaltsverzeichnisse.
- T05: Ausleihen und Teilrückgaben, Veranstaltung mit Packliste und Kalender. Überlappungen werden auf Basis verfügbarer Stückzahlen geprüft. Konflikte zeigen verfügbare Alternativen zur manuellen Auswahl.
- T06: Inventuren mit festgeschriebenem Sollbestand, mehreren Inventurbereichen, Scan- und Zustandsprotokoll, Korrekturen und bestätigtem Abschluss. Berichte als CSV und PDF.
- T07: Wartungspläne, wiederkehrende Termine, Wartungsergebnisse, Defekte, Reparaturhistorie und automatische In-App-Erinnerungen für Wartung und Rückgaben.
- T08: Scanner mit ZXing im Browser und gebündeltem ML Kit unter Android, geführten Scanmodi, Tastatureingabe, Zuordnung und mehrdeutigen Produktcodes.
- T09: Label Studio mit PNG- und PDF-Export, widerrufbaren QR-Links, Druckprofilen, Druckwarteschlange und einem C#-Agent für den Brother-Rasterpfad.
- T11: Offline-fähige Web-Oberfläche mit IndexedDB, verschlüsselter SQLite-Ablage auf Android, vorläufigen Inventarnummern, Outbox, Datei-Uploads und Versionskonflikten.
- T12: CSV mit Vorschau und Fehlerzeilen, CSV-/XLSX-Export, bereichsgefilterte Schnellsuche und atomare Massenänderungen.
- T13: Konfigurierbares Dashboard, Favoriten, zuletzt verwendete Gegenstände, Spalten, Branding, Hilfe, Darstellungsmodi und Druckoption nach Erfassung.
- T14: Live-Aktualisierung per WebSocket, optionale native Benachrichtigungen, Android-Gerätesperre, geschützte Refresh-Tokens und Deep Links.
- T15: Native PowerShell-Installation mit zwei Diensten, Compose, Systemstatus sowie verschlüsselte Sicherungen und isolierter Restore mit Dateiprüfung.
- T16: Lokale Windows-Installer, Debug-APK, Server-ZIP und SHA-256-Liste. Privater Workflow für signierte Freigabepakete und geschützte Updateprüfung.
- T17/T18: PostgreSQL-Sicherheits- und Migrationstests, Edge-E2E und Messung für 10.000 Objekte. Reale Geräteabnahmen, Betreiber-Signaturen und verbleibende Gate-Prüfungen werden in BLOCKERS.md geführt.
