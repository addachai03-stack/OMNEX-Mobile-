"""Approval policy for the next OMNEX mobile browser-action executor.

This module validates a proposed action; it does not execute browser actions.
The caller must obtain an explicit owner approval for the exact normalized
proposal before passing it to a browser executor.
"""
from __future__ import annotations

import re
from urllib.parse import urlsplit

ALLOWED_ACTIONS = frozenset({"click", "fill", "press", "scroll"})
SENSITIVE_WORDS = re.compile(
    r"(password|passwd|passcode|otp|one[- ]?time|verification|"
    r"credit.?card|debit.?card|cvv|cvc|security.?code|bank|upi|payment|"
    r"recovery.?code|secret|token)",
    re.IGNORECASE,
)
MAX_TARGET = 240
MAX_VALUE = 1000
MAX_URL = 2048


class ActionPolicyError(ValueError):
    """A browser action proposal violates the mobile safety policy."""


def _bounded_text(value: object, field: str, limit: int, *, required: bool = True) -> str:
    if not isinstance(value, str):
        raise ActionPolicyError(f"{field} must be text")
    value = value.strip()
    if required and not value:
        raise ActionPolicyError(f"{field} is required")
    if len(value) > limit:
        raise ActionPolicyError(f"{field} is too long")
    if any(ord(ch) < 32 and ch != "\t" for ch in value):
        raise ActionPolicyError(f"{field} contains control characters")
    return value


def validate_page_url(raw_url: object, allowed_hosts: set[str]) -> str:
    url = _bounded_text(raw_url, "url", MAX_URL)
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname:
        raise ActionPolicyError("Only HTTPS pages are eligible")
    if parts.username or parts.password or parts.port not in (None, 443):
        raise ActionPolicyError("URL credentials and custom ports are blocked")
    host = parts.hostname.lower().rstrip(".")
    hosts = {item.lower().rstrip(".") for item in allowed_hosts}
    if not hosts or host not in hosts:
        raise ActionPolicyError("Page host is not explicitly allowlisted")
    return url


def validate_action_proposal(proposal: object, allowed_hosts: set[str]) -> dict:
    """Return a canonical proposal suitable for an exact approval screen.

    Supported targets are visible text or accessible labels, not arbitrary
    CSS/XPath selectors. Sensitive-looking targets and values are rejected.
    """
    if not isinstance(proposal, dict):
        raise ActionPolicyError("Action proposal must be an object")

    action = _bounded_text(proposal.get("action"), "action", 20).lower()
    if action not in ALLOWED_ACTIONS:
        raise ActionPolicyError("Action is not in the mobile allowlist")

    url = validate_page_url(proposal.get("url"), allowed_hosts)
    target = _bounded_text(proposal.get("target", ""), "target", MAX_TARGET,
                           required=action != "scroll")
    value = _bounded_text(proposal.get("value", ""), "value", MAX_VALUE,
                          required=action == "fill")
    target_role = _bounded_text(proposal.get("target_role", ""), "target_role", 40).lower()

    if target and (target.lower().startswith(("xpath=", "css=")) or target.startswith(("//", "#", "."))):
        raise ActionPolicyError("Only visible text or accessible labels are accepted as targets")
    if SENSITIVE_WORDS.search(target):
        raise ActionPolicyError("Sensitive account or payment targets are blocked")
    if action == "fill" and target_role not in {"textbox", "textfield", "searchbox", "textarea", "combobox"}:
        raise ActionPolicyError("Fill is only allowed for visible text-entry controls")
    if action == "scroll" and target_role != "document":
        raise ActionPolicyError("Scroll proposals must target the document")
    if action == "fill" and SENSITIVE_WORDS.search(value):
        raise ActionPolicyError("Sensitive-looking values cannot be submitted")
    if action == "press" and value.lower() not in {"enter", "tab", "escape"}:
        raise ActionPolicyError("Only Enter, Tab, and Escape key actions are allowed")
    if action == "scroll":
        direction = value.lower() or "down"
        if direction not in {"up", "down"}:
            raise ActionPolicyError("Scroll direction must be up or down")
        value = direction

    return {
        "action": action,
        "url": url,
        "target": target,
        "target_role": target_role,
        "value": value,
        "approval_required": True,
        "execution_enabled": False,
    }
