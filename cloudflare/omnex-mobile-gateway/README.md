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


## Approval-gated GitHub Operator (Phase 2)

The mobile console can submit new UTF-8 file proposals for the fixed repository `addachai03-stack/OMNEX-Mobile-`. Every proposal is stored in D1 with status `awaiting_approval`; it cannot be claimed by the private worker until the owner explicitly approves it in the PWA.

The first mobile UI supports **new-file proposals**. The gateway also accepts update proposals when the owner supplies the current 40-character Git blob SHA. Allowed paths are restricted to `mobile-web/`, `cloudflare/omnex-mobile-gateway/`, `tests/` and `docs/`. GitHub workflow files, secret/environment/credential paths, traversal paths and files over 45,000 characters are blocked.

The GitHub Actions workflow `.github/workflows/omnex-github-operator.yml` runs on a five-minute schedule after it is present on the default branch, and can also be manually dispatched. It requires the existing `OMNEX_WORKER_TOKEN` Actions secret. It uses the run-scoped `GITHUB_TOKEN` with `contents: write` and `pull-requests: write`, processes at most one approved request, creates a unique branch and opens a **draft pull request** against `main`. It never merges, deploys, or writes directly to `main`.

The worker checks update SHAs to detect stale proposals, rejects create-file requests if the target already exists, and records completion/failure through the private gateway endpoint. No GitHub token is exposed to the PWA or committed to the repository. The D1 migration is `migrations/0002_github_operator.sql`.
