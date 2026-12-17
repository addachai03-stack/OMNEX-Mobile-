# OMNEX Mobile PWA

Phone-first installable PWA shell for the OMNEX remote browser gateway.

## iPhone install
1. Open the deployed HTTPS page in Safari.
2. Tap Share.
3. Choose **Add to Home Screen**.
4. Tap Add, then launch OMNEX from the home screen.

iOS does not expose the Android-style `beforeinstallprompt` event. The app therefore shows the Safari install steps directly.

## Android install
On supported browsers, use the **Install OMNEX** prompt when it appears. Otherwise use the browser menu and choose Install app / Add to Home screen.

## Current behavior
- Offline-cached app shell; API responses are never cached.
- No third-party font request; uses system fonts for offline reliability.
- Gateway URL and bearer token are entered by the user. The token stays in page memory only and is cleared on disconnect or failed connection.
- No fake tasks or simulated success states.
- Tasks start in `dry-run` mode only.
- A scheduled GitHub Actions worker can inspect one approved HTTPS page per run; it does not perform browser actions.
- The service worker caches only same-origin static app files.

## Gateway contract
The separate HTTPS gateway in `mobile-gateway/` provides:
- `GET /api/v1/health` → `{ "status": "ok" }`
- `GET /api/v1/tasks` → `{ "tasks": [...] }`
- `POST /api/v1/tasks` with `{ "text": "...", "mode": "dry-run" }` → `{ "task_id": "..." }`
- `POST /api/v1/stop` → `204` or JSON acknowledgement

Never expose provider API keys, the Freefall owner token, or an unrestricted Brain socket to browser JavaScript.

## Platform boundary
On iPhone/iOS, this PWA can control a remote browser session through the gateway. It cannot capture other iOS apps or globally inject taps and keyboard input into iOS. Android native accessibility control is a separate future client and requires explicit Android permissions.

## Not yet live
The PWA is a remote command surface, not an always-on agent. The gateway and scheduled read-only browser worker are connected; the worker currently supports only approved `open https://...` page inspections. The Freefall Brain connection is not yet verified end-to-end, and clicks, typing, form submissions, and other mutating actions remain disabled.
