"""Translate Freefall's coordinate command preview into approval proposals.

This module never drives Playwright. It maps only a small safe subset of
Freefall's output to named, visible DOM targets so the owner can review it.
"""

from __future__ import annotations

import json
import re

_CLICK = re.compile(r"^click\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)(?:\s+left)?$", re.I)
_TYPE = re.compile(r'^type\s+"((?:[^"\\]|\\.)*)"$', re.I)
_PRESS = re.compile(r"^press\s+(enter|tab|escape)$", re.I)
_SCROLL = re.compile(r"^scroll(?:\s+-?\d+(?:\.\d+)?){2}\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)$", re.I)
_SENSITIVE = re.compile(
    r"password|passwd|otp|verification|credit.?card|debit.?card|cvv|cvc|bank|upi|payment|secret|token",
    re.I,
)


def _target_at(x: float, y: float, targets: list[dict]) -> dict | None:
    matches = []
    for item in targets:
        if item.get("enabled") is False or item.get("visible") is False:
            continue
        try:
            box = item["box"]
            left, top = float(box["x"]), float(box["y"])
            right, bottom = left + float(box["width"]), top + float(box["height"])
        except (KeyError, TypeError, ValueError):
            continue
        if left <= x <= right and top <= y <= bottom:
            matches.append(item)
    return min(
        matches,
        key=lambda item: (
            float(item.get("box", {}).get("width", 999999))
            * float(item.get("box", {}).get("height", 999999))
        ),
        default=None,
    )


def map_freefall_commands(lines: list[str], targets: list[dict]) -> list[dict]:
    """Return bounded action proposals; unsupported/ambiguous lines are ignored."""
    proposals: list[dict] = []
    last_target: dict | None = None
    for line in lines[:8]:
        if not isinstance(line, str) or len(line) > 1000:
            continue
        match = _CLICK.fullmatch(line.strip())
        if match:
            target = _target_at(float(match.group(1)), float(match.group(2)), targets)
            if not target:
                last_target = None
                continue
            label = str(target.get("label") or "").strip()[:240]
            role = str(target.get("role") or "").lower()
            if not label or _SENSITIVE.search(label) or role in {"password", "payment"}:
                last_target = None
                continue
            proposals.append({"action": "click", "target": label, "target_role": role, "value": ""})
            last_target = target
            continue

        match = _TYPE.fullmatch(line.strip())
        if match and last_target:
            role = str(last_target.get("role") or "").lower()
            label = str(last_target.get("label") or "").strip()[:240]
            try:
                value = json.loads('"' + match.group(1) + '"')
            except json.JSONDecodeError:
                continue
            if (
                role in {"textbox", "textfield", "searchbox", "textarea", "combobox"}
                and label
                and len(value) <= 1000
                and not _SENSITIVE.search(label + " " + value)
            ):
                proposals.append(
                    {"action": "fill", "target": label, "target_role": role, "value": value}
                )
            continue

        match = _PRESS.fullmatch(line.strip())
        if match and last_target:
            label = str(last_target.get("label") or "").strip()[:240]
            if label and not _SENSITIVE.search(label):
                proposals.append(
                    {
                        "action": "press",
                        "target": label,
                        "target_role": str(last_target.get("role") or "").lower(),
                        "value": match.group(1).lower(),
                    }
                )
            continue

        match = _SCROLL.fullmatch(line.strip())
        if match:
            dy = float(match.group(2))
            proposals.append(
                {"action": "scroll", "target": "Page", "target_role": "document", "value": "down" if dy > 0 else "up"}
            )
            last_target = None
            continue

        last_target = None
    return proposals
