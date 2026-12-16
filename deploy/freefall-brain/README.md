# Private Freefall Brain deployment for OMNEX

This package runs the upstream Freefall **Brain server only**. It does not
install the native macOS app, screen-capture permissions, or a desktop
automation executor. The upstream source is pinned to commit
`4ddb9ab5ba59b7576f63ae4d8a7423344bd25bee`; review and update that pin
deliberately.

## Security model

The Freefall v1 session WebSocket does not provide the gateway's bearer-token
authentication. Treat it as a private service:
- Docker publishes Brain only on host loopback: `127.0.0.1:8765`.
- Use Tailscale Serve to give it HTTPS/WSS access **only inside your tailnet**.
- Keep tailnet ACLs limited to the machine running the OMNEX worker and the
  owner device(s) that need access.
- Do not use Tailscale Funnel, public port forwarding, or a public reverse
  proxy for this endpoint.
- Never put the provider key or Brain URL in the mobile PWA.
- The mobile bridge advertises dry-run only and never executes browser actions.

Tailscale Serve documentation: https://tailscale.com/docs/features/tailscale-serve

## Host requirements

- A Linux VPS or server with Docker Engine and the Docker Compose plugin.
- At least 2 GB RAM recommended for this starter container.
- A Tailscale account and a tailnet with HTTPS certificates enabled.
- An API key for the selected model provider. Provider usage may incur charges.
- This is not a zero-cost hosting guarantee; the VPS and model provider may bill.

## Deploy

Run these commands on the Linux host from the repository checkout:

```bash
cd deploy/freefall-brain
cp .env.example .env
```

Edit `.env` and replace `OPENROUTER_API_KEY` with your own key. Keep the
file private; do not paste it into ChatGPT or commit it.

Build and start the Brain:

```bash
docker compose up -d --build
docker compose logs -f freefall-brain
```

The service is intentionally reachable only from the same host at
`http://127.0.0.1:8765`. Do not change the published bind address to
`0.0.0.0`.

## Enable private WSS with Tailscale

Install and sign in to Tailscale on the Linux host. Enable HTTPS certificates
for your tailnet if prompted. Then run:

```bash
tailscale serve --bg 8765
tailscale serve status
```

Tailscale Serve terminates HTTPS and proxies traffic to the local Brain port;
WebSocket upgrades use the same HTTPS/WSS origin. Use the HTTPS MagicDNS name
shown by `tailscale serve status`, with the protocol path appended:

```
wss://YOUR-HOST.YOUR-TAILNET.ts.net/v1/session
```

Keep the Brain node and OMNEX worker in the same tailnet. Configure tailnet
ACLs/grants so only the worker node can reach this Brain service. The PWA
should never connect to this socket directly.

## Configure the OMNEX worker

On the machine/container running `mobile-gateway/worker.py`, set:

```bash
OMNEX_FREEFALL_BRAIN_URL=wss://YOUR-HOST.YOUR-TAILNET.ts.net/v1/session
```

Also configure the existing gateway URL, worker token, and exact browser host
allowlist as described in `mobile-gateway/README.md`. Restart the worker
after changing environment variables.

## Verify before using

1. Confirm `docker compose ps` reports the Brain container running.
2. Confirm `tailscale serve status` shows an HTTPS listener, not Funnel.
3. From the worker node, confirm the Tailscale host is reachable.
4. Submit only a harmless approved-host page-inspection task.
5. Inspect worker logs and gateway task output for a Freefall preview result.
6. Confirm the browser page was not clicked, typed into, or submitted.

A successful container start or TLS connection does **not** prove the Freefall
protocol bridge works end-to-end. The first live Brain session still needs
verification against the deployed upstream server version.

## Stop / remove

```bash
docker compose down
tailscale serve reset
```

Removing the container does not delete your provider account or revoke its API
key. Revoke/rotate the key separately if it was exposed.
