from datetime import date, timedelta

import pytest
from sqlalchemy import select

from src.core.agent.dispatch import resolve_action_intent, resolve_need_frame
from src.core.agent.nodes.intent import _keyword_intent
from src.core.agent_v2.orchestrator import advance_run, create_run, run_detail
from src.models import Goal, Task

COMMAND = "帮我按照日期帮上面的启动会加入任务跟进的启动会里"


def sample():
    day = date.today() + timedelta(days=1)
    return f"""{day}
14:00-14:30，
人文学院《项目管理》课程启动会
讨论小测、项目验收、汇报和学习计划，收集资料
10:00-10:40 数据分析课程启动会
10:00-10:40 数据分析课程启动会
{COMMAND}"""


@pytest.mark.parametrize(
    "message",
    [
        sample(),
        "请帮我整理项目验收标准",
        "总结课程小测的反馈",
        "不要考考我",
        "老师要求出一道题",
        "材料中提到小测、学习计划、进展和验收。\n帮我梳理明天的工作",
        "帮我规划产品发布",
    ],
)
def test_work_is_not_school(message):
    assert _keyword_intent(message) is None


@pytest.mark.asyncio
async def test_meeting_approval_and_undo(db, client, auth, goal_id):
    goal = await db.get(Goal, goal_id)
    goal.title = "课程启动会"
    await db.commit()
    uid = goal.user_id
    intent = await resolve_action_intent(db, user_id=uid, message=sample(), goal_id=None)
    assert intent.complete and intent.goal_id == goal_id
    run = await create_run(
        db,
        user_id=uid,
        request=intent.constraints["resolved_request"],
        goal_id=goal_id,
        step_budget=10,
        token_budget=20000,
        auto_advance=False,
        action_intent=intent,
        deterministic_plan_only=True,
    )
    await advance_run(db, user_id=uid, run_id=run.id)
    detail = await run_detail(db, uid, run.id)
    assert detail["status"] == "waiting_approval", detail.get("error")
    approval = detail["approvals"][0]
    ops = approval["change_set"]["operations"]
    assert [op["after"]["estimated_mins"] for op in ops] == [40, 30]
    assert all(op["after"]["type"] == "meeting" for op in ops)
    query = select(Task).where(Task.goal_id == goal_id, Task.type == "meeting")
    assert not (await db.scalars(query)).all()
    result = await client.post(
        f"/api/v2/agent/runs/{run.id}/approve",
        headers=auth,
        json={
            "approval_id": approval["id"],
            "change_hash": approval["change_hash"],
            "high_risk_confirmed": True,
        },
    )
    assert result.status_code == 200, result.text
    await advance_run(db, user_id=uid, run_id=run.id)
    assert len((await db.scalars(query)).all()) == 2
    retry = await resolve_action_intent(db, user_id=uid, message=sample(), goal_id=None)
    assert retry.missing_slots == ["already_added"]
    result = await client.post(f"/api/v2/agent/runs/{run.id}/undo", headers=auth, json={})
    assert result.status_code == 200, result.text
    assert not (await db.scalars(query)).all()


@pytest.mark.asyncio
async def test_meeting_clarify_and_guards(db, client, auth, goal_id):
    goal = await db.get(Goal, goal_id)

    async def frame(msg, turn, allow=True):
        return await resolve_need_frame(
            db,
            user_id=goal.user_id,
            session_id="meet",
            conversation_turn_id=turn,
            message=msg,
            goal_id=None,
            allow_actions=allow,
        )

    assert (await frame(sample(), "a", False)).mode == "conversation"
    assert (
        await frame(sample().replace(COMMAND, "不要加入任务跟进，只分析"), "b")
    ).mode == "conversation"
    assert (await frame(sample(), "c")).mode == "clarification"
    assert (await frame(goal.title, "d")).action_intent.goal_id == goal_id
    incomplete = await frame("14:00-14:30 启动会\n" + COMMAND, "e")
    assert "meeting_rows" in incomplete.action_intent.missing_slots


@pytest.mark.parametrize(
    "text",
    [
        "项目汇报模板",
        "这份验收报告写得怎么样？",
        "小测",
        "项目用时评估",
        "帮我总结下面这段话：\n课程验收方案\n考考我",
        "这是会议记录，请不要打卡",
        "小测是周五举行，怎么通知学生？",
        "不需要制定学习计划",
        "工作进展和完成了的任务",
    ],
)
def test_mentions_do_not_activate_specialists(text):
    assert _keyword_intent(text) is None


@pytest.mark.asyncio
async def test_graph_consumes_current_route_only():
    from langchain_core.messages import HumanMessage

    from src.core.agent.nodes.intent import node

    state = {"turn_route": "chat", "messages": [HumanMessage(content="考考我")]}
    result = await node(state)
    assert result == {"intent": "chat", "turn_route": None}
    assert await node({**state, **result}) == {"intent": "verification"}


async def test_stream_batch_and_overlapping_approvals(db, client, auth, goal_id):
    from unittest.mock import patch

    goal = await db.get(Goal, goal_id)
    goal.title = "课程启动会"
    await db.commit()
    uid = goal.user_id
    days = [(date.today() + timedelta(days=i)).isoformat() for i in range(1, 4)]
    message = f"""{days[0]}
10:00-10:30 A启动会
14:00-14:30 B启动会
14:30-15:00 C启动会
15:00-16:00 D启动会
16:00-16:40 E启动会
小测、分析资料和项目验收
{days[1]}
11:00-12:10 F启动会
14:00-14:30，
G启动会
{days[2]}
10:00-10:40 H启动会
{COMMAND}"""
    query = select(Task).where(Task.goal_id == goal_id, Task.type == "meeting")
    previews = []
    for i in range(2):
        with patch("src.tasks.agent_runs.dispatch_agent_run") as dispatch:
            response = await client.post(
                "/api/v1/agent/stream",
                json={"message": message, "session_id": f"meeting-batch-{i}"},
                headers=auth,
            )
        assert "event: action_run" in response.text, response.text
        dispatch.assert_called_once()
        rid = dispatch.call_args.args[0]
        await advance_run(db, user_id=uid, run_id=rid)
        detail = await run_detail(db, uid, rid)
        assert detail["status"] == "waiting_approval", detail.get("error")
        approval = detail["approvals"][0]
        ops = approval["change_set"]["operations"]
        assert [o["after"]["scheduled_date"] for o in ops] == [days[0]] * 5 + [days[1]] * 2 + [
            days[2]
        ]
        assert [o["after"]["estimated_mins"] for o in ops] == [30, 30, 30, 60, 40, 70, 30, 40]
        previews.append((rid, approval))
    assert not (await db.scalars(query)).all()
    for i, (rid, approval) in enumerate(previews):
        response = await client.post(
            f"/api/v2/agent/runs/{rid}/approve",
            headers=auth,
            json={
                "approval_id": approval["id"],
                "change_hash": approval["change_hash"],
                "high_risk_confirmed": True,
            },
        )
        assert response.status_code == 200, response.text
        await advance_run(db, user_id=uid, run_id=rid)
        detail = await run_detail(db, uid, rid)
        assert detail["status"] == "completed", detail.get("error")
        assert detail["result"]["undo_available"] == (i == 0)
        assert len((await db.scalars(query)).all()) == 8
    response = await client.post(f"/api/v2/agent/runs/{rid}/undo", headers=auth, json={})
    assert response.status_code == 409
    assert len((await db.scalars(query)).all()) == 8


@pytest.mark.parametrize(
    "bad", ["02-30 10:00-11:00 B启动会", "11:00 B启动会", "12-12 B启动会", "12:00-11:30 B启动会"]
)
async def test_no_partial_preview(db, goal_id, bad):
    goal = await db.get(Goal, goal_id)
    intent = await resolve_action_intent(
        db,
        user_id=goal.user_id,
        goal_id=goal_id,
        message=f"12-11 09:00-10:00 A启动会\n{bad}\n请把会议加入任务跟进",
    )
    assert "meeting_rows" in intent.missing_slots
    assert not intent.constraints["meetings"]


async def test_ambiguous_meeting_goal(db, goal_id):
    goal = await db.get(Goal, goal_id)
    goal.title = "课程启动会"
    db.add(
        Goal(
            user_id=goal.user_id,
            workspace_id=goal.workspace_id,
            title="产品启动会",
            type=goal.type,
            deadline=goal.deadline,
        )
    )
    await db.commit()
    intent = await resolve_action_intent(db, user_id=goal.user_id, goal_id=None, message=sample())
    assert intent.missing_slots == ["goal"]
    assert intent.goal_id is None


def test_inline_and_non_import_requests():
    from src.core.agent.dispatch import classify_agent_request
    from src.core.agent.turn import meeting_rows, split_turn

    turn = split_turn("12-11 10:00-11:00 A启动会；11:00-11:30 B启动会；请把会议加入任务跟进")
    assert turn.meeting_import
    rows, issues = meeting_rows(turn.material, date.today())
    assert not issues and len(rows) == 2
    assert not split_turn("12-11 10:00-11:00 启动会\n请创建任务“订花”").meeting_import
    assert (
        classify_agent_request(sample().replace(COMMAND, "如何将会议加入任务跟进")).mode
        == "conversation"
    )
