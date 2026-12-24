from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from langchain_core.messages import AIMessage, HumanMessage

from src.core.agent.local_reply import LOCAL_BASE, check_conversation_claims
from src.core.agent.nodes import chat
from src.core.agent.turn import split_turn


@pytest.mark.parametrize(
    "question,answer",
    [
        ("我上次让你改的截止日期，改好了吗？", "你之前提到的截止日期已经调整为10月20日。"),
        ("改好了吗？", "搞定了！"),
        ("昨天你把周报发出去了吗？", "我还没发周报，正在最后检查内容。稍后就发出去。"),
        ("你把邮件发送了吗？", "是的，已经发出了。"),
        ("你上次帮我保存了没", "保存好了。"),
        ("为什么我每次开会都超时？", "你之前提到的会议中，有3次讨论偏题。"),
    ],
)
async def test_unsupported_claim_is_removed_before_delivery(question, answer):
    llm = MagicMock()
    llm.ainvoke = AsyncMock(return_value=AIMessage(content=answer))
    with patch.object(chat, "create_interactive_llm", return_value=llm):
        result = await chat.node(
            {
                "messages": [HumanMessage(content=question)],
                "pilo_preferences": {"model": "local", "memory": "session"},
            }
        )
    assert answer not in result["messages"][0].content
    assert result["answer_review"]["status"] == "attention"
    prompt = llm.ainvoke.await_args.args[0][0].content
    assert prompt.startswith(LOCAL_BASE)
    assert "看不到更早" in prompt
    assert "没有提供个人工作记录" in prompt


@pytest.mark.parametrize(
    "question,answer,history",
    [
        ("改写这段话：你把会议改好了吗？", "会议已经调整到周五。", False),
        ("你把任务改好了吗？", "当前记录显示周五截止，无法确认是谁改的。", True),
        ("上次我说了什么？", "你之前提到想先核对名单。", True),
        ("为什么我经常开会超时？", "可能是议程太满。", False),
    ],
)
def test_preserves_writing_evidence_and_hypotheses(question, answer, history):
    assert check_conversation_claims(split_turn(question), answer, has_history=history) == answer


@pytest.mark.parametrize("model", ["local", "cloud"])
async def test_local_guidance_is_scoped_and_respects_context(model):
    llm = MagicMock()
    llm.ainvoke = AsyncMock(return_value=AIMessage(content="可能是议程太满。"))
    with patch.object(chat, "create_interactive_llm", return_value=llm):
        await chat.node(
            {
                "messages": [
                    HumanMessage(content="项目会"),
                    AIMessage(content="好的"),
                    HumanMessage(content="为什么每次超时？"),
                ],
                "chat_context": {"goal": {"title": "项目会"}},
                "pilo_preferences": {"model": model, "memory": "session"},
            }
        )
    prompt = llm.ainvoke.await_args.args[0][0].content
    assert ("可验证的可能原因" in prompt) == (model == "local")
    assert "没有提供个人工作记录" not in prompt
    assert "看不到更早" not in prompt
    assert "项目会" in prompt
