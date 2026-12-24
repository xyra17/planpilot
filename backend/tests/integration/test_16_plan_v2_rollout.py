import asyncio
import json
from datetime import date, timedelta
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from sqlalchemy import func, select

from src.core.plan_v2 import safe_fallback
from src.models import Plan, Task
from tests.integration.database import IntegrationSessionLocal

pytestmark = pytest.mark.integration


def _model_output():
    payload = safe_fallback(
        title="PostgreSQL V2 原子确认",
        learning_dates=[date.today() + timedelta(days=index) for index in range(7)],
        daily_budget_mins=120,
        capacity_minutes=30 * 120,
        buffer_minutes=252,
        kb_mode="no_kb",
        sources=[],
    )
    return MagicMock(content=json.dumps(payload, ensure_ascii=False), response_metadata={"model_name": "integration-contract-model"})


async def test_postgresql_v2_draft_isolation_and_concurrent_confirmation(client, auth_headers):
    goal_response = await client.post(
        "/api/v1/goals",
        json={
            "type": "skill",
            "title": "PostgreSQL V2 原子确认",
            "deadline": (date.today() + timedelta(days=30)).isoformat(),
            "daily_hours": 2,
            "current_level": "beginner",
        },
        headers=auth_headers,
    )
    assert goal_response.status_code == 201, goal_response.text
    goal_id = goal_response.json()["id"]
    enabled = {"enabled": True, "cohort": "plan_v2", "allowlisted": True, "bucket": 0, "rollout_percent": 0, "config_version": "pg-test"}
    with (
        patch("src.api.agent.plan_v2_assignment", return_value=enabled),
        patch("src.api.agent.ainvoke_structured_checked", new=AsyncMock(return_value=_model_output())),
    ):
        draft_response = await client.post(
            f"/api/v1/agent/macro-plan/{goal_id}",
            json={"kb_mode": "no_kb", "user_intent_supplement": "产出可执行成果并逐日验收"},
            headers=auth_headers,
        )
        assert draft_response.status_code == 200, draft_response.text
        draft = draft_response.json()
        async with IntegrationSessionLocal() as db:
            assert await db.scalar(select(func.count(Task.id)).where(Task.plan_id == draft["plan_id"])) == 0
            stored = await db.get(Plan, draft["plan_id"])
            assert stored is not None and stored.is_current is False

        first, second = await asyncio.gather(
            client.post(f"/api/v1/agent/macro-plan/{goal_id}/{draft['plan_id']}/confirm", headers=auth_headers),
            client.post(f"/api/v1/agent/macro-plan/{goal_id}/{draft['plan_id']}/confirm", headers=auth_headers),
        )
        assert sorted([first.status_code, second.status_code]) == [200, 409]
        async with IntegrationSessionLocal() as db:
            assert await db.scalar(select(func.count(Task.id)).where(Task.plan_id == draft["plan_id"])) == 7
            assert await db.scalar(select(func.count(Plan.id)).where(Plan.goal_id == goal_id, Plan.is_current.is_(True))) == 1
