# Offene Prüfungen vor Release

Stand 07.12.2026.

| Bereich | Befund und Reproduktion | Ausstehende Abnahme |
|---|---|---|
| Windows Server und Compose | Windows Server 2025 Standard Evaluation. Native Testinstallation mit zwei virtuellen Dienstkonten, 14 Migrationen, HTTP 200 für Web und Readiness sowie Dienst-Deinstallation erfolgreich. `docker compose config --quiet` besteht. `docker version` findet die CLI und meldet eine fehlende Linux-Engine. | Zielserver mit echtem Reverse Proxy und TLS, Upgrade und Compose-Lauf in einer Linux-VM. |
| Brother QL-800 | `Get-Printer` zeigt ausschließlich Microsoft Print to PDF. Die Raster- und Rollenangaben wurden mit der Brother-Dokumentation verglichen. | Physisches USB-Gerät mit passendem Treiber und DK-Rollen anschließen. Schnitt, Abmessungen, Barcode-Lesbarkeit und Schwarz/Rot auf DK-22251 abnehmen. |
| Android | SDK nach Freigabe installiert. Gradle baut die Debug-APK mit JDK 21, API 36 und gebündeltem ML Kit. Vier Unit-Tests für HTTPS-Origin und Cookie-Verarbeitung bestanden. `apksigner verify` akzeptiert die Debug-Signatur. `adb devices -l` listet kein Testgerät. | Kamera, Bluetooth, Gerätesperre, Offline-SQLite und Foto-Sync unter Flugmodus, Rotation und Resume. Betreiber-Keystore für Upgrade und Release. |
| Windows-App | NSIS-Installer auf Windows Server 2025 lokal installiert und deinstalliert. Ausgepackte EXE startet, verweigert HTTP und Pfade im Serverdialog und nutzt einen isolierten Renderer. | Windows 10/11, native Toasts, eigener TLS-Host, DPI und signiertes Upgrade. |
| Print Agent | .NET 10.0.404 lokal aus offiziellen Binärdateien eingerichtet und SHA-512 geprüft. Eigenständiges Agent-Paket lokal installiert und deinstalliert. `StagePrintAgent printers` meldet keine QL-800-Queue. | Installation mit tatsächlichem Brother-Treiber, Kopplung am Zielserver und physischer Drucktest. |
| Android-Push | Firebase-Projekt und Konfiguration sind offen. | FCM mit Betreiberprojekt und Android-Gerät mit Google Play-Diensten testen. |
| Abhängigkeiten | `pnpm audit --prod` meldet keine bekannten Schwachstellen. Der vollständige Audit meldet 21 hohe und 6 mittlere Befunde in Build-Abhängigkeiten, insbesondere `tar` 7. Die kompatiblen Tool-Versionen ziehen diese Version weiterhin ein. | Gepatchte Build-Werkzeuge mit kompatiblen Archiv-APIs benötigen erneute Windows- und Android-Buildtests. |
| Release-Infrastruktur | Signiertes Manifest, geschützte Dateien und Erkennung einer veränderten Download-Datei in der PostgreSQL-Integration geprüft. Betreiber-Domain, Signierschlüssel und privater CI-Lauf sind offen. | TLS, CI, Betreiber-Signaturen und Installationsupgrade auf den Zielgeräten. |
| Sitzungsablage Android | Der native HTTPS-Anmeldepfad schützt persistente Refresh-Tokens im Android Keystore. Die WebView erhält das kurzlebige HttpOnly-Access-Cookie. SQLite und Serverkonfiguration verwenden ebenfalls Keystore-gestützte Verschlüsselung. | Anmeldung mit und ohne TOTP, Prozessneustart, Tokenrotation, Offline-Abmeldung und Gerätesperre auf realem Android testen. |

Die fachlichen und technischen lokalen Nachweise stehen in der [Prüfmatrix](docs/traceability.md). Offene Entwicklungs- und Abnahmeaufgaben stehen in [TASKS.md](TASKS.md).
