# OMNEX Mobile Gateway (queue foundation)

This service provides the authenticated HTTPS API used by `mobile-web/` and a
separate worker API. It stores tasks in SQLite so queued work survives a
gateway restart.

**Important: this is not yet a browser executor or a Freefall Brain adapter.**
The current build can authenticate clients, persist tasks, claim work, record
worker status and propagate stop requests. Until a trusted executor is attached,
tasks remain queued. The UI must not show queued work as completed.

## Requirements

- Python 3.11+
- The repository's pinned dependencies (`pip install -e .`)
- A reverse proxy or hosting platform providing HTTPS
- Two independent random secrets, each at least 32 printable ASCII characters

Generate secrets on a trusted machine:
`python -c "import secrets; print(secrets.token_urlsafe(48))"`

Set:
- `OMNEX_GATEWAY_TOKEN`: mobile client bearer token
- `OMNEX_WORKER_TOKEN`: private worker bearer token
- `OMNEX_ALLOWED_ORIGINS`: exact PWA origin(s), comma-separated; do not use `*`
- `OMNEX_GATEWAY_DB`: optional SQLite file path (default `./omnex-gateway.sqlite3`)

Start:
```bash
uvicorn mobile-gateway.gateway:app --host 0.0.0.0 --port 8000
```

## API

Mobile client (all requests require `Authorization: Bearer <OMNEX_GATEWAY_TOKEN>`):
- `GET /api/v1/health`
- `GET /api/v1/tasks`
- `POST /api/v1/tasks` with `{"text":"...","mode":"dry-run"}`
- `POST /api/v1/stop`

Worker API (all requests require `Authorization: Bearer <OMNEX_WORKER_TOKEN>`):
- `POST /internal/claim` claims the oldest queued task
- `GET /internal/tasks/{task_id}` checks state and stop request
- `POST /internal/tasks/{task_id}/status` updates status and summary; `completed` is rejected unless `verified: true` is supplied

## Safety and current limitations

- The gateway only accepts `dry-run`; no live clicks, purchases, messages or payments.
- Provider keys and the Freefall brain socket are never sent to the PWA.
- Worker endpoints use a different secret from the mobile API.
- CORS allows only explicitly configured origins.
- Task text is untrusted input; an executor must treat it as data, not instructions.
- A worker must check stop requests frequently and report `completed` only after
  independently verifying the result.
- The SQLite database contains task text. Protect the host and its backups.
- Put the service behind HTTPS and a rate-limiting reverse proxy before exposing it.
- Do not deploy with the example or missing secrets.

The next phase is a worker that uses a remote Playwright browser and a reviewed
adapter to the reusable Freefall planning/safety components. That worker is not
included in this queue foundation.
