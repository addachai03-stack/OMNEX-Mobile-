"""One-request-per-run approval-gated GitHub change executor for OMNEX."""
from __future__ import annotations
import base64
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

GATEWAY = os.environ.get("OMNEX_GATEWAY_URL", "https://omnex-mobile-gateway.addachai03.workers.dev").rstrip("/")
WORKER_TOKEN = os.environ.get("OMNEX_WORKER_TOKEN", "")
WORKER_ID = os.environ.get("OMNEX_GITHUB_WORKER_ID", "gha-github-operator")[:80]
GITHUB_TOKEN = os.environ.get("GITHUB_TOKEN", "")
REPO = "addachai03-stack/OMNEX-Mobile-"
API = "https://api.github.com"
ALLOWED_PREFIXES = ("mobile-web/", "cloudflare/omnex-mobile-gateway/", "tests/", "docs/")
MAX_CONTENT = 45000


def request_json(url: str, method: str = "GET", payload=None, headers=None):
    body = None if payload is None else json.dumps(payload).encode()
    req_headers = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "OMNEX-GitHub-Operator"}
    if headers:
        req_headers.update(headers)
    if body is not None:
        req_headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=body, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=25) as response:
            raw = response.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[:700]
        raise RuntimeError(f"GitHub API HTTP {exc.code}: {detail}") from exc


def gateway(method: str, path: str, payload=None):
    headers = {"Authorization": "Bearer " + WORKER_TOKEN, "X-Omnex-Worker": WORKER_ID}
    req = urllib.request.Request(
        GATEWAY + path,
        data=None if payload is None else json.dumps(payload).encode(),
        headers={**headers, "Content-Type": "application/json"},
        method=method,
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            raw = response.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[:500]
        raise RuntimeError(f"Gateway HTTP {exc.code}: {detail}") from exc


def validate(item):
    path = item.get("path", "")
    if not isinstance(path, str) or len(path) > 240 or path.startswith("/") or "\\\\" in path:
        raise ValueError("Invalid repository path.")
    parts = path.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise ValueError("Path traversal is blocked.")
    low = path.lower()
    if any(part.startswith(".env") or "secret" in part or "credential" in part or part == ".github" for part in low.split("/")):
        raise ValueError("Sensitive and workflow paths are blocked.")
    if not path.startswith(ALLOWED_PREFIXES):
        raise ValueError("Path is outside the approved repository folders.")
    if item.get("base_ref") != "main":
        raise ValueError("Only main is allowed as the base branch.")
    if item.get("operation") not in ("create_file", "update_file"):
        raise ValueError("Unsupported operation.")
    content = item.get("content")
    if not isinstance(content, str) or not content or len(content) > MAX_CONTENT:
        raise ValueError("Content is empty or exceeds the size limit.")
    if item["operation"] == "update_file" and not re.fullmatch(r"[a-fA-F0-9]{40}", item.get("base_sha", "")):
        raise ValueError("Update proposal has no valid expected base SHA.")


def execute(item):
    validate(item)
    headers = {"Authorization": "Bearer " + GITHUB_TOKEN}
    base_ref = request_json(f"{API}/repos/{REPO}/git/ref/heads/main", headers=headers)
    base_commit = base_ref["object"]["sha"]
    branch = "omnex/operator/" + item["id"].replace("-", "")[:16]
    request_json(f"{API}/repos/{REPO}/git/refs", "POST", {"ref": "refs/heads/" + branch, "sha": base_commit}, headers)
    encoded_path = urllib.parse.quote(item["path"], safe="/")
    content_url = f"{API}/repos/{REPO}/contents/{encoded_path}?ref=" + urllib.parse.quote(branch, safe="")
    existing = None
    try:
        existing = request_json(content_url, headers=headers)
    except RuntimeError as exc:
        if "HTTP 404" not in str(exc):
            raise
    if item["operation"] == "create_file":
        if existing is not None:
            raise RuntimeError("File already exists on the base branch; create_file cannot overwrite it.")
        payload = {
            "message": item["commit_message"],
            "content": base64.b64encode(item["content"].encode()).decode(),
            "branch": branch,
        }
    else:
        if existing is None:
            raise RuntimeError("File does not exist on the approved base branch.")
        if existing.get("sha") != item["base_sha"]:
            raise RuntimeError("File changed since the proposal was created; refresh the file SHA and submit a new proposal.")
        payload = {
            "message": item["commit_message"],
            "content": base64.b64encode(item["content"].encode()).decode(),
            "sha": existing["sha"],
            "branch": branch,
        }
    request_json(f"{API}/repos/{REPO}/contents/{encoded_path}", "PUT", payload, headers)
    pr = request_json(
        f"{API}/repos/{REPO}/pulls",
        "POST",
        {
            "title": item["title"][:120],
            "head": branch,
            "base": "main",
            "draft": True,
            "body": (
                "## OMNEX owner-approved change proposal\n\n"
                f"- Operation: `{item['operation']}`\n"
                f"- File: `{item['path']}`\n"
                f"- Proposal ID: `{item['id']}`\n\n"
                "This is a draft pull request. OMNEX does not merge or deploy it automatically."
            ),
        },
        headers,
    )
    return {"result_url": pr["html_url"], "result_branch": branch, "result_pr": pr["number"]}


def main():
    if len(WORKER_TOKEN) < 32 or len(GITHUB_TOKEN) < 20:
        raise RuntimeError("Required worker/GitHub Actions credentials are not configured.")
    claimed = gateway("POST", "/internal/github-operator/claim", {})
    item = claimed.get("request")
    if not item:
        print("No approved GitHub change request is waiting.")
        return
    print("Claimed one owner-approved GitHub change request: " + item["id"])
    try:
        result = execute(item)
        gateway("POST", "/internal/github-operator/requests/" + item["id"] + "/status", {
            "status": "completed",
            "detail": "Draft pull request created; no merge or deployment performed.",
            **result,
        })
        print("Draft PR created: " + result["result_url"])
    except Exception as exc:
        detail = (type(exc).__name__ + ": " + str(exc))[:900]
        try:
            gateway("POST", "/internal/github-operator/requests/" + item["id"] + "/status", {"status": "failed", "detail": detail})
        except Exception as status_exc:
            print("Could not record failed request state: " + type(status_exc).__name__)
        raise RuntimeError(detail) from exc


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("OMNEX GitHub Operator failed: " + str(exc), file=sys.stderr)
        sys.exit(1)
