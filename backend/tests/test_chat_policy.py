from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from langchain_core.messages import AIMessage, HumanMessage

from src.core.agent.nodes import chat
from src.core.agent.nodes.intent import _keyword_intent
from src.core.llm_router import create_interactive_llm
from src.core.time import local_date_for_timezone
from src.models import Goal, Task, User, WorkHourEntry
from src.services import chat_policy as policy
from src.services.chat_context import compact_decision_context


def test_layers_survive_busy_day_and_quote_checks_are_session_only():
    context = compact_decision_context(
        {
            "memories": {
                "short_term": [{"summary": str(i)} for i in range(10)],
                "episodic": [{"summary": "上次先对齐范围"}],
                "semantic": [{"summary": "偏好短时段"}],
            }
        }
    )
    assert {m["category"] for m in context["memories"][:3]} == {
        "short_term",
        "semantic",
        "episodic",
    }
    assert (
        chat.select_relevant_context("我的偏好", context)["memories"][0]["category"] == "semantic"
    )
    assert (
        chat.select_relevant_context("上次怎么处理的", context)["memories"][0]["category"]
        == "episodic"
    )
    assert chat.select_relevant_context("我说过吗", context) == {}
    assert "没找到" in policy.checked_reply("你之前说过「提交报告」", "", {}, ["你好"])
    assert "提交报告" in policy.checked_reply("你之前说过「提交报告」", "", {}, ["提交报告"])


@pytest.mark.parametrize(
    "text", ["今天事情好多，有点不知道从哪里开始。", "我现在有点累", "任务太多了"]
)
def test_overload(text):
    assert policy.wants_today(text)


def test_routing():
    assert _keyword_intent("最近工作进展怎么样") is None
    assert _keyword_intent("今天还有哪些任务未完成？") is None
    assert _keyword_intent("我今天完成了读书任务") == "checkin"
    assert policy.topic("那只剩20分钟呢？", ["今天先做什么", "继续", "为什么"]) == "今天先做什么"
    assert policy.topic("继续", ["今天先做什么", "聊电影"]) == "聊电影"
    assert not policy.wants_today("今天的天气怎么样")


async def test_work_period(db, goal_id):
    goal = await db.get(Goal, goal_id)
    user = await db.get(User, goal.user_id)
    day = local_date_for_timezone(user.timezone)
    db.add(
        WorkHourEntry(
            user_id=user.id, work_date=day, start_time="23:00", end_time="01:00", ends_next_day=True
        )
    )
    for offset, status in [
        (0, "pending"),
        (6, "completed"),
        (7, "pending"),
        (1, "skipped"),
        (-1, "pending"),
    ]:
        db.add(
            Task(
                title=str(offset),
                goal_id=goal_id,
                status=status,
                scheduled_date=(day - timedelta(days=offset)).isoformat(),
            )
        )
    await db.commit()
    result = await policy.work_evidence(db, user, "最近工作怎么样", None)
    assert result["attendance_minutes"] == 120
    assert result["scheduled"] == 2 and result["finished_examples"] == ["6"]
    assert result["pending_examples"] == ["0"]
    scoped = await policy.work_evidence(db, user, "本周工作进展", goal_id)
    assert scoped["from"] == (day - timedelta(days=day.weekday())).isoformat()
    assert "attendance_minutes" not in scoped
    other = await policy.work_evidence(
        db, SimpleNamespace(id="other", timezone=user.timezone), "最近工作怎么样", goal_id
    )
    assert other["scheduled"] == 0


def test_simple_chat_prefers_local(dual_model_config):
    local, cloud = MagicMock(), MagicMock()
    with (
        patch("src.core.llm_router._limit_local_concurrency", return_value=local),
        patch("src.core.llm_router._limit_flash_concurrency", return_value=cloud),
        patch("src.core.llm_router.ChatOpenAI"),
    ):
        create_interactive_llm(prefer_local=True)
    local.with_fallbacks.assert_called_once_with([cloud])


async def test_wrong_time_and_count_are_corrected():
    data = {
        "available": True,
        "remaining": 2,
        "completed": 0,
        "open": [
            {"title": "整理纪要", "minutes": 50, "status": "pending", "priority": "high"},
            {"title": "核对名单", "minutes": 15, "status": "pending", "priority": "medium"},
        ],
    }
    llm = AsyncMock()
    llm.ainvoke.return_value = AIMessage(content="建议先做整理纪要。")
    with patch.object(chat, "create_interactive_llm", return_value=llm):
        result = await chat.node(
            {
                "messages": [HumanMessage(content="我只有20分钟，先做什么？")],
                "chat_context": {"today_tasks": data},
            }
        )
    assert "核对名单" in result["messages"][0].content
    assert "2 项待办" in policy.checked_reply("今天还有 8 项待办。", "", data, [])
    assert "无法确认" in policy.checked_reply("今天没有任务。", "", {"available": False}, [])


def test_timed_choice_respects_conditions_and_does_not_suggest_removal():
    data = {
        "available": True,
        "remaining": 2,
        "completed": 0,
        "open": [{"title": "整理纪要", "minutes": 50}, {"title": "核对名单", "minutes": 15}],
    }
    assert "5 分钟缓冲" in policy.timed_choice("我只有20分钟，今天先做哪一项？", data)
    assert policy.timed_choice("只有20分钟，不做核对名单，先做什么？", data) is None
    assert policy.timed_choice("只有20分钟，帮我删掉这个任务", data) is None
    reply = policy.checked_reply(
        "先核对名单。现在就从列表中移除核对名单。", "我现在有点累，只有20分钟，先做什么？", data, []
    )
    assert "移除" not in reply and "核对名单" in reply


def test_overload_partial_list_guard():
    data = {
        "available": True,
        "remaining": 2,
        "completed": 0,
        "open": [
            {"title": "核对名单", "minutes": 15, "status": "pending", "priority": "medium"},
            {"title": "整理纪要", "minutes": 50, "status": "pending", "priority": "medium"},
        ],
    }
    text = "今天事情好多，有点不知道从哪里开始。"
    reduced = policy.focus_today(data, text)
    assert len(reduced["open"]) == 1
    assert "核对名单" in policy.checked_reply("从列表中移除名单", text, reduced, [])


def test_review_distinguishes_unstarted_from_in_progress():
    period = dict(scheduled=3, completed=1, remaining=2, in_progress=0, through="2026-12-15")
    period["from"] = "2026-12-09"
    for reply in ("还有2项正在进行中。", "一共安排了5项任务。", "已经完成3项。"):
        assert "2 项未完成" in policy.check_review(reply, period)
    assert policy.check_review("还有2项未完成。", period) == "还有2项未完成。"
