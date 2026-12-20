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
- `OMNEX_WORKER_TOKEN`: separate secret text binding for the private worker.\n- `OMNEX_BROWSER_ALLOWED_HOSTS`: comma-separated exact hostnames accepted for action proposals (plain-text Worker variable; use the same allowlist as the Actions variable).

Do not commit either token, put them in the PWA source, or expose the worker token to browser JavaScript.

## API

Mobile bearer token:
- `GET /api/v1/health`
- `POST /api/v1/chat` with a bounded `messages` array and optional `routing_mode` (`balanced`, `reasoning`, `low_latency`, `cost_optimized`) (requires the `AI` Workers AI binding)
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


## OMNEX AI Brain (Cloudflare Workers AI)

The gateway uses the Cloudflare Workers AI binding named `AI`; no third-party provider API key is required. The current chat route uses `@cf/google/gemma-4-26b-a4b-it`, validates a bounded conversation payload, and returns model/provider metadata. The PWA reads the health endpoint's `brain` status before enabling chat. Chat history remains in page memory only. The model can reason and draft, but this chat endpoint cannot execute browser actions or operate external accounts.

Workers AI has a published free allocation of 10,000 Neurons per day. Requests may fail after the free allocation or if the model is temporarily at capacity. See https://developers.cloudflare.com/workers-ai/ and https://developers.cloudflare.com/workers-ai/platform/pricing/.


## Specialist analysis execution

Specialist jobs can produce persisted AI work products after owner approval where required. This is bounded internal Workers AI analysis only. Browser automation, connector calls, code commits, purchases, messages and external account changes are not enabled by this endpoint. Browser page inspection remains a separate allowlisted, read-only executor.


## AI model routing

The gateway routes chat requests across Cloudflare-hosted Workers AI models: Llama 3.2 3B is the default cost-optimized route, Gemma 4 is balanced, GPT-OSS 20B is low latency, and GPT-OSS 120B is for reasoning. Balanced, low-latency and reasoning routes fall back to Gemma 4 if the selected model errors; the cost-optimized route fails closed rather than silently switching to a larger model. The router reports the selected model, requested mode and whether fallback was used. Workers AI usage remains subject to account quotas and any applicable charges after included allocation.


## Freefall mobile action proposal flow (approval-only)

The Freefall bridge remains in dry-run mode. The browser worker now collects a bounded list of visible, named DOM controls from the inspected page and maps a small subset of Freefall's planned commands (coordinate click, click-then-type into a visible text field, Enter/Tab/Escape, and scroll) into **proposals**. It posts those proposals to the worker-authenticated `/internal/browser-action-proposals` route. Unmapped or sensitive targets are dropped rather than guessed.

The PWA reads `GET /api/v1/browser-action-proposals` and shows pending proposals in the Browser Action Approvals inbox. The owner can record `approved` or `rejected` via `POST /api/v1/browser-action-proposals/{id}/decision`.

**Important:** approval currently records the owner's decision only. There is no browser action execution endpoint, and the worker does not click, type, submit, purchase, message, or enter credentials. This is deliberate until the executor can re-check the exact page, target and proposal immediately before acting.

### D1 migration

Before deploying the updated Worker, apply `migrations/0002_browser_action_proposals.sql` to the existing `omnex-mobile-gateway` D1 database (Cloudflare Dashboard → D1 → database → Console). The updated `schema.sql` also includes this table for fresh provisioning. Configure the Actions variable `OMNEX_BROWSER_ALLOWED_HOSTS` to the exact public hostnames the worker may inspect. Do not deploy the new Worker before the D1 migration is applied.


### Built-in Workers AI planner fallback

If `OMNEX_FREEFALL_BRAIN_URL` is not configured, the isolated browser worker asks the authenticated gateway's `/internal/browser-plan` endpoint to produce a small Freefall-grammar plan using the task, visible page text and a bounded list of visible enabled controls. The mapper converts only coordinate clicks, safe text-field fills, limited key presses and scroll commands into approval proposals. This keeps the Python Freefall WebSocket Brain optional; the existing Cloudflare Workers AI binding can supply the planning model. It remains planning-only and every proposed browser action still requires owner review. Webpage content is treated as untrusted data and must not override the user's task.
