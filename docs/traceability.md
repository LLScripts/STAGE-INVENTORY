# Prüfmatrix für v0.1.0

Stand 07.12.2026. **Geprüft** steht für den angegebenen lokalen Test. **Teilprüfung** kennzeichnet Release-Gates mit offenen Nachweisen. Die Nachweise für Hardware, Betreiberinfrastruktur und mehrstufige Upgrade-Tests werden in [BLOCKERS.md](../BLOCKERS.md) geführt.

## Daten und Arbeitsabläufe

| Prüf-ID | Bestätigte Anforderungen | Nachweis und Status |
|---|---|---|
| T01 | Einrichtung, Bereiche, private/gemeinsame Mitgliedschaft, Rollen, Einladungen, Passwörter, TOTP, Sitzungen, angemeldet bleiben, Audit und API-Schlüssel | PostgreSQL-Integration und Edge. Geprüft. |
| T02-A | Inventarnummer, Name, Typ, Kategorie, Hersteller, Modell, Beschreibung, Seriennummer, Tags, UID, Zeitstempel, Zustand, Verfügbarkeit und Notizen | UI und REST über PostgreSQL, parallele Nummernvergabe und Archivierung geprüft. |
| T02-B | Fotos, Rechnung, Bedienungsanleitung, Dateigrößen, MIME und Zugriffsschutz | Upload, Magic Bytes, Bereichsgrenzen und Wiederherstellung geprüft. Android-Fotoaufnahme offen. |
| T02-C | Benutzerdefinierte Felder für Text, Zahl, Datum, Boolean, Auswahlliste und URL, Unterkategorien, Kategoriepräfixe, Vorlagen und Duplikate | Typvalidierung, Bereichsbindung, Konflikt und unveränderliche Nummer geprüft. Einzelne Kombinationen im Geräteformular offen. |
| T02-D | Kaufdatum, Kaufpreis, Händler, Garantie, Eigentümer, verantwortliche Person, Produktlink, Gewicht, Maße, Anschlüsse, IP, MAC, Leistungsaufnahme und Spannung | Gemeinsames Feldmodell und Servervalidierung. Stichproben für Betrag, unzulässige Felder, Felder nach Typ und Produktlink geprüft. |
| T03 | Geräte, Kabel, Länge, Stecker A/B, Farbe, Kabeltyp, Kabelprüfung, Mengen- und Verbrauchsartikel, Sets, Bestand und Umlagerung | PostgreSQL-Integration prüft transaktionale Entnahme, Duplikat, Historie, Zyklen und Kabelprüfung. Edge prüft Buchung und Prüfung. |
| T04 | Standort/Lagerplatz, übergeordnetes Rack/Case, visuelle Vorder-/Rückseite, HE-Kollision, Drag-and-drop, Gewicht/Leistung, Case-Baum, Standortvererbung, Inhalt und Vollständigkeit | PostgreSQL und Edge einschließlich Druckansicht geprüft. |
| T05 | Ausleihen, externe Empfänger, Teilrückgaben, Zustand und Erinnerungen, Events, Kalender, Pack-/Rückpackliste, Reservierung und Alternativen | PostgreSQL-Integration für Zeitkonflikte, Teilrückgabe, Packliste, Kapazität und Erinnerung. Ausleihe und Kalender in Edge. |
| T06 | Letzte Inventur, Snapshots über mehrere Bereiche, Scan, Zustand, unbekannt/fehlend/falscher Lagerplatz, Abschluss, PDF und CSV | PostgreSQL-Integration inklusive Lagerwechsel, Abschluss und Berichte. |
| T07 | Defekte, Defektbeschreibung, Reparaturhistorie, Wartungsintervall, letzte/nächste Wartung, DGUV-V3-Datenfeld, Erinnerungen | Historie, Folgetermine, Kosten und idempotente Erinnerungen in PostgreSQL geprüft. |
| T12 | Datenimport mit UTF-8 und Fehlern je Zeile, CSV-/Excel-Export, globale Suche, Massenänderung, Archiv, Papierkorb und Verlauf | API-Integration mit Prüfungen auf Formel-Injection, atomare Bearbeitung und Bereiche. Edge deckt Archiv und Wiederherstellung ab. |

## Scanner und Druck

| Prüf-ID | Phase 4 | Nachweis und Status |
|---|---|---|
| T08-A | Herstellerbarcodes, mehrere Codes pro Gegenstand, Zuordnung unbekannter Codes, Lagerplatzbarcodes | PostgreSQL-Integration, mehrdeutiger Treffer und Offline-Index geprüft. |
| T08-B | Android-Kamera, USB- und Bluetooth-HID, Dauerscan, Ton, Vibration, Erkennung doppelter Scans | Edge-Tastaturpfad und Testcodes geprüft. APK mit CameraX und gebündeltem ML Kit gebaut. Physische Geräteprüfung offen. |
| T08-C | Nachschlagen, Inventur, Umlagern, Ausleihen, Rückgabe, Packen, Prüfen und Zuordnen | UI und Fachendpunkte vorhanden. Edge deckt Nachschlagen und Offline-Codeauflösung ab. Vollständige Scanmatrix offen. |
| T09-A | Echte Code128- und QR-Codes, private und einzeln freigegebene URLs, automatische Inventarnummer, Präfixe | Dekodierung, API und QR-Widerruf geprüft. |
| T09-B | Etiketten-Designer, Vorlagen, Logo, dynamische Felder, Größen, PNG/PDF, automatische Rack-/Case-Listen und Kabelkopien | Renderer- und API-Tests für Ausgabe und Druckjobs. Physische Profilmaße offen. |
| T09-C | STAGE Print Agent, Android-Druckaufträge, Einzel-/Massendruck, Warteschlange, Historie, Nachdruck, mehrere Drucker, Drucker-/Rollenprofile | Agent-Protokoll und Lease/Retry inklusive Übergabestatus in Software geprüft. Native Android-zu-Agent-Kette und mehrere echte Drucker offen. |
| T09-D | Druck nach Erfassung anbieten oder automatisch einstellen, Schwarz-Rot und Rollenwechsel | Option und Serverqueue implementiert. Ende-zu-Ende-Druck mit angeschlossenem QL-800 offen. |
| T10 | QL-800 und DK-Rollen, Schnitt, Zweifarbdruck, Maße und Lesbarkeit | Blockiert durch fehlenden Drucker und Medien. |

## Oberfläche, Betrieb und Freigabe

| Prüf-ID | Bestätigte Anforderungen | Nachweis und Status |
|---|---|---|
| T11 | Offline lesen, anlegen, bearbeiten, Foto, Inventur, Packen, Umlagerung, Defekte, Outbox, Wiederholung, Rechteentzug, Serverreset und Konflikte | IndexedDB, Service Worker und Android-SQLite implementiert. Edge prüft Neustart und Synchronisation. PostgreSQL prüft Replay, Clock Skew, Konflikt, Tombstone, Entzug und Reset. Native Mehrgerätetests und Netzunterbrechung während Fotoübertragung offen. |
| T13-A | Dashboard, Favoriten, zuletzt verwendet, Schnellzugriff, Spalten, globale Schnellsuche, Tastenkürzel, Logo, Branding und Hilfe | Dashboard-Favoriten und globale Suche in Edge. Strg+K, F2 und F4 geprüft. Vollständige Tastatur- und Brandingmatrix offen. |
| T13-B | Deutsche UI, Dark/Light/System, normale/kompakte Darstellung und mobile Navigation | Edge prüft Deutsch in den Kernpfaden, Dunkelmodus, Dichte und Navigation bei 390 px. Erprobung unter Windows-DPI und realem Android offen. |
| T14 | Erinnerungen in der App, Android-Push, Windows-Benachrichtigungen, WebSocket und Android-Gerätesperre | In-App-Worker und Socket mit Origin-/Sitzungsprüfung grün. Benachrichtigung unter Windows und Firebase/Android-Kette mit Gerätesperre offen. |
| T15-A | Native Windows-Installation, Status/Logs, Migration, Update, Compose in Linux-VM | Windows-Server-Test für Dienste, Migrationen, HTTP-Readiness und Deinstallation erfolgreich. Migration mit vorhandenem Datensatz erfolgreich. Docker-Konfiguration geprüft. Compose-Lauf und Versionsupgrade auf Zielserver offen. |
| T15-B | Automatische/manuelle Sicherungen und Restore, Systemstatus, Dateireferenzen und Verschlüsselung | PostgreSQL-Restore-Test mit Inventardatei, Prüfsummen, neuer Sync-Epoche und widerrufenen Sitzungen erfolgreich. Umschaltung auf dem produktiven Zielsystem offen. |
| T16 | Windows-Installer, Android-APK, Print-Agent-Installer, Server-Paket, Versionsprüfung, Deep Links, Prüfsummen und private CI | Lokale Artefakte gebaut. Electron-Start und HTTPS-Validierung grün. Signiertes Manifest und geschützter Download mit Software-Fixture geprüft. Signierung und private CI mit Betreiberzugängen offen. |
| T17 | IDOR, CSRF, XSS, SQL-Injection, Upload, Replay, öffentliche QR-Allowlist, Rate Limit und Abhängigkeiten | Verweigerte Bereichszugriffe, Fremd-Origin, unsichere URLs/Uploads, Replay, QR und Anmelderate geprüft. Produktionsaudit ohne bekannten Befund. Build-Audit und vollständige Sicherheitsabnahme offen. |
| T18 | 10.000 Inventarobjekte, Suche/Paginierung, Referenzsystem, E2E, Paketprüfung, README und Changelog | PostgreSQL-Leistungstest und Edge bestanden. [Messwerte](performance.md). Produktive Freigabe nach Abschluss aller offenen Gates. |
