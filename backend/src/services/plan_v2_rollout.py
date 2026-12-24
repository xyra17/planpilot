"""Stable, server-authoritative rollout assignment for plan generation V2."""

from __future__ import annotations

import hashlib
import hmac

from src.config import settings


def _allowlist() -> set[str]:
    return {item.strip() for item in settings.plan_v2_allowlist.split(",") if item.strip()}


def stable_bucket(user_id: str) -> int:
    digest = hmac.new(settings.secret_key.encode(), f"plan-v2:{user_id}".encode(), hashlib.sha256).digest()
    return int.from_bytes(digest[:4], "big") % 100


def assignment(user_id: str) -> dict[str, object]:
    allowlisted = user_id in _allowlist()
    percent = max(0, min(100, settings.plan_v2_rollout_percent))
    bucket = stable_bucket(user_id)
    enabled = bool(settings.plan_v2_enabled and (allowlisted or bucket < percent))
    return {
        "enabled": enabled,
        "cohort": "plan_v2" if enabled else "plan_v1",
        "allowlisted": allowlisted,
        "bucket": bucket,
        "rollout_percent": percent,
        "config_version": settings.plan_v2_rollout_version,
    }
