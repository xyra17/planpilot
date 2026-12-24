import json
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from src.core.agent_v2.orchestrator import advance_run
from src.core.llm_router import ModelMetrics
from src.core.time import local_date_for_timezone
from src.models import Goal, KnowledgeItem, Task, User, UserDataConsent
from src.services import work_review


@pytest.mark.parametrize(
    "text, matched",
    [
        ("星河书院这个项目有什么风险，顺便安排一下明天的工作", True),
        ("检查交付风险", True),
        ("什么是项目风险", False),
        ("翻译这段项目风险", False),
        ("帮我改到下周", False),
        ("你好", False),
    ],
)
def test_routing(text, matched):
    assert work_review.matches(text) == matched


async def fixture(db, goal_id):
    goal = await db.get(Goal, goal_id)
    user = await db.get(User, goal.user_id)
    today = local_date_for_timezone(user.timezone)
    goal.title = "星河书院"
    goal.contract = {
        "constraints": {"waiting": {"person": "项目联系人", "date": str(today), "request": "确认场地"}}
    }
    task = Task(
        goal_id=goal.id,
        title="核对名单",
        scheduled_date=str(today - timedelta(days=2)),
        estimated_mins=40,
        priority="high",
    )
    db.add_all(
        [
            task,
            Task(
                goal_id=goal.id,
                title="已完成",
                scheduled_date=task.scheduled_date,
                status="completed",
            ),
            Task(
                goal_id=goal.id,
                title="明天已有会议",
                scheduled_date=str(today + timedelta(days=1)),
                estimated_mins=70,
            ),
            Task(
                goal_id=goal.id,
                title="超预算",
                scheduled_date=task.scheduled_date,
                estimated_mins=120,
            ),
            KnowledgeItem(
                goal_id=goal.id,
                user_id=user.id,
                source_role="note",
                title="启动会",
                content="场地待确认。",
            ),
        ]
    )
    await db.commit()
    return goal, user, task, today


async def test_review_approval_verify_undo(client, auth, db, goal_id):
    goal, user, task, today = await fixture(db, goal_id)
    before = task.scheduled_date
    with patch("src.core.agent.graph.get_agent", return_value=AsyncMock()):
        response = await client.post(
            "/api/v1/agent/stream",
            headers=auth,
            json={
                "message": "星河书院这个项目有什么风险，顺便安排一下明天的工作",
                "session_id": "review-test",
            },
        )
    assert "event: error" not in response.text, response.text
    chunks = {
        part.splitlines()[0][7:]: json.loads(part.splitlines()[1][6:])
        for part in response.text.replace("\r", "").strip().split("\n\n")
        if part.startswith("event: ")
    }
    assert "项目联系人" in chunks["token"]["text"] and "场地待确认" in chunks["token"]["text"]
    assert len(chunks["work_review"]["steps"]) == 4
    run = chunks["action_run"]
    assert run["status"] == "waiting_approval", run.get("error")
    approval = run["approvals"][0]
    ops = approval["change_set"]["operations"]
    assert len(ops) == 1 and ops[0]["entity_id"] == task.id
    assert ops[0]["after"] == str(today + timedelta(days=1))
    await db.refresh(task)
    assert task.scheduled_date == before
    path = "/api/v2/agent/runs/" + run["id"]
    applied = await client.post(
        path + "/approve",
        headers=auth,
        json={
            "approval_id": approval["id"],
            **{k: approval[k] for k in ("change_hash", "change_set_version", "run_state_version")},
        },
    )
    assert applied.status_code == 200, applied.text
    await advance_run(db, user_id=user.id, run_id=run["id"])
    completed = (await client.get(path, headers=auth)).json()
    assert completed["result"]["last_output"]["verification"]["verified"]
    await db.refresh(task)
    assert task.scheduled_date == ops[0]["after"]
    assert (await client.post(path + "/undo", headers=auth, json={})).json()[
        "status"
    ] == "rolled_back"
    await db.refresh(task)
    assert task.scheduled_date == before


async def test_read_only_and_capacity(db, goal_id):
    goal, user, task, today = await fixture(db, goal_id)
    for phrase in [
        "只分析交付风险，不安排明天",
        "检查交付风险",
        "检查项目风险，不要安排明天的工作",
    ]:
        answer, steps, detail = await work_review.review(db, user, phrase, goal.id, "test")
        assert not detail and "逾期" in answer
    goal.daily_hours = 1
    await db.commit()
    answer, steps, detail = await work_review.review(
        db, user, "检查项目风险，安排明天", goal.id, "test"
    )
    assert not detail and "保留原排期" in answer
    assert not (await work_review.review(db, user, "检查项目风险", "other", "test"))[1]


async def test_reminder_feedback_privacy(client, auth, db, goal_id):
    goal, user, task, today = await fixture(db, goal_id)
    url = "/api/v1/coach/reminder"

    async def get():
        return (await client.get(url, headers=auth)).json()["item"]

    assert not await get()
    for mode in ["session", "project", "personal"]:
        await client.put(
            "/api/v1/coach/preferences",
            headers=auth,
            json={"initiative": "proactive", "memory": mode},
        )
        item = await get()
        assert bool(item) == (mode == "personal")
    assert item["kind"] == "reply"
    assert (
        await client.post(url, headers=auth, json={**item, "choice": "dismiss"})
    ).status_code == 200
    assert (await get())["kind"] == "late"
    await db.merge(UserDataConsent(user_id=user.id, personalization_enabled=False))
    await db.commit()
    assert not await get()


def test_usage():
    m = ModelMetrics()
    m.record("flash", "success", 100)
    m.record("flash", "failure", 50)
    m.record_usage("flash", SimpleNamespace(llm_output={"token_usage": {"total_tokens": 42}}))
    m.record_usage(
        "flash",
        SimpleNamespace(
            generations=[
                [SimpleNamespace(message=SimpleNamespace(usage_metadata={"total_tokens": 10}))]
            ]
        ),
    )
    assert m.usage_snapshot()["flash"] == {
        "reported_tokens": 52,
        "metered_requests": 2,
        "failure_rate": 0.5,
    }


async def test_approval_rechecks_new_conflicting_task(client, auth, db, goal_id):
    goal, user, task, today = await fixture(db, goal_id)
    _, _, run = await work_review.review(db, user, "检查项目风险，安排明天", goal.id, "conflict")
    before = task.scheduled_date
    db.add(
        Task(
            goal_id=goal_id,
            title="新增会议",
            scheduled_date=str(today + timedelta(days=1)),
            estimated_mins=50,
        )
    )
    await db.commit()
    approval = run["approvals"][0]
    path = "/api/v2/agent/runs/" + run["id"]
    uid = user.id
    applied = await client.post(
        path + "/approve",
        headers=auth,
        json={
            "approval_id": approval["id"],
            **{k: approval[k] for k in ("change_hash", "change_set_version", "run_state_version")},
        },
    )
    assert applied.status_code == 200
    await advance_run(db, user_id=uid, run_id=run["id"])
    await db.refresh(task)
    assert task.scheduled_date == before
    assert (await client.get(path, headers=auth)).json()["status"] == "failed"


@pytest.mark.parametrize(
    "reply", ["我已经帮你删除了任务。", "好的，我已将会议移到明天。", "已为你创建提醒。"]
)
def test_chat_cannot_claim_a_write(reply):
    from src.services.chat_policy import checked_reply

    assert "没有执行" in checked_reply(reply, "可以这么做吗", {}, [])
    assert reply == checked_reply(reply, "润色这个示例", {}, [])


async def test_review_obeys_memory_scope(db, goal_id):
    goal, user, task, today = await fixture(db, goal_id)
    answer, steps, _ = await work_review.review(
        db, user, "检查交付风险", goal.id, "session", "session"
    )
    assert "场地待确认" not in answer
    assert not any("笔记" in step for step in steps)
    answer, steps, _ = await work_review.review(
        db, user, "检查交付风险", None, "project", "project"
    )
    assert "本轮聚焦" in answer and not steps
    answer, _, _ = await work_review.review(
        db, user, "检查交付风险，安排明天", goal.id, "project", "project"
    )
    assert "其他事项" not in answer


@pytest.mark.parametrize("mode", ["answer", "suggest"])
async def test_readonly_modes_and_independent_depth(db, goal_id, mode):
    goal, user, task, today = await fixture(db, goal_id)
    prompt = "检查交付风险，安排明天的任务"
    prefs = {"autonomy": mode, "reasoning": "fast", "detail": "brief"}
    answer, steps, run = await work_review.review(
        db, user, prompt, goal.id, "test", preferences=prefs
    )
    assert not run and "启动会" not in answer
    assert ("建议明天安排" in answer) == (mode == "suggest")
    assert ("建议" in answer) == (mode == "suggest")
    prefs["reasoning"] = "deep"
    answer, steps, run = await work_review.review(
        db, user, prompt, goal.id, "test", preferences=prefs
    )
    assert not run and "启动会" in answer
    assert not any(
        "检索" in s
        for s in (
            await work_review.review(
                db, user, prompt, goal.id, "test", memory="session", preferences=prefs
            )
        )[1]
    )


@pytest.mark.parametrize("limit, count", [(1, 1), (3, 3), (5, 5), (10, 6), (0, 6)])
async def test_preview_limits_never_exceed_capacity(db, goal_id, limit, count):
    goal, user, task, today = await fixture(db, goal_id)
    goal.daily_hours = 1
    context = work_review.preview_context(goal, [task])
    context["tasks"] = [
        {**context["tasks"][0], "id": str(i), "estimated_minutes": 10} for i in range(12)
    ]
    constraints = dict(
        scope=goal.id,
        target=str(today + timedelta(days=1)),
        limit=limit,
        versions={t["id"]: t["version"] for t in context["tasks"]},
    )
    assert len(work_review.tomorrow_preview(context, constraints, today).operations) == count


async def test_session_review_selection_replacement_and_approval(client, auth, db, goal_id):
    from langgraph.checkpoint.memory import MemorySaver

    from src.core.agent.graph import _build_structure

    goal, user, task, today = await fixture(db, goal_id)
    goal.deadline = str(today + timedelta(days=10))
    goal.work_schedule = "everyday"
    await db.commit()
    graph = _build_structure().compile(checkpointer=MemorySaver())

    async def ask(text, session="one", **extra):
        with patch("src.core.agent.graph.get_agent", return_value=graph):
            response = await client.post(
                "/api/v1/agent/stream",
                headers=auth,
                json={"message": text, "session_id": session, **extra},
            )
        events = {
            p.splitlines()[0][7:]: json.loads(p.splitlines()[1][6:])
            for p in response.text.replace("\r", "").strip().split("\n\n")
            if p.startswith("event: ")
        }
        assert "error" not in events, response.text
        return events

    first = await ask("星河书院这个项目有什么风险")
    rows = first["review_focus"]["rows"]
    index = next(i for i, v in enumerate(rows) if task.title in v)
    turn = first["review_focus"]["turn"]
    foreign = await ask("先处理第二项", session="other", review_turn=turn)
    assert "review_focus" not in foreign and "action_run" not in foreign
    picked = await ask(f"那先处理第{index + 1}个", review_turn=turn)
    assert picked["review_focus"]["task"] == task.title and "action_run" not in picked
    why = await ask("为什么？")
    assert "原定" in why["token"]["text"] and "action_run" not in why
    before = task.scheduled_date
    tomorrow = await ask("放到明天")
    old = tomorrow["action_run"]
    assert old["status"] == "waiting_approval"
    correction = await ask("不，放到今天，其他的先别动")
    assert correction["review_replaced"]["id"] == old["id"]
    new = correction["action_run"]
    assert new["status"] == "waiting_approval", new
    ops = new["approvals"][0]["change_set"]["operations"]
    assert [(op["entity_id"], op["after"]) for op in ops] == [(task.id, str(today))]
    await db.refresh(task)
    assert task.scheduled_date == before

    async def approve(run):
        a = run["approvals"][0]
        return await client.post(
            "/api/v2/agent/runs/" + run["id"] + "/approve",
            headers=auth,
            json={
                "approval_id": a["id"],
                **{k: a[k] for k in ("change_hash", "change_set_version", "run_state_version")},
            },
        )

    assert (await approve(old)).status_code == 409
    assert (await approve(new)).status_code == 200
    await advance_run(db, user_id=user.id, run_id=new["id"])
    await db.refresh(task)
    assert task.scheduled_date == str(today)
    assert "action_run" not in await ask("改到明天")
    assert "review_focus" not in await ask("先处理第二个", review_turn="")


async def test_review_scope_and_readonly(db, goal_id):
    goal, user, task, today = await fixture(db, goal_id)
    focus = {}
    await work_review.review(db, user, "检查交付风险", goal.id, "start", focus=focus)
    i = next(i for i, r in enumerate(focus["rows"]) if task.title in r["text"])
    for mode in ["answer", "suggest"]:
        snapshot = dict(focus)
        _, _, run = await work_review.followup(
            db,
            user,
            f"第{i + 1}项放到今天",
            goal.id,
            "step",
            "personal",
            {"autonomy": mode},
            snapshot,
        )
        assert snapshot["task_title"] == task.title and run is None
    for scope, memory in [(None, "personal"), (goal.id, "session")]:
        snapshot = dict(focus)
        _, _, run = await work_review.followup(
            db, user, "第二项放到今天", scope, "step", memory, {}, snapshot
        )
        assert not snapshot and not run
    snapshot = dict(focus)
    _, _, run = await work_review.followup(
        db, user, "第99项放到今天", goal.id, "step", "personal", {}, snapshot
    )
    assert not run and snapshot["selected"] is None
    task.version += 1
    await db.commit()
    _, _, run = await work_review.followup(
        db, user, f"第{i + 1}项放到今天", goal.id, "step", "personal", {}, focus
    )
    assert not focus and not run


async def test_multi_day_dependencies_approval_and_undo(client, auth, db, goal_id):
    goal, user, first, today = await fixture(db, goal_id)
    first.execution_guide = {"id": "a"}
    second = Task(
        goal_id=goal_id,
        title="发布",
        scheduled_date=first.scheduled_date,
        estimated_mins=50,
        priority="high",
        execution_guide={"id": "b", "prerequisites": ["a"]},
    )
    db.add(second)
    await db.commit()
    text = "请从明天起三天安排逾期任务，按依赖和事项预算分配，先给我预览。"
    assert work_review.matches(text)
    before = first.scheduled_date
    for prefs in [{"autonomy": "answer"}, {"autonomy": "suggest"}]:
        msg, _, run = await work_review.review(
            db, user, text, goal_id, "readonly", preferences=prefs
        )
        assert not run and "未修改" in msg
    msg, _, run = await work_review.review(db, user, text, goal_id, "multiple")
    assert run and run["status"] == "waiting_approval", (msg, run)
    approval = run["approvals"][0]
    ops = approval["change_set"]["operations"]
    dates = {op["entity_id"]: op["after"] for op in ops}
    assert dates[first.id] < dates[second.id]
    assert len(set(dates.values())) == 3
    path = "/api/v2/agent/runs/" + run["id"]
    assert first.scheduled_date == second.scheduled_date == before
    res = await client.post(
        path + "/approve",
        headers=auth,
        json={
            "approval_id": approval["id"],
            **{k: approval[k] for k in ("change_hash", "change_set_version", "run_state_version")},
        },
    )
    assert res.status_code == 200, res.text
    await advance_run(db, user_id=user.id, run_id=run["id"])
    assert (await client.get(path, headers=auth)).json()["result"]["last_output"]["verification"][
        "verified"
    ]
    await db.refresh(second)
    assert second.scheduled_date == dates[second.id]
    assert (await client.post(path + "/undo", headers=auth, json={})).json()[
        "status"
    ] == "rolled_back"
    await db.refresh(first)
    await db.refresh(second)
    assert first.scheduled_date == second.scheduled_date == before


async def test_daily_cap_and_missing_dependency(db, goal_id):
    goal, user, task, today = await fixture(db, goal_id)
    task.execution_guide = {"id": "b", "prerequisites": ["a"]}
    await db.commit()

    async def preview(cap):
        _, _, run = await work_review.review(
            db, user, f"未来三天安排逾期任务，每天最多 {cap} 分钟", goal_id, "cap" + str(cap)
        )
        return (
            {op["entity_id"] for op in run["approvals"][0]["change_set"]["operations"]}
            if run
            else set()
        )

    assert task.id not in await preview(60)
    dep = Task(
        goal_id=goal_id,
        title="确认",
        scheduled_date=str(today),
        status="completed",
        execution_guide={"id": "a"},
    )
    db.add(dep)
    await db.commit()
    assert task.id not in await preview(30)
    assert task.id in await preview(55)
