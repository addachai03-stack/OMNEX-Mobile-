"""Restricted remote-browser worker for OMNEX Mobile.

The first mobile worker requires an explicit allowlisted HTTPS start URL, with
an optional natural-language goal after "then". It inspects the page and drafts
approval proposals; it never executes clicks or form submissions.
"""

from __future__ import annotations

import asyncio
import ipaddress
import os
import re
import socket
from urllib.parse import urlsplit

import httpx

WORKER_ID = os.environ.get("OMNEX_WORKER_ID", "omnex-browser-worker")[:80]
GATEWAY_URL = os.environ.get("OMNEX_GATEWAY_URL", "").rstrip("/")
WORKER_TOKEN = os.environ.get("OMNEX_WORKER_TOKEN", "").strip()
RUN_ONCE = os.environ.get("OMNEX_WORKER_ONCE", "").strip().lower() in {"1", "true", "yes"}
FREEFALL_BRAIN_URL = os.environ.get("OMNEX_FREEFALL_BRAIN_URL", "").strip()
ALLOWED_HOSTS = {
    host.strip().lower().rstrip(".")
    for host in os.environ.get("OMNEX_BROWSER_ALLOWED_HOSTS", "").split(",")
    if host.strip()
}
MAX_PAGE_TEXT = 12000
TASK_PATTERN = re.compile(r"^open\s+(https://\S+?)(?:\s+then\s+(.+))?$", re.IGNORECASE)


def validate_worker_token(raw_token: str) -> str:
    """Trim accidental outer whitespace and reject unsafe HTTP header values."""
    if not isinstance(raw_token, str):
        raise RuntimeError("OMNEX_WORKER_TOKEN must be text")
    token = raw_token.strip()
    if len(token) < 32:
        raise RuntimeError("OMNEX_WORKER_TOKEN must be at least 32 characters")
    if not token.isascii() or not token.isprintable() or any(char.isspace() for char in token):
        raise RuntimeError("OMNEX_WORKER_TOKEN must contain printable ASCII characters without spaces or newlines")
    return token


def validate_url(raw_url: str) -> str:
    """Accept HTTPS URLs only on an explicit host allowlist and public DNS."""
    if not isinstance(raw_url, str) or len(raw_url) > 2048:
        raise ValueError("URL is missing or too long")
    parts = urlsplit(raw_url)
    if parts.scheme.lower() != "https" or not parts.hostname:
        raise ValueError("Only HTTPS URLs are supported")
    if parts.username or parts.password or parts.port not in (None, 443):
        raise ValueError("URL credentials and non-standard ports are blocked")
    host = parts.hostname.lower().rstrip(".")
    if not ALLOWED_HOSTS or host not in ALLOWED_HOSTS:
        raise ValueError("This host is not on OMNEX_BROWSER_ALLOWED_HOSTS")
    try:
        addresses = {ipaddress.ip_address(host)}
    except ValueError:
        try:
            records = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
        except OSError as exc:
            raise ValueError("Host DNS lookup failed") from exc
        addresses = {ipaddress.ip_address(record[4][0]) for record in records}
    if not addresses or any(
        not address.is_global
        or address.is_private
        or address.is_loopback
        or address.is_link_local
        or address.is_multicast
        or address.is_reserved
        for address in addresses
    ):
        raise ValueError("Private, local, or reserved network destinations are blocked")
    return raw_url


def parse_task(text: str) -> str:
    match = TASK_PATTERN.fullmatch(text.strip()) if isinstance(text, str) else None
    if not match:
        raise ValueError("Use: open https://your-allowed-host/path (optionally followed by then and a task)")
    return validate_url(match.group(1))


async def _public_request(route, request, allowed_hosts):
    """Block non-HTTPS, non-allowlisted and non-public destinations per request."""
    try:
        parts = urlsplit(request.url)
        host = (parts.hostname or "").lower().rstrip(".")
        if (
            parts.scheme != "https"
            or parts.username
            or parts.password
            or parts.port not in (None, 443)
            or host not in allowed_hosts
        ):
            await route.abort()
            return
        try:
            addresses = {ipaddress.ip_address(host)}
        except ValueError:
            records = await asyncio.to_thread(socket.getaddrinfo, host, 443, type=socket.SOCK_STREAM)
            addresses = {ipaddress.ip_address(record[4][0]) for record in records}
        if not addresses or any(not address.is_global for address in addresses):
            await route.abort()
            return
        await route.continue_()
    except Exception:
        await route.abort()


async def inspect_page(url: str) -> tuple[str, bytes, list[dict]]:
    """Open a page in an ephemeral isolated context; return bounded text and a JPEG frame."""
    from playwright.async_api import async_playwright

    allowed = set(ALLOWED_HOSTS)
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True, args=["--no-sandbox"])
        try:
            context = await browser.new_context(
                accept_downloads=False,
                service_workers="block",
                java_script_enabled=True,
                ignore_https_errors=False,
            )
            page = await context.new_page()
            page.set_default_navigation_timeout(20000)
            page.set_default_timeout(8000)
            await page.route("**/*", lambda route, request: _public_request(route, request, allowed))
            response = await page.goto(url, wait_until="domcontentloaded")
            final_url = validate_url(page.url)
            title = (await page.title())[:300]
            text = (await page.locator("body").inner_text(timeout=5000))[:MAX_PAGE_TEXT]
            status = response.status if response else "unknown"
            screenshot = await page.screenshot(type="jpeg", quality=65, full_page=False)
            targets = await page.locator(
                "button,a,input,textarea,select,[role=button],[role=textbox],[role=searchbox]"
            ).evaluate_all("""nodes => nodes.slice(0, 150).map(node => {
              const rect = node.getBoundingClientRect();
              const style = window.getComputedStyle(node);
              const visible = rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
              const label = node.getAttribute("aria-label") || node.getAttribute("placeholder") ||
                node.getAttribute("title") || node.innerText || node.getAttribute("name") || "";
              const type = (node.getAttribute("type") || "").toLowerCase();
              const inForm = !!node.closest("form");
              const isSubmit = (node.tagName === "BUTTON" && inForm && type !== "button") ||
                (node.tagName === "INPUT" && ["submit", "image", "reset"].includes(type));
              const role = type === "password" ? "password" :
                (isSubmit ? "submit" : (node.getAttribute("role") || (node.tagName === "TEXTAREA" ? "textarea" :
                (node.tagName === "INPUT" ? (type === "search" ? "searchbox" :
                (["button", "reset"].includes(type) ? "button" : "textbox")) :
                (node.tagName === "SELECT" ? "combobox" : (node.tagName === "A" ? "link" : "button")))))).toLowerCase();
              let sameOriginLink = true;
              if (node.tagName === "A") {
                try { sameOriginLink = new URL(node.href, location.href).origin === location.origin; }
                catch (_) { sameOriginLink = false; }
              }
              return {label: String(label).replace(/\\s+/g, " ").trim().slice(0, 240), role,
                box: {x: rect.x, y: rect.y, width: rect.width, height: rect.height}, visible,
                enabled: !node.disabled && visible && !isSubmit && sameOriginLink};
            }).filter(item => item.visible && item.label)
            """)
            summary = (
                f"Verified page load (HTTP {status})\n"
                f"URL: {final_url}\nTitle: {title or '(no title)'}\n\n"
                f"Visible text (truncated to {MAX_PAGE_TEXT} chars):\n{text}"
            )
            return summary, screenshot, targets
        finally:
            await browser.close()


async def _gateway_request(client: httpx.AsyncClient, method: str, path: str, **kwargs):
    response = await client.request(method, GATEWAY_URL + path, **kwargs)
    if not response.is_success:
        detail = " ".join(response.text.split())[:500]
        raise RuntimeError(f"Gateway HTTP {response.status_code} for {path}: {detail or 'empty error response'}")
    return response.json() if response.content else None


async def run_worker() -> None:
    if not GATEWAY_URL.startswith("https://"):
        raise RuntimeError("OMNEX_GATEWAY_URL must use HTTPS")
    worker_token = validate_worker_token(WORKER_TOKEN)
    if not ALLOWED_HOSTS:
        raise RuntimeError("Set OMNEX_BROWSER_ALLOWED_HOSTS to exact approved hostnames")
    headers = {
        "Authorization": "Bearer " + worker_token,
        "X-Omnex-Worker": WORKER_ID,
    }
    timeout = httpx.Timeout(15, connect=5)
    async with httpx.AsyncClient(headers=headers, timeout=timeout) as client:
        while True:
            try:
                claim = await _gateway_request(client, "POST", "/internal/claim", json={})
                task = claim.get("task") if claim else None
                if not task:
                    if RUN_ONCE:
                        return
                    await asyncio.sleep(2)
                    continue
                task_id = task["id"]
                print(f"Claimed task {task_id} with worker id {WORKER_ID}", flush=True)
                try:
                    await _gateway_request(
                        client,
                        "POST",
                        f"/internal/tasks/{task_id}/status",
                        json={"status": "running", "summary": "Validating a read-only browser request."},
                    )
                    current = await _gateway_request(client, "GET", f"/internal/tasks/{task_id}")
                    if current["task"].get("stop_requested"):
                        await _gateway_request(
                            client,
                            "POST",
                            f"/internal/tasks/{task_id}/status",
                            json={"status": "stopped", "summary": "Stopped before browser navigation."},
                        )
                        if RUN_ONCE:
                            return
                        continue
                    task_match = TASK_PATTERN.fullmatch(task["text"].strip())
                    goal_requested = bool(task_match and task_match.group(2))
                    url = parse_task(task["text"])
                    proposal_count = 0
                    print(f"Validated read-only URL for task {task_id}", flush=True)
                    result, screenshot, targets = await inspect_page(url)
                    print(f"Browser inspection finished for task {task_id}; summary chars={len(result)}", flush=True)
                    if FREEFALL_BRAIN_URL:
                        try:
                            from freefall_bridge import preview_task

                            prompt = (
                                "Analyze the current browser screenshot. Summarize the page and identify "
                                "useful next steps for this request: "
                                + task["text"]
                                + ". This client is dry-run only; do not claim any action was performed."
                            )
                            preview = await preview_task(FREEFALL_BRAIN_URL, prompt, screenshot)
                            details = preview.spoken[-2:] + ([preview.task_summary] if preview.task_summary else [])
                            plan_lines = preview.commands[:8]
                            result += "\n\nFreefall Brain dry-run preview (no actions executed):\n"
                            result += "\n".join(details)[:700]
                            if plan_lines:
                                result += "\nPlanned command lines (not executed):\n" + "\n".join(plan_lines)[:500]
                                from freefall_action_mapper import map_freefall_commands

                                proposals = map_freefall_commands(plan_lines, targets)
                                for proposal in proposals[:8]:
                                    try:
                                        created = await _gateway_request(
                                            client,
                                            "POST",
                                            "/internal/browser-action-proposals",
                                            json={**proposal, "url": url, "task_id": task_id},
                                        )
                                        proposal_count += 1
                                        result += (
                                            "\nOwner approval proposal created: "
                                            + str(created.get("proposal_id", ""))[:80]
                                        )
                                    except Exception as proposal_error:
                                        result += "\nProposal not saved: " + type(proposal_error).__name__
                            if preview.errors:
                                result += "\nBrain notices: " + "; ".join(preview.errors[:2])[:300]
                        except Exception as exc:
                            result += f"\n\nFreefall Brain preview unavailable: {type(exc).__name__}."
                    else:
                        try:
                            planned = await _gateway_request(
                                client,
                                "POST",
                                "/internal/browser-plan",
                                json={
                                    "task_text": task["text"],
                                    "page_text": result[:8000],
                                    "targets": targets[:40],
                                },
                            )
                            plan_lines = planned.get("commands", [])[:6]
                            result += "\n\nFreefall-compatible Workers AI plan (planning only):\n"
                            if plan_lines:
                                result += "\n".join(str(line)[:500] for line in plan_lines)
                                from freefall_action_mapper import map_freefall_commands

                                proposals = map_freefall_commands(plan_lines, targets)
                                for proposal in proposals[:6]:
                                    try:
                                        created = await _gateway_request(
                                            client,
                                            "POST",
                                            "/internal/browser-action-proposals",
                                            json={**proposal, "url": url, "task_id": task_id},
                                        )
                                        proposal_count += 1
                                        result += (
                                            "\nOwner approval proposal created: "
                                            + str(created.get("proposal_id", ""))[:80]
                                        )
                                    except Exception as proposal_error:
                                        result += "\nProposal not saved: " + type(proposal_error).__name__
                            else:
                                result += str(planned.get("note") or "No safe action was proposed.")
                        except Exception as planner_error:
                            result += "\n\nWorkers AI planner unavailable: " + type(planner_error).__name__ + "."
                    current = await _gateway_request(client, "GET", f"/internal/tasks/{task_id}")
                    if current["task"].get("stop_requested"):
                        await _gateway_request(
                            client,
                            "POST",
                            f"/internal/tasks/{task_id}/status",
                            json={"status": "stopped", "summary": "Stop requested; browser result discarded."},
                        )
                        if RUN_ONCE:
                            return
                        continue
                    final_update = await _gateway_request(
                        client,
                        "POST",
                        f"/internal/tasks/{task_id}/status",
                        json={
                            "status": "needs_confirmation" if goal_requested else "completed",
                            "summary": result[:1000],
                            "verified": not goal_requested,
                        },
                    )
                    print(
                        f"Task {task_id} marked {final_update.get('task', {}).get('status')}; "
                        f"verified={final_update.get('task', {}).get('verified')}; proposals={proposal_count}",
                        flush=True,
                    )
                except Exception as exc:
                    print(f"Task {task_id} processing error: {type(exc).__name__}: {str(exc)[:400]}", flush=True)
                    try:
                        await _gateway_request(
                            client,
                            "POST",
                            f"/internal/tasks/{task_id}/status",
                            json={"status": "failed", "summary": f"{type(exc).__name__}: {str(exc)[:400]}"},
                        )
                    except Exception as status_exc:
                        print(
                            f"Could not record failed state for {task_id}: {type(status_exc).__name__}: {str(status_exc)[:400]}",
                            flush=True,
                        )
                if RUN_ONCE:
                    return
            except (httpx.HTTPError, KeyError, ValueError):
                if RUN_ONCE:
                    raise
                await asyncio.sleep(3)


if __name__ == "__main__":
    asyncio.run(run_worker())
