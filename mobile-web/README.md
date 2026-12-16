# OMNEX Mobile PWA foundation

This directory is the first mobile web client scaffold for the OMNEX fork. It is a phone-first installable PWA shell, not a working agent by itself.

## Current state

- Responsive OMNEX interface, PWA manifest and shell-only service worker.
- Gateway URL and bearer token are entered by the user. The token is held in page memory only and cleared on disconnect or failed connection.
- No demo tasks or fake success states are generated.
- Tasks start in `dry-run` mode.
- The service worker never caches `/api/` responses.

## Required gateway contract

The separate HTTPS gateway is implemented in `mobile-gateway/`. The restricted browser worker is an optional separate process.

- `GET /api/v1/health` → `{ "status": "ok" }`
- `GET /api/v1/tasks` → `{ "tasks": [...] }`
- `POST /api/v1/tasks` with `{ "text": "...", "mode": "dry-run" }` → `{ "task_id": "..." }`
- `POST /api/v1/stop` → `204` or a JSON acknowledgement

The gateway must authenticate every request, enforce per-user authorization and rate limits, validate input, and translate requests to the Freefall brain through a private server-side connection. Never expose provider API keys, the Freefall owner token, or an unrestricted brain socket to browser JavaScript.

## Platform boundary

On iPhone/iOS, this PWA can control a **remote browser session** through the gateway. It cannot capture other iOS apps or globally inject taps and keyboard input into iOS. Android native accessibility control is a separate future client and requires explicit Android permissions.

## Next implementation step

The current worker only accepts `open https://...` on an explicit host allowlist and reads page text. The Freefall Brain browser-client bridge, live confirmations, and general computer-use workflow remain pending.
