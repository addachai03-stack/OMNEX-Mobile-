"""Narrow Freefall v1 WebSocket client for OMNEX browser previews.

The bridge deliberately advertises dry-run as its only mode. It forwards one
JPEG browser frame and a user task to a separately hosted Freefall Brain,
records the Brain's planned command lines, and acknowledges them as dry-run.
It never clicks, types, navigates, or submits anything in the browser.
"""

from __future__ import annotations

import asyncio
import ipaddress
import json
import math
import struct
import time
import uuid
from dataclasses import asdict, dataclass, field
from urllib.parse import urlsplit

import websockets
from websockets.exceptions import WebSocketException

_MEDIA_HEADER = struct.Struct(">BdI")
_MAX_JPEG_BYTES = 8 * 1024 * 1024
_MAX_TASK_CHARS = 2000


class FreefallBridgeError(RuntimeError):
    """The Freefall Brain session could not be safely completed."""


@dataclass
class PreviewResult:
    session_id: str | None = None
    task_state: str | None = None
    task_summary: str = ""
    commands: list[str] = field(default_factory=list)
    spoken: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)
    preview_only: bool = True

    def to_dict(self) -> dict:
        return asdict(self)


def validate_brain_url(raw: str) -> str:
    """Require WSS remotely; permit WS only on literal loopback."""
    if not isinstance(raw, str) or len(raw) > 2048:
        raise ValueError("Freefall Brain URL is missing or too long")
    parts = urlsplit(raw)
    if parts.scheme not in {"wss", "ws"} or not parts.hostname:
        raise ValueError("Freefall Brain URL must use wss://")
    if parts.username or parts.password:
        raise ValueError("Freefall Brain URL credentials are blocked")
    try:
        port = parts.port
    except ValueError as exc:
        raise ValueError("Freefall Brain URL port is invalid") from exc
    if parts.scheme == "wss" and port not in (None, 443):
        raise ValueError("Remote Freefall Brain must use the standard WSS port")
    if parts.scheme == "ws":
        if port not in (None, 80):
            raise ValueError("Loopback Freefall Brain must use the standard WS port")
        try:
            loopback = ipaddress.ip_address(parts.hostname).is_loopback
        except ValueError:
            loopback = False
        if not loopback:
            raise ValueError("Unencrypted ws:// is allowed only on a loopback IP")
    if parts.path not in {"", "/", "/v1/session"} or parts.query or parts.fragment:
        raise ValueError("Freefall Brain URL path must be /v1/session")
    return raw.rstrip("/") + ("" if parts.path == "/v1/session" else "/v1/session")


def _envelope(event_type: str, data: dict, session_id: str | None = None) -> str:
    return json.dumps(
        {
            "type": event_type,
            "id": "evt_" + uuid.uuid4().hex[:20],
            "session": session_id,
            "ts": time.monotonic(),
            "data": data,
        },
        separators=(",", ":"),
        allow_nan=False,
    )


async def _send_event(ws, event_type: str, data: dict, session_id: str | None) -> None:
    await ws.send(_envelope(event_type, data, session_id))


def encode_screen_frame(jpeg: bytes, seq: int = 1, timestamp: float | None = None) -> bytes:
    """Encode protocol-v1 kind=1 JPEG frame (13-byte big-endian header)."""
    if not isinstance(jpeg, bytes) or len(jpeg) < 4 or len(jpeg) > _MAX_JPEG_BYTES:
        raise ValueError("JPEG frame must be 4 bytes to 8 MiB")
    if not jpeg.startswith(bytes((0xFF, 0xD8))) or not jpeg.endswith(bytes((0xFF, 0xD9))):
        raise ValueError("Frame must contain a complete JPEG image")
    if type(seq) is not int or not 1 <= seq <= 0xFFFFFFFF:
        raise ValueError("Frame sequence must be a positive uint32")
    ts = time.monotonic() if timestamp is None else timestamp
    if isinstance(ts, bool) or not isinstance(ts, (int, float)) or not math.isfinite(ts) or ts < 0:
        raise ValueError("Frame timestamp must be finite and non-negative")
    return _MEDIA_HEADER.pack(1, float(ts), seq) + jpeg


async def preview_task(
    brain_url: str,
    task_text: str,
    jpeg: bytes,
    *,
    timeout_s: float = 45.0,
    width: int = 1280,
    height: int = 720,
) -> PreviewResult:
    """Send a screenshot + task to Freefall; collect a dry-run plan only."""
    url = validate_brain_url(brain_url)
    if not isinstance(task_text, str) or not task_text.strip() or len(task_text) > _MAX_TASK_CHARS:
        raise ValueError("Task text must contain 1–2000 characters")
    if type(width) is not int or type(height) is not int or not (1 <= width <= 8192 and 1 <= height <= 8192):
        raise ValueError("Frame dimensions are invalid")
    result = PreviewResult()
    deadline = time.monotonic() + max(5.0, min(float(timeout_s), 120.0))

    try:
        async with websockets.connect(
            url,
            open_timeout=10,
            close_timeout=3,
            max_size=16 * 1024 * 1024,
            ping_interval=20,
        ) as ws:
            create = {
                "client": "OMNEX-Mobile/0.1",
                "modes": ["dry-run"],
                "mode": "dry-run",
                "input_backend": "dry-run",
                "capture": "screen",
                "confirmations": True,
                "platform": "linux",
                "capabilities": [],
                "displays": [
                    {
                        "id": 0,
                        "width_pt": width,
                        "height_pt": height,
                        "scale": 1,
                        "origin": [0, 0],
                    }
                ],
            }
            await ws.send(_envelope("session.create", create))
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise FreefallBridgeError("Timed out waiting for Freefall session.created")
                raw = await asyncio.wait_for(ws.recv(), timeout=remaining)
                if not isinstance(raw, str):
                    raise FreefallBridgeError("Expected JSON session.created event")
                event = json.loads(raw)
                if event.get("type") == "session.created":
                    data = event.get("data") or {}
                    result.session_id = data.get("session")
                    if not result.session_id:
                        raise FreefallBridgeError("Freefall did not return a session id")
                    break
                if event.get("type") == "error":
                    raise FreefallBridgeError((event.get("data") or {}).get("message", "Freefall session error"))

            seq = 0

            async def send_frame() -> None:
                nonlocal seq
                seq += 1
                captured = time.monotonic()
                # Freefall attaches metadata to an already received JPEG.
                await ws.send(encode_screen_frame(jpeg, seq=seq, timestamp=captured))
                await _send_event(
                    ws,
                    "media.frame.meta",
                    {
                        "seq": seq,
                        "width": width,
                        "height": height,
                        "display": 0,
                        "scale": 1,
                        "captured": captured,
                    },
                    result.session_id,
                )

            await send_frame()
            await _send_event(ws, "input.text.append", {"text": task_text}, result.session_id)

            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    result.errors.append("Freefall preview timed out")
                    break
                raw = await asyncio.wait_for(ws.recv(), timeout=remaining)
                if not isinstance(raw, str):
                    # Brain-to-client voice frames are not enabled in this client.
                    continue
                event = json.loads(raw)
                kind = event.get("type")
                data = event.get("data") or {}
                if kind == "computer.commands":
                    cmds = data.get("cmds", [])
                    replies = []
                    if not isinstance(cmds, list):
                        raise FreefallBridgeError("Malformed computer.commands payload")
                    for cmd in cmds:
                        if not isinstance(cmd, dict) or not isinstance(cmd.get("cmd_id"), str):
                            continue
                        line = cmd.get("line")
                        mode = cmd.get("mode", "dry-run")
                        if not isinstance(line, str) or not line.strip():
                            replies.append(
                                {
                                    "cmd_id": cmd["cmd_id"],
                                    "ok": False,
                                    "at": time.monotonic(),
                                    "error": "bad_command",
                                }
                            )
                            result.errors.append("Blocked a malformed command")
                            continue
                        if mode != "dry-run":
                            replies.append(
                                {
                                    "cmd_id": cmd["cmd_id"],
                                    "ok": False,
                                    "at": time.monotonic(),
                                    "error": "mode_unavailable",
                                }
                            )
                            result.errors.append("Blocked a non-dry-run command")
                            continue
                        result.commands.append(line[:1000])
                        replies.append(
                            {
                                "cmd_id": cmd["cmd_id"],
                                "ok": True,
                                "at": time.monotonic(),
                                "observed": {"via": "dry-run", "planned": [line[:1000]]},
                            }
                        )
                    # A dry-run command is never executed, so the page
                    # remains visually unchanged. Send a fresh frame before
                    # acknowledging it so the Brain can continue its next turn.
                    await send_frame()
                    await _send_event(
                        ws,
                        "computer.command.results",
                        {"results": replies},
                        result.session_id,
                    )
                elif kind == "confirm.request":
                    confirm_id = data.get("confirm_id")
                    if isinstance(confirm_id, str) and confirm_id:
                        await _send_event(
                            ws,
                            "confirm.reply",
                            {"confirm_id": confirm_id, "approved": False},
                            result.session_id,
                        )
                    result.errors.append("Denied a confirmation request in dry-run preview")
                elif kind == "say":
                    text = data.get("text")
                    if isinstance(text, str):
                        result.spoken.append(text[:1000])
                elif kind == "task.updated":
                    state = data.get("state")
                    if isinstance(state, str):
                        result.task_state = state
                    summary = data.get("notes")
                    if isinstance(summary, list):
                        result.task_summary = "; ".join(str(x)[:300] for x in summary[-3:])
                    elif isinstance(summary, str):
                        result.task_summary = summary[:900]
                    if state in {"done", "stopped"}:
                        break
                elif kind == "error":
                    message = data.get("message")
                    if isinstance(message, str):
                        result.errors.append(message[:500])
                    if data.get("code") in {"error", "timeout", "task"}:
                        break
    except FreefallBridgeError:
        raise
    except (asyncio.TimeoutError, TimeoutError) as exc:
        raise FreefallBridgeError("Timed out communicating with Freefall Brain") from exc
    except (OSError, WebSocketException, json.JSONDecodeError) as exc:
        raise FreefallBridgeError(f"Freefall Brain connection failed: {type(exc).__name__}") from exc

    return result
