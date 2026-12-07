# STAGE INVENTORY v0.1.0 – Masterkonzept
Stand 07.12.2026. Universelles Inventarsystem für Freunde und Kollegen, privates und gemeinsames Equipment, keine künstliche Inventarobergrenze. Windows-Web-App und EXE, Android-APK, Selfhosting auf Windows Server, öffentliche HTTPS-Domain, privates GitHub-Repository. Alle bestätigten Funktionen in v0.1.0; Umsetzung in Etappen.
## Phase 1–2
Frei konfigurierbare Kategorien, Unterkategorien, Felder, Kategoriepräfixe; Einzel- und Mengenartikel, Pflichtfelder nur Name und Typ, Vorlagen, Duplikate, Massenerfassung. Typen Gerät, Kabel, Rack, Case, Mengenartikel, Verbrauchsmaterial, Set, Sonstiges. Eigentum privat oder gemeinsam, getrennt von Zugriffsrechten. UUID intern, unveränderliche Inventarnummer extern. Präfixe AUD, LGT, CBL, DEV, RCK, CAS, NET, IT, TLS, ACC, CON, LOC, SET als editierbare Startwerte.
## Phase 3
Alle in REQUIREMENTS unter Arbeitsabläufe aufgeführten Funktionen, inklusive Kalender; keine Mindestbestandswarnung und kein eigenständiges DGUV-Modul. DGUV-V3-Datenfeld bleibt erhalten.
## Phase 4
Code128, QR, Hersteller-Codes, Rollenprofile, Label Studio, Print Agent, Android- und externe Scanner. Kabelkennzeichnung ein oder zwei identische Labels individuell; Druck nach Speichern anbieten; öffentliche QR-Ansicht einzeln aktivierbar.
## Phase 5
Deutsch; Orange #F97316, Dark/Light/System; Windows Browser und EXE, Android APK. Alle 15 Komfortfunktionen bestätigt; E-Mail durch Phase 6 ausgeschlossen. Individuelle Oberfläche, Logo, Hilfe, Push, biometrische Sperre, Updates.
## Phase 6
PostgreSQL, Windows Server, öffentliche HTTPS-Domain, volle Offline-Bearbeitung mit Sync, Passwort und optionale TOTP-2FA, privates Repository. Individuelle Konten, Rollen, Bereiche, Einladungen, Sitzungen, Audit, automatische/manuelle Backups und Restore, Systemstatus, Logs, FCM, WebSocket, Updateprüfung, GitHub Actions, Migrationen, Swagger, API-Keys, Setup-Assistent, PowerShell-Installer, Docker Compose. Kein NAS-/Netzlaufwerk-Backup, kein SMTP, kein Linux-Installer. Docker auf Windows Server über unterstützten Linux-VM-Host oder kompatible Betriebsumgebung; native Windows-Installation separat.
## Phase 7
Dieses Paket beschreibt die Entwicklung, nicht die fertige App. Offene Infrastrukturparameter: Domain, GitHub-URL, FCM-Projekt, Signaturzertifikate, Windows-Version, konkrete Druckertreiber. Keine echten Werte erfinden. Siehe Einzeldateien für Abnahme und Umsetzung.
