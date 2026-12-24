import pytest
from langchain_core.messages import AIMessage, HumanMessage

from src.services.answer_review import check, current_answer

SOURCES = {
    "knowledge_sources": [
        {"id": "a", "title": "计划", "snippet": "6月1日交付，预算120万元"},
        {"id": "b", "title": "纪要", "snippet": "6月2日确认"},
    ]
}
Q = "对照我的资料，比较两份文档"


@pytest.mark.parametrize(
    "text",
    [
        "《不存在》要求交付。",
        "《计划》6月2日交付。",
        "《计划》预算20万元。",
        "《计划》预算130万元。",
    ],
)
def test_unsupported_citations(text):
    result, report = check(text, Q, SOURCES)
    assert text not in result and report["status"] == "attention"
    assert "120万元" not in str(report)


def test_consistency():
    text = "《计划》6月1日交付，预算120万元。《纪要》6月2日确认。"
    assert check(text, Q, SOURCES)[0] == text
    assert check(text, Q, SOURCES)[1]["status"] == "checked"
    assert (
        "只检索到一份" in check(text, Q, {"knowledge_sources": SOURCES["knowledge_sources"][:1]})[0]
    )
    assert "没有检索到" in check(text, Q, {})[0]
    assert check(text, "翻译我的资料", {})[0] == text
    assert check("你好", "你好", {})[1]["status"] == "skipped"
    assert (
        "还有 2 项"
        in check(
            "今天还剩 8 项",
            "还剩多少",
            {"today_tasks": {"available": True, "remaining": 2, "completed": 3}},
        )[0]
    )


def test_no_previous_answer():
    turns = [AIMessage(content="旧内容"), HumanMessage(content="新问题")]
    assert not current_answer(turns, "a", "a")
    turns.append(AIMessage(content="新回复"))
    assert not current_answer(turns, "a", "b")
    assert current_answer(turns, "a", "a") == "新回复"


async def test_model_response_is_checked_before_history():
    from unittest.mock import AsyncMock, patch

    from src.core.agent.nodes.chat import node

    llm = AsyncMock()
    llm.ainvoke.return_value = AIMessage(content="《计划》6月2日交付。")
    with patch("src.core.agent.nodes.chat.create_interactive_llm", return_value=llm):
        result = await node({"messages": [HumanMessage(content=Q)], "chat_context": SOURCES})
    assert result["answer_review"]["status"] == "attention"
    assert "6月2日" not in result["messages"][0].content
    assert llm.ainvoke.await_count == 1


def test_preserve_verified_sentence_and_separate_attribution():
    result, review = check(
        "《计划》预算120万元。《计划》6月2日交付，《纪要》6月1日确认。", Q, SOURCES
    )
    assert "预算120万元" in result and "6月" not in result
    assert review["status"] == "attention"


def test_detect_status_reversal():
    sources = {"knowledge_sources": [{"title": "合同", "snippet": "尚未签署，已付款。"}]}
    for claim in ("已签署", "未付款"):
        result, report = check(f"《合同》{claim}。", "根据我的资料核对合同", sources)
        assert claim not in result and report["status"] == "attention"
