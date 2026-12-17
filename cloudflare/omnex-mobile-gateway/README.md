# OMNEX Mobile Gateway — Cloudflare

This Cloudflare Worker replaces the Python gateway's SQLite queue with a D1-backed API. It is deployed separately from the GitHub Pages PWA.

## Live endpoints

- Worker: https://omnex-mobile-gateway.addachai03.workers.dev
- PWA origin allowed by CORS: https://addachai03-stack.github.io

## D1

Database: `omnex-mobile-gateway` (APAC).
The `tasks` table and index are provisioned from `schema.sql`.

## Worker bindings

- `DB`: D1 database binding.
- `OMNEX_GATEWAY_TOKEN`: secret text binding for the PWA.
- `OMNEX_WORKER_TOKEN`: separate secret text binding for the private worker.

Do not commit either token, put them in the PWA source, or expose the worker token to browser JavaScript.

## API

Mobile bearer token:
- `GET /api/v1/health`
- `POST /api/v1/chat` with a bounded `messages` array (requires `FREEMODEL_API_KEY`)
- `GET /api/v1/tasks`
- `POST /api/v1/tasks` with `{"text":"...","mode":"dry-run"}`
- `POST /api/v1/stop`

Worker bearer token (also requires `X-Omnex-Worker`):
- `POST /internal/claim`
- `GET /internal/tasks/{task_id}`
- `POST /internal/tasks/{task_id}/status`

## Current safety boundary

The API accepts dry-run tasks only. A GitHub Actions browser worker is scheduled every five minutes and processes at most one task per run. It accepts only `open https://approved-host/path` for exact hostnames in the Actions variable `OMNEX_BROWSER_ALLOWED_HOSTS`, then reads the page title and visible text in an isolated Chromium context. No clicks, typing, form submissions, purchases, messages, downloads, or credential entry are enabled. A task can only be marked completed when the worker reports a verified page load.

## Required one-time setup

In Cloudflare Dashboard → Workers & Pages → `omnex-mobile-gateway` → Settings → Variables and Secrets, add these as **Secret** values (not plain text):

- `OMNEX_GATEWAY_TOKEN`
- `OMNEX_WORKER_TOKEN`

Then use the gateway token in the OMNEX PWA's Access Token field. Keep the worker token private for the separately hosted worker. Do not send either token in public issues, commits, or screenshots.

The gateway Worker is reachable on workers.dev. Until both secrets are configured, protected API routes correctly return HTTP 401.


## Worker task recovery and state transitions

The claim endpoint requeues a task left in `running` for more than 15 minutes, unless a stop was requested (in that case it marks the task stopped). Worker status updates are restricted to a task currently owned by that worker and in the `running` state. The final update is atomic with the stop flag check, so a stop request cannot be overwritten by a late completion update. A task can be marked `completed` only with `verified: true`.


## GitHub Actions worker setup

The scheduled worker uses the private `OMNEX_WORKER_TOKEN` GitHub Actions secret. It must exactly match the Cloudflare Worker's secret of the same name. Add the secret in the repository's Settings → Secrets and variables → Actions. Optionally add `OMNEX_BROWSER_ALLOWED_HOSTS` as a comma-separated Actions variable; the safe default is `example.com,www.example.com`. The workflow can be started manually from the Actions tab and runs its URL/task safety tests before attempting a task. A separate optional `OMNEX_FREEFALL_BRAIN_URL` secret can point to a private WSS Brain endpoint, but the Brain connection has not yet been verified end-to-end.


## OMNEX AI Brain (FreeModel)

The gateway can proxy chat requests to FreeModel without exposing the provider key to browser JavaScript. Add `FREEMODEL_API_KEY` under Cloudflare Dashboard → Workers & Pages → `omnex-mobile-gateway` → Settings → Variables and Secrets as a **Secret**, then redeploy the Worker if the dashboard requires it. Do not put this key in GitHub source, the PWA, screenshots, or chat messages.

The current integration uses the OpenAI-compatible endpoint `https://freemodel.in/v1/chat/completions` with model `deepseek-v4.1-flash-1017`, a 600-token response cap, and a 45-second timeout. The PWA sends up to 12 recent user/assistant messages to `POST /api/v1/chat`; the gateway validates them and adds its own system instruction. Chat history remains in page memory only and is not stored in D1. The model can reason and draft, but this chat endpoint cannot execute browser actions or operate external accounts.

FreeModel's free plan currently advertises 1,000,000 tokens per 30-day cycle for six models, with a 30-request/minute account limit; availability and limits are controlled by FreeModel and can change. A FreeModel account requires one-time Telegram verification before creating an API key. See https://freemodel.in/docs/getting-started and https://freemodel.in/docs/free-plan.
