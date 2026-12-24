from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from langchain_core.messages import AIMessage, HumanMessage

from src.core.agent.nodes import chat
from src.core.agent.preferences import direct_style
from src.core.llm_router import create_interactive_llm
from src.services.chat_context import build_chat_context


@pytest.mark.parametrize("choice", ["local", "cloud"])
def test_explicit_model_never_changes_provider(dual_model_config, choice):
    with (
        patch("src.core.llm_router._local_llm") as local,
        patch("src.core.llm_router._flash_llm") as cloud,
        patch("src.core.llm_router._limit_local_concurrency", return_value=MagicMock()),
        patch("src.core.llm_router._limit_flash_concurrency", return_value=MagicMock()),
    ):
        result = create_interactive_llm(model_choice=choice)
        assert local.called == (choice == "local")
        assert cloud.called == (choice == "cloud")
        result.with_fallbacks.assert_not_called()


async def test_account_defaults_and_preference_validation(client, auth):
    prefs = {"model": "local", "memory": "session", "reasoning": "deep", "tone": "socratic"}
    response = await client.put("/api/v1/coach/preferences", headers=auth, json=prefs)
    assert response.status_code == 200
    assert prefs.items() <= response.json().items()
    models = await client.get("/api/v1/coach/models", headers=auth)
    assert set(models.json()) == {"local", "cloud"}
    assert (
        await client.put("/api/v1/coach/preferences", headers=auth, json={"model": "bad"})
    ).status_code == 422
    states = []

    class Agent:
        async def astream_events(self, state, **kwargs):
            states.append(state)
            if False:
                yield None

        async def aget_state(self, config):
            return MagicMock(values={"messages": [AIMessage(content="ok")]}, next=[])

    with patch("src.core.agent.graph.get_agent", return_value=Agent()):
        for extra in [{}, {"pilo_preferences": {"model": "auto", "tone": "direct"}}]:
            res = await client.post(
                "/api/v1/agent/stream",
                headers=auth,
                json={"message": "你好", "session_id": "pref", **extra},
            )
            assert "event: done" in res.text
    assert prefs.items() <= states[0]["pilo_preferences"].items()
    assert states[1]["pilo_preferences"]["tone"] == "direct"


async def test_session_scope_does_not_inject_goals_or_long_term_context():
    with (
        patch("src.services.chat_context._load_decision_context") as decision,
        patch("src.services.chat_context._load_knowledge") as retrieval,
    ):
        context, meta = await build_chat_context(
            user_id="u", goal_id="g", message="分析我的偏好", memory="session"
        )
    decision.assert_not_called()
    retrieval.assert_not_called()
    assert not context["goal"] and not meta["memory_count"]
    llm = AsyncMock()
    llm.ainvoke.return_value = AIMessage(content="可以。")
    with (
        patch.object(chat, "create_interactive_llm", return_value=llm) as factory,
        patch.object(chat, "_get_goal_context") as goal,
        patch.object(chat, "_get_open_debts") as debt,
    ):
        await chat.node(
            {
                "messages": [HumanMessage(content="分析我的学习偏好")],
                "goal_id": "g",
                "chat_context": context,
                "pilo_preferences": {
                    "memory": "session",
                    "reasoning": "deep",
                    "tone": "socratic",
                    "model": "local",
                },
            }
        )
    goal.assert_not_called()
    debt.assert_not_called()
    assert factory.call_args.kwargs["model_choice"] == "local"
    prompt = llm.ainvoke.await_args.args[0][0].content
    assert "取舍问题" in prompt and "比较可行方案" in prompt


def test_programmatic_tone_and_length():
    raw = "今天还有 2 项待办。\n建议先做「核对名单」。\n预计 15 分钟。"
    assert (
        direct_style(raw, {"tone": "socratic", "detail": "brief"}, suggestion=True)
        == "要不要先做「核对名单」？"
    )
    assert (
        direct_style(raw, {"tone": "direct", "detail": "brief"}, suggestion=True)
        == "先做「核对名单」。"
    )


def test_turn_overrides_do_not_mutate_or_upgrade_permissions():
    from src.core.agent.preferences import resolve_turn_preferences

    saved = dict(reasoning="fast", model="local", autonomy="answer", memory="session")
    effective = resolve_turn_preferences("深入推演，只告诉我结论，不用执行，给我建议就行", saved)
    assert effective == {**saved, "reasoning": "deep", "detail": "brief", "expandSteps": False}
    assert saved["reasoning"] == "fast"
    assert resolve_turn_preferences("把所有相关资料都检查一遍", {})["reasoning"] == "deep"
    assert resolve_turn_preferences("不用执行，给我建议就行", {})["autonomy"] == "suggest"


async def test_readonly_prevents_action_dispatch_and_stale_approval(client, auth):
    from src.core.agent.nodes.intent import node

    class Agent:
        async def astream_events(self, state, **kwargs):
            assert await node(state) == {"intent": "chat"}
            if False:
                yield None

        async def aget_state(self, config):
            return MagicMock(
                values={
                    "messages": [AIMessage(content="ok")],
                    "structured_output": {"title": "old"},
                    "checkin_rate": 1,
                    "checkin_text": "old",
                },
                next=[],
            )

    url = "/api/v1/coach/preferences"
    assert (await client.put(url, headers=auth, json={"scheduleLimit": 4})).status_code == 422
    await client.put(url, headers=auth, json={"autonomy": "answer", "scheduleLimit": 1})
    result = await client.put(url, headers=auth, json={"tone": "direct"})
    assert result.json()["scheduleLimit"] == 1
    with patch("src.core.agent.graph.get_agent", return_value=Agent()):
        for message in ["帮我打卡", "帮我制定计划", "把逾期任务移到明天"]:
            res = await client.post(
                "/api/v1/agent/stream",
                headers=auth,
                json={
                    "message": message,
                    "session_id": "readonly",
                    "pilo_preferences": {"detail": "brief"},
                },
            )
            assert "event: done" in res.text and "event: action_" not in res.text, res.text


@pytest.mark.parametrize("question,model,expected", [
    ("选两个任务让剩余时间最少且不超时", "auto", "auto"),
    ("乙要在甲完成后的下一工作日做，分别是周几？", "auto", "auto"),
    ("选两个任务让剩余时间最少且不超时", "local", "local"),
    ("帮我写一句问候", "auto", "local"),
])
async def test_constraint_routing(dual_model_config, question, model, expected):
    llm = AsyncMock()
    llm.ainvoke.return_value = AIMessage(content="可以。")
    with patch.object(chat, "create_interactive_llm", return_value=llm) as factory:
        await chat.node({"messages":[HumanMessage(content=question)],"pilo_preferences":{"model":model}})
    assert factory.call_args.kwargs["model_choice"] == expected
