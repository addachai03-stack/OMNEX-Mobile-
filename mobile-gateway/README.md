# OMNEX Mobile Gateway (queue foundation)

This service provides the authenticated HTTPS API used by `mobile-web/` and a
separate worker API. It stores tasks in SQLite so queued work survives a
gateway restart.

The gateway includes a restricted Playwright browser worker and a separate
Freefall protocol-v1 dry-run bridge module. When configured, the worker sends
a browser JPEG and analysis prompt to Freefall, then records planned commands
without executing them.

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


## Restricted browser worker (first executor)

`worker.py` accepts only the exact task form `open https://approved-host/path`.
It launches an ephemeral headless Chromium context, reads the page title and
visible text, then closes the browser. It does not click, type, submit forms,
download files, or use personal browser profiles.

Install and provision Chromium:
```bash
pip install -r mobile-gateway/worker-requirements.txt
playwright install chromium
```

Set worker environment:
- `OMNEX_GATEWAY_URL`: public HTTPS gateway URL
- `OMNEX_WORKER_TOKEN`: private worker token (never the mobile token)
- `OMNEX_BROWSER_ALLOWED_HOSTS`: exact comma-separated approved hostnames
- `OMNEX_WORKER_ID`: optional stable worker name
- `OMNEX_FREEFALL_BRAIN_URL`: optional Freefall Brain WebSocket URL; use
  `wss://...` remotely or `ws://127.0.0.1...` for loopback only

Run:
```bash
python mobile-gateway/worker.py
```

Use a container with outbound network policy matching the host allowlist.
Application DNS checks alone are not a complete SSRF boundary.

**Freefall bridge status:** `freefall_bridge.py` implements the narrow v1
WebSocket handshake, JPEG media framing, task input and dry-run command
acknowledgements. It is optionally integrated into `worker.py`; no remote
Brain connection has been tested yet. It records plans only; it never
executes browser actions.

When `OMNEX_FREEFALL_BRAIN_URL` is set, the worker sends the browser viewport
JPEG and a page-analysis prompt to Freefall, then appends its response and
planned command lines to the task summary. Only dry-run is advertised and all
commands are acknowledged as plans; no browser action is executed.

A remotely hosted Brain must be reached over WSS inside a private network or
VPN. Do not expose the unauthenticated Freefall session endpoint directly to
the public internet. The bridge does not send provider keys or owner tokens.


## Private Freefall Brain deployment

A pinned Docker deployment package is available in
`deploy/freefall-brain/`. It runs the upstream Brain server only and binds
the host port to loopback. Use Tailscale Serve for private WSS; do not expose
the Freefall session socket publicly. See
[`deploy/freefall-brain/README.md`](../deploy/freefall-brain/README.md)
for host setup, tailnet access control, and verification steps.

## GitHub Actions browser worker

The repository includes `.github/workflows/omnex-browser-worker.yml`. It
runs one isolated, read-only browser task per invocation, can be started
manually from GitHub Actions, and is also scheduled every five minutes.

Before running it, add a repository Actions secret named
`OMNEX_WORKER_TOKEN` containing the current worker bearer token. The token
must match the Cloudflare Worker's `OMNEX_WORKER_TOKEN` secret. Optionally add
an Actions variable named `OMNEX_BROWSER_ALLOWED_HOSTS` containing exact,
comma-separated hostnames. The default allowlist is
`example.com,www.example.com`.

The first smoke-test task must be exactly
`open https://example.com/`. The worker only supports HTTPS page inspection
on allowlisted hosts. It uses a fresh browser context, reads page text and a
screenshot, then closes the browser. It does not click, type, submit forms,
log in, download files, or use saved browser profiles.

Scheduled GitHub Actions are not real-time; queue pickup can take several
minutes. The Freefall Brain URL is not configured by this workflow. Do not
treat a successful page inspection as proof that the AI Brain or action
executor is connected.


### Optional Freefall Brain connection from GitHub Actions

If a private Freefall Brain endpoint is already deployed and reachable from GitHub-hosted runners, add an Actions secret named `OMNEX_FREEFALL_BRAIN_URL` with its `wss://.../v1/session` URL. The worker will request a dry-run page analysis and record the Brain's plan; it still will not execute any commands. A tailnet-only Tailscale Serve URL is generally not reachable from GitHub-hosted runners unless a secure private-network runner is provided. Do not expose the unauthenticated Brain socket publicly just to make this workflow connect.
