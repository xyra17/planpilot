from scripts.evaluate_pilo_answers import cases, matches
from src.core.agent.local_reply import local_guidance
from src.core.agent.turn import split_turn


def test_benchmark_and_examples():
    rows = list(cases())
    assert len({q for _, q, _ in rows}) == 120
    assert all(matches(a, a) and not matches(a + "1", a) for _, _, a in rows)
    for q in ("为什么总迟到", "帮我排期", "做不完", "周报进展", "怎么选", "改好了吗"):
        assert (
            local_guidance(split_turn(q), has_history=False, has_records=False).count("假设示范")
            == 1
        )
    assert "假设示范" not in local_guidance(
        split_turn("只输出周报标题"), has_history=False, has_records=False
    )


def test_constraints_and_session_boundaries():
    from langchain_core.messages import AIMessage, HumanMessage

    from src.core.agent.chat_history import earlier_constraints, scoped_messages

    def user(text, goal):
        return HumanMessage(content=text, additional_kwargs={"conversation_goal": goal})

    transcript = [
        user("预算100元", "a"),
        AIMessage(content="预算300元"),
        user("预算200元", "b"),
        user("截止周五", "b"),
        user("预算改为500元", "b"),
        user("继续", "b"),
    ]
    visible = scoped_messages(transcript, "b", True)
    assert len(visible) == 4
    assert scoped_messages(transcript, "b", False) == transcript[-1:]
    summary = earlier_constraints(visible, 2)
    assert "周五" in summary and "预算" not in summary
    assert not earlier_constraints([user("密码预算20", "b"), user("继续", "b")], 1)


async def test_repair_once_and_numeric_checks():
    from unittest.mock import AsyncMock

    from langchain_core.messages import AIMessage, SystemMessage

    from src.services.reply_quality import exact_value, issues, repair

    assert exact_value("今天可用120分钟，已安排35分钟和50分钟。还剩多少分钟？只输出数字。") == "35"
    assert exact_value("上午9:45开始开会，持续35分钟。几点结束？只给HH:MM。") == "10:20"
    assert exact_value("从上午9:45开始开会，持续35分钟，中途休息。几点结束？") is None
    assert issues("分别说明优点和缺点", "优点有很多")
    assert issues("给出三个建议", "1. 开始")
    assert issues("给一句忠于原意的周报表述。", "还没有同意。建议这样写：暂时待定。")
    assert not issues("给一句忠于原意的周报表述。", "还在考虑，尚未同意。")
    assert not issues("给出三个建议，不要编号", "观察、整理、复盘。")
    llm = AsyncMock()
    llm.ainvoke.return_value = AIMessage(content="35")
    args = [
        AIMessage(content="还有35分钟"),
        [SystemMessage(content="规则")],
        "只输出数字",
        lambda: llm,
    ]
    result, note = await repair(*args)
    assert result.content == "35" and note
    llm.ainvoke.assert_awaited_once()
    llm.ainvoke.side_effect = TimeoutError
    result, note = await repair(*args)
    assert result is args[0] and note.startswith("仍需")
    assert llm.ainvoke.await_count == 2


async def test_flash_assists_only_public_auto_and_never_pro(dual_model_config):
    from dataclasses import replace
    from unittest.mock import AsyncMock, patch

    from langchain_core.messages import AIMessage, HumanMessage

    from src.core.agent.nodes import chat
    from src.core.agent_v2.model_scope import model_scope
    from src.services.reply_quality import allow_flash_repair
    from src.services.runtime_model_config import get_runtime_model_config

    cfg = replace(
        get_runtime_model_config(),
        cloud_provider="deepseek",
        cloud_pro_enabled=True,
        cloud_enabled=True,
        cloud_api_key="mock",
    )
    question = "列出两条阅读建议"
    with patch("src.services.runtime_model_config.get_runtime_model_config", return_value=cfg):
        for prefs in ({"model": "local"}, {"memory": "session"}, {"model": "cloud"}):
            assert not allow_flash_repair(split_turn(question), prefs, has_private_context=False)
        assert not allow_flash_repair(split_turn(question), {}, has_private_context=True)
        with model_scope("local"):
            assert not allow_flash_repair(split_turn(question), {}, has_private_context=False)
        local, cloud = AsyncMock(), AsyncMock()
        local.ainvoke.return_value = AIMessage(content="多读书")
        cloud.ainvoke.return_value = AIMessage(content="1. 精读\n2. 复述")
        with patch.object(chat, "create_interactive_llm", side_effect=[local, cloud]) as create:
            out = await chat.node({"messages": [HumanMessage(content=question)]})
            assert create.call_args_list[0].kwargs["model_choice"] == "local"
            assert create.call_args.kwargs["model_choice"] == "cloud"
            assert not create.call_args.kwargs["complex_request"]
            assert "复述" in out["messages"][0].content


async def test_private_note_and_simple_summary_stay_local(dual_model_config):
    from unittest.mock import AsyncMock, patch

    from langchain_core.messages import AIMessage, HumanMessage

    from src.core.agent.nodes import chat

    llm = AsyncMock()
    llm.ainvoke.return_value = AIMessage(content="完成")
    with patch.object(chat, "create_interactive_llm", return_value=llm) as create:
        for question, context in [
            ("总结一下：" + "原始内容" * 80, {}),
            ("分析我的笔记", {"knowledge_sources": [{"title": "测试", "snippet": "内容"}]}),
        ]:
            await chat.node({"messages": [HumanMessage(content=question)], "chat_context": context})
            assert create.call_args.kwargs["model_choice"] == "local"


async def test_feedback_replacement_and_override(client, auth, db, goal_id):
    from src.models import Goal
    from src.services.chat_memory import recall, suggest

    uid = (await db.get(Goal, goal_id)).user_id
    path = "/api/v1/coach/memories"
    for text in ["以后回答简短一点", "以后用表格对比", "以后不要反问", "我不喜欢长篇大论"]:
        assert (await suggest(db, uid, text, "personal", None))[1]
    assert (await client.get(path, headers=auth)).json()["items"] == []
    old = (
        await client.put(
            path, headers=auth, json={"content": "以后回答简短一点", "confirmed": True}
        )
    ).json()
    _, preview = await suggest(db, uid, "以后回答详细一点", "personal", None)
    assert preview["previous"]["id"] == old["id"]
    assert not await recall(db, uid, "这次详细解释", "personal", None)
    assert not await recall(db, uid, "只输出数字", "personal", None)
    assert await recall(db, uid, "介绍下关键路径", "personal", None)
    for message in (
        "今天回答简短一点",
        "以后回答简短一点吗？",
        "我不喜欢今天的安排",
        "以后回答时记住密码123",
    ):
        assert not (await suggest(db, uid, message, "personal", None))[1]


async def test_local_native_warmup_and_no_generation():
    from types import SimpleNamespace
    from unittest.mock import AsyncMock, MagicMock, patch

    from src import main

    cfg = SimpleNamespace(
        local_enabled=True, local_model_name="qwen3:14b", local_base_url="http://127.0.0.1:11434/v1"
    )
    client = AsyncMock()
    client.post.return_value = MagicMock()
    with (
        patch.object(main, "_WARMUP_DELAY_SECONDS", 0),
        patch("src.services.runtime_model_config.get_runtime_model_config", return_value=cfg),
        patch("src.main.httpx.AsyncClient") as factory,
    ):
        factory.return_value.__aenter__.return_value = client
        await main._warm_local_model()
        client.post.assert_awaited_once_with(
            "http://127.0.0.1:11434/api/generate",
            json={"model": "qwen3:14b", "prompt": "", "stream": False, "keep_alive": "5m"},
        )


async def test_simple_math_skips_inference():
    from unittest.mock import patch

    from langchain_core.messages import HumanMessage

    from src.core.agent.nodes import chat

    with patch.object(chat, "create_interactive_llm") as factory:
        answer = await chat.node(
            {
                "messages": [
                    HumanMessage(
                        content="今天可用90分钟，已安排10分钟和20分钟。剩多少分钟？只输出数字。"
                    )
                ]
            }
        )
        assert answer["messages"][0].content == "60"
        factory.assert_not_called()


def test_source_span_has_no_invented_suffix_or_dates():
    from src.services.reply_quality import extract_only, issues

    q = "已发送合同，未发送附件。只输出已发送的文件名。"
    assert extract_only(q, "合同.docx") == "合同"
    assert extract_only(q.replace("合同", "合同.xlsx"), "合同.docx") is None
    q = "原定8月1日，改为8月5日。只给当前日期，格式M月D日。"
    assert extract_only(q, "日期是8月5日。") == "8月5日"
    assert issues(q, "8月9日")
    assert not extract_only(q, "8月1日或8月5日")


async def test_note_followup_does_not_send_previous_answer_to_cloud(dual_model_config):
    from unittest.mock import AsyncMock, patch

    from langchain_core.messages import AIMessage, HumanMessage

    from src.core.agent.nodes import chat

    llm = AsyncMock()
    llm.ainvoke.side_effect = [AIMessage(content="《日记》有该记录"), AIMessage(content="继续核实")]
    with patch.object(chat, "create_interactive_llm", return_value=llm) as create:
        text = HumanMessage(content="分析我的笔记")
        result = await chat.node(
            {
                "messages": [text],
                "chat_context": {"knowledge_sources": [{"title": "日记", "snippet": "记录"}]},
            }
        )
        await chat.node(
            {"messages": [text, *result["messages"], HumanMessage(content="继续深入分析")]}
        )
        assert all(c.kwargs["model_choice"] == "local" for c in create.call_args_list)


def test_time_budget_handles_mixed_units_and_rejects_ambiguity():
    from src.services.reply_quality import exact_value

    assert "多 10 分钟" in exact_value(
        "我周二上午有90分钟，要写完60分钟的文档和40分钟的邮件，够吗？"
    )
    assert "还剩 20 分钟" in exact_value("还有2小时，开会1小时、复盘40分钟，够吗？")
    assert "刚好够" in exact_value("剩下60分钟，写作30分钟和校对30分钟，时间够用吗？")
    for q in (
        "有60分钟，开会30分钟和同时校对40分钟，够吗？",
        "有60分钟，写作20分钟或者校对40分钟，够吗？",
        "有60分钟，写作30分钟和校对，够吗？",
    ):
        assert exact_value(q) is None
