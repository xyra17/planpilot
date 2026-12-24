"""Execute a resolved turn. Keep durable runs separate from conversational replies."""

from __future__ import annotations

import json
import logging
import re
import time
import uuid
from datetime import timedelta

from langchain_core.messages import HumanMessage
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.core.agent.chat_history import scoped_messages
from src.core.agent.routing import TurnPlan
from src.core.agent_v2.complex_intent import decompose
from src.core.agent_v2.schemas import NeedFrame
from src.core.time import local_date_for_timezone
from src.models import Goal, User
from src.services import chat_policy, today_chat

logger = logging.getLogger(__name__)


def event(name: str, payload: dict) -> dict:
    return {"event": name, "data": json.dumps(payload, ensure_ascii=False)}


async def dispatch_run(db: AsyncSession, user_id: str, body, frame: NeedFrame, turn_id: str, *, model_choice="auto"):
    from src.core.agent_v2.orchestrator import create_run, run_detail
    from src.tasks.agent_runs import dispatch_agent_run

    intent = frame.action_intent
    trace = {
        "conversation_turn_id": turn_id,
        "need_frame": frame.model_dump(mode="json"),
        "source": "pilo",
        "model_choice": model_choice,
        "session_id": getattr(body, "session_id", None),
        "focus_goal_id": body.goal_id,
    }
    options = {}
    if intent:
        trace["action_intent"] = intent.model_dump(mode="json")
        options = {"action_intent": intent, "deterministic_plan_only": True}
    yield event(
        "action_start", {"capability": intent.capability if intent else "learning_investigation"}
    )
    run = await create_run(
        db,
        user_id=user_id,
        request=str(intent.constraints.get("resolved_request") or body.message)
        if intent
        else body.message,
        goal_id=intent.goal_id if intent else body.goal_id,
        step_budget=10 if intent else 12,
        token_budget=20000 if intent else 30000,
        auto_advance=False,
        run_kind="user" if intent else "investigation",
        conversation_turn_id=turn_id,
        trace_context=trace,
        **options,
    )
    try:
        dispatch_agent_run(run.id, user_id)
    except Exception:
        logger.exception("action_agent_dispatch_failed run_id=%s; recovery will retry", run.id)
    yield event("action_run", await run_detail(db, user_id, run.id))


async def dispatch_complex_run(
    db: AsyncSession, user_id: str, body, frame: NeedFrame, turn_id: str, *, model_choice="auto"):
    """Decompose first, then hand the bounded objective to the Agent loop."""
    from src.core.agent_v2.model_scope import model_scope
    from src.core.agent_v2.orchestrator import create_run, run_detail
    from src.tasks.agent_runs import dispatch_agent_run

    with model_scope(model_choice):
        decomposition = await decompose(body.message)
    steps = [item.model_dump(mode="json") for item in decomposition.steps]
    yield event(
        "complex_plan",
        {
            "objective": decomposition.objective,
            "steps": steps,
            "requires_confirmation": decomposition.requires_confirmation,
            "confirmation_label": "需确认" if decomposition.requires_confirmation else "无需确认",
        },
    )
    trace = {
        "conversation_turn_id": turn_id,
        "need_frame": frame.model_dump(mode="json"),
        "model_choice": model_choice,
        "session_id": getattr(body, "session_id", None),
        "focus_goal_id": body.goal_id,
        "complex_intent": decomposition.model_dump(mode="json"),
        "constraints": decomposition.constraints,
        "source": "pilo",
    }
    request = body.message
    run = await create_run(
        db,
        user_id=user_id,
        request=request,
        goal_id=body.goal_id,
        step_budget=min(20, max(10, len(steps) * 3)),
        token_budget=40000,
        auto_advance=False,
        run_kind="investigation",
        conversation_turn_id=turn_id,
        trace_context=trace,
    )
    try:
        dispatch_agent_run(run.id, user_id)
    except Exception:
        logger.exception("complex_agent_dispatch_failed run_id=%s", run.id)
    yield event("action_start", {"capability": "complex_orchestration"})
    yield event("action_run", await run_detail(db, user_id, run.id))


async def _find_active_goal(db: AsyncSession, user_id: str):
    result = await db.execute(
        select(Goal).where(Goal.user_id == user_id, Goal.status == "active").limit(2)
    )
    goals = result.scalars().all()
    return goals[0] if len(goals) == 1 else None


async def _create_goal_plan_action(
    db: AsyncSession,
    user: User,
    message: str,
    structured: dict,
    conversation_turn_id: str,
    need_frame: dict,
) -> dict:
    from src.services.proposal_service import (
        ProposalCreate,
        convert_insight_to_action_run,
        create_proposal,
    )

    today = local_date_for_timezone(user.timezone)
    total_weeks = max(1, min(int(structured.get("total_weeks") or 4), 260))
    weekly_hours = max(0.5, min(float(structured.get("weekly_hours") or 7), 84))
    plan_summary = str(structured.get("plan_summary") or message[:80]).strip()
    goal_id = str(uuid.uuid4())
    goal_snapshot = {
        "id": goal_id,
        "type": "skill",
        "title": plan_summary[:20] or "目标",
        "deadline": (today + timedelta(weeks=total_weeks)).isoformat(),
        "daily_hours": max(0.5, min(round(weekly_hours / 7, 1), 12)),
        "current_level": "beginner",
        "status": "active",
        "meta": {"plan_summary": plan_summary, "phases": structured.get("phases", [])},
        "version": 1,
    }
    sample_tasks = list(structured.get("sample_tasks") or [])[:30]
    if not sample_tasks:
        sample_tasks = [
            {"title": f"{phase['name']}：{str(phase.get('focus', ''))[:20]}", "estimated_mins": 60}
            for phase in list(structured.get("phases") or [])[:12]
        ]
    tasks = [
        {
            "id": str(uuid.uuid4()),
            "goal_id": goal_id,
            "title": str(item.get("title") or f"任务 {index + 1}")[:200],
            "description": None,
            "estimated_mins": max(5, min(int(item.get("estimated_mins") or 30), 480)),
            "status": "pending",
            "priority": "medium",
            "scheduled_date": (today + timedelta(days=index)).isoformat(),
            "mastery_level": "unknown",
            "type": str(item.get("type") or "study"),
            "kb_refs": [],
            "version": 1,
        }
        for index, item in enumerate(sample_tasks)
    ]
    proposal = await create_proposal(
        user.id,
        ProposalCreate(
            proposal_type="GOAL_PLAN_CREATE",
            title=f"创建目标“{goal_snapshot['title']}”",
            summary=plan_summary,
            reasoning=["这是根据本轮目标描述生成的计划草案，执行前需要确认具体目标与任务。"],
            proposed_changes={"goal": goal_snapshot, "tasks": tasks},
            confidence=0.9,
        ),
        db,
        source="ai_agent",
    )
    return await convert_insight_to_action_run(
        user.id,
        str(proposal["id"]),
        db,
        conversation_turn_id=conversation_turn_id,
        need_frame=need_frame,
    )


async def _create_checkin_action(
    db: AsyncSession,
    user: User,
    goal_id: str,
    text: str,
    rate: float,
    conversation_turn_id: str,
    need_frame: dict,
) -> dict:
    from src.services.proposal_service import (
        ProposalCreate,
        convert_insight_to_action_run,
        create_proposal,
    )

    checkin_date = local_date_for_timezone(user.timezone).isoformat()
    proposal = await create_proposal(
        user.id,
        ProposalCreate(
            goal_id=goal_id,
            proposal_type="CHECKIN_RECORD",
            title="确认本次任务打卡",
            summary=f"Pilo 从你的描述中推断本次完成度约为 {round(rate * 100)}%。",
            reasoning=["自然语言完成度可能存在理解偏差，因此记录前需要你确认。"],
            proposed_changes={
                "goal_id": goal_id,
                "date": checkin_date,
                "natural_text": text,
                "completion_rate": rate,
            },
            confidence=0.75,
        ),
        db,
        source="ai_agent",
    )
    return await convert_insight_to_action_run(
        user.id,
        str(proposal["id"]),
        db,
        conversation_turn_id=conversation_turn_id,
        need_frame=need_frame,
    )


async def graph_reply(
    db,
    current_user: User,
    body,
    plan: TurnPlan,
    need_frame: NeedFrame,
    config,
    conversation_turn_id: str,
    stream_started: float,
):
    from src.core.agent.graph import get_agent

    agent = await get_agent()
    first_token_logged = False
    preferences = plan.preferences
    memory = preferences.get("memory", "personal")
    instruction = plan.turn.instruction
    state_input = {
        "messages": [HumanMessage(content=body.message, additional_kwargs={"conversation_goal": body.goal_id})],
        "answer_review": None,
        "actual_context_trace": {},
        "user_id": current_user.id,
        "goal_id": body.goal_id,
        "structured_output": None,
        "review_focus": None,
        "checkin_rate": None,
        "checkin_text": None,
        "pilo_preferences": preferences,
        "conversation_turn_id": conversation_turn_id,
        "need_frame": need_frame.model_dump(mode="json"),
    }

    from src.services.chat_context import build_chat_context

    fast_intent = plan.graph_route if plan.graph_route != "chat" else None
    state_input["turn_route"] = fast_intent or "chat"
    topic = plan.turn.command
    if (
        not fast_intent
        and not body.source_type
        and not plan.turn.material
        and preferences.get("followContext", True)
        and chat_policy.FOLLOW.fullmatch(topic.strip())
    ):
        previous = await agent.aget_state(config)
        if previous.values.get("goal_id") == body.goal_id:
            prior = [
                str(m.content)
                for m in scoped_messages(previous.values.get("messages", []), body.goal_id, True)
                if getattr(m, "type", "") == "human"
            ]
            topic = chat_policy.topic(body.message, prior)
    casual = (
        not body.goal_id
        and not body.source_type
        and re.fullmatch(
            r"(?:你好呀?|您好|在吗|谢谢你?|早上好|晚安|嗨|哈喽|hello|hi)[！!？?。 ]*",
            body.message.strip(),
            re.I,
        )
    )
    pasted = (
        bool(plan.turn.material or plan.turn.writing)
        and not body.source_type
        and not re.search(
            "我的资料|我的笔记|我上传|知识库|我的项目|我的任务|检索资料|这份文档|根据文档|对照文档",
            instruction,
        )
    )
    from src.services.reply_quality import exact_value

    standalone = not body.source_type and not body.goal_id and (
        exact_value(body.message) is not None
        or (re.match(r"^(?:请)?(?:什么是|解释一下|介绍一下)", body.message.strip())
            and not re.search("我的|笔记|资料|项目|任务|文档|知识库|上传|上次|刚才|根据|结合", body.message))
    )
    if fast_intent in {"goal_setup", "checkin", "verification"} or casual or pasted or standalone:
        chat_context: dict = {}
        context_meta = {
            "latency_ms": 0.0,
            "quality": "not_required",
            "memory_count": 0,
            "knowledge_count": 0,
        }
    else:
        yield {"event": "context_start", "data": "{}"}
        from src.core.agent_v2.model_scope import model_scope

        with model_scope(preferences.get("model", "auto")):
            chat_context, context_meta = await build_chat_context(
                user_id=current_user.id,
                goal_id=body.goal_id,
                memory=memory,
                reasoning=preferences.get("reasoning", "auto"),
                message=body.message
                if body.source_type
                else (instruction if topic == plan.turn.command else f"{topic}\n{instruction}"),
                source_id=body.source_id if body.source_type == "note" else None,
                source_version=body.source_version,
            )
    if (
        not body.source_type
        and not fast_intent
        and not plan.turn.writing
        and not plan.turn.material
    ):
        if (
            not body.goal_id
            and chat_policy.wants_today(topic)
            and (
                memory == "personal"
                or today_chat.needs_tasks(topic)
                or today_chat.daily_query(topic)
            )
        ):
            chat_context["today_tasks"] = await today_chat.snapshot(db, current_user)
        if chat_policy.review_question(topic) or (
            memory == "personal" and chat_policy.TIRED.search(topic)
        ):
            try:
                chat_context["work_period"] = await chat_policy.work_evidence(
                    db, current_user, topic, body.goal_id
                )
            except Exception as exc:
                logger.warning("chat_work_period_failed error_type=%s", type(exc).__name__)
                chat_context["work_period"] = {"unavailable": True}
    state_input["chat_context"] = chat_context
    yield {
        "event": "context_ready",
        "data": json.dumps(context_meta, ensure_ascii=False),
    }
    source_refs = []
    goal_source = chat_context.get("goal")
    if body.goal_id and isinstance(goal_source, dict) and goal_source.get("title"):
        source_refs.append(
            {
                "id": body.goal_id,
                "title": goal_source["title"],
                "citation": f"目标：《{goal_source['title']}》",
                "source_type": "goal",
                "source_role": "user_intent_contract",
                "intent_version": goal_source.get("intent_version"),
            }
        )
    source_refs.extend(
        [
            {
                key: source.get(key)
                for key in (
                    "id",
                    "title",
                    "citation",
                    "source_type",
                    "source_role",
                    "chunk_index",
                    "snippet",
                    "content_version",
                )
                if source.get(key) is not None
            }
            for source in (chat_context.get("knowledge_sources") or [])
        ]
    )
    if source_refs:
        yield {
            "event": "sources",
            "data": json.dumps({"sources": source_refs}, ensure_ascii=False),
        }

    from src.core.agent.nodes.chat import sanitize_user_visible_text

    async for signal in agent.astream_events(state_input, config=config, version="v2"):
        kind = signal["event"]

        if kind == "on_custom_event" and signal.get("name") == "memory_used":
            yield {"event": "memory_used", "data": json.dumps(signal["data"])}
        elif kind == "on_chat_model_stream":
            node = signal.get("metadata", {}).get("langgraph_node", "")
            if node not in ("setup_goal", "chat", "checkin", "verify"):
                continue
            chunk = signal["data"].get("chunk")
            text = chunk.content if chunk and hasattr(chunk, "content") else ""
            if text:
                if not first_token_logged:
                    first_token_logged = True
                    logger.info(
                        "agent_stream_first_token latency_ms=%.1f context_latency_ms=%.1f",
                        (time.monotonic() - stream_started) * 1000,
                        context_meta["latency_ms"],
                    )
                # The final graph message is emitted after deterministic
                # privacy and non-writing output contracts have run.
                # Action status continues to use its independent SSE path.

        elif kind == "on_tool_start":
            yield {
                "event": "tool_start",
                "data": json.dumps({"tool": signal.get("name", "")}),
            }

        elif kind == "on_tool_end":
            yield {"event": "tool_end", "data": "{}"}

    final_state = await agent.aget_state(config)
    final_messages = list(final_state.values.get("messages") or [])
    from src.services.answer_review import current_answer

    final_text = sanitize_user_visible_text(
        current_answer(
            final_messages, final_state.values.get("conversation_turn_id"), conversation_turn_id
        )
    )
    if final_state.values.get("conversation_turn_id") not in (None, conversation_turn_id):
        yield {
            "event": "error",
            "data": json.dumps({"message": "会话已收到更新的请求，请重新发送本轮问题。"}),
        }
        return
    if plan.graph_route == "goal_setup" and final_state.values.get("structured_output"):
        yield event("structured", final_state.values["structured_output"])
    if final_text:
        yield {"event": "token", "data": json.dumps({"text": final_text})}
        quality = final_state.values.get("answer_review")
        if isinstance(quality, dict) and quality.get("status") in ("attention", "checked"):
            yield {"event": "answer_review", "data": json.dumps(quality, ensure_ascii=False)}
    elif not final_state.values.get("structured_output") and not final_state.values.get(
        "checkin_text"
    ):
        yield {"event": "token", "data": json.dumps({"text": "本轮没有取得有效回复，请重试。"})}
    actual_context_trace = final_state.values.get("actual_context_trace")
    if isinstance(actual_context_trace, dict):
        yield {
            "event": "context_trace",
            "data": json.dumps(actual_context_trace, ensure_ascii=False),
        }

    # 目标计划只生成草案；实际创建统一进入 Action Run 审批链。
    if plan.graph_route == "goal_setup" and not body.goal_id:
        structured = final_state.values.get("structured_output")
        if structured:
            run_detail_payload = await _create_goal_plan_action(
                db,
                current_user,
                body.message,
                structured,
                conversation_turn_id,
                need_frame.model_dump(mode="json"),
            )
            yield {
                "event": "action_run",
                "data": json.dumps(run_detail_payload, ensure_ascii=False),
            }

    # 自然语言打卡先生成预览；确认后由统一 Executor 保存。
    checkin_rate = final_state.values.get("checkin_rate")
    checkin_text = final_state.values.get("checkin_text")
    if plan.graph_route == "checkin" and checkin_rate is not None and checkin_text == body.message:
        goal_id_for_checkin = body.goal_id or None
        if goal_id_for_checkin:
            goal_id_for_checkin = await db.scalar(
                select(Goal.id).where(
                    Goal.id == body.goal_id,
                    Goal.user_id == current_user.id,
                    Goal.status == "active",
                )
            )
        active_goal = (
            await _find_active_goal(db, current_user.id)
            if not body.goal_id and memory == "personal"
            else None
        )
        target_goal_id = goal_id_for_checkin or (active_goal.id if active_goal else None)
        if not target_goal_id:
            yield {
                "event": "token",
                "data": json.dumps(
                    {"text": "\n请先选择要打卡的事项，再发送进度。当前没有写入记录。"}
                ),
            }
        else:
            checkin_run = await _create_checkin_action(
                db,
                current_user,
                target_goal_id,
                checkin_text,
                checkin_rate,
                conversation_turn_id,
                need_frame.model_dump(mode="json"),
            )
            yield {
                "event": "action_run",
                "data": json.dumps(checkin_run, ensure_ascii=False),
            }

    logger.info(
        "agent_stream_completed latency_ms=%.1f context_latency_ms=%.1f first_token=%s",
        (time.monotonic() - stream_started) * 1000,
        context_meta["latency_ms"],
        first_token_logged,
    )
