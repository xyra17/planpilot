from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from src.core.agent.routing import route_turn
from src.core.agent_v2.complex_intent import decompose
from src.core.agent_v2.mixed_schedule import preview
from src.core.agent_v2.orchestrator import approve_run, create_run, run_detail, undo_run
from src.core.agent_v2.registry import _knowledge_search
from src.models import Goal, Task

TEXT = "把“验收”移到明天，再把“报告”改到后天"


async def test_mixed_schedule_review_approve_verify_undo(db, client, auth, goal_id):
    uid = (await db.get(Goal, goal_id)).user_id
    today = date.today()
    ids = []
    for title in ["验收", "报告", "不相关"]:
        res = await client.post(
            "/api/v1/tasks",
            headers=auth,
            json={
                "goalId": goal_id,
                "title": title,
                "date": today.isoformat(),
                "estimatedMinutes": 10,
            },
        )
        ids.append(res.json()["id"])
    assert route_turn(TEXT, {}).route == "complex"
    intent = await decompose(TEXT)
    with (
        patch("src.core.agent_v2.investigator.create_json_llm", side_effect=RuntimeError),
        patch("src.core.agent_v2.subagents.create_json_llm", side_effect=RuntimeError),
    ):
        run = await create_run(
            db,
            user_id=uid,
            goal_id=goal_id,
            request=TEXT,
            step_budget=12,
            token_budget=30000,
            run_kind="investigation",
            trace_context={"complex_intent": intent.model_dump()},
        )
    detail = await run_detail(db, uid, run.id)
    assert detail["status"] == "waiting_approval", detail.get("error")
    approval = detail["approvals"][0]
    assert [op["entity_id"] for op in approval["change_set"]["operations"]] == ids[:2]

    async def dates():
        return [(await db.get(Task, id, populate_existing=True)).scheduled_date for id in ids]

    assert await dates() == [today.isoformat()] * 3
    run, changed = await approve_run(
        db,
        user_id=uid,
        run_id=run.id,
        approval_id=approval["id"],
        expected_hash=approval["change_hash"],
    )
    assert changed and run.status == "completed"
    assert await dates() == [(today + timedelta(days=n)).isoformat() for n in (1, 2, 0)]
    await undo_run(db, user_id=uid, run_id=run.id)
    assert await dates() == [today.isoformat()] * 3


def test_ambiguous_or_missing_tasks_do_not_produce_partial_changes():
    task = {"id": "1", "status": "pending", "title": "验收", "date": "2026-01-01", "version": 1}
    for tasks in [[task], [task, dict(task, id="2")]]:
        assert not preview(TEXT, {"tasks": tasks}, date.today(), []).operations


async def test_bounded_retry_preserves_scope():
    search = AsyncMock(side_effect=[[], [SimpleNamespace(to_dict=lambda: {"title": "星河项目"})]])
    with patch("src.core.agent_v2.registry.retrieval_service.search", search):
        result = await _knowledge_search(
            None, SimpleNamespace(user_id="u"), {"query": "星河验收", "goal_id": "g"}
        )
    assert result["broadened_query"] == "星河"
    assert search.await_count == 2
    assert all(
        c.kwargs["goal_id"] == "g" and c.kwargs["user_id"] == "u" for c in search.await_args_list
    )
