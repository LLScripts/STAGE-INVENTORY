# Leistungsmessung mit 10.000 Gegenständen

Gemessen am 07.12.2026 auf Windows Server 2025 Standard Evaluation mit sechs sichtbaren logischen Prozessoren eines AMD Ryzen 9 7950X3D, rund 24 GiB RAM, Node 24.22.3 und PostgreSQL 18.7 über Loopback. Die Integration legt 10.000 synthetische Datensätze in einem isolierten Bereich an. Nach `ANALYZE` misst sie 30 Anfragen pro Route mit warmem Cache. Zwei aufeinanderfolgende Inventarseiten enthalten je 50 unterschiedliche Datensätze. Die globale Suche findet den erwarteten Treffer im betreffenden Bereich.

| Route | Median | p95 |
|---|---:|---:|
| Inventar, 50 Datensätze | 7,92 ms | 12,40 ms |
| Globale Suche, selektiver Suchbegriff | 12,96 ms | 15,05 ms |

Die Messung verwendet Fastify-Injection und die echte PostgreSQL-Instanz. Sie erfasst die serverseitige Anfrageverarbeitung. Browserdarstellung, TLS, Fernzugriffe und konkurrierende Benutzer erfordern weitere Messläufe auf dem Zielsystem.

```powershell
$env:STAGE_PERF = '1'
pnpm.cmd exec vitest run apps/server/src/inventory.test.ts --reporter=verbose --disableConsoleIntercept
```
