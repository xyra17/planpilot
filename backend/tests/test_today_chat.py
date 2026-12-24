from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from langchain_core.messages import AIMessage, HumanMessage

from src.core.agent.nodes import chat
from src.core.time import local_date_for_timezone
from src.models import Goal, Task, User
from src.services import today_chat


@pytest.mark.parametrize(
    "message, kind",
    [
        ("你好，今天我该先做什么？", "next"),
        ("我今天有哪些待办？", "overview"),
        ("今天还有什么需要做的？", "overview"),
        ("今天完成了哪些任务", "done"),
        ("今天还有几项任务没完成", "overview"),
        ("今天有什么工作要做", "overview"),
        ("今天还有什么事要做？", "overview"),
        ("今天先做什么", "next"),
        ("帮我把今天的任务移到明天", None),
        ("今天完成了学习任务", None),
        ("今天先做什么？只有15分钟", None),
        ("明天的任务", None),
        ("今天的天气", None),
        ("今天想吃什么", None),
        ("任务", None),
        ("你好", None),
    ],
)
def test_today_scope(message, kind):
    assert today_chat.daily_query(message) == kind


async def test_today_read_only_stream(client, auth, db, goal_id):
    goal = await db.get(Goal, goal_id)
    user = await db.get(User, goal.user_id)
    day = local_date_for_timezone(user.timezone).isoformat()
    for title, status, priority in [
        ("核对清单", "pending", "medium"),
        ("确认报价", "in_progress", "high"),
        ("录入工时", "completed", "high"),
        ("不显示", "skipped", "high"),
    ]:
        db.add(
            Task(goal_id=goal_id, title=title, scheduled_date=day, status=status, priority=priority)
        )
    db.add(Task(goal_id=goal_id, title="其他日期", scheduled_date="2099-01-01"))
    await db.commit()
    agent = AsyncMock()
    with patch("src.core.agent.graph.get_agent", return_value=agent):
        for question, expected in [
            ("今天有哪些任务", "今天还有 2 项待办，已完成 1 项。"),
            ("今天先做什么", "建议先做「确认报价」"),
            ("今天完成了什么", "录入工时"),
        ]:
            res = await client.post(
                "/api/v1/agent/stream",
                headers=auth,
                json={"message": question, "session_id": "desk"},
            )
            assert "event: done" in res.text and "event: action_run" not in res.text
            assert expected in res.text
            assert all(x not in res.text for x in ("其他日期", "不显示", "项目报告"))
        args = agent.aupdate_state.await_args.args
        assert args[0]["configurable"]["thread_id"] == f"user_{goal.user_id}_desk"
        assert args[1]["messages"][-1].content.endswith("录入工时")
    other = SimpleNamespace(id="other-user", timezone="Asia/Shanghai")
    assert (
        today_chat.answer(await today_chat.snapshot(db, other), "overview")
        == "今天的待办清单是空的。"
    )


async def test_no_false_empty_list_on_error():
    with patch.object(
        today_chat.task_service, "list_tasks", side_effect=RuntimeError("DB unavailable")
    ):
        data = await today_chat.snapshot(None, SimpleNamespace(id="u", timezone="Asia/Shanghai"))
    assert "无法确认" in today_chat.answer(data, "next")


async def test_quickdesk_archive(client, auth):
    now = datetime.now().isoformat()
    body = dict(
        id="quickdesk-1",
        session_id="desk",
        goal_id=None,
        goal_title="",
        title="今天有什么任务",
        messages=[dict(id="q1", role="user", content="今天有什么任务")],
        association="QuickDesk",
        created_at=now,
        updated_at=now,
    )
    saved = await client.put("/api/v1/coach/conversations/quickdesk-1", headers=auth, json=body)
    assert saved.status_code == 200, saved.text
    archive = (await client.get("/api/v1/coach/archive", headers=auth)).json()
    assert archive["conversations"][0]["goal_title"] == "跨目标对话"
    body["association"] = "other"
    assert (
        await client.put("/api/v1/coach/conversations/quickdesk-1", headers=auth, json=body)
    ).status_code == 422


async def test_follow_up_and_long_user_request():
    evidence = {"available": True, "remaining": 1, "completed": 0, "open": [{"title": "确认报价"}]}
    last = "今天的任务" + "补充材料" * 70 + "只写两句"
    model = AsyncMock()
    model.ainvoke.return_value = AIMessage(content="建议先确认报价。")
    with patch.object(chat, "create_interactive_llm", return_value=model) as factory:
        await chat.node(
            {
                "messages": [
                    HumanMessage(content="我只剩半小时"),
                    AIMessage(content="收到"),
                    HumanMessage(content=last),
                ],
                "chat_context": {"today_tasks": evidence},
            }
        )
    messages = model.ainvoke.await_args.args[0]
    assert messages[-1].content == last and messages[1].content == "我只剩半小时"
    assert "确认报价" in messages[0].content and "助手过去的推测不算事实" in messages[0].content
    assert factory.call_args.kwargs["temperature"] == 0.25


def test_context_scope_and_time_budget():
    assert not today_chat.needs_tasks("今天天气怎么样")
    assert today_chat.needs_tasks("今天我有什么任务要做")
    tasks = {
        "available": True,
        "open": [
            {"title": "整理访谈纪要", "minutes": 50},
            {"title": "核对会议名单", "minutes": 15},
            {"title": "未知用时", "minutes": 0},
        ],
    }
    hint = today_chat.time_guidance("我只有20分钟，今天先做哪一项？", tasks)
    assert "核对会议名单" in hint and "整理访谈纪要" not in hint and "未知用时" not in hint
    assert "勿承诺完成" in today_chat.time_guidance("只剩10分钟", tasks)
    assert not today_chat.time_guidance("今天的任务", tasks)


@pytest.mark.parametrize("prior, expected", [("今天先做什么", True), ("推荐一部电影", False)])
async def test_time_follow_up_uses_only_current_topic(client, auth, prior, expected):
    contexts = []

    class Agent:
        async def aget_state(self, config):
            assert config["configurable"]["thread_id"].endswith("_follow-up")
            return SimpleNamespace(
                next=[],
                values={"messages": [HumanMessage(content=prior), AIMessage(content="收到")]},
            )

        async def astream_events(self, state, **kwargs):
            contexts.append(state["chat_context"])
            if False:
                yield None

    with (
        patch("src.core.agent.graph.get_agent", return_value=Agent()),
        patch("src.services.chat_context.build_chat_context", return_value=({}, {"latency_ms": 0})),
    ):
        response = await client.post(
            "/api/v1/agent/stream",
            headers=auth,
            json={
                "message": "那只剩20分钟呢？",
                "session_id": "follow-up",
            },
        )
    assert "event: done" in response.text
    assert ("today_tasks" in contexts[0]) is expected
