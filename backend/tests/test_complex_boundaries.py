from datetime import date
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from src.core.agent_v2.complex_intent import fallback_decomposition
from src.core.agent_v2.drafting import compose
from src.core.agent_v2.investigator import (
    build_tool_input,
    deterministic_next_action,
    initial_investigation_state,
    observe,
    safe_state_summary,
)
from src.core.agent_v2.planner import parse_constraints
from src.core.agent_v2.schemas import InvestigationState
from src.services.agent_schedule import build_reschedule_preview


def test_repeated_tools_keep_distinct_evidence_and_outputs_after_restart():
    text = "先检索验收笔记，再检索预算资料，然后写一封邮件，最后生成报告"
    intent = fallback_decomposition(text)
    state = initial_investigation_state(text)
    state.subgoals = intent.model_dump()["steps"]
    state.constraints = intent.constraints
    observe(state, "context.load", {})
    for topic in ("验收", "预算"):
        tool = deterministic_next_action(state).tool_name
        assert tool == "knowledge.search"
        assert build_tool_input(tool, state, goal_id=None)["query"] == topic
        observe(state, tool, {"query": topic, "results": [{"title": topic, "snippet": "片段"}]})
        state = InvestigationState.model_validate_json(state.model_dump_json())
    for fmt in ("email", "report"):
        tool = deterministic_next_action(state).tool_name
        assert tool == "documents.draft"
        payload = build_tool_input(tool, state, goal_id=None)
        assert payload["format"] == fmt
        assert [s["title"] for s in payload["evidence"]["results"]] == ["验收", "预算"]
        observe(
            state, tool, {"format": fmt, "body": fmt, "title": fmt, "evidence": [{"secret": "raw"}]}
        )
    summary = safe_state_summary(state)
    assert [draft["body"] for draft in summary["drafts"]] == ["email", "report"]
    assert "secret" not in str(summary)
    assert deterministic_next_action(state).action == "finish"


@pytest.mark.parametrize(
    "body,sources",
    [
        ("项目清单已发送，请确认收件。", [1]),
        ("项目清单需要在12月25日交付。", [1]),
        ("请确认项目清单的最新状态。", [9]),
        ("完全无关的其他事项，请尽快处理。", [1]),
    ],
)
async def test_reviewer_rejects_invalid_draft(body, sources):
    import json

    response = SimpleNamespace(content=json.dumps({"body": body, "sources": sources}))
    llm = SimpleNamespace(ainvoke=AsyncMock(return_value=response))
    with patch("src.core.agent_v2.drafting.create_json_llm", return_value=llm):
        text, tokens = await compose("写邮件", "email", ["《项目清单》待确认"], "安全草稿")
    assert text == "安全草稿" and tokens > 0


def test_target_date_and_existing_workload_are_respected():
    today = date(2026, 12, 17)
    task = {
        "id": "t",
        "title": "验收",
        "goal_id": "g",
        "status": "pending",
        "priority": "high",
        "estimated_minutes": 50,
        "date": "2026-12-15",
    }
    context = {
        "goals": [{"id": "g", "title": "项目", "daily_hours": 1}],
        "tasks": [task, dict(task, id="busy", date="2026-12-21")],
    }

    def preview(target, excluded=None):
        return build_reschedule_preview(
            context, today=today, target_range=target, excluded_weekdays=excluded
        )

    assert preview("下周").operations[0].after == "2026-12-22"
    assert preview("下周一").warnings
    assert preview("后天").operations[0].after == "2026-12-19"
    assert not preview("后天", [5]).operations
    assert not preview("2026-12-10").operations
    assert parse_constraints("避开周三和周末，周末不排")["excluded_weekdays"] == [2, 5, 6]
    assert (
        fallback_decomposition("先分析进度，再把逾期任务安排到下周三，明天写邮件").constraints[
            "schedule"
        ]
        == "下周三"
    )


def test_literal_query_wins_over_verbose_planner_objective():
    text = "先检索星河验收笔记，再写一封催办邮件"
    state = initial_investigation_state(text)
    state.subgoals = fallback_decomposition(text).model_dump()["steps"]
    state.subgoals[0]["objective"] = "检索“星河验收笔记”文档，获取其内容作为催办邮件的依据"
    observe(state, "context.load", {})
    assert build_tool_input("knowledge.search", state, goal_id=None)["query"] == "星河验收"


def test_wider_search_is_not_used_as_direct_document_evidence():
    text = "先检索星河验收笔记，再写一封催办邮件"
    state = initial_investigation_state(text)
    state.subgoals = fallback_decomposition(text).model_dump()["steps"]
    observe(state, "context.load", {})
    observe(
        state,
        "knowledge.search",
        {
            "query": "星河验收",
            "broadened_query": "星河",
            "results": [{"title": "星河活动", "snippet": "无关活动"}],
        },
    )
    assert not build_tool_input("documents.draft", state, goal_id=None)["evidence"]["results"]
    assert "未找到" in safe_state_summary(state)["findings"][0]


async def test_draft_rejects_unverified_completion():
    response = SimpleNamespace(
        content='{"body":"项目清单显示本轮接口已验收，请知悉。","sources":[1]}'
    )
    with patch(
        "src.core.agent_v2.drafting.create_json_llm",
        return_value=SimpleNamespace(ainvoke=AsyncMock(return_value=response)),
    ):
        text, _ = await compose("写邮件", "email", ["《项目清单》尚待验收"], "待核实")
    assert text == "待核实"
