from datetime import timedelta

from src.core.time import utc_now
from src.models import AgentFeedbackEvent, Goal, Task, User
from src.services.work_patterns import automatic_hints


async def test_patterns(db, client, auth, goal_id):
    user = await db.get(User, (await db.get(Goal, goal_id)).user_id)
    now = utc_now()
    for i in range(6):
        db.add(
            Task(
                goal_id=goal_id,
                title="样本",
                scheduled_date=str(now.date()),
                completed_at=now - timedelta(days=i + 1),
                status="completed",
                estimated_mins=50,
                actual_mins=70,
            )
        )
        db.add(
            AgentFeedbackEvent(
                user_id=user.id,
                goal_id=goal_id,
                feedback_type="proposal_rejected",
                dedupe_key=str(i),
                occurred_at=now,
            )
        )
    await db.commit()
    url = "/api/v1/coach/"

    async def get(scope=""):
        return (await client.get(url + "patterns" + scope, headers=auth)).json()["items"]

    async def save(**kw):
        return (await client.put(url + "preferences", headers=auth, json=kw)).json()

    assert {r["kind"] for r in await get()} == {"time", "duration", "feedback"}
    assert not await get("?goal_id=other")
    assert not await automatic_hints(db, user.id, "明天排期", {"learning": "auto"}, None)
    prefs = await save(learning="auto", hiddenPatterns=["time"])
    assert len(await automatic_hints(db, user.id, "明天排期", prefs, None)) == 2
    assert not await automatic_hints(db, user.id, "闲聊", prefs, None)
    assert not (await client.get(url + "memories", headers=auth)).json()["items"]
    item = next(r for r in await get() if r["kind"] == "duration")
    reply = await client.put(
        url + "memories", headers=auth, json={"confirmed": True, "content": item["content"]}
    )
    assert reply.status_code == 200
    row = reply.json()
    deleted = await client.delete(
        url + f"memories/{row['id']}?revision={row['revision']}", headers=auth
    )
    assert deleted.status_code == 204
    assert not any(r["kind"] == "duration" for r in await get())
    assert not any(
        "任务耗时" in r["content"] for r in await automatic_hints(db, user.id, "排期", prefs, None)
    )
    await save(memory="project")
    assert not await get()
    assert len(await get("?goal_id=" + goal_id)) == 2
    await save(learning="off", memory="personal")
    assert not await get()
    assert (
        await client.put(
            url + "memories", headers=auth, json={"confirmed": True, "content": "我习惯上午工作"}
        )
    ).status_code == 403


async def test_duration_by_category_and_reversal(db, goal_id):
    from src.services.chat_memory import slot
    from src.services.work_patterns import patterns

    user = await db.get(User, (await db.get(Goal, goal_id)).user_id)
    now = utc_now()
    for i in range(8):
        db.add(
            Task(
                goal_id=goal_id,
                title="撰写周报",
                scheduled_date=str(now.date()),
                completed_at=now - timedelta(hours=i + 4),
                status="completed",
                estimated_mins=50,
                actual_mins=70,
            )
        )
    await db.flush()
    items = [p["content"] for p in await patterns(db, user, goal_id) if p["kind"] == "duration"]
    assert len({slot(goal_id, s) for s in items}) == 2
    assert any(s.startswith("文档任务耗时") for s in items)
    for i in range(3):
        db.add(
            Task(
                goal_id=goal_id,
                title="撰写周报",
                scheduled_date=str(now.date()),
                completed_at=now - timedelta(hours=i),
                status="completed",
                estimated_mins=50,
                actual_mins=35,
            )
        )
    await db.flush()
    assert not any(p["kind"] == "duration" for p in await patterns(db, user, goal_id))
