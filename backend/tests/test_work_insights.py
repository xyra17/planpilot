from datetime import datetime, timedelta
from unittest.mock import patch

import pytest

from src.core.agent.preferences import InsightSettings
from src.core.time import local_date_for_timezone, utc_now
from src.models import Goal, KnowledgeItem, LearningEvent, Task, User, WorkHourEntry
from src.services.work_insights import note_action, quiet

PATH = "/api/v1/coach/reminder"
PREF = "/api/v1/coach/preferences"


@pytest.mark.parametrize(
    "hour,expected", [(22, True), (0, True), (7, True), (8, False), (21, False)]
)
def test_cross_midnight(hour, expected):
    assert quiet(InsightSettings(), datetime(2026, 1, 1, hour)) is expected


def test_note_detection():
    assert note_action("请记得提交培训材料。", []) == "提交培训材料"
    assert not note_action("请记得提交培训材料。", ["提交培训材料"])
    assert not note_action("不需要提交培训材料。已完成。", [])
    assert not note_action("待办：提交密码和验证码。", [])


async def test_insights_and_feedback(db, client, auth, goal_id):
    g = await db.get(Goal, goal_id)
    user = await db.get(User, g.user_id)
    today = local_date_for_timezone(user.timezone)
    g.deadline = str(today + timedelta(days=2))
    g.daily_hours = 1
    g.contract = {
        "constraints": {"waiting": {"person": "陈老师", "date": str(today - timedelta(days=3))}}
    }
    task = Task(goal_id=g.id, title="核对名单", priority="high", scheduled_date=str(today))
    db.add_all(
        [
            task,
            Task(
                goal_id=g.id,
                title="准备会议",
                scheduled_date=str(today + timedelta(days=1)),
                estimated_mins=120,
            ),
            KnowledgeItem(
                user_id=user.id,
                goal_id=g.id,
                title="启动会",
                source_role="note",
                content="记得提交培训材料。",
                updated_at=utc_now(),
            ),
        ]
    )
    await db.flush()
    for i in range(3):
        db.add(
            WorkHourEntry(
                user_id=user.id,
                work_date=today - timedelta(days=i + 1),
                start_time="09:00",
                end_time="10:30",
                ends_next_day=False,
            )
        )
        db.add(
            LearningEvent(
                user_id=user.id,
                goal_id=g.id,
                aggregate_type="task",
                aggregate_id=task.id,
                event_type="TaskRescheduled",
                occurred_at=utc_now(),
                payload={"before": "2026-01-02", "after": "2026-01-03" if i < 2 else "2026-01-01"},
            )
        )
    await db.commit()

    async def save(**kw):
        res = await client.put(PREF, headers=auth, json=kw)
        assert res.status_code == 200, res.text
        return res.json()

    async def get(scope=""):
        return (await client.get(PATH + scope, headers=auth)).json()["items"]

    async def bubble():
        return (await client.post(PATH + "/next", headers=auth, json={})).json()["item"]

    assert not await get()
    await save(initiative="proactive", insights={"delay": True, "quiet": False})
    items = await get()
    result = {item["kind"]: item for item in items}
    assert {
        "deadline",
        "load",
        "capacity",
        "priority",
        "missing",
        "reply",
        "delay",
    } <= result.keys()
    assert "3 天" in result["reply"]["evidence"]
    assert "2 次" in result["delay"]["summary"]
    assert "90 分钟" in result["capacity"]["evidence"]
    assert not await get("?goal_id=unknown")
    assert (await bubble())["key"] == items[0]["key"]
    assert await bubble() is None
    assert (
        await client.post(PATH, headers=auth, json={**result["missing"], "choice": "mute"})
    ).status_code == 200
    assert not any(i["kind"] == "missing" for i in await get())
    assert (
        await client.post(
            PATH, headers=auth, json={**result["load"], "key": "stale", "choice": "dismiss"}
        )
    ).status_code == 409
    cfg = await save(insights={"frequency": "critical"})
    assert cfg["insights"]["delay"] is True
    assert all(i["urgent"] for i in await get())
    await save(memory="project", insights={"frequency": "active", "load": False})
    assert not await get()
    assert all(i["kind"] not in ("capacity", "load") for i in await get("?goal_id=" + goal_id))
    await save(memory="session")
    assert not await get("?goal_id=" + goal_id)
    await save(memory="personal", autonomy="answer")
    assert not await get()
    assert (
        await client.put(PREF, headers=auth, json={"insights": {"start": "25:01"}})
    ).status_code == 422


async def test_quiet_before_scanning(client, auth):
    await client.put(PREF, headers=auth, json={"initiative": "proactive"})
    with (
        patch("src.services.work_insights.quiet", return_value=True),
        patch("src.services.work_insights.goals_for") as goals,
    ):
        assert (await client.post(PATH + "/next", headers=auth, json={})).json()["item"] is None
        goals.assert_not_called()


async def test_priority_respects_prerequisites(db, client, auth, goal_id):
    goal = await db.get(Goal, goal_id)
    user = await db.get(User, goal.user_id)
    today = str(local_date_for_timezone(user.timezone))
    source = Task(
        goal_id=goal_id, title="收集资料", scheduled_date=today, execution_guide={"id": "a"}
    )
    target = Task(
        goal_id=goal_id,
        title="发送报告",
        scheduled_date=today,
        priority="high",
        execution_guide={"id": "b", "prerequisites": ["a"]},
    )
    db.add_all([source, target])
    await db.commit()
    await client.put(
        PREF,
        headers=auth,
        json={"initiative": "proactive", "insights": {"delivery": False, "quiet": False}},
    )
    item = (await client.post(PATH + "/next", headers=auth, json={})).json()["item"]
    assert item["kind"] == "priority" and "收集资料" in item["summary"]
    assert "前置条件" in item["evidence"]
    source.status = "completed"
    await db.commit()
    items = (await client.get(PATH, headers=auth)).json()["items"]
    assert "发送报告" in items[0]["summary"]
