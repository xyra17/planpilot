import uuid
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from sqlalchemy import select

from src.core.agent_v2.investigator import (
    INVESTIGATION_TOOLS,
    choose_next_action,
    initial_investigation_state,
    is_investigation_request,
    observe,
)
from src.core.agent_v2.orchestrator import (
    advance_run,
    create_run,
    run_detail,
    submit_investigation_input,
)
from src.core.agent_v2.registry import build_registry
from src.core.agent_v2.schemas import Effect
from src.models import AgentRun, Task, User


def test_investigation_router_only_matches_open_ended_diagnosis():
    assert is_investigation_request("为什么我最近总是拖延，请深入分析真正原因")
    assert is_investigation_request("综合任务、打卡和掌握度，比较几种干预方案")
    assert not is_investigation_request("把明天的数学任务改到周五")
    assert not is_investigation_request("完成任务“概率论练习”")
    assert not is_investigation_request("分析为什么延期，然后把数学任务改到周五")


def test_investigation_tools_are_side_effect_free():
    registry = build_registry()
    assert INVESTIGATION_TOOLS <= registry.names()
    assert all(
        registry.get(tool_name).effect not in {Effect.WRITE, Effect.DESTRUCTIVE, Effect.EXTERNAL}
        for tool_name in INVESTIGATION_TOOLS
    )


@pytest.mark.asyncio
async def test_invalid_model_action_falls_back_to_next_observation():
    state = initial_investigation_state("分析持续拖延的原因")
    response = SimpleNamespace(
        content='{"action":"call_tool","tool_name":"tasks.apply_changes","rationale":"x"}',
        usage_metadata={"total_tokens": 20},
    )
    llm = SimpleNamespace(ainvoke=AsyncMock(return_value=response))
    with patch("src.core.agent_v2.investigator.create_json_llm", return_value=llm):
        action, tokens, planner = await choose_next_action(state)
    assert action.tool_name == "context.load"
    assert tokens == 0
    assert planner == "fallback"


def test_observation_normalizes_legacy_percentage_completion_rate():
    state = initial_investigation_state("分析持续拖延的原因")
    observed = observe(
        state,
        "context.load",
        {
            "goals": [{"id": "g1"}],
            "tasks": [{"id": "t1"}],
            "checkins": [{"completion_rate": 80}, {"completion_rate": 60}],
        },
    )
    hypothesis = next(item for item in observed.hypotheses if item.id == "execution-gap")
    assert hypothesis.confidence == pytest.approx(0.3)
    assert hypothesis.status == "rejected"


@pytest.mark.asyncio
async def test_missing_records_waits_for_input_and_resumes_without_exposing_raw_observation(db):
    user = User(
        email=f"investigation-{uuid.uuid4().hex}@test.com",
        username=f"investigation-{uuid.uuid4().hex}",
        hashed_password="not-used",
    )
    db.add(user)
    await db.commit()
    run = await create_run(
        db,
        user_id=user.id,
        request="深入分析为什么最近总是拖延",
        goal_id=None,
        step_budget=3,
        token_budget=20_000,
        run_kind="investigation",
        auto_advance=False,
    )
    assert run.step_budget == 12
    with (
        patch(
            "src.core.agent_v2.investigator.create_json_llm",
            side_effect=RuntimeError("deterministic test"),
        ),
        patch(
            "src.core.agent_v2.subagents.create_json_llm",
            side_effect=RuntimeError("deterministic test"),
        ),
    ):
        waiting = await advance_run(db, user_id=user.id, run_id=run.id)
    assert waiting.status == "waiting_input"
    detail = await run_detail(db, user.id, run.id)
    assert detail["investigation"]["pending_question"]
    assert detail["investigation"].get("observations") is None
    assert detail["steps"][0]["input"] is None
    assert detail["steps"][0]["output"] is None

    resumed = await submit_investigation_input(
        db,
        user_id=user.id,
        run_id=run.id,
        answer="主要是线性代数目标，任务常常排得太密。",
    )
    assert resumed.status == "queued"
    assert resumed.investigation_state["phase"] == "investigating"
    assert resumed.investigation_state["clarification_answers"][-1].startswith("主要是")


@pytest.mark.asyncio
async def test_investigation_runs_dynamic_reads_then_enters_existing_approval_chain(
    client, auth, goal_id, db
):
    old_date = (date.today() - timedelta(days=4)).isoformat()
    created = await client.post(
        "/api/v1/tasks",
        headers=auth,
        json={
            "title": "调查链路逾期任务",
            "goalId": goal_id,
            "estimatedMinutes": 45,
            "date": old_date,
            "priority": "high",
        },
    )
    assert created.status_code == 201, created.text
    task_id = created.json()["id"]
    response = await client.post(
        "/api/v2/agent/runs",
        headers=auth,
        json={
            "request": "深入分析为什么我最近总是延期，并比较不同干预方案",
            "goal_id": goal_id,
            "mode": "investigation",
        },
    )
    assert response.status_code == 201, response.text
    run_id = response.json()["id"]
    stored = (await db.execute(select(AgentRun).where(AgentRun.id == run_id))).scalar_one()

    with (
        patch(
            "src.core.agent_v2.investigator.create_json_llm",
            side_effect=RuntimeError("deterministic test"),
        ),
        patch(
            "src.core.agent_v2.subagents.create_json_llm",
            side_effect=RuntimeError("deterministic test"),
        ),
    ):
        await advance_run(db, user_id=stored.user_id, run_id=run_id)

    detail = (await client.get(f"/api/v2/agent/runs/{run_id}", headers=auth)).json()
    assert detail["run_kind"] == "investigation"
    assert detail["status"] == "waiting_approval"
    assert detail["investigation"]["phase"] == "proposal"
    investigation_tools = [
        step["tool_name"] for step in detail["steps"] if step["plan_version"] == 0
    ]
    assert investigation_tools == [
        "context.load",
        "learning.patterns.load",
        "mastery.gaps.analyze",
        "goal.conflicts.analyze",
        "schedule.simulate",
    ]
    assert len(investigation_tools) == len(set(investigation_tools))
    approval = detail["approvals"][0]
    assert any(item["entity_id"] == task_id for item in approval["change_set"]["operations"])
    task_before = await db.get(Task, task_id)
    assert task_before is not None and task_before.scheduled_date == old_date


@pytest.mark.asyncio
async def test_pilo_stream_routes_open_diagnosis_to_durable_investigation_run(
    client, auth, goal_id
):
    run = SimpleNamespace(id="pilo-investigation-run")
    detail = {
        "id": run.id,
        "status": "queued",
        "run_kind": "investigation",
        "steps": [],
        "approvals": [],
        "events": [],
    }
    with (
        patch(
            "src.core.agent_v2.orchestrator.create_run",
            new=AsyncMock(return_value=run),
        ) as create,
        patch(
            "src.core.agent_v2.orchestrator.run_detail",
            new=AsyncMock(return_value=detail),
        ),
        patch("src.tasks.agent_runs.dispatch_agent_run") as dispatch,
    ):
        response = await client.post(
            "/api/v1/agent/stream",
            headers=auth,
            json={
                "message": "为什么我的学习计划总是持续延期？请深入分析真正原因",
                "goal_id": goal_id,
                "session_id": "pilo-investigation-session",
            },
        )
    assert response.status_code == 200
    assert "event: action_run" in response.text
    assert "learning_investigation" in response.text
    assert create.call_args.kwargs["run_kind"] == "investigation"
    assert create.call_args.kwargs["conversation_turn_id"]
    dispatch.assert_called_once_with(run.id, create.call_args.kwargs["user_id"])


@pytest.mark.asyncio
@pytest.mark.parametrize("overdue", [False, True])
async def test_complex_local_run_preserves_draft_and_only_previews_overdue(
    db, client, auth, goal_id, overdue
):
    from src.core.agent_v2.complex_intent import fallback_decomposition
    from src.core.agent_v2.model_scope import local_only
    from src.models import Goal

    goal = await db.get(Goal, goal_id)
    if overdue:
        created = await client.post(
            "/api/v1/tasks",
            headers=auth,
            json={
                "title": "确认验收范围",
                "goalId": goal_id,
                "estimatedMinutes": 30,
                "date": (date.today() - timedelta(days=3)).isoformat(),
                "priority": "high",
            },
        )
        assert created.status_code == 201
    request = "先查项目风险，再检索验收笔记，把逾期任务重新安排到明天，最后写一封催办邮件"
    intent = fallback_decomposition(request)
    run = await create_run(
        db,
        user_id=goal.user_id,
        goal_id=goal_id,
        request=request,
        step_budget=12,
        token_budget=40000,
        run_kind="investigation",
        auto_advance=False,
        trace_context={"model_choice": "local", "complex_intent": intent.model_dump()},
    )
    with (
        patch(
            "src.core.llm_router.create_interactive_llm", side_effect=RuntimeError("offline")
        ) as local,
        patch("src.core.llm_router.create_structured_routine_llm") as cloud,
        patch(
            "src.core.agent_v2.registry.retrieval_service.search",
            new=AsyncMock(
                return_value=[
                    SimpleNamespace(
                        to_dict=lambda: {
                            "id": "doc",
                            "title": "验收清单",
                            "snippet": "核实交付范围",
                        }
                    )
                ]
            ),
        ) as search,
    ):
        await advance_run(db, user_id=goal.user_id, run_id=run.id)
    assert search.await_args.kwargs["query"] == "验收"
    cloud.assert_not_called()
    assert local.called and all(
        call.kwargs["model_choice"] == "local" for call in local.call_args_list
    )
    assert not local_only.get()
    detail = await run_detail(db, goal.user_id, run.id)
    state = detail["investigation"]
    assert state["attempted_tools"] == [
        "context.load",
        "goal.conflicts.analyze",
        "knowledge.search",
        "schedule.simulate",
        "documents.draft",
    ]
    assert "核实交付范围" in state["draft"]["body"]
    assert "observations" not in state and "evidence" not in state["draft"]
    if overdue:
        assert detail["status"] == "waiting_approval"
        operation = detail["approvals"][0]["change_set"]["operations"][0]
        assert operation["after"] == (date.today() + timedelta(days=1)).isoformat()
        assert (await db.get(Task, created.json()["id"])).scheduled_date == operation["before"]
    else:
        assert detail["status"] == "completed" and not detail["approvals"]
        assert "没有逾期任务，已跳过重排。" in state["findings"]


def test_short_composite_respects_user_scope_and_quoted_material():
    from src.core.agent.routing import route_turn

    request = "先检索验收笔记，再写一封催办邮件"
    assert route_turn(request, {"model": "local"}).route == "complex"
    assert route_turn(request, {"autonomy": "answer"}).route == "chat"
    assert route_turn("请翻译：" + request, {}).route == "chat"
    assert route_turn(f"创建任务“{request}”", {}).route != "complex"


async def test_invalid_dependencies_and_premature_finish_fall_back():
    from src.core.agent_v2.complex_intent import decompose

    request = "先检索验收笔记，再写一封催办邮件"
    response = SimpleNamespace(
        content='{"objective":"验收","steps":[{"id":"aa","objective":"检索","capability":"search","depends_on":["bb"]},{"id":"bb","objective":"邮件","capability":"draft","depends_on":["aa"]}]}'
    )
    model = SimpleNamespace(ainvoke=AsyncMock(return_value=response))
    with patch("src.core.agent_v2.complex_intent.create_json_llm", return_value=model):
        intent = await decompose(request)
    assert intent.steps[0].id == "step-1"
    state = initial_investigation_state(request)
    state.subgoals = intent.model_dump()["steps"]
    observe(state, "context.load", {"tasks": []})
    response.content = '{"action":"finish","rationale":"已执行"}'
    with patch("src.core.agent_v2.investigator.create_json_llm", return_value=model):
        action, _, planner = await choose_next_action(state)
    assert planner == "fallback" and action.tool_name == "knowledge.search"
