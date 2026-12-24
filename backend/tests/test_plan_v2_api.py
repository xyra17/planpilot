import json
from datetime import date, timedelta
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from sqlalchemy import func, select

from src.core.plan_v2 import safe_fallback
from src.models import Plan, Task


def _model_plan():
    return safe_fallback(
        title="测试目标",
        learning_dates=[date.today() + timedelta(days=index) for index in range(7)],
        daily_budget_mins=120,
        capacity_minutes=365 * 120,
        buffer_minutes=round(365 * 120 * 0.07),
        kb_mode="no_kb",
        sources=[],
    )


def _response(payload):
    return MagicMock(
        content=json.dumps(payload, ensure_ascii=False),
        response_metadata={"model_name": "test-plan-model"},
    )


async def test_v2_draft_edit_confirm_and_undo(client, auth, goal_id, db):
    enabled = {"enabled": True, "cohort": "plan_v2", "allowlisted": True, "bucket": 99, "rollout_percent": 0, "config_version": "test"}
    with (
        patch("src.api.agent.plan_v2_assignment", return_value=enabled),
        patch("src.api.agent.ainvoke_structured_checked", new=AsyncMock(return_value=_response(_model_plan()))),
    ):
        created = await client.post(
            f"/api/v1/agent/macro-plan/{goal_id}",
            json={"kb_mode": "no_kb", "user_intent_supplement": "完成一个可运行项目并通过逐日验收"},
            headers=auth,
        )
        assert created.status_code == 200, created.text
        draft = created.json()
        assert draft["contract_version"] == 2
        assert draft["generation"]["kind"] == "model"
        assert await db.scalar(select(func.count(Task.id)).where(Task.plan_id == draft["plan_id"])) == 0

        locked_id = draft["rolling_window"][0]["id"]
        edited = await client.patch(
            f"/api/v1/agent/plan-drafts/{draft['plan_id']}",
            json={"action": "too_slow", "instruction": "", "locked_unit_ids": [locked_id], "expected_revision": 1},
            headers=auth,
        )
        assert edited.status_code == 200, edited.text
        changed = edited.json()
        assert changed["draft_revision"] == 2
        assert changed["rolling_window"][0]["locked"] is True

        conflict = await client.patch(
            f"/api/v1/agent/plan-drafts/{draft['plan_id']}",
            json={"action": "too_slow", "instruction": "", "locked_unit_ids": [], "expected_revision": 1},
            headers=auth,
        )
        assert conflict.status_code == 409

        confirmed = await client.post(
            f"/api/v1/agent/macro-plan/{goal_id}/{draft['plan_id']}/confirm",
            headers=auth,
        )
        assert confirmed.status_code == 200, confirmed.text
        tasks = list((await db.execute(select(Task).where(Task.plan_id == draft["plan_id"]))).scalars())
        assert len(tasks) == 7
        assert tasks[0].description and tasks[0].execution_guide["contract_version"] == 2

        plan_read = await client.get(f"/api/v1/goals/{goal_id}/plan", headers=auth)
        assert plan_read.status_code == 200
        assert plan_read.json()["plan"]["contract_version"] == 2

        undone = await client.post(
            f"/api/v1/agent/macro-plan/{goal_id}/{draft['plan_id']}/undo",
            headers=auth,
        )
        assert undone.status_code == 200


async def test_fallback_is_labeled_and_not_model_success(client, auth, goal_id):
    enabled = {"enabled": True, "cohort": "plan_v2", "allowlisted": True, "bucket": 1, "rollout_percent": 0, "config_version": "test"}
    with (
        patch("src.api.agent.plan_v2_assignment", return_value=enabled),
        patch("src.api.agent.ainvoke_structured_checked", new=AsyncMock(side_effect=TimeoutError("model timeout"))),
    ):
        response = await client.post(
            f"/api/v1/agent/macro-plan/{goal_id}",
            json={"kb_mode": "no_kb", "user_intent_supplement": "完成一个可运行项目并通过逐日验收"},
            headers=auth,
        )
    assert response.status_code == 200, response.text
    assert response.json()["generation"] == {
        "kind": "fallback",
        "fallback_used": True,
        "model_success": False,
        "model_name": None,
        "repair_count": 0,
        "failure_kind": "TimeoutError",
        "latency_ms": response.json()["generation"]["latency_ms"],
    }


async def test_v2_confirmation_rolls_back_all_tasks_on_event_failure(
    client, auth, goal_id, db
):
    enabled = {"enabled": True, "cohort": "plan_v2", "allowlisted": True,
               "bucket": 1, "rollout_percent": 0, "config_version": "test"}
    with (
        patch("src.api.agent.plan_v2_assignment", return_value=enabled),
        patch(
            "src.api.agent.ainvoke_structured_checked",
            new=AsyncMock(return_value=_response(_model_plan())),
        ),
    ):
        created = await client.post(
            f"/api/v1/agent/macro-plan/{goal_id}",
            json={
                "kb_mode": "no_kb",
                "user_intent_supplement": "完成一个可运行项目并通过逐日验收",
            },
            headers=auth,
        )
        plan_id = created.json()["plan_id"]
        with patch("src.api.agent.emit", new=AsyncMock(side_effect=RuntimeError("event write failed"))):
            with pytest.raises(RuntimeError, match="event write failed"):
                await client.post(
                    f"/api/v1/agent/macro-plan/{goal_id}/{plan_id}/confirm",
                    headers=auth,
                )
    assert await db.scalar(select(func.count(Task.id)).where(Task.plan_id == plan_id)) == 0
    stored = await db.get(Plan, plan_id)
    assert stored is not None and stored.is_current is False


async def test_v1_path_remains_default(client, auth, goal_id, db):
    generated = {"phases": [{"name": "V1", "days": 1, "focus": "兼容", "tasks": [{"title": "旧任务", "objective": "完成 1 项", "why_now": "兼容", "steps": ["做一", "做二"], "deliverable": "1 项", "done_criteria": ["完成 1 项"], "source_keys": [], "estimated_mins": 30, "type": "study"}]}], "total_tasks": 1}
    with (
        patch("src.api.agent.plan_v2_assignment", return_value={"enabled": False}),
        patch("src.api.agent.ainvoke_structured_checked", new=AsyncMock(return_value=_response(generated))),
    ):
        response = await client.post(f"/api/v1/agent/macro-plan/{goal_id}", json={"kb_mode": "no_kb"}, headers=auth)
    assert response.status_code == 200
    plan = await db.scalar(select(Plan).where(Plan.id == response.json()["plan_id"]))
    assert (plan.baseline or {}).get("contract_version") is None


async def test_invalid_assessor_never_grants_mastery_or_invents_weak_point_remediation(
    client, auth, goal_id, db
):
    task_response = await client.post(
        "/api/v1/tasks",
        json={"title": "V2 验收任务", "goalId": goal_id, "date": date.today().isoformat()},
        headers=auth,
    )
    task = await db.get(Task, task_response.json()["id"])
    task.execution_guide = {
        "contract_version": 2,
        "assessment": {
            "must_answer": ["解释 1 个核心原理"],
            "follow_ups": [],
            "practical": ["完成 1 次实操"],
        },
        "pass_criteria": ["10 分钟内解释 1 个原理并完成 1 次实操"],
        "remediation": ["只复习答错概念并完成 1 道变式题"],
    }
    await db.commit()
    with patch(
        "src.api.agent.ainvoke_structured_checked",
        new=AsyncMock(return_value=_response({"question": "unused", "answer_hint": "unused"})),
    ):
        started = await client.post(
            "/api/v1/agent/verify",
            json={"goal_id": goal_id, "task_id": task.id},
            headers=auth,
        )
    assert started.json()["question"] == "解释 1 个核心原理"
    invalid_llm = MagicMock()
    invalid_llm.ainvoke = AsyncMock(return_value=MagicMock(content="not-json"))
    with patch("src.api.agent.create_critical_llm", return_value=invalid_llm):
        result = await client.post(
            "/api/v1/agent/verify/answer",
            json={"goal_id": goal_id, "task_id": task.id, "answer": "private answer"},
            headers=auth,
        )
    assert result.status_code == 200
    assert result.json()["result"] == "failed"
    assert result.json()["assessment_valid"] is False
    assert result.json()["weak_points"] == []
    await db.refresh(task)
    assert task.mastery_level == "unknown"
    remediation = await db.scalar(select(Task).where(Task.title.like("针对性补救%")))
    assert remediation is None


async def test_repeated_successful_assessment_creates_one_spaced_review(
    client, auth, goal_id, db
):
    task_response = await client.post(
        "/api/v1/tasks",
        json={"title": "幂等验收任务", "goalId": goal_id, "date": date.today().isoformat()},
        headers=auth,
    )
    task = await db.get(Task, task_response.json()["id"])
    task.execution_guide = {
        "contract_version": 2,
        "assessment": {"must_answer": ["解释 1 个核心原理"], "practical": ["完成 1 次实操"]},
        "pass_criteria": ["10 分钟内解释 1 个原理并完成 1 次实操"],
    }
    await db.commit()
    with patch(
        "src.api.agent.ainvoke_structured_checked",
        new=AsyncMock(return_value=_response({"question": "unused", "answer_hint": "unused"})),
    ):
        await client.post(
            "/api/v1/agent/verify",
            json={"goal_id": goal_id, "task_id": task.id},
            headers=auth,
        )
    assessor = MagicMock()
    assessor.ainvoke = AsyncMock(return_value=MagicMock(content=json.dumps({
        "score": 90,
        "result": "passed",
        "weak_points": [],
        "feedback": "通过",
        "suggestion": None,
        "follow_up": None,
    }, ensure_ascii=False)))
    with patch("src.api.agent.create_critical_llm", return_value=assessor):
        for _ in range(2):
            response = await client.post(
                "/api/v1/agent/verify/answer",
                json={"goal_id": goal_id, "task_id": task.id, "answer": "同一个合格回答"},
                headers=auth,
            )
            assert response.json()["assessment_valid"] is True
    reviews = list((await db.execute(
        select(Task).where(Task.title == f"间隔复习：{task.title}")
    )).scalars())
    assert len(reviews) == 1
