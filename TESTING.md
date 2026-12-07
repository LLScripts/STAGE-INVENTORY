# Tests und Abnahme
Vitest Unit, Fastify API Integration mit echter isolierter PostgreSQL, Playwright E2E, native Android/Windows Smoke, Hardwaretests separat. CI darf keine produktive DB nutzen. Testdaten deterministisch, keine persönlichen Daten. Jede Anforderung aus REQUIREMENTS erhält Test-ID und Status in Traceability-Matrix, erst nach Erfolg abhaken.
| Test | Abnahme |
|---|---|
| T01 Auth/RBAC | Einladung, Passwort, TOTP, Logout, Rollenentzug, Cross-Workspace-Zugriffe und Dateien verweigert |
| T02 Inventar | Minimalanlage, Custom Fields, Vorlagen, Duplikat, 100er Bulk, parallele Nummern eindeutig, Kategoriewechsel stabil |
| T03 Bestand | Delta, parallele Entnahmen ohne Negativbestand, Rückgabe und Audit |
| T04 Rack/Case | HE-Kollision, Vorder/Rückseite, Zyklen, Standortvererbung, Inhalt/Leistung/Gewicht |
| T05 Ausleihe/Event | Überschneidung blockiert, Teilrückgabe, Pack-/Rückpackliste, Kalender, Reminder |
| T06 Inventur | Sollsnapshot, doppelte/unbekannte/falsch platzierte Scans, Bericht, Abschluss |
| T07 Wartung | Intervall, Defekt, Reparatur, Kabelprüfung, DGUV-Feld ohne Zertifizierungsmodul |
| T08 Scan | Code128 QR EAN UPC DataMatrix, mehrere Produkttreffer, HID, Kamera, Ton/Vibration, Modi |
| T09 Druck | echte decodierbare PNG/PDF, Größen, Template, Queue, Agent-Auth, Retry/unknown, Kopien, Nachdruck |
| T10 Hardware | QL-800 real: Rollen, mm-Maße, Schnitt, Schwarz/Rot, Scan-Lesbarkeit; separat dokumentieren |
| T11 Offline | Flugmodus, Neustart, Retry, Sync-Konflikte, Rechteentzug, temporäre UUID, keine doppelte Mutation |
| T12 Import/Export | Fehlerzeilen, Preview, UTF-8, CSV-Injection vermeiden, Excel und Rechtefilter |
| T13 UI | Responsive, Dark/Light/System, Tastatur, Favoriten, Einstellungen, Suchfilter, Hilfe |
| T14 Notifications | In-App, Windows, FCM real bei Konfiguration, keine SMTP-Abhängigkeit |
| T15 Deployment | frische Windows-Installation, Compose-Alternative, Migration mit Daten, Backup/Restore inkl. Dateien, Health/Logs |
| T16 Release | signierte Installer/APK, Hashes, private Updateprüfung, Upgrade ohne Datenverlust |
| T17 Security | IDOR, XSS, CSRF, Injection, Upload, Token-Replay, öffentliche QR-Allowlist, Rate Limit |
| T18 Performance | 10k Assets, Paging, Suche, dokumentierte Referenzhardware und gemessene Zeiten |
Release nur bei dokumentierter Abnahme aller bestätigten Funktionen; nicht verfügbare Hardware/FCM/Signierung als Blocker ausweisen. Keine grünen Tests durch Mocks für reale Hardware vortäuschen.
