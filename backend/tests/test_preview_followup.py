from datetime import date, timedelta

from src.core.agent_v2.orchestrator import create_run, run_detail
from src.models import Goal, Task
from src.services.chat_memory import recall, suggest


async def test_conversation_edits_are_bound_to_session_and_hash(client, auth, goal_id, db):
    uid = (await db.get(Goal, goal_id)).user_id
    old = (date.today() - timedelta(days=4)).isoformat()
    for i in range(3):
        response = await client.post(
            "/api/v1/tasks",
            headers=auth,
            json={"goalId": goal_id, "title": f"验收{i}", "date": old, "estimatedMinutes": 20},
        )
        assert response.status_code == 201
    run = await create_run(
        db,
        user_id=uid,
        goal_id=goal_id,
        request="把逾期任务安排到下周",
        step_budget=10,
        token_budget=20000,
        trace_context={"session_id": "s", "focus_goal_id": goal_id},
        deterministic_plan_only=True,
    )

    async def detail():
        return (await run_detail(db, uid, run.id))["approvals"][0]

    async def send(text, preview, session="s"):
        r = await client.post(
            "/api/v1/agent/stream",
            headers=auth,
            json={
                "session_id": session,
                "goal_id": goal_id,
                "message": text,
                "preview_run_id": run.id,
                "preview_hash": preview["change_hash"],
            },
        )
        return r.text

    initial = await detail()
    assert "不属于" in await send("周三不行", initial, "other")
    assert "action_run" in await send("周三不行", initial)
    edited = await detail()
    assert edited["change_hash"] != initial["change_hash"]
    assert all(
        date.fromisoformat(op["after"]).weekday() != 2 for op in edited["change_set"]["operations"]
    )
    assert "失效" in await send("执行吧", initial)
    assert "action_run" in await send("第二个任务先不动", edited)
    final = await detail()
    assert len(final["change_set"]["operations"]) == 2
    for op in initial["change_set"]["operations"]:
        assert (await db.get(Task, op["entity_id"])).scheduled_date == old
    assert "action_run" in await send("可以，执行吧", final)
    assert (await run_detail(db, uid, run.id))["status"] == "completed"
    assert (
        await db.get(Task, edited["change_set"]["operations"][1]["entity_id"])
    ).scheduled_date == old


async def test_temporary_override_does_not_replace_preference(client, auth, goal_id, db):
    uid = (await db.get(Goal, goal_id)).user_id
    await client.put(
        "/api/v1/coach/memories",
        headers=auth,
        json={"content": "我喜欢回答简短", "confirmed": True},
    )
    assert not (await suggest(db, uid, "我习惯下周上午写报告", "personal", None))[1]
    assert not await recall(db, uid, "本轮请详细回答", "personal", None)
    assert await recall(db, uid, "解释下这个方案", "personal", None)
