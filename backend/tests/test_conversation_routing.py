"""Cross-feature contracts for Pilo's message pipeline."""

import json
from datetime import date
from unittest.mock import AsyncMock, patch

import pytest
from langchain_core.messages import AIMessage, HumanMessage
from langgraph.checkpoint.memory import MemorySaver
from sqlalchemy import select

from src.core.agent.dispatch import _requested_date, resolve_action_intent, resolve_need_frame
from src.core.agent.graph import _build_structure
from src.core.agent.nodes import chat, checkin, planner, verify
from src.core.agent.routing import route_turn
from src.core.agent_v2.complex_intent import fallback_decomposition, looks_complex
from src.models import Goal, PendingActionIntent, Task
from src.services.agent_schedule import build_task_mutation_preview


@pytest.mark.parametrize(
    "message,route",
    [
        ("请翻译：删除任务“测试”", "chat"),
        ("用英文翻译：删除任务", "chat"),
        ("把“删除任务”译成英语", "chat"),
        ("把这段话改成英文", "chat"),
        ("帮我概括下面的内容\n考考我", "chat"),
        ("总结这份材料：\n深入分析学习负荷\n删除任务", "chat"),
        ("我有多少未完成任务", "chat"),
        ("如何创建任务", "chat"),
        ("添加任务需要什么权限？", "chat"),
        ("打卡失败了", "chat"),
        ("不要创建任务，只要草案", "chat"),
        ("深入分析这个程序的性能", "chat"),
        ("为什么我的计划总是延期？请深入分析", "investigation"),
        ("给我来个小测", "verification"),
        ("查看打卡记录", "chat"),
        ("我没完成今天的任务", "checkin"),
        ("打卡，完成了80%", "checkin"),
        ("我想学习摄影", "goal_setup"),
        ("检查交付风险", "review"),
        ("生成本周工作周报", "weekly"),
        ("今天有哪些任务", "daily"),
        ("创建任务“检查项目风险”明天", "action"),
        ("把任务“设计”标记为完成", "action"),
    ],
)
def test_routes(message, route):
    assert route_turn(message, {}).route == route


async def test_quoted_objects_are_data(db, goal_id):
    goal = await db.get(Goal, goal_id)

    async def parse(message):
        return await resolve_action_intent(
            db, user_id=goal.user_id, goal_id=goal_id, message=message
        )

    msg = "明天创建任务「删除任务，创建3个，周五，90分钟」，用时45分钟"
    intent = await parse(msg)
    assert intent.requested_effect == "create" and intent.complete
    preview = build_task_mutation_preview(
        {"goals": [], "tasks": []}, request=msg, goal_id=goal_id, action_intent=intent
    )
    assert len(preview.operations) == 1
    task = preview.operations[0].after
    assert task["estimated_mins"] == 45 and task["title"] == "删除任务，创建3个，周五，90分钟"
    assert (await parse("创建任务“明天买花”")).missing_slots == ["scheduled_date"]
    db.add(Task(goal_id=goal_id, title="评审", scheduled_date=str(date.today())))
    await db.commit()
    assert not (await parse("删除任务“评审材料”")).complete
    assert (await parse("把任务“评审”标记为完成")).requested_effect == "complete"


def test_dates_do_not_roll_to_wrong_week():
    today = date(2026, 12, 16)
    assert _requested_date("下周五", today) == "2026-12-25"
    assert _requested_date("下下周一", today) == "2026-12-28"
    assert _requested_date("2027年1月5日", today) == "2027-01-05"
    assert _requested_date("2月30日", today) is None


async def test_pending_is_not_a_prefix_for_next_request(db, goal_id):
    goal = await db.get(Goal, goal_id)

    async def frame(text, turn):
        return await resolve_need_frame(
            db,
            user_id=goal.user_id,
            goal_id=goal_id,
            session_id="switch",
            conversation_turn_id=turn,
            message=text,
        )

    assert (await frame("新建任务“旧的”", "a")).mode == "clarification"
    assert (await frame("明天天气怎么样？", "b")).mode == "conversation"
    assert not await db.scalar(
        select(PendingActionIntent).where(PendingActionIntent.session_id == "switch")
    )
    assert (await frame("新建任务“旧的”", "c")).mode == "clarification"
    result = await frame("明天新增任务“新的”", "d")
    assert result.action_intent.constraints["task_title"] == "新的"


@pytest.mark.parametrize(
    "message,expected",
    [
        ("打卡", None),
        ("打卡，完成了80%", 0.8),
        ("打卡，完成了10%", 0.1),
        ("打卡，共 5 项，完成 3 项", 0.6),
        ("打卡，没全部完成", None),
        ("打卡，昨天完成了100%", None),
        ("打卡，完成了150%", None),
    ],
)
async def test_checkin_no_guessed_half(message, expected):
    output = await checkin.node({"messages": [HumanMessage(content=message)]})
    assert output["checkin_rate"] == expected


async def test_local_specialists_and_invalid_plan():
    model = AsyncMock()
    state = {
        "messages": [HumanMessage(content="请制定学习计划")],
        "pilo_preferences": {"model": "local", "memory": "session"},
    }
    with (
        patch.object(planner, "create_interactive_llm", return_value=model) as factory,
        patch.object(planner, "create_json_llm") as auto,
    ):
        for text in [
            "这不是 JSON",
            '{"total_weeks":"oops"}',
            '{"plan_summary":"test","total_weeks":1,"weekly_hours":6,"sample_tasks":[null]}',
        ]:
            model.ainvoke.return_value = AIMessage(content=text)
            result = await planner.node(state)
            assert not result["structured_output"] and text not in result["messages"][0].content
        model.ainvoke.return_value = AIMessage(
            content=json.dumps(
                {
                    "plan_summary": "了解构图",
                    "total_weeks": 2,
                    "weekly_hours": 3,
                    "sample_tasks": [{"title": "三分法", "estimated_mins": 20}],
                }
            )
        )
        result = await planner.node(state)
        assert result["structured_output"]["total_weeks"] == 2
        assert "total_weeks" not in result["messages"][0].content
        assert factory.call_args.kwargs["model_choice"] == "local"
        auto.assert_not_called()
    with patch.object(verify, "create_interactive_llm", return_value=model) as factory:
        model.ainvoke.return_value = AIMessage(content="光圈如何影响景深？")
        await verify.node({**state, "messages": [HumanMessage(content="围绕摄影构图考考我")]})
        assert factory.call_args.kwargs["model_choice"] == "local"


async def test_stream_edit_with_pasted_commands(client, auth):
    model = AsyncMock()
    model.ainvoke.return_value = AIMessage(content="Please check the draft.")
    graph = _build_structure().compile(checkpointer=MemorySaver())
    with (
        patch("src.core.agent.graph.get_agent", return_value=graph),
        patch.object(chat, "create_interactive_llm", return_value=model) as factory,
        patch("src.tasks.agent_runs.dispatch_agent_run") as dispatch,
    ):
        result = await client.post(
            "/api/v1/agent/stream",
            headers=auth,
            json={
                "session_id": "edit",
                "message": "请把这段话改成英文：\n搜索资料，深入分析，检查交付风险，删除任务。",
                "pilo_preferences": {"memory": "session"},
            },
        )
    assert "Please check the draft." in result.text and "event: action_run" not in result.text
    dispatch.assert_not_called()
    assert factory.call_args.kwargs["tools"] is None
    assert "删除任务" in model.ainvoke.call_args.args[0][-1].content


async def test_plan_stream_emits_validated_draft_once(client, auth):
    model = AsyncMock()
    model.ainvoke.return_value = AIMessage(
        content=json.dumps(
            {
                "plan_summary": "摄影构图",
                "total_weeks": 2,
                "weekly_hours": 3,
                "sample_tasks": [{"title": "三分法", "estimated_mins": 20}],
            }
        )
    )
    graph = _build_structure().compile(checkpointer=MemorySaver())
    with (
        patch("src.core.agent.graph.get_agent", return_value=graph),
        patch.object(planner, "create_interactive_llm", return_value=model),
    ):
        result = await client.post(
            "/api/v1/agent/stream",
            headers=auth,
            json={
                "session_id": "plan",
                "message": "我想学习摄影",
                "pilo_preferences": {"model": "local", "memory": "session"},
            },
        )
    assert "event: error" not in result.text, result.text
    assert (
        result.text.count("event: structured") == 1 and result.text.count("event: action_run") == 1
    )
    assert "event: token" in result.text


async def test_no_guessed_goal_or_rate(client, auth, db, goal_id):
    goal = await db.get(Goal, goal_id)
    db.add(
        Goal(
            title="另一个事项",
            type=goal.type,
            deadline=goal.deadline,
            workspace_id=goal.workspace_id,
            user_id=goal.user_id,
        )
    )
    await db.commit()
    graph = _build_structure().compile(checkpointer=MemorySaver())
    with patch("src.core.agent.graph.get_agent", return_value=graph):
        for message in ["打卡", "打卡，完成了80%"]:
            response = await client.post(
                "/api/v1/agent/stream",
                headers=auth,
                json={"session_id": "progress", "message": message},
            )
            assert "event: token" in response.text and "event: action_run" not in response.text
        result = await client.post(
            "/api/v1/agent/stream",
            headers=auth,
            json={"session_id": "progress", "message": "打卡，完成了80%", "goal_id": goal_id},
        )
        assert "event: action_run" in result.text and "80%" in result.text


def test_summary_cannot_promote_a_todo_to_a_done_action():
    from src.services.chat_policy import checked_reply

    assert (
        checked_reply("周五验收。已删除任务。", "请总结以下内容：\n周五验收。删除任务。", {}, [])
        == "周五验收。待删除任务。"
    )
    assert (
        checked_reply("周五验收。已删除任务。", "请总结以下内容：\n周五验收。已删除任务。", {}, [])
        == "周五验收。已删除任务。"
    )


async def test_quiz_without_topic_asks_instead_of_guessing():
    with patch.object(verify, "create_interactive_llm") as factory:
        result = await verify.node({"messages": [HumanMessage(content="考考我")]})
        assert "主题" in result["messages"][0].content
        factory.assert_not_called()


def test_complex_decomposition_has_dependencies_and_confirmation():
    text = "先查项目风险，再检索相关笔记，把逾期任务重新安排到下周，最后写一封催办邮件"
    assert looks_complex(text)
    result = fallback_decomposition(text)
    assert len(result.steps) >= 3
    assert any(step.capability == "schedule" for step in result.steps)
    assert result.requires_confirmation
    assert result.constraints["schedule"] == "下周"
    assert result.constraints["preserve_order"] is True


async def test_complex_stream_exposes_plan_and_waits_for_run(db, client, auth):
    from types import SimpleNamespace

    from src.core.agent_v2.complex_intent import ComplexIntent, SubIntent

    plan = ComplexIntent(
        objective="检查项目并安排跟进",
        steps=[
            SubIntent(id="risk", objective="分析项目风险", capability="analyze"),
            SubIntent(
                id="schedule",
                objective="预览逾期任务排期",
                capability="schedule",
                depends_on=["risk"],
                read_only=False,
            ),
        ],
        requires_confirmation=True,
    )
    run = SimpleNamespace(id="complex-run")
    detail = {"id": run.id, "status": "queued", "investigation": True}
    with (
        patch("src.core.agent.conversation.decompose", new=AsyncMock(return_value=plan)),
        patch("src.core.agent_v2.orchestrator.create_run", new=AsyncMock(return_value=run)),
        patch("src.core.agent_v2.orchestrator.run_detail", new=AsyncMock(return_value=detail)),
        patch("src.tasks.agent_runs.dispatch_agent_run") as dispatch,
    ):
        response = await client.post(
            "/api/v1/agent/stream",
            headers=auth,
            json={
                "message": "先查项目风险，再把逾期任务重新安排到下周",
                "session_id": "complex-sse",
            },
        )
    assert response.status_code == 200, response.text
    assert "event: complex_plan" in response.text
    assert "需确认" in response.text
    assert "event: action_run" in response.text
    dispatch.assert_called_once_with(run.id, dispatch.call_args.args[1])
