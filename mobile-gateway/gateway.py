"""OMNEX Mobile gateway: authenticated durable task queue.

This is deliberately a queue/API layer, not a browser executor. A separate,
trusted worker must claim tasks and execute them. No task is reported done
unless that worker explicitly reports a verified result.
"""

from __future__ import annotations

import hmac
import json
import os
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

from starlette.applications import Starlette
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

DB_PATH = Path(os.environ.get("OMNEX_GATEWAY_DB", "./omnex-gateway.sqlite3"))
MAX_TASK_CHARS = 2000
VALID_STATES = {"queued", "running", "completed", "failed", "stopped", "needs_confirmation"}


def _secret(name: str) -> str:
    value = os.environ.get(name, "")
    if len(value) < 32 or not value.isascii() or not value.isprintable() or " " in value:
        raise RuntimeError(f"{name} must be at least 32 printable ASCII characters with no spaces")
    return value


@contextmanager
def _db():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(DB_PATH, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("""
        CREATE TABLE IF NOT EXISTS tasks (
            id TEXT PRIMARY KEY,
            text TEXT NOT NULL,
            mode TEXT NOT NULL CHECK(mode = 'dry-run'),
            status TEXT NOT NULL,
            summary TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            worker_id TEXT,
            stop_requested INTEGER NOT NULL DEFAULT 0,
            verified INTEGER NOT NULL DEFAULT 0
        )
    """)
    try:
        con.execute("ALTER TABLE tasks ADD COLUMN verified INTEGER NOT NULL DEFAULT 0")
    except sqlite3.OperationalError as exc:
        if "duplicate column name" not in str(exc).lower():
            con.close()
            raise
    con.execute("CREATE INDEX IF NOT EXISTS tasks_created ON tasks(created_at DESC)")
    try:
        yield con
        con.commit()
    except BaseException:
        con.rollback()
        raise
    finally:
        con.close()


def _authorized(request: Request, secret_name: str) -> bool:
    supplied = request.headers.get("authorization", "")
    expected = "Bearer " + _secret(secret_name)
    return hmac.compare_digest(supplied.encode(), expected.encode())


def _task(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "task_id": row["id"],
        "text": row["text"],
        "title": row["text"][:100],
        "mode": row["mode"],
        "status": row["status"],
        "summary": row["summary"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "stop_requested": bool(row["stop_requested"]),
        "verified": bool(row["verified"]),
    }


async def _json(request: Request, limit: int = 8192) -> dict:
    raw = await request.body()
    if len(raw) > limit:
        raise ValueError("Request body too large")
    value = json.loads(raw or b"{}")
    if not isinstance(value, dict):
        raise ValueError("Expected a JSON object")
    return value


async def health(request: Request):
    if not _authorized(request, "OMNEX_GATEWAY_TOKEN"):
        return Response(status_code=401)
    return JSONResponse({"status": "ok", "service": "omnex-mobile-gateway", "executor": "not_attached"})


async def list_tasks(request: Request):
    if not _authorized(request, "OMNEX_GATEWAY_TOKEN"):
        return Response(status_code=401)
    with _db() as con:
        rows = con.execute("SELECT * FROM tasks ORDER BY created_at DESC LIMIT 100").fetchall()
    return JSONResponse({"tasks": [_task(row) for row in rows]})


async def create_task(request: Request):
    if not _authorized(request, "OMNEX_GATEWAY_TOKEN"):
        return Response(status_code=401)
    try:
        data = await _json(request)
    except (ValueError, json.JSONDecodeError):
        return JSONResponse({"error": "Invalid JSON request"}, status_code=400)
    text = data.get("text")
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_TASK_CHARS:
        return JSONResponse({"error": f"text must contain 1–{MAX_TASK_CHARS} characters"}, status_code=422)
    if data.get("mode", "dry-run") != "dry-run":
        return JSONResponse({"error": "Only dry-run mode is enabled in this gateway build"}, status_code=403)
    task_id = secrets.token_urlsafe(18)
    now = int(time.time())
    with _db() as con:
        con.execute(
            "INSERT INTO tasks(id,text,mode,status,created_at,updated_at) VALUES(?,?,?,?,?,?)",
            (task_id, text.strip(), "dry-run", "queued", now, now),
        )
    return JSONResponse({"task_id": task_id, "status": "queued"}, status_code=202)


async def stop_task(request: Request):
    if not _authorized(request, "OMNEX_GATEWAY_TOKEN"):
        return Response(status_code=401)
    now = int(time.time())
    with _db() as con:
        con.execute(
            """UPDATE tasks SET stop_requested=1,
               status=CASE WHEN status='queued' THEN 'stopped' ELSE status END,
               updated_at=? WHERE status IN ('queued','running','needs_confirmation')""",
            (now,),
        )
    return Response(status_code=204)


async def worker_claim(request: Request):
    if not _authorized(request, "OMNEX_WORKER_TOKEN"):
        return Response(status_code=401)
    worker_id = request.headers.get("x-omnex-worker", "worker")[:80]
    now = int(time.time())
    with _db() as con:
        con.execute("BEGIN IMMEDIATE")
        row = con.execute("SELECT * FROM tasks WHERE status='queued' ORDER BY created_at LIMIT 1").fetchone()
        if row is None:
            return JSONResponse({"task": None})
        con.execute(
            "UPDATE tasks SET status='running',worker_id=?,updated_at=? WHERE id=? AND status='queued'",
            (worker_id, now, row["id"]),
        )
        claimed = con.execute("SELECT * FROM tasks WHERE id=?", (row["id"],)).fetchone()
    return JSONResponse({"task": _task(claimed)})


async def worker_task(request: Request):
    if not _authorized(request, "OMNEX_WORKER_TOKEN"):
        return Response(status_code=401)
    task_id = request.path_params["task_id"]
    try:
        data = await _json(request)
    except (ValueError, json.JSONDecodeError):
        return JSONResponse({"error": "Invalid JSON request"}, status_code=400)
    status = data.get("status")
    summary = data.get("summary", "")
    verified = data.get("verified", False)
    worker_id = request.headers.get("x-omnex-worker", "")[:80]
    if (
        not isinstance(status, str)
        or status not in VALID_STATES
        or not isinstance(summary, str)
        or len(summary) > 1000
        or not isinstance(verified, bool)
    ):
        return JSONResponse({"error": "Invalid status, summary or verified flag"}, status_code=422)
    if status == "completed" and verified is not True:
        return JSONResponse({"error": "A completed task requires verified=true"}, status_code=409)
    now = int(time.time())
    with _db() as con:
        row = con.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        if row is None:
            return JSONResponse({"error": "Unknown task"}, status_code=404)
        if not worker_id or row["worker_id"] != worker_id:
            return Response(status_code=403)
        if row["stop_requested"] and status not in {"stopped", "failed"}:
            return JSONResponse({"error": "Stop was requested; worker must stop this task"}, status_code=409)
        con.execute(
            "UPDATE tasks SET status=?,summary=?,verified=?,updated_at=? WHERE id=?",
            (status, summary, int(verified), now, task_id),
        )
        updated = con.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
    return JSONResponse({"task": _task(updated)})


async def worker_poll(request: Request):
    if not _authorized(request, "OMNEX_WORKER_TOKEN"):
        return Response(status_code=401)
    task_id = request.path_params["task_id"]
    worker_id = request.headers.get("x-omnex-worker", "")[:80]
    with _db() as con:
        row = con.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
    if row is None:
        return JSONResponse({"error": "Unknown task"}, status_code=404)
    if not worker_id or row["worker_id"] != worker_id:
        return Response(status_code=403)
    return JSONResponse({"task": _task(row)})


routes = [
    Route("/api/v1/health", health, methods=["GET"]),
    Route("/api/v1/tasks", list_tasks, methods=["GET"]),
    Route("/api/v1/tasks", create_task, methods=["POST"]),
    Route("/api/v1/stop", stop_task, methods=["POST"]),
    Route("/internal/claim", worker_claim, methods=["POST"]),
    Route("/internal/tasks/{task_id}", worker_poll, methods=["GET"]),
    Route("/internal/tasks/{task_id}/status", worker_task, methods=["POST"]),
]

app = Starlette(debug=False, routes=routes)
allowed_origins = [x.strip() for x in os.environ.get("OMNEX_ALLOWED_ORIGINS", "").split(",") if x.strip()]
app = CORSMiddleware(
    app,
    allow_origins=allowed_origins,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Omnex-Worker"],
    max_age=300,
)
