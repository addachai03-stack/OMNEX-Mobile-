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
- `GET /api/v1/tasks`
- `POST /api/v1/tasks` with `{"text":"...","mode":"dry-run"}`
- `POST /api/v1/stop`

Worker bearer token (also requires `X-Omnex-Worker`):
- `POST /internal/claim`
- `GET /internal/tasks/{task_id}`
- `POST /internal/tasks/{task_id}/status`

## Current safety boundary

The API accepts dry-run tasks only. The browser worker is not attached yet. No clicks, typing, form submissions, purchases, messages, or credential entry are enabled. A task can only be marked completed when a worker supplies `verified: true`.

## Required one-time setup

In Cloudflare Dashboard → Workers & Pages → `omnex-mobile-gateway` → Settings → Variables and Secrets, add these as **Secret** values (not plain text):

- `OMNEX_GATEWAY_TOKEN`
- `OMNEX_WORKER_TOKEN`

Then use the gateway token in the OMNEX PWA's Access Token field. Keep the worker token private for the separately hosted worker. Do not send either token in public issues, commits, or screenshots.

The gateway Worker is reachable on workers.dev. Until both secrets are configured, protected API routes correctly return HTTP 401.


## Worker task recovery and state transitions

The claim endpoint requeues a task left in `running` for more than 15 minutes, unless a stop was requested (in that case it marks the task stopped). Worker status updates are restricted to a task currently owned by that worker and in the `running` state. The final update is atomic with the stop flag check, so a stop request cannot be overwritten by a late completion update. A task can be marked `completed` only with `verified: true`.
