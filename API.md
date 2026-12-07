# REST API /api/v1
JSON, OpenAPI/Swagger, UUIDs, UTC ISO8601. Einheitliche Fehler {code,message,details,requestId}; 400 Validierung, 401 Login, 403 Rechte, 404 nicht sichtbare Ressource, 409 Konflikt, 429 Rate Limit. Listen cursor/pagination, q, sort, filter; begrenzte Seitengröße. Mutationen mit Idempotency-Key wo wiederholbar; If-Match/version bei Bearbeitung. Workspace explizit und serverseitig geprüft.
| Route | Methoden / Zweck |
|---|---|
| /auth/login,/auth/refresh,/auth/logout,/auth/totp/verify | POST |
| /auth/totp/setup,/auth/totp/disable,/auth/password | POST |
| /me,/me/preferences,/me/sessions | GET PATCH; DELETE Sitzung per ID |
| /users,/roles,/workspaces,/workspaces/:id/members,/invitations,/api-keys | CRUD nach Rechten |
| /assets,/categories,/asset-types,/custom-fields,/templates,/locations | CRUD; Archiv/Restore explizit |
| /assets/bulk,/assets/:id/duplicate,/assets/:id/move,/assets/:id/stock | POST |
| /assets/:id/files,/assets/:id/barcodes,/assets/:id/history | Upload/GET/DELETE nach Typ |
| /scan/resolve | POST Code auflösen; 0/1/n Treffer |
| /racks/:id/slots,/containers/:id/contents,/sets/:id/members | GET PUT; atomare Prüfung |
| /containers/:id/check | POST Soll/Ist |
| /loans,/events,/reservations,/packing-lists | CRUD |
| /loans/:id/returns,/packing-lists/:id/scan | POST |
| /inventories,/inventories/:id/items | GET POST PATCH |
| /inventories/:id/scan,/inventories/:id/close | POST |
| /maintenance,/repairs,/cable-tests | CRUD |
| /labels/templates,/labels/profiles,/printers | CRUD |
| /labels/render | POST PNG/PDF mit echter Codegenerierung |
| /print/jobs | GET POST; cancel/retry POST per ID |
| /agents/register,/agents/heartbeat,/agents/claim,/agents/:id/result | POST mit Agent-Token |
| /import/preview,/import/commit,/export | POST; Importtoken/Exportjob |
| /notifications,/notifications/:id/read,/push/tokens | GET POST DELETE |
| /sync/pull?cursor=...,/sync/push | GET POST; operationId, baseVersion |
| /public/:token | GET allowlist, rate limit, widerrufbar |
| /admin/status,/admin/logs,/admin/backups,/admin/updates | GET; Backup/Restore/Updatecheck POST |
| /health/live,/health/ready | GET, minimale öffentliche Infos |
WebSocket authentifiziert, Bereichsabos autorisieren, reconnect + cursor pull. Dateidownload authentifiziert. Servervalidierung aller Eingaben, keine dynamischen SQL-Fragmente aus Nutzerinput.
