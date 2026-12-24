"""Reproducible, read-only Plan V2 rollout and rollback drill."""
# ruff: noqa: E402 -- direct script execution needs the backend root on sys.path.

from __future__ import annotations

import json
import sys
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.config import settings
from src.services.plan_v2_rollout import assignment, stable_bucket


def snapshot(*, enabled: bool, percent: int, allowlist: str, users: list[str]) -> dict:
    with (
        patch.object(settings, "plan_v2_enabled", enabled),
        patch.object(settings, "plan_v2_rollout_percent", percent),
        patch.object(settings, "plan_v2_allowlist", allowlist),
    ):
        return {user: assignment(user) for user in users}


def main() -> None:
    users = ["dogfood-user", "percent-user-a", "percent-user-b"]
    stages = {
        "stage0_off": snapshot(enabled=False, percent=100, allowlist="dogfood-user", users=users),
        "allowlist": snapshot(enabled=True, percent=0, allowlist="dogfood-user", users=users),
        "percent_25": snapshot(enabled=True, percent=25, allowlist="", users=users),
        "rollback_off": snapshot(enabled=False, percent=0, allowlist="", users=users),
    }
    assert all(not row["enabled"] for row in stages["stage0_off"].values())
    assert stages["allowlist"]["dogfood-user"]["enabled"] is True
    assert all(
        row["enabled"] == (stable_bucket(user) < 25)
        for user, row in stages["percent_25"].items()
    )
    assert all(not row["enabled"] for row in stages["rollback_off"].values())
    print(json.dumps({"status": "passed", "stages": stages}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
