# Maintenance mode

Every route returns **HTTP 503** while maintenance mode is ON, except the exempt
list. When OFF there is zero behavior change.

## Behavior

- All routes except the exempt list return `503`:
  - `application/json` clients (`Accept: application/json`) get
    `{"error":"maintenance","enabled":true,"since":...,"message":...}`
  - everyone else gets a self-contained HTML maintenance page (inline CSS, no
    external assets)
- Exempt (always reachable):
  - `GET /__maintenance` → `{"enabled":bool,"since":iso|null,"message":string|null}`
    (served by rewriting the public `/__maintenance*` alias to the internal
    `/api/maintenance*` routes — the App Router treats underscore-prefixed
    segments as private folders)
  - `POST /__maintenance/on` / `POST /__maintenance/off` → admin toggle
  - `GET /healthz` (also `/health`, `/api/health`) → reports `"maintenance": true`
  - `/maintenance` → standalone maintenance page
  - `/_next/*`, `favicon.ico`, and static file extensions

## One-step enable in production (no redeploy)

```bash
curl -X POST https://<host>/__maintenance/on \
  -H "Authorization: Bearer $MAINTENANCE_ADMIN_TOKEN"
# optional custom message:
curl -X POST https://<host>/__maintenance/on \
  -H "Authorization: Bearer $MAINTENANCE_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"message":"Upgrading the database, back at 14:00 UTC"}'
```

Disable again:

```bash
curl -X POST https://<host>/__maintenance/off \
  -H "Authorization: Bearer $MAINTENANCE_ADMIN_TOKEN"
```

Check status:

```bash
curl https://<host>/__maintenance
```

The toggle sets a signed, httpOnly `maintenance_admin` cookie that the
middleware verifies (HMAC-SHA256), so no external store is needed. The bearer
token is compared in constant time and never logged.

## Boot-time override (env)

- `MAINTENANCE_MODE=true` — forces maintenance ON at process start
- `MAINTENANCE_MESSAGE` — default message
- `MAINTENANCE_ADMIN_TOKEN` — admin bearer token (required for on/off)

Set them in the environment / secrets manager only; see `.env.example` for the
names. Never commit real values.
