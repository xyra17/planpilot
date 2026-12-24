import hashlib
import json
import logging
import math
import re
import time
import uuid
from datetime import date, timedelta
from typing import Literal

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from langchain_core.messages import AIMessage, HumanMessage
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sse_starlette.sse import EventSourceResponse

from src.core.agent.conversation import dispatch_complex_run, dispatch_run, event, graph_reply
from src.core.agent.dispatch import action_clarification, discard_pending, resolve_need_frame
from src.core.agent.preferences import PiloPreferences, direct_style
from src.core.agent.routing import route_turn
from src.core.llm_quality import compact_text
from src.core.llm_router import (
    ainvoke_structured_checked,
    create_critical_llm,
    create_interactive_llm,
    require_json_array,
    require_json_object,
)
from src.core.plan_v2 import (
    PlanV2,
)
from src.core.plan_v2 import (
    apply_edit as apply_plan_v2_edit,
)
from src.core.plan_v2 import (
    diagnosis as build_plan_v2_diagnosis,
)
from src.core.plan_v2 import (
    quality_report as plan_v2_quality_report,
)
from src.core.plan_v2 import (
    safe_fallback as plan_v2_fallback,
)
from src.core.plan_v2 import (
    validate_plan as validate_plan_v2,
)
from src.core.time import local_date_for_timezone, utc_now
from src.database import get_db
from src.deps import get_current_user
from src.events.publisher import emit
from src.intelligence.decision_context import DecisionContextBuilder
from src.intelligence.knowledge_graph import KnowledgeGraphService
from src.models import (
    CheckinRecord,
    CoachPreference,
    DailyBriefCache,
    Goal,
    KnowledgeChunk,
    KnowledgeItem,
    KnowledgeItemGoalLink,
    LearningEvent,
    Plan,
    Task,
    TaskMasteryRecord,
    User,
)
from src.services import today_chat
from src.services.meeting_actions import ConfirmMeetingActions
from src.services.plan_v2_rollout import assignment as plan_v2_assignment
from src.services.work_weekly_report import draft_work_weekly_report

logger = logging.getLogger(__name__)

# 内存缓存：key = "{user_id}:{task_id}"，value = 生成的验证问题
# Short-lived per-process context for the answer turn.  The response also
# carries the same provenance so the client can explain what is (and is not)
# being assessed.  This is deliberately not a source of truth.
_verify_cache: dict[str, dict] = {}

router = APIRouter(prefix="/api/v1/agent", tags=["agent"])


# ── Stream ────────────────────────────────────────────────────


PiloPreferencesRequest = PiloPreferences


class StreamRequest(BaseModel):
    message: str
    goal_id: str | None = None
    session_id: str
    preview_run_id: str | None = None
    preview_hash: str | None = None
    review_turn: str | None = None
    pilo_preferences: PiloPreferencesRequest | None = None
    source_type: str | None = None
    source_id: str | None = None
    source_version: int | None = None
    report_kind: Literal["weekly_work"] | None = None


class ConfirmRequest(BaseModel):
    session_id: str
    confirmed: bool


def _cosine_sim(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(x * x for x in b))
    if na == 0 or nb == 0:
        return 0.0
    return dot / (na * nb)


async def _get_embedding(text: str) -> list[float] | None:
    try:
        from src.core.embedding import embed_text

        return await embed_text(text)
    except Exception as exc:
        logger.warning("任务知识匹配的语义向量生成失败，降级为关键词检索: %s", type(exc).__name__)
        return None


async def _match_kb_refs(kb_items: list, task_title: str) -> list[str]:
    """语义向量检索（有 embedding 时）+ 关键词匹配兜底。"""
    if not kb_items:
        return []

    matched_ids: set[str] = set()

    items_with_emb = [it for it in kb_items if it.embedding]
    items_no_emb = [it for it in kb_items if not it.embedding]

    if items_with_emb:
        query_emb = await _get_embedding(task_title)
        if query_emb:
            scored = [(it.id, _cosine_sim(query_emb, it.embedding)) for it in items_with_emb]
            scored.sort(key=lambda x: x[1], reverse=True)
            for item_id, score in scored[:3]:
                if score >= 0.6:
                    matched_ids.add(item_id)

    if len(matched_ids) < 3 and items_no_emb:
        title_lower = task_title.lower()
        candidates: set[str] = set()
        for w in title_lower.split():
            if len(w) >= 3:
                candidates.add(w)
        for i in range(len(title_lower) - 1):
            pair = title_lower[i : i + 2]
            if all("\u4e00" <= c <= "\u9fff" for c in pair):
                candidates.add(pair)
        if candidates:
            for item in items_no_emb:
                if len(matched_ids) >= 3:
                    break
                combined = (item.title + " " + item.content[:1000]).lower()
                if any(c in combined for c in candidates):
                    matched_ids.add(item.id)

    return list(matched_ids)[:3]


@router.post("/stream")
async def stream(
    body: StreamRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> EventSourceResponse:
    from src.core.agent.graph import get_agent

    async def generate():
        stream_started = time.monotonic()
        try:
            pref = body.pilo_preferences
            saved = await db.get(CoachPreference, current_user.id)
            base = (
                PiloPreferences.model_validate(
                    {
                        **(saved.preferences if saved else {}),
                        **(pref.model_dump(exclude_unset=True) if pref else {}),
                    }
                ).model_dump()
                if saved or pref
                else {}
            )
            plan = route_turn(
                body.message,
                base,
                goal_id=body.goal_id,
                source_type=body.source_type,
                report_kind=body.report_kind,
            )
            preferences = plan.preferences
            allow_actions = plan.actions
            config = {"configurable": {"thread_id": f"user_{current_user.id}_{body.session_id}"}}
            conversation_turn_id = str(uuid.uuid4())

            async def remember(answer, focus=None):
                """Direct replies also replace stale graph outputs and review selection."""
                try:
                    agent = await get_agent()
                    await agent.aupdate_state(
                        config,
                        {
                            "messages": [
                                HumanMessage(content=body.message, additional_kwargs={"conversation_goal": body.goal_id}),
                                AIMessage(content=answer),
                            ],
                            "goal_id": body.goal_id,
                            "user_id": current_user.id,
                            "conversation_turn_id": conversation_turn_id,
                            "chat_context": {},
                            "review_focus": focus or None,
                            "answer_review": None,
                            "actual_context_trace": {},
                            "structured_output": None,
                            "checkin_rate": None,
                            "checkin_text": None,
                            "turn_route": None,
                        },
                        as_node="chat",
                    )
                    return True
                except Exception as exc:
                    logger.warning(
                        "direct_reply_history_unavailable error_type=%s", type(exc).__name__
                    )
                    return False

            if preferences != base:
                yield {
                    "event": "turn_options",
                    "data": json.dumps(
                        {
                            "detail": preferences.get("detail", "balanced"),
                            "expandSteps": preferences.get("expandSteps", False),
                        }
                    ),
                }
            memory = preferences.get("memory", "personal")
            from src.services.chat_memory import SESSION_REPLY, suggest

            reply, suggestion = (None, None)
            if plan.route == "chat" and not body.source_type and not plan.turn.material:
                if preferences.get("learning") == "off" or (
                    saved and saved.preferences.get("learning") == "off"
                ):
                    from src.services.chat_memory import REQUEST

                    if REQUEST.match(body.message.strip()):
                        reply = "学习已关闭，未保存这条偏好。"
                else:
                    reply, suggestion = await suggest(
                        db, current_user.id, body.message, memory, body.goal_id
                    )
            if reply:
                await discard_pending(db, current_user.id, body.session_id)
                yield {"event": "token", "data": json.dumps({"text": reply})}
                if suggestion:
                    yield {"event": "memory_suggestion", "data": json.dumps(suggestion)}
                if suggestion or reply == SESSION_REPLY:
                    await remember(reply)
                yield {"event": "done", "data": "{}"}
                return
            if (body.preview_run_id and body.preview_hash and allow_actions
                and preferences.get("followContext", True) and not body.source_type
                and not plan.turn.material and not body.report_kind):
                from src.core.agent.preview_followup import follow_preview

                result = await follow_preview(db, current_user, body, allow_confirmation=preferences.get("detail") != "brief")
                if result:
                    reply, detail = result
                    yield event("token", {"text": reply})
                    if detail:
                        yield event("action_run", detail)
                    yield event("done", {})
                    return
            daily = plan.daily
            if plan.route in {"daily", "weekly"}:
                await discard_pending(db, current_user.id, body.session_id)
                yield {"event": "context_start", "data": "{}"}
                if daily:
                    data = await today_chat.snapshot(db, current_user)
                    report = direct_style(
                        today_chat.answer(data, daily), preferences, suggestion=daily == "next"
                    )
                    if (
                        data.get("available")
                        and data["remaining"]
                        and daily == "overview"
                        and preferences.get("initiative") == "proactive"
                        and preferences.get("autonomy") != "answer"
                    ):
                        report += "\n" + direct_style(
                            f"建议先做「{data['open'][0]['title']}」。",
                            preferences,
                            suggestion=True,
                        )
                else:
                    try:
                        report = await draft_work_weekly_report(
                            db,
                            current_user,
                            body.goal_id,
                            model_choice=preferences.get("model", "auto"),
                        )
                    except Exception as exc:
                        logger.warning(
                            "work_weekly_report_failed error_type=%s", type(exc).__name__
                        )
                        yield {
                            "event": "error",
                            "data": json.dumps(
                                {"message": "工作周报暂不可用，请稍后重试。"}, ensure_ascii=False
                            ),
                        }
                        return
                yield {"event": "token", "data": json.dumps({"text": report}, ensure_ascii=False)}
                await remember(report)
                yield {"event": "done", "data": "{}"}
                return

            from src.services import work_review

            focus = {}
            follow = False
            continuity = preferences.get("followContext", True)
            review_requested = plan.route == "review"
            if plan.follow:
                if continuity and body.review_turn != "":
                    agent = await get_agent()
                    prior_state = (await agent.aget_state(config)).values
                    prior = (
                        prior_state.get("review_focus") if isinstance(prior_state, dict) else None
                    )
                    if (
                        prior
                        and prior_state.get("goal_id") == body.goal_id
                        and (body.review_turn is None or body.review_turn == prior["turn"])
                    ):
                        focus = dict(prior)
                follow = bool(
                    focus
                    or body.review_turn
                    or re.search(r"先处理第|其他的?先?别动|其余不动", body.message)
                    or (
                        work_review.has_ordinal(body.message)
                        and re.search("安排|改到|放到|移到|处理", body.message)
                    )
                )
            if not body.source_type and (review_requested or follow):
                await discard_pending(db, current_user.id, body.session_id)
                yield {"event": "context_start", "data": "{}"}
                handler = work_review.followup if follow else work_review.review
                answer, steps, detail = await handler(
                    db,
                    current_user,
                    body.message,
                    body.goal_id,
                    conversation_turn_id,
                    memory,
                    preferences,
                    focus=focus if continuity or follow else None,
                )
                replaced = focus.pop("replaced", None)
                if replaced:
                    yield {"event": "review_replaced", "data": json.dumps({"id": replaced})}
                if focus:
                    focus["turn"] = conversation_turn_id
                if follow:
                    answer = answer.replace("[", "［").replace("]", "］").replace("<", "＜")
                yield {"event": "token", "data": json.dumps({"text": answer})}
                if steps:
                    yield {"event": "work_review", "data": json.dumps({"steps": steps})}
                if detail:
                    yield {"event": "action_run", "data": json.dumps(detail, ensure_ascii=False)}
                if await remember(answer, focus) and focus:
                    yield event("review_focus", work_review.public_focus(focus))
                yield {"event": "done", "data": "{}"}
                return
            need_frame = await resolve_need_frame(
                db,
                user_id=current_user.id,
                session_id=body.session_id,
                conversation_turn_id=conversation_turn_id,
                message=body.message,
                goal_id=body.goal_id,
                allow_actions=allow_actions,
            )
            if need_frame.speech_act == "cancel":
                yield event("token", {"text": "刚才待补充的操作已经取消，没有生成变更。"})
            elif plan.route == "complex":
                async for item in dispatch_complex_run(
                    db, current_user.id, body, need_frame, conversation_turn_id,
                    model_choice=preferences.get("model", "auto"),
                ):
                    yield item
            elif need_frame.action_intent and not need_frame.action_intent.complete:
                yield event("token", {"text": action_clarification(need_frame.action_intent)})
            elif need_frame.action_intent or plan.route == "investigation":
                async for item in dispatch_run(
                    db, current_user.id, body, need_frame, conversation_turn_id,
                    model_choice=preferences.get("model", "auto"),
                ):
                    yield item
            else:
                async for item in graph_reply(
                    db,
                    current_user,
                    body,
                    plan,
                    need_frame,
                    config,
                    conversation_turn_id,
                    stream_started,
                ):
                    yield item
            yield {"event": "done", "data": "{}"}

        except Exception as exc:
            logger.warning("agent_stream_failed error_type=%s", type(exc).__name__)
            detail = "本轮处理失败，请稍后重试。"
            if isinstance(exc, RuntimeError) and str(exc).startswith(
                ("所选本地模型暂不可用", "所选云端模型暂不可用", "没有可用的日常模型")
            ):
                detail = "当前模型暂不可用，请检查 Pilo 的模型设置。"
            yield {"event": "error", "data": json.dumps({"message": detail})}

    return EventSourceResponse(generate())


@router.post("/confirm")
async def confirm(
    body: ConfirmRequest,
    current_user: User = Depends(get_current_user),
) -> dict:
    from src.core.agent.graph import get_agent

    agent = await get_agent()
    config = {"configurable": {"thread_id": f"user_{current_user.id}_{body.session_id}"}}
    try:
        await agent.aupdate_state(
            config,
            {"user_confirmed": body.confirmed, "pending_confirmation": None},
        )
    except Exception as e:
        logger.warning("confirm aupdate_state failed: %s", e)
    return {"status": "ok"}


def _plan_scheduling_deadline(goal: Goal) -> date:
    if not goal.deadline or not goal.daily_hours:
        raise HTTPException(status_code=422, detail="请先设置计划截止日期和每日可投入时间")
    return date.fromisoformat(goal.deadline)


def _get_available_dates(start: date, deadline: date, work_schedule: str) -> list[date]:
    """返回 [start, deadline] 之间所有可学习日期列表。"""
    available: list[date] = []
    cur = start
    while cur <= deadline:
        wd = cur.weekday()
        if work_schedule == "weekday" and wd >= 5:
            cur += timedelta(days=1)
            continue
        if work_schedule == "weekend" and wd < 5:
            cur += timedelta(days=1)
            continue
        available.append(cur)
        cur += timedelta(days=1)
    return available


def _schedule_dates(start: date, count: int, work_schedule: str) -> list[date]:
    """按照 work_schedule 生成 count 个可学习日期，跳过不可用天。"""
    dates: list[date] = []
    current = start
    while len(dates) < count:
        weekday = current.weekday()
        if work_schedule == "weekday" and weekday >= 5:
            current += timedelta(days=1)
            continue
        if work_schedule == "weekend" and weekday < 5:
            current += timedelta(days=1)
            continue
        dates.append(current)
        current += timedelta(days=1)
    return dates


def _distribute_tasks_by_day(
    tasks: list[dict],
    available_dates: list[date],
    daily_hours: float,
) -> list[date]:
    """按每日预算分配任务，并在给定时间窗内尽量均匀展开。"""
    if not available_dates:
        return [date.today()] * len(tasks)
    daily_budget_mins = max(30, daily_hours * 60)
    result: list[date] = []
    day_idx = 0
    day_used = [0.0] * len(available_dates)
    task_count = len(tasks)
    for task_idx, task in enumerate(tasks):
        if task_count > 1 and len(available_dates) > 1:
            target_idx = round(task_idx * (len(available_dates) - 1) / (task_count - 1))
            day_idx = max(day_idx, target_idx)
        task_mins = float(task.get("estimated_mins") or 30)
        while (
            day_idx < len(available_dates) - 1
            and day_used[day_idx] > 0
            and day_used[day_idx] + task_mins > daily_budget_mins
        ):
            day_idx += 1
        result.append(available_dates[day_idx])
        day_used[day_idx] += task_mins
    return result


def _schedule_plan_phases(
    phases: list[dict], available_dates: list[date], daily_hours: float
) -> list[date]:
    """按连续且不重叠的阶段时间窗排程，保持阶段和任务的先后顺序。"""
    if not available_dates:
        return [date.today()] * sum(len(phase.get("tasks") or []) for phase in phases)

    scheduled: list[date] = []
    cursor = 0
    for phase in phases:
        phase_days = max(0, int(phase.get("days") or 0))
        window = available_dates[cursor : cursor + phase_days]
        cursor += phase_days
        if not window:
            fallback_idx = min(max(cursor, 1), len(available_dates)) - 1
            window = [available_dates[fallback_idx]]
        scheduled.extend(_distribute_tasks_by_day(phase.get("tasks") or [], window, daily_hours))
    return scheduled


def _allocate_phase_days(weights: list[int], available_days: int) -> list[int]:
    """用最大余数法分配阶段天数，保证结果之和严格等于可用天数。"""
    if not weights:
        return []
    total_days = max(1, available_days)
    minimums = [1 if index < total_days else 0 for index in range(len(weights))]
    remaining = total_days - sum(minimums)
    if remaining <= 0:
        return minimums

    safe_weights = [max(1, int(weight or 1)) for weight in weights]
    total_weight = sum(safe_weights)
    raw_shares = [remaining * weight / total_weight for weight in safe_weights]
    allocations = [minimum + int(share) for minimum, share in zip(minimums, raw_shares)]
    leftovers = total_days - sum(allocations)
    remainder_order = sorted(
        range(len(weights)), key=lambda index: raw_shares[index] % 1, reverse=True
    )
    for index in remainder_order[:leftovers]:
        allocations[index] += 1
    return allocations


def _format_plan_personalization(context: dict) -> str:
    """把经隐私许可的长期证据压缩成规划软约束。"""
    quality = context.get("data_quality") or {}
    if quality.get("personalization_enabled") is False:
        return "【个性化依据】用户未启用个性化；只采用本次目标的显式设置。\n"

    profile = context.get("profile") or {}
    evidence_count = int(profile.get("event_count") or quality.get("profile_event_count") or 0)
    evidence: list[str] = []
    if evidence_count >= 5:
        if profile.get("avg_session_duration_mins") is not None:
            evidence.append(f"历史单次学习平均 {profile['avg_session_duration_mins']:.0f} 分钟")
        if profile.get("avg_daily_investment_mins") is not None:
            evidence.append(f"历史日均投入 {profile['avg_daily_investment_mins']:.0f} 分钟")
        if profile.get("preferred_weekdays"):
            labels = "一二三四五六日"
            weekdays = "、".join(
                f"周{labels[int(day)]}"
                for day in profile["preferred_weekdays"]
                if 0 <= int(day) < 7
            )
            if weekdays:
                evidence.append(f"较常学习日为 {weekdays}")
        if profile.get("reschedule_rate") is not None:
            evidence.append(f"近期待改期率 {profile['reschedule_rate']:.0%}")
        if profile.get("estimation_accuracy") is not None:
            evidence.append(f"历史时长估算准确度 {profile['estimation_accuracy']:.0%}")

    for pattern in (context.get("active_patterns") or [])[:3]:
        explanation = str(pattern.get("explanation") or "").strip()
        if explanation:
            evidence.append(f"行为模式：{explanation}")

    memory_rows = (context.get("memories") or {}).get("semantic", []) + (
        context.get("memories") or {}
    ).get("episodic", [])
    for memory in memory_rows[:3]:
        summary = str(memory.get("summary") or "").strip()
        if summary:
            evidence.append(f"相关记忆：{summary}")

    if not evidence:
        return "【个性化依据】长期行为证据不足；只采用本次目标的显式设置。\n"
    return (
        "【个性化软约束】以下是经用户许可、且已有证据的数据："
        + "；".join(evidence)
        + "。它们只用于调整任务粒度和节奏；用户本次明确设置始终优先，不得据此虚构偏好。\n"
    )


@router.get("/plan-context/{goal_id}")
async def get_plan_context(
    goal_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    goal = (
        await db.execute(select(Goal).where(Goal.id == goal_id, Goal.user_id == current_user.id))
    ).scalar_one_or_none()
    if not goal:
        raise HTTPException(status_code=404, detail="目标不存在")

    kb_id: str | None = goal.knowledge_base_id or (goal.meta or {}).get("kb_id")
    kb_overview: list[dict] = []
    reference_filters = [
        KnowledgeItem.goal_links.any(KnowledgeItemGoalLink.goal_id == goal_id),
    ]
    if kb_id:
        reference_filters.append(KnowledgeItem.kb_id == kb_id)
    kb_items = (
        (
            await db.execute(
                select(KnowledgeItem).where(
                    KnowledgeItem.user_id == current_user.id,
                    or_(*reference_filters),
                )
            )
        )
        .scalars()
        .all()
    )
    _source_registry, source_context = await _build_plan_sources(
        db,
        [item for item in kb_items if item.processing_status == "ready"],
        max_chars=6000,
    )
    for it in kb_items:
        char_count = len(it.content) if it.content else 0
        kb_overview.append(
            {
                "title": it.title,
                "char_count": char_count,
                "estimated_pages": max(1, math.ceil(char_count / 600)),
            }
        )

    type_label = {
        "exam": "备考",
        "certification": "认证备考",
        "skill": "技能学习",
        "reading": "阅读计划",
        "language": "语言学习",
        "habit": "习惯养成",
    }.get(goal.type or "skill", "学习")
    kb_summary_line = ""
    if kb_overview:
        parts = [f"《{item['title']}》约 {item['estimated_pages']} 页" for item in kb_overview[:8]]
        kb_summary_line = f"参考资料包括：{'、'.join(parts)}。"

    understanding_prompt = (
        f"用户的{type_label}目标是「{goal.title}」，截止日期 {goal.deadline}，"
        f"每日学习 {goal.daily_hours} 小时，当前水平：{goal.current_level}。"
        + (kb_summary_line if kb_summary_line else "未关联参考资料。")
        + (f"\n资料正文片段：\n{source_context}\n" if source_context else "")
        + "\n请用 2-3 句话描述：你对这个学习目标的理解是什么？关键学习重点是什么？有什么需要特别注意的？"
        "如果有多份资料，请根据正文内容给出建议阅读顺序，并说明依赖关系；不要只按文件名猜测。"
        "直接输出理解内容，不要加任何前缀。"
    )

    initial_understanding = ""
    try:
        llm = create_interactive_llm(
            max_tokens=200,
            temperature=0.3,
        )
        result = await llm.ainvoke([HumanMessage(content=understanding_prompt)])
        initial_understanding = compact_text(result.content, 180)
    except Exception:
        pass

    return {
        "kb_overview": kb_overview,
        "initial_understanding": initial_understanding,
    }


@router.get("/intent-placeholder/{goal_id}")
async def get_intent_placeholder(
    goal_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    goal = (
        await db.execute(select(Goal).where(Goal.id == goal_id, Goal.user_id == current_user.id))
    ).scalar_one_or_none()
    if not goal:
        raise HTTPException(status_code=404, detail="目标不存在")

    type_label = {
        "exam": "备考",
        "certification": "认证备考",
        "skill": "技能学习",
        "reading": "阅读",
        "language": "语言学习",
        "habit": "习惯养成",
    }.get(goal.type or "skill", "学习")

    prompt = (
        f"用户正在制定「{goal.title}」的{type_label}计划。"
        "请为「补充说明」输入框生成一句 placeholder 示例文字，引导用户描述自己的基础水平、希望重点学习的内容、可以跳过的部分。"
        "要求：以「例如：」开头，内容必须针对该具体目标，30-50字，只输出 placeholder 文字，不要任何解释。"
    )

    placeholder = ""
    try:
        llm = create_interactive_llm(
            max_tokens=100,
            temperature=0.7,
        )
        result = await llm.ainvoke([HumanMessage(content=prompt)])
        placeholder = compact_text(result.content, 50)
    except Exception:
        pass

    return {"placeholder": placeholder}


def _compact_plan_source_text(value: str, limit: int = 1200) -> str:
    return " ".join((value or "").split())[:limit]


def _source_can_influence_plan(item: KnowledgeItem) -> bool:
    metadata = item.source_metadata or {}
    if not metadata:
        return True
    uses = set(metadata.get("learning_use") or [])
    if item.source_role == "scope":
        return bool(uses & {"define_scope", "plan_sequence"})
    return bool(uses & {"plan_sequence", "execute_task"})


async def _build_plan_sources(
    db: AsyncSession,
    items: list[KnowledgeItem],
    *,
    max_chars: int = 18000,
) -> tuple[list[dict], str]:
    """Build a bounded, auditable source pack from actual knowledge content."""
    if not items:
        return [], ""
    item_ids = [item.id for item in items]
    chunks = (
        (
            await db.execute(
                select(KnowledgeChunk)
                .where(KnowledgeChunk.item_id.in_(item_ids))
                .order_by(KnowledgeChunk.item_id, KnowledgeChunk.chunk_index)
            )
        )
        .scalars()
        .all()
    )
    chunks_by_item: dict[str, list[KnowledgeChunk]] = {}
    for chunk in chunks:
        chunks_by_item.setdefault(chunk.item_id, []).append(chunk)

    registry: list[dict] = []
    prompt_blocks: list[str] = []
    used_chars = 0
    rows_by_item: list[tuple[int, KnowledgeItem, list[dict]]] = []
    for item_index, item in enumerate(items, start=1):
        candidates = chunks_by_item.get(item.id) or []
        if candidates:
            source_rows = [
                {
                    "chunk_id": chunk.id,
                    "chunk_index": chunk.chunk_index,
                    "start_char": chunk.start_char,
                    "end_char": chunk.end_char,
                    "text": chunk.content,
                }
                for chunk in candidates
            ]
        elif item.content:
            # Older items may predate chunking. They are still real source text,
            # and the character range makes the fallback citation reviewable.
            source_rows = []
            for chunk_index, start_char in enumerate(range(0, len(item.content), 1200)):
                source_rows.append(
                    {
                        "chunk_id": None,
                        "chunk_index": chunk_index,
                        "start_char": start_char,
                        "end_char": min(len(item.content), start_char + 1200),
                        "text": item.content[start_char : start_char + 1200],
                    }
                )
        else:
            continue
        rows_by_item.append((item_index, item, source_rows))

    # Round-robin excerpts so every selected document contributes its opening
    # structure before any single long document consumes the context budget.
    max_depth = max((len(rows) for _, _, rows in rows_by_item), default=0)
    for depth in range(max_depth):
        for item_index, item, source_rows in rows_by_item:
            if depth >= len(source_rows):
                continue
            row = source_rows[depth]
            text = _compact_plan_source_text(row["text"])
            if not text:
                continue
            source_key = f"S{item_index}-C{row['chunk_index'] + 1}"
            role_label = "范围依据" if item.source_role == "scope" else "执行参考"
            metadata_label = json.dumps(item.source_metadata or {}, ensure_ascii=False)
            block = (
                f"[{source_key}] [{role_label}] 《{item.title}》"
                f"元数据：{metadata_label}\n第 {row['chunk_index'] + 1} 段：{text}"
            )
            if used_chars + len(block) > max_chars and registry:
                continue
            used_chars += len(block)
            citation = f"{item.title} · 第 {row['chunk_index'] + 1} 段"
            registry.append(
                {
                    "source_key": source_key,
                    "item_id": item.id,
                    "item_title": item.title,
                    "source_role": item.source_role or "reference",
                    "source_metadata": item.source_metadata or {},
                    "content_version": int(getattr(item, "content_version", 1) or 1),
                    "chunk_id": row["chunk_id"],
                    "chunk_index": row["chunk_index"],
                    "start_char": row["start_char"],
                    "end_char": row["end_char"],
                    "locator": citation,
                    "snippet": text[:240],
                }
            )
            prompt_blocks.append(block)
        if used_chars >= max_chars:
            break
    return registry, "\n".join(prompt_blocks)


def _normalize_plan_task(
    task: dict, source_map: dict[str, dict], concept_map: dict[str, dict], kb_mode: str
) -> dict:
    title = compact_text(str(task.get("title") or "任务"), 40)
    objective = compact_text(
        str(task.get("objective") or task.get("deliverable") or "完成任务并记录结果"), 100
    )
    steps = [
        compact_text(str(step), 120) for step in (task.get("steps") or []) if str(step).strip()
    ]
    if not steps:
        steps = [f"确认「{title}」的要求与验收标准", "完成具体行动并核对结果", "记录结果与仍不确定的部分"]
    done_criteria = [
        compact_text(str(value), 120)
        for value in (task.get("done_criteria") or [objective])
        if str(value).strip()
    ]
    requested_keys = [str(value) for value in (task.get("source_keys") or [])]
    source_refs = [dict(source_map[key]) for key in requested_keys if key in source_map]
    requested_concepts = [str(value) for value in (task.get("concept_ids") or [])]
    concept_refs = [
        {
            "id": concept_map[concept_id]["id"],
            "name": concept_map[concept_id]["name"],
            "review_status": concept_map[concept_id]["review_status"],
        }
        for concept_id in requested_concepts
        if concept_id in concept_map and concept_map[concept_id]["review_status"] == "confirmed"
    ]
    if kb_mode == "kb_only" and source_map and not source_refs:
        # Do not let a model formatting omission silently produce an ungrounded
        # task in strict mode. The first real excerpt remains fully auditable.
        source_refs = [dict(next(iter(source_map.values())))]
    execution_guide = {
        "why_now": compact_text(str(task.get("why_now") or "这是当前阶段的前置行动。"), 160),
        "steps": steps[:6],
        "deliverable": compact_text(str(task.get("deliverable") or objective), 160),
        "done_criteria": done_criteria[:5],
        "prerequisites": [
            compact_text(str(value), 100)
            for value in (task.get("prerequisites") or [])
            if str(value).strip()
        ][:4],
        "source_refs": source_refs[:5],
        "concept_refs": concept_refs[:6],
    }
    return {
        "title": title,
        "objective": objective,
        "estimated_mins": max(10, min(180, int(task.get("estimated_mins") or 30))),
        "type": task.get("type")
        if task.get("type") in {"study", "review", "practice"}
        else "study",
        "execution_guide": execution_guide,
    }


def _validate_macro_plan_output(content: str, *, kb_mode: str, source_keys: set[str]) -> None:
    require_json_object(content)
    start, end = content.find("{"), content.rfind("}") + 1
    payload = json.loads(content[start:end])
    phases = payload.get("phases")
    if not isinstance(phases, list) or not phases:
        raise ValueError("计划必须包含阶段")
    task_count = 0
    for phase in phases:
        tasks = phase.get("tasks") if isinstance(phase, dict) else None
        if not isinstance(tasks, list) or not tasks:
            raise ValueError("每个阶段必须包含任务")
        for task in tasks:
            task_count += 1
            if not isinstance(task, dict) or not str(task.get("title") or "").strip():
                raise ValueError("任务必须有具体标题")
            if not str(task.get("why_now") or "").strip():
                raise ValueError("任务缺少 why_now")
            if len([step for step in (task.get("steps") or []) if str(step).strip()]) < 2:
                raise ValueError("任务至少需要两个执行步骤")
            if not str(task.get("deliverable") or "").strip():
                raise ValueError("任务缺少可检查产出")
            if not [value for value in (task.get("done_criteria") or []) if str(value).strip()]:
                raise ValueError("任务缺少完成标准")
            if kb_mode == "kb_only":
                refs = {str(value) for value in (task.get("source_keys") or [])}
                if not refs.intersection(source_keys):
                    raise ValueError("严格资料模式下每个任务必须引用真实原文片段")
    if task_count == 0:
        raise ValueError("计划没有任务")


def _plan_lifecycle(plan: Plan) -> dict:
    return dict((plan.content or {}).get("lifecycle") or {})


def _draft_response(plan: Plan) -> dict:
    baseline = dict(plan.baseline or {})
    lifecycle = _plan_lifecycle(plan)
    return {
        "plan_id": plan.id,
        "status": lifecycle.get("status", "draft"),
        "goal_intent_version": plan.goal_intent_version,
        "phases": baseline.get("phases") or [],
        "total_tasks": sum(len(phase.get("tasks") or []) for phase in baseline.get("phases") or []),
        "start_date": lifecycle.get("start_date", ""),
        "estimated_completion_date": lifecycle.get("estimated_completion_date", ""),
        "source_summary": lifecycle.get("source_summary") or {},
        "replacement_summary": lifecycle.get("replacement_summary") or {},
    }


class PlanV2DraftEdit(BaseModel):
    action: Literal[
        "too_slow",
        "add_project",
        "reduce_video",
        "keep_front_change_back",
        "skip_mastered",
        "free_text",
    ]
    instruction: str = ""
    locked_unit_ids: list[str] = Field(default_factory=list)
    expected_revision: int


def _plan_v2_public_draft(plan: Plan) -> dict:
    baseline = dict(plan.baseline or {})
    lifecycle = _plan_lifecycle(plan)
    dates = [item.get("scheduled_date", "") for item in baseline.get("rolling_window", [])]
    return {
        "plan_id": plan.id,
        "status": lifecycle.get("status", "draft"),
        "goal_intent_version": plan.goal_intent_version,
        "draft_revision": int(lifecycle.get("draft_revision", 1)),
        "contract_version": 2,
        "strategy": baseline.get("strategy") or {},
        "phase_blueprints": baseline.get("phases") or [],
        "rolling_window": baseline.get("rolling_window") or [],
        "phases": [
            {
                **phase,
                "days": 0,
                "start_date": min(dates) if index == 0 and dates else "",
                "end_date": max(dates) if index == 0 and dates else "",
                "tasks": [
                    {**unit, "execution_guide": unit}
                    for unit in baseline.get("rolling_window", [])
                ] if index == 0 else [],
            }
            for index, phase in enumerate(baseline.get("phases") or [])
        ],
        "total_tasks": len(baseline.get("rolling_window") or []),
        "start_date": min(dates) if dates else "",
        "estimated_completion_date": max(dates) if dates else "",
        "next_window_strategy": baseline.get("next_window_strategy", ""),
        "diagnosis": lifecycle.get("diagnosis") or {},
        "quality": lifecycle.get("quality") or {},
        "generation": lifecycle.get("generation") or {},
        "change_summary": lifecycle.get("change_summary"),
        "source_summary": lifecycle.get("source_summary") or {},
        "replacement_summary": lifecycle.get("replacement_summary") or {},
        "rollout": lifecycle.get("rollout") or {},
    }


def _plan_v2_exclusions(value: str) -> list[str]:
    result: list[str] = []
    for match in re.finditer(r"(?:跳过|不学|无需学习|已经掌握)[：:\s]*([^。；;\n]+)", value):
        result.extend(item.strip() for item in re.split(r"[、，,]", match.group(1)) if item.strip())
    return result[:20]


def _plan_v2_prompt(
    *, goal: Goal, dates: list[date], daily_budget: int, capacity: int,
    buffer: int, kb_mode: str, intent: str, sources: list[dict], evidence: dict | None = None,
) -> str:
    source_catalog = [
        {
            "source_key": item["source_key"],
            "item_id": item["item_id"],
            "item_title": item["item_title"],
            "locator": item["locator"],
            "content_version": item.get("content_version"),
            "chunk_id": item.get("chunk_id"),
            "snippet": item.get("snippet", "")[:240],
        }
        for item in sources
    ]
    evidence_note = json.dumps(evidence or {}, ensure_ascii=False, separators=(",", ":"))
    contract_schema = json.dumps(
        PlanV2.model_json_schema(), ensure_ascii=False, separators=(",", ":")
    )
    work_brief = _work_plan_brief(goal.type)
    if work_brief and goal.contract:
        work_brief += f"工作事项约束：{json.dumps(goal.contract, ensure_ascii=False)}\n"
    return (
        f"你是 PlanPilot 计划生成器。只输出 JSON 对象，不要 Markdown，不要陪伴话术。\n{work_brief}"
        f"目标：{goal.title}；类型：{goal.type}；当前水平：{goal.current_level}；截止：{goal.deadline}。\n"
        f"可用天数：{len(dates)}；每日上限：{daily_budget} 分钟；总容量：{capacity}；缓冲：{buffer}。\n"
        f"本窗口日期：{[item.isoformat() for item in dates[:7]]}。用户约束：{intent or '无'}。\n"
        f"资料模式：{kb_mode}。允许引用的真实来源：{json.dumps(source_catalog, ensure_ascii=False)}。\n"
        f"上一窗口匿名化执行证据：{evidence_note}。不同完成/得分/薄弱项必须导致不同的后续单元。\n"
        "生成 contract_version=2：strategy、覆盖全周期的 phases、rolling_window、next_window_strategy。"
        "rolling_window 最多覆盖 7 个可用日且每天一个单元；每个单元必须包含 id、phase_id、learning_day、scheduled_date、title、objective、"
        "boundaries(must_master/understand/may_skip)、steps、project_task、assessment、pass_criteria、remediation、resources、prerequisites、estimated_mins、locked。"
        "steps.mode 只能是 ai_explanation/short_video/official_docs/follow_along/independent_practice/review；AI 步骤给出可直接使用的 ai_prompt。"
        "assessment 必须含必会题、追问题、实操题；标准必须有数量、正确率、时限或可检查产物。窗口必须有独立实操，3 日以上必须有复盘。"
        "may_skip 只可显示在边界中，不能进入执行、项目和考题。kb_only 每个单元只可引用上述真实来源，禁止编造。"
        "阶段必须有唯一 id、outcome、focus、estimated_mins、dependencies 和可量化 gate；总量不得超过扣除缓冲后的容量。"
        "字段名、嵌套层级与类型必须逐项匹配以下 JSON Schema；不得增加 window_id/units 包装，不得把 list 输出成字符串，不得使用中文键名。\n"
        f"JSON Schema：{contract_schema}"
    )


def _work_plan_brief(goal_type: str) -> str:
    if goal_type != "work":
        return ""
    return (
        "这是工作交付事项。沿用既定 JSON 字段；用执行单元、练习和考核字段表达执行步骤、"
        "交付物检查、评审和验收。围绕范围确认、处理依赖、产出初稿、评审和交付拆解任务。"
        "遵守用户填写的当前进展、截止日期和验收标准。只引用可核对的资料，待确认的依赖明确标记。\n"
    )


async def _generate_macro_plan_v2(
    *, goal: Goal, user: User, db: AsyncSession, kb_mode: str, intent: str,
    available_dates: list[date], source_registry: list[dict], current_plan: Plan | None,
) -> dict:
    if not available_dates:
        raise HTTPException(status_code=422, detail="截止日期前没有可安排任务的日期")
    daily_budget = max(30, round(goal.daily_hours * 60))
    capacity = len(available_dates) * daily_budget
    buffer = round(capacity * (0.10 if len(available_dates) <= 21 else 0.07))
    diagnosis = build_plan_v2_diagnosis(
        title=goal.title,
        current_level=goal.current_level,
        deadline=goal.deadline,
        available_days=len(available_dates),
        daily_budget_mins=daily_budget,
        user_intent=intent,
        kb_mode=kb_mode,
        has_sources=bool(source_registry),
    )
    if diagnosis["requires_clarification"]:
        raise HTTPException(status_code=422, detail={"code": "clarification_required", **diagnosis})
    exclusions = _plan_v2_exclusions(intent)
    started = time.monotonic()
    output: dict | None = None
    errors: list[dict[str, str]] = []
    repair_count = 0
    model_name = "unknown"
    failure_kind: str | None = None
    try:
        response = await ainvoke_structured_checked(
            [HumanMessage(content=_plan_v2_prompt(
                goal=goal,
                dates=available_dates,
                daily_budget=daily_budget,
                capacity=capacity,
                buffer=buffer,
                kb_mode=kb_mode,
                intent=intent,
                sources=source_registry,
            ))],
            validator=require_json_object,
            max_tokens=8192,
            temperature=0.2,
            model_kwargs={"response_format": {"type": "json_object"}},
        )
        model_name = str((response.response_metadata or {}).get("model_name") or "unknown")
        raw = response.content.strip()
        output = json.loads(raw[raw.find("{") : raw.rfind("}") + 1])
        errors = validate_plan_v2(output, daily_budget_mins=daily_budget, kb_mode=kb_mode)
        if errors:
            repair_count = 1
            repair = await ainvoke_structured_checked(
                [HumanMessage(content=(
                    "只修复列出的字段错误并返回完整 JSON；不要改写无关字段。\n"
                    f"错误：{json.dumps(errors, ensure_ascii=False)}\n"
                    "必须直接返回符合 PlanV2 JSON Schema 的计划对象，不得返回 type/json_schema/response_format 包装。"
                    "prerequisites 只能引用同一 rolling_window 内已出现的 unit id；steps 的时间总和不得超过 estimated_mins。\n"
                    f"JSON Schema：{json.dumps(PlanV2.model_json_schema(), ensure_ascii=False, separators=(',', ':'))}\n"
                    f"原计划：{json.dumps(output, ensure_ascii=False)}"
                ))],
                validator=require_json_object,
                max_tokens=8192,
                temperature=0,
                model_kwargs={"response_format": {"type": "json_object"}},
            )
            raw = repair.content.strip()
            output = json.loads(raw[raw.find("{") : raw.rfind("}") + 1])
            errors = validate_plan_v2(output, daily_budget_mins=daily_budget, kb_mode=kb_mode)
    except Exception as exc:
        failure_kind = type(exc).__name__
        output = None
    fallback_used = output is None or bool(errors)
    if fallback_used:
        output = plan_v2_fallback(
            title=goal.title,
            learning_dates=available_dates,
            daily_budget_mins=daily_budget,
            capacity_minutes=capacity,
            buffer_minutes=buffer,
            kb_mode=kb_mode,
            sources=source_registry,
            exclusions=exclusions,
        )
    output = PlanV2.model_validate(output).model_dump()
    hard_errors = validate_plan_v2(output, daily_budget_mins=daily_budget, kb_mode=kb_mode)
    if hard_errors:
        raise HTTPException(status_code=502, detail={"code": "plan_v2_hard_gate_failed", "errors": hard_errors})
    version = int(await db.scalar(select(func.max(Plan.version)).where(Plan.goal_id == goal.id)) or 0) + 1
    old_count = int(await db.scalar(select(func.count(Task.id)).where(
        Task.plan_id == current_plan.id if current_plan else False,
        Task.status.in_(["pending", "in_progress"]),
    )) or 0) if current_plan else 0
    assignment = plan_v2_assignment(user.id)
    generation = {
        "kind": "fallback" if fallback_used else "model",
        "fallback_used": fallback_used,
        "model_success": not fallback_used,
        "model_name": model_name if not fallback_used else None,
        "repair_count": repair_count,
        "failure_kind": failure_kind or ("hard_gate" if errors else None),
        "latency_ms": round((time.monotonic() - started) * 1000),
    }
    lifecycle = {
        "status": "draft",
        "draft_revision": 1,
        "contract_version": 2,
        "kb_mode": kb_mode,
        "diagnosis": diagnosis,
        "quality": plan_v2_quality_report(output, daily_budget_mins=daily_budget, kb_mode=kb_mode),
        "generation": generation,
        "rollout": assignment,
        "start_date": output["rolling_window"][0]["scheduled_date"],
        "estimated_completion_date": output["rolling_window"][-1]["scheduled_date"],
        "source_summary": {
            "mode": kb_mode,
            "items_read": len({item["item_id"] for item in source_registry}),
            "excerpts_read": len(source_registry),
            "excerpts_cited": len({ref["source_key"] for unit in output["rolling_window"] for ref in unit["resources"]}),
        },
        "replacement_summary": {
            "current_plan_id": current_plan.id if current_plan else None,
            "pending_tasks_to_replace": old_count,
            "completed_tasks_preserved": True,
        },
    }
    plan = Plan(
        id=str(uuid.uuid4()),
        goal_id=goal.id,
        version=version,
        is_current=False,
        baseline=output,
        content={"lifecycle": lifecycle},
        goal_intent_version=goal.intent_version or 1,
        goal_contract_snapshot=dict(goal.contract or {}),
    )
    db.add(plan)
    await emit(
        db,
        user_id=user.id,
        goal_id=goal.id,
        aggregate_type="plan",
        aggregate_id=plan.id,
        event_type="PlanV2DraftGenerated",
        payload={
            "contract_version": 2,
            "generation_kind": generation["kind"],
            "model_success": generation["model_success"],
            "fallback_used": fallback_used,
            "hard_gate_passed": True,
            "repair_count": repair_count,
            "latency_ms": generation["latency_ms"],
            "kb_mode": kb_mode,
            "task_count": len(output["rolling_window"]),
            "rollout_bucket": assignment["bucket"],
            "contains_user_content": False,
        },
    )
    await db.commit()
    return _plan_v2_public_draft(plan)


@router.get("/plan-v2/assignment")
async def get_plan_v2_assignment(current_user: User = Depends(get_current_user)) -> dict:
    """Expose the server decision so frontend capability always matches writes."""
    return plan_v2_assignment(current_user.id)


@router.get("/plan-diagnosis/{goal_id}")
async def get_plan_v2_diagnosis(
    goal_id: str,
    kb_mode: str = Query(default="kb_reference"),
    user_intent_supplement: str = Query(default=""),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    if not plan_v2_assignment(current_user.id)["enabled"]:
        raise HTTPException(status_code=404, detail="计划生成 V2 未对当前账号开放")
    goal = await db.scalar(select(Goal).where(Goal.id == goal_id, Goal.user_id == current_user.id))
    if not goal:
        raise HTTPException(status_code=404, detail="目标不存在")
    today = local_date_for_timezone(current_user.timezone)
    dates = _get_available_dates(today, _plan_scheduling_deadline(goal), goal.work_schedule or "all")
    source_count = int(await db.scalar(select(func.count(KnowledgeItem.id)).where(
        KnowledgeItem.user_id == current_user.id,
        KnowledgeItem.processing_status == "ready",
        or_(
            KnowledgeItem.goal_id == goal_id,
            KnowledgeItem.goal_links.any(KnowledgeItemGoalLink.goal_id == goal_id),
        ),
    )) or 0)
    return {
        **build_plan_v2_diagnosis(
            title=goal.title,
            current_level=goal.current_level,
            deadline=goal.deadline,
            available_days=len(dates),
            daily_budget_mins=max(30, round(goal.daily_hours * 60)),
            user_intent=user_intent_supplement,
            kb_mode=kb_mode,
            has_sources=source_count > 0,
        ),
        "rollout": plan_v2_assignment(current_user.id),
    }


@router.patch("/plan-drafts/{plan_id}")
async def edit_plan_v2_draft(
    plan_id: str,
    body: PlanV2DraftEdit,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    if not plan_v2_assignment(current_user.id)["enabled"]:
        raise HTTPException(status_code=404, detail="计划生成 V2 未对当前账号开放")
    plan = await db.scalar(select(Plan).join(Goal).where(Plan.id == plan_id, Goal.user_id == current_user.id))
    if not plan or (plan.baseline or {}).get("contract_version") != 2:
        raise HTTPException(status_code=404, detail="V2 草案不存在")
    lifecycle = _plan_lifecycle(plan)
    if lifecycle.get("status") != "draft":
        raise HTTPException(status_code=409, detail="草案已处理")
    revision = int(lifecycle.get("draft_revision", 1))
    if revision != body.expected_revision:
        raise HTTPException(status_code=409, detail={"code": "version_conflict", "current_revision": revision})
    updated, summary = apply_plan_v2_edit(
        plan.baseline or {},
        action=body.action,
        instruction=body.instruction,
        locked_unit_ids=body.locked_unit_ids,
    )
    goal = await db.get(Goal, plan.goal_id)
    errors = validate_plan_v2(updated, daily_budget_mins=max(30, round(goal.daily_hours * 60)), kb_mode=lifecycle.get("kb_mode", "kb_reference"))
    if errors:
        raise HTTPException(status_code=422, detail={"code": "edit_hard_gate_failed", "errors": errors})
    plan.baseline = updated
    plan.content = {"lifecycle": {**lifecycle, "draft_revision": revision + 1, "change_summary": summary}}
    await emit(
        db,
        user_id=current_user.id,
        goal_id=plan.goal_id,
        aggregate_type="plan",
        aggregate_id=plan.id,
        event_type="PlanV2DraftEdited",
        payload={"action": body.action, "revision": revision + 1, "locked_count": len(body.locked_unit_ids), "contains_user_content": False},
    )
    await db.commit()
    return _plan_v2_public_draft(plan)


@router.post("/macro-plan/{goal_id}")
async def generate_macro_plan(
    goal_id: str,
    body: dict = Body(default_factory=dict),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    kb_mode: str = body.get("kb_mode", "kb_reference")  # kb_only | kb_reference | no_kb
    user_intent_supplement: str = (body.get("user_intent_supplement") or "").strip()
    pacing_mode: str = body.get("pacing_mode", "fixed")  # auto | fixed
    if kb_mode not in {"kb_only", "kb_reference", "no_kb"}:
        raise HTTPException(status_code=422, detail="无效的参考资料使用方式")
    if pacing_mode not in {"auto", "fixed"}:
        raise HTTPException(status_code=422, detail="无效的计划节奏设置")

    goal = (
        await db.execute(select(Goal).where(Goal.id == goal_id, Goal.user_id == current_user.id))
    ).scalar_one_or_none()
    if not goal:
        raise HTTPException(status_code=404, detail="目标不存在")

    # 计算可学天数
    today = local_date_for_timezone(current_user.timezone)
    deadline_date = _plan_scheduling_deadline(goal)
    work_schedule: str = goal.work_schedule or (goal.meta or {}).get("work_schedule", "all")
    kb_id: str | None = goal.knowledge_base_id or (goal.meta or {}).get("kb_id")
    goal_type: str = goal.type or "skill"

    # 读取与目标关联的参考资料（兼容旧 knowledge_base_id）。
    kb_items_for_prompt: list[dict] = []
    kb_items_raw: list[KnowledgeItem] = []
    total_kb_chars = 0
    if kb_mode in ("kb_only", "kb_reference"):
        reference_filters = [
            KnowledgeItem.goal_id == goal_id,
            KnowledgeItem.goal_links.any(KnowledgeItemGoalLink.goal_id == goal_id),
        ]
        if kb_id:
            reference_filters.append(KnowledgeItem.kb_id == kb_id)
        kb_items_raw = (
            (
                await db.execute(
                    select(KnowledgeItem).where(
                        KnowledgeItem.user_id == current_user.id,
                        KnowledgeItem.processing_status == "ready",
                        KnowledgeItem.source_role.in_(["scope", "reference"]),
                        or_(*reference_filters),
                    )
                )
            )
            .scalars()
            .all()
        )
        kb_items_raw = [item for item in kb_items_raw if _source_can_influence_plan(item)]
        for it in kb_items_raw:
            char_count = len(it.content) if it.content else 0
            total_kb_chars += char_count
            kb_items_for_prompt.append(
                {
                    "title": it.title,
                    "char_count": char_count,
                    "estimated_pages": max(1, char_count // 600),
                    "source_role": it.source_role or "reference",
                }
            )

    source_registry, source_context = await _build_plan_sources(db, kb_items_raw)
    source_map = {source["source_key"]: source for source in source_registry}
    has_kb_content = bool(source_registry)

    knowledge_map_context = ""
    concept_map: dict[str, dict] = {}
    if kb_mode != "no_kb" and has_kb_content:
        try:
            graph = await KnowledgeGraphService.get_graph(
                db, current_user.id, goal_id=goal_id
            )
            concepts = graph.get("concepts") or []
            edges = graph.get("edges") or []
            if concepts:
                concept_map = {
                    str(item["id"]): item
                    for item in concepts[:48]
                    if item.get("review_status") == "confirmed"
                }
                concept_lines = "\n".join(
                    f"- {item['id']} | {item['name']} | {item.get('review_status', 'draft')}"
                    for item in concept_map.values()
                )
                prerequisite_count = sum(
                    item.get("relation_type") == "prerequisite"
                    and item.get("review_status") != "rejected"
                    for item in edges
                )
                knowledge_map_context = (
                    "【用户已确认的资料知识地图】\n"
                    f"知识点（ID | 名称 | 审核状态）：\n{concept_lines}\n"
                    f"已确认前置关系：{prerequisite_count} 条。"
                    "必须结合下方原文片段；地图是可更新的派生认知资产，不替代原文。"
                    "任务仅可在 concept_ids 中绑定 confirmed 知识点。\n"
                )
        except Exception as exc:
            logger.warning("load confirmed resource knowledge map failed: %s", type(exc).__name__)

    kb_doc_list = "\n".join(
        f"  - [{'范围依据' if item['source_role'] == 'scope' else '执行参考'}] "
        f"《{item['title']}》约 {item['estimated_pages']} 页（{item['char_count']} 字）"
        for item in kb_items_for_prompt
    )

    # 按目标类型 × 资料使用方式决定生成边界。
    is_exam_type = goal_type in ("exam", "certification")

    if kb_mode == "kb_only" and not has_kb_content:
        raise HTTPException(
            status_code=422,
            detail="仅从参考资料生成需要至少一份已处理完成且包含正文的关联资料",
        )

    if kb_mode == "kb_only" and has_kb_content:
        kb_instruction = (
            f"【严格资料边界】只能使用下方带 source_key 的原文片段生成任务，不得引入片段之外的知识点。\n{kb_doc_list}\n"
            "每个任务必须返回至少一个真实 source_key。资料证据不足时减少范围，不要补写常识。\n"
        )
    elif kb_mode == "kb_reference" and has_kb_content:
        if is_exam_type:
            kb_instruction = (
                f"【参考资料】（优先依据下方原文片段划分阶段）：\n{kb_doc_list}\n"
                "备考要求：按文档/模块分阶段，覆盖全部考试重点，后期安排复习和冲刺。\n"
            )
        elif goal_type == "skill":
            kb_instruction = (
                f"【参考资料】（以原文片段为主要教材，结合实战练习）：\n{kb_doc_list}\n"
                "技能要求：学习理论后立即配套实战练习，以项目驱动为主。\n"
            )
        elif goal_type == "reading":
            kb_instruction = (
                f"【参考资料】（作为阅读材料）：\n{kb_doc_list}\n"
                "阅读要求：按章节逐步精读，每章做笔记/摘要，跟进阅读进度，关注理解深度而非速度。\n"
            )
        elif goal_type == "language":
            kb_instruction = (
                f"【参考资料】（作为语言学习材料）：\n{kb_doc_list}\n"
                "语言学习要求：大量输入（听力+阅读）为主，词汇积累+语法系统打底，注重实际应用练习。\n"
            )
        elif goal_type == "habit":
            kb_instruction = (
                f"【参考资料】（作为习惯养成指导）：\n{kb_doc_list}\n"
                "习惯养成要求：从最小行为开始逐步递增，固定时间地点形成条件反射，先建立节奏再提升质量。\n"
            )
        else:
            kb_instruction = f"【参考资料】（作为学习材料）：\n{kb_doc_list}\n"
    elif not has_kb_content and is_exam_type:
        kb_instruction = (
            "⚠️ 当前未关联考纲/教材资料，将按通用考试模块结构生成计划（完型/阅读/写作等）。"
            "建议补充相关资料后重新生成以获得更精准的计划。\n"
        )
    elif not has_kb_content:
        # 无 KB 时按目标类型提供基础指导
        if goal_type == "skill":
            kb_instruction = "技能学习建议：理论学习后立即配套实战练习，以项目驱动，边学边做。\n"
        elif goal_type == "reading":
            kb_instruction = (
                "阅读建议：建议关联具体书籍或文章作为参考资料，以便生成更精准的阅读计划。\n"
            )
        elif goal_type == "language":
            kb_instruction = (
                "语言学习建议：大量输入（听力+阅读）为主，词汇积累+语法打底，注重实际应用。\n"
            )
        elif goal_type == "habit":
            kb_instruction = (
                "习惯养成建议：从最小可执行行为开始，固定时间地点，先建立节奏再提升强度。\n"
            )
        else:
            kb_instruction = ""
    else:
        kb_instruction = ""

    # pacing_mode=auto 时注入参考资料阅读节奏估算
    pacing_note = ""
    if pacing_mode == "auto" and total_kb_chars > 0:
        kb_read_hours = round(total_kb_chars / 20000, 1)
        pacing_note = (
            f"【阅读节奏参考】参考资料总计约 {total_kb_chars} 字，"
            f"按正常阅读速度约需 {kb_read_hours} 小时完整阅读，请据此合理分配各阶段阅读任务量。\n"
        )

    # 用户补充意图（高优先级约束）
    intent_note = ""
    if user_intent_supplement:
        intent_note = (
            f"【用户特别说明】（请将以下要求作为高优先级约束融入计划）：{user_intent_supplement}\n"
        )
    contract_note = ""
    if goal.contract:
        contract_note = (
            "【目标契约】以下内容是用户明确设定的结果、基线、成功标准和范围约束，"
            "优先级高于系统建议，不得自行改写：\n"
            + json.dumps(goal.contract, ensure_ascii=False, separators=(",", ":"))
            + "\n"
        )

    try:
        decision_context = await DecisionContextBuilder.build(
            db, current_user.id, goal_id=goal_id, recent_event_limit=8
        )
    except Exception as exc:
        logger.warning("build macro plan personalization context failed: %s", exc)
        decision_context = {}
    personalization_note = _format_plan_personalization(decision_context)

    # 获取所有可用日期列表（含截止日当天）
    available_dates = _get_available_dates(today, deadline_date, work_schedule)
    if goal_type == "work" and not available_dates:
        raise HTTPException(status_code=422, detail="截止日期前没有可排期日，请调整排期设置")
    available_days = max(1, len(available_dates))
    total_study_hours = round(available_days * goal.daily_hours, 1)
    total_study_mins = int(total_study_hours * 60)
    # 每日时长是容量上限，不应强迫模型用碎任务填满所有分钟。
    suggested_tasks_min = max(1, min(12, math.ceil(available_days / 2)))
    suggested_tasks_max = max(suggested_tasks_min, min(24, available_days))

    # Keep the public lifecycle URL stable during rollout.  The server-side
    # assignment is authoritative; non-enrolled users continue through the
    # unchanged V1 implementation below.
    if plan_v2_assignment(current_user.id)["enabled"]:
        current_plan_v2 = await db.scalar(
            select(Plan)
            .where(Plan.goal_id == goal_id, Plan.is_current.is_(True))
            .order_by(Plan.created_at.desc())
            .limit(1)
        )
        return await _generate_macro_plan_v2(
            goal=goal,
            user=current_user,
            db=db,
            kb_mode=kb_mode,
            intent=user_intent_supplement,
            available_dates=available_dates,
            source_registry=source_registry,
            current_plan=current_plan_v2,
        )

    rest_note = {"weekday": "（已排除周末）", "weekend": "（已排除工作日）", "all": ""}.get(
        work_schedule, ""
    )

    prompt = (
        f"你是 Pilo 背后的计划生成工具。不要输出陪伴话术，也不要暴露内部能力名称。\n"
        f"{_work_plan_brief(goal_type)}"
        f"目标：{goal.title}\n"
        f"目标类型：{goal_type}\n"
        f"开始日期：{today.isoformat()}\n"
        f"截止日期：{goal.deadline}\n"
        f"可用天数：{available_days} 天{rest_note}，每日可用 {goal.daily_hours} 小时\n"
        f"总可用时长：{total_study_hours} 小时（约 {total_study_mins} 分钟）\n"
        f"当前水平：{goal.current_level}\n"
        + intent_note
        + contract_note
        + personalization_note
        + knowledge_map_context
        + kb_instruction
        + pacing_note
        + (f"\n【可引用资料原文】\n{source_context}\n" if source_context else "")
        + f"\n请生成一份完整的执行计划，时间范围覆盖全部 {available_days} 个可用日，划分成 2-4 个连续阶段。\n"
        f"【容量边界】每日 {goal.daily_hours} 小时和总计 {total_study_mins} 分钟均为上限，不是必须填满的配额；"
        "按完成目标真正需要的工作量估算，不要为了填满时间制造重复任务。\n"
        f"【任务数量】建议生成 {suggested_tasks_min}~{suggested_tasks_max} 个有明确产出的任务，每项通常 15~60 分钟。\n"
        f"【阶段划分】days 表示连续阶段所占的可用日，所有阶段 days 之和必须等于 {available_days}；"
        "阶段不得重叠，任务必须按前置依赖和实际执行顺序排列。不要输出日期，系统会在阶段时间窗内确定性排期。\n"
        "【行动任务要求】任务不是目录标题。每个任务必须说明 why_now、2-5个可直接执行的steps、"
        "可保存或检查的deliverable，以及1-3条done_criteria。objective必须包含可观测行为动词"
        "（如：能独立写出/能解释/能完成）+具体数量或时长指标。\n"
        "  ❌ 模糊示例：「熟练掌握循环语法」\n"
        "  ✅ 量化示例：「能独立写出3种循环结构各2个正确示例，不查文档」\n"
        "严格按以下JSON格式输出，不加任何解释：\n"
        "{\n"
        '  "phases": [\n'
        '    {"name": "阶段名", "days": 整数, "focus": "核心重点（30字内）",\n'
        '     "tasks": [{"title": "具体行动名称", "objective": "可核对的任务目标", '
        '"why_now": "为什么当前阶段先做它", "steps": ["步骤1", "步骤2"], '
        '"deliverable": "本次产出物", "done_criteria": ["验收标准1"], '
        '"prerequisites": ["可选前置条件"], "source_keys": ["S1-C1"], '
        '"concept_ids": ["仅填写上方 confirmed 知识点ID"], '
        '"estimated_mins": 整数, "type": "study|review|practice"}]}\n'
        "  ],\n"
        '  "total_tasks": 整数\n'
        "}"
    )

    result = await ainvoke_structured_checked(
        [HumanMessage(content=prompt)],
        validator=lambda content: _validate_macro_plan_output(
            content,
            kb_mode=kb_mode,
            source_keys=set(source_map),
        ),
        max_tokens=8192,
        temperature=0.3,
        model_kwargs={"response_format": {"type": "json_object"}},
    )
    raw = result.content.strip()

    plan_data: dict = {}
    try:
        start = raw.find("{")
        end = raw.rfind("}") + 1
        if start != -1 and end > start:
            plan_data = json.loads(raw[start:end])
    except Exception:
        pass

    phases = plan_data.get("phases") or []
    if not phases:
        raise HTTPException(status_code=502, detail="AI 生成计划失败，请重试")

    # 后处理：将 AI 返回的 days 按比例重新分配，确保总和等于实际可用天数
    weights = [max(1, p.get("days", 1)) for p in phases]
    for phase, phase_days in zip(phases, _allocate_phase_days(weights, available_days)):
        phase["days"] = phase_days

    # Normalize the model output into the user-visible execution contract and
    # assign deterministic dates before anything can become an active task.
    normalized_phases: list[dict] = []
    for phase in phases:
        normalized_phases.append(
            {
                "name": compact_text(str(phase.get("name") or "执行阶段"), 40),
                "focus": compact_text(str(phase.get("focus") or ""), 120),
                "days": int(phase.get("days") or 1),
                "tasks": [
                    _normalize_plan_task(task, source_map, concept_map, kb_mode)
                    for task in (phase.get("tasks") or [])
                    if isinstance(task, dict)
                ],
            }
        )
    if not any(phase["tasks"] for phase in normalized_phases):
        raise HTTPException(status_code=502, detail="AI 未生成可执行任务，请重试")

    scheduled = _schedule_plan_phases(normalized_phases, available_dates, goal.daily_hours)
    task_ret_idx = 0
    phases_out = []
    for p in normalized_phases:
        phase_task_list = p.get("tasks") or []
        phase_dates: list[date] = []
        tasks_out = []
        for t in phase_task_list:
            sched = scheduled[task_ret_idx] if task_ret_idx < len(scheduled) else None
            if sched:
                phase_dates.append(sched)
            tasks_out.append({**t, "scheduled_date": sched.isoformat() if sched else ""})
            task_ret_idx += 1
        phases_out.append(
            {
                "name": p["name"],
                "focus": p.get("focus", ""),
                "days": p.get("days", 0),
                "start_date": min(phase_dates).isoformat() if phase_dates else "",
                "end_date": max(phase_dates).isoformat() if phase_dates else "",
                "tasks": tasks_out,
            }
        )

    current_plan = (
        await db.execute(
            select(Plan)
            .where(Plan.goal_id == goal_id, Plan.is_current.is_(True))
            .order_by(Plan.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    replacement_count = 0
    if current_plan:
        replacement_count = int(
            await db.scalar(
                select(func.count(Task.id)).where(
                    Task.plan_id == current_plan.id,
                    Task.status.in_(["pending", "in_progress"]),
                )
            )
            or 0
        )
    next_version = (
        int(await db.scalar(select(func.max(Plan.version)).where(Plan.goal_id == goal_id)) or 0) + 1
    )
    estimated_completion_date = scheduled[-1].isoformat() if scheduled else goal.deadline
    source_item_ids = {source["item_id"] for source in source_registry}
    cited_keys = {
        ref["source_key"]
        for phase in phases_out
        for task in phase["tasks"]
        for ref in task["execution_guide"].get("source_refs", [])
    }
    draft_data = {"phases": phases_out, "total_tasks": sum(len(p["tasks"]) for p in phases_out)}
    plan = Plan(
        id=str(uuid.uuid4()),
        goal_id=goal_id,
        version=next_version,
        is_current=False,
        baseline=draft_data,
        content={
            "lifecycle": {
                "status": "draft",
                "kb_mode": kb_mode,
                "pacing_mode": pacing_mode,
                "start_date": available_dates[0].isoformat()
                if available_dates
                else today.isoformat(),
                "estimated_completion_date": estimated_completion_date,
                "source_summary": {
                    "mode": kb_mode,
                    "items_read": len(source_item_ids),
                    "excerpts_read": len(source_registry),
                    "excerpts_cited": len(cited_keys),
                },
                "replacement_summary": {
                    "current_plan_id": current_plan.id if current_plan else None,
                    "pending_tasks_to_replace": replacement_count,
                    "completed_tasks_preserved": True,
                },
            }
        },
        goal_intent_version=goal.intent_version or 1,
        goal_contract_snapshot=dict(goal.contract or {}),
    )
    db.add(plan)
    await emit(
        db,
        user_id=current_user.id,
        goal_id=goal_id,
        aggregate_type="plan",
        aggregate_id=plan.id,
        event_type="MacroPlanDraftGenerated",
        payload={
            "plan_version": plan.version,
            "goal_intent_version": plan.goal_intent_version,
            "task_count": draft_data["total_tasks"],
            "kb_mode": kb_mode,
            "source_items": len(source_item_ids),
            "source_excerpts": len(source_registry),
        },
    )
    await db.commit()
    return _draft_response(plan)


async def _confirm_plan_v2(
    *, goal: Goal, plan: Plan, current_user: User, db: AsyncSession
) -> dict:
    if not plan_v2_assignment(current_user.id)["enabled"]:
        raise HTTPException(status_code=409, detail="计划生成 V2 已关闭；可放弃草案或继续使用当前计划")
    lifecycle = _plan_lifecycle(plan)
    baseline = PlanV2.model_validate(plan.baseline or {}).model_dump()
    daily_budget = max(30, round(goal.daily_hours * 60))
    errors = validate_plan_v2(baseline, daily_budget_mins=daily_budget, kb_mode=lifecycle.get("kb_mode", "kb_reference"))
    if errors:
        raise HTTPException(status_code=422, detail={"code": "plan_v2_hard_gate_failed", "errors": errors})
    old_plans = (
        await db.execute(
            select(Plan)
            .where(Plan.goal_id == goal.id, Plan.is_current.is_(True))
            .order_by(Plan.created_at.desc())
            .with_for_update()
        )
    ).scalars().all()
    expected_id = (lifecycle.get("replacement_summary") or {}).get("current_plan_id")
    actual_id = old_plans[0].id if old_plans else None
    if expected_id != actual_id:
        raise HTTPException(status_code=409, detail="当前计划已变化，请重新生成草案")
    previous_states: list[dict] = []
    created_ids: list[str] = []
    activation_plan_id = plan.id
    try:
        for old_plan in old_plans:
            old_plan.is_current = False
            old_tasks = (
                await db.execute(select(Task).where(
                    Task.plan_id == old_plan.id,
                    Task.status.in_(["pending", "in_progress"]),
                ).with_for_update())
            ).scalars().all()
            for task in old_tasks:
                previous_states.append({"task_id": task.id, "status": task.status})
                task.status = "abandoned"
        for sequence, unit in enumerate(baseline["rolling_window"]):
            task = Task(
                id=str(uuid.uuid4()),
                goal_id=goal.id,
                plan_id=plan.id,
                title=unit["title"],
                description=unit["objective"],
                estimated_mins=unit["estimated_mins"],
                type="practice",
                scheduled_date=unit["scheduled_date"],
                stage_label=next((phase["name"] for phase in baseline["phases"] if phase["id"] == unit["phase_id"]), None),
                sequence_in_plan=sequence,
                status="pending",
                kb_refs=list(dict.fromkeys(ref["item_id"] for ref in unit["resources"] if ref.get("item_id"))),
                execution_guide={**unit, "contract_version": 2, "evidence": []},
            )
            db.add(task)
            created_ids.append(task.id)
        plan.is_current = True
        plan.content = {"lifecycle": {
            **lifecycle,
            "status": "active",
            "previous_plan_ids": [item.id for item in old_plans],
            "previous_task_states": previous_states,
            "activated_at": utc_now().isoformat(),
        }}
        await emit(
            db,
            user_id=current_user.id,
            goal_id=goal.id,
            aggregate_type="plan",
            aggregate_id=plan.id,
            event_type="PlanV2Activated",
            payload={"created_count": len(created_ids), "replaced_count": len(previous_states), "contract_version": 2, "contains_user_content": False},
        )
        await db.commit()
    except Exception:
        await db.rollback()
        logger.exception("plan_v2_activation_rolled_back plan_id=%s", activation_plan_id)
        raise
    return {
        "plan_id": plan.id,
        "status": "active",
        "created_task_ids": created_ids,
        "created_tasks": len(created_ids),
        "replaced_tasks": len(previous_states),
        "can_undo": True,
        "contract_version": 2,
    }


@router.post("/macro-plan/{goal_id}/{plan_id}/confirm")
async def confirm_macro_plan(
    goal_id: str,
    plan_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    goal = (
        await db.execute(select(Goal).where(Goal.id == goal_id, Goal.user_id == current_user.id))
    ).scalar_one_or_none()
    if not goal:
        raise HTTPException(status_code=404, detail="目标不存在")
    plan = (
        await db.execute(
            select(Plan).where(Plan.id == plan_id, Plan.goal_id == goal_id).with_for_update()
        )
    ).scalar_one_or_none()
    if not plan:
        raise HTTPException(status_code=404, detail="计划草案不存在")
    lifecycle = _plan_lifecycle(plan)
    if lifecycle.get("status") != "draft":
        raise HTTPException(status_code=409, detail="该草案已处理，无法重复采用")
    if (plan.goal_intent_version or 1) != (goal.intent_version or 1):
        raise HTTPException(status_code=409, detail="目标定义已更新，请重新生成计划草案")
    if (plan.baseline or {}).get("contract_version") == 2:
        return await _confirm_plan_v2(
            goal=goal,
            plan=plan,
            current_user=current_user,
            db=db,
        )

    old_plans = (
        (
            await db.execute(
                select(Plan)
                .where(Plan.goal_id == goal_id, Plan.is_current.is_(True))
                .order_by(Plan.created_at.desc())
            )
        )
        .scalars()
        .all()
    )
    expected_current_plan_id = (lifecycle.get("replacement_summary") or {}).get("current_plan_id")
    actual_current_plan_id = old_plans[0].id if old_plans else None
    if expected_current_plan_id != actual_current_plan_id:
        raise HTTPException(status_code=409, detail="当前计划已变化，请重新生成草案后再采用")
    previous_task_states: list[dict] = []
    for old_plan in old_plans:
        old_plan.is_current = False
        old_tasks = (
            (
                await db.execute(
                    select(Task).where(
                        Task.plan_id == old_plan.id,
                        Task.status.in_(["pending", "in_progress"]),
                    )
                )
            )
            .scalars()
            .all()
        )
        for old_task in old_tasks:
            previous_task_states.append({"task_id": old_task.id, "status": old_task.status})
            old_task.status = "abandoned"

    task_count = 0
    created_task_ids: list[str] = []
    for phase in (plan.baseline or {}).get("phases") or []:
        for task_data in phase.get("tasks") or []:
            guide = dict(task_data.get("execution_guide") or {})
            refs = guide.get("source_refs") or []
            task = Task(
                id=str(uuid.uuid4()),
                goal_id=goal_id,
                plan_id=plan.id,
                title=task_data.get("title") or f"任务 {task_count + 1}",
                description=task_data.get("objective") or None,
                estimated_mins=int(task_data.get("estimated_mins") or 30),
                type=task_data.get("type") or "study",
                scheduled_date=task_data.get("scheduled_date") or goal.deadline,
                stage_label=phase.get("name") or None,
                sequence_in_plan=task_count,
                status="pending",
                kb_refs=list(
                    dict.fromkeys(ref.get("item_id") for ref in refs if ref.get("item_id"))
                ),
                execution_guide=guide,
            )
            db.add(task)
            created_task_ids.append(task.id)
            task_count += 1

    plan.is_current = True
    plan.content = {
        **(plan.content or {}),
        "lifecycle": {
            **lifecycle,
            "status": "active",
            "previous_plan_ids": [old_plan.id for old_plan in old_plans],
            "previous_task_states": previous_task_states,
            "activated_at": utc_now().isoformat(),
        },
    }
    await emit(
        db,
        user_id=current_user.id,
        goal_id=goal_id,
        aggregate_type="plan",
        aggregate_id=plan.id,
        event_type="MacroPlanActivated",
        payload={
            "plan_version": plan.version,
            "created_task_ids": created_task_ids,
            "replaced_task_ids": [row["task_id"] for row in previous_task_states],
            "goal_intent_version": plan.goal_intent_version,
        },
    )
    await db.commit()
    # Return the persisted state, not the proposed payload.
    persisted = (
        (
            await db.execute(
                select(Task).where(Task.plan_id == plan.id).order_by(Task.sequence_in_plan)
            )
        )
        .scalars()
        .all()
    )
    return {
        "plan_id": plan.id,
        "status": "active",
        "created_task_ids": [task.id for task in persisted],
        "created_tasks": len(persisted),
        "replaced_tasks": len(previous_task_states),
        "can_undo": True,
    }


@router.post("/macro-plan/{goal_id}/{plan_id}/cancel")
async def cancel_macro_plan_draft(
    goal_id: str,
    plan_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    plan = (
        await db.execute(
            select(Plan)
            .join(Goal, Goal.id == Plan.goal_id)
            .where(
                Plan.id == plan_id,
                Plan.goal_id == goal_id,
                Goal.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if not plan:
        raise HTTPException(status_code=404, detail="计划草案不存在")
    lifecycle = _plan_lifecycle(plan)
    if lifecycle.get("status") != "draft":
        raise HTTPException(status_code=409, detail="只有未采用的草案可以放弃")
    plan.content = {**(plan.content or {}), "lifecycle": {**lifecycle, "status": "cancelled"}}
    await emit(
        db,
        user_id=current_user.id,
        goal_id=goal_id,
        aggregate_type="plan",
        aggregate_id=plan.id,
        event_type="MacroPlanDraftCancelled",
        payload={"plan_version": plan.version},
    )
    await db.commit()
    return {"plan_id": plan.id, "status": "cancelled"}


@router.post("/macro-plan/{goal_id}/{plan_id}/undo")
async def undo_macro_plan_activation(
    goal_id: str,
    plan_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    plan = (
        await db.execute(
            select(Plan)
            .join(Goal, Goal.id == Plan.goal_id)
            .where(
                Plan.id == plan_id,
                Plan.goal_id == goal_id,
                Goal.user_id == current_user.id,
                Plan.is_current.is_(True),
            )
        )
    ).scalar_one_or_none()
    if not plan:
        raise HTTPException(status_code=404, detail="当前计划不存在")
    lifecycle = _plan_lifecycle(plan)
    if lifecycle.get("status") != "active":
        raise HTTPException(status_code=409, detail="该计划无法撤销")

    new_tasks = (await db.execute(select(Task).where(Task.plan_id == plan.id))).scalars().all()
    for task in new_tasks:
        if task.status != "completed":
            task.status = "abandoned"
    previous_ids = lifecycle.get("previous_plan_ids") or []
    if previous_ids:
        previous_plan = (
            await db.execute(
                select(Plan)
                .where(Plan.id.in_(previous_ids))
                .order_by(Plan.created_at.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if previous_plan:
            previous_plan.is_current = True
    previous_states = {
        row["task_id"]: row["status"] for row in lifecycle.get("previous_task_states") or []
    }
    if previous_states:
        previous_tasks = (
            (await db.execute(select(Task).where(Task.id.in_(previous_states)))).scalars().all()
        )
        for task in previous_tasks:
            task.status = previous_states[task.id]
    plan.is_current = False
    plan.content = {
        **(plan.content or {}),
        "lifecycle": {**lifecycle, "status": "undone", "undone_at": utc_now().isoformat()},
    }
    await emit(
        db,
        user_id=current_user.id,
        goal_id=goal_id,
        aggregate_type="plan",
        aggregate_id=plan.id,
        event_type="MacroPlanActivationUndone",
        payload={
            "restored_plan_ids": previous_ids,
            "restored_task_ids": list(previous_states),
        },
    )
    await db.commit()
    return {
        "plan_id": plan.id,
        "status": "undone",
        "restored_plan_id": previous_ids[-1] if previous_ids else None,
        "restored_tasks": len(previous_states),
    }


@router.post("/plans/{goal_id}/expand-window")
async def expand_plan_v2_window(
    goal_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    if not plan_v2_assignment(current_user.id)["enabled"]:
        raise HTTPException(status_code=404, detail="计划生成 V2 未对当前账号开放")
    goal = await db.scalar(select(Goal).where(Goal.id == goal_id, Goal.user_id == current_user.id))
    if not goal:
        raise HTTPException(status_code=404, detail="目标不存在")
    plan = await db.scalar(select(Plan).where(
        Plan.goal_id == goal_id,
        Plan.is_current.is_(True),
    ).with_for_update())
    if not plan or (plan.baseline or {}).get("contract_version") != 2:
        raise HTTPException(status_code=409, detail="当前计划不支持滚动展开")
    tasks = (
        await db.execute(select(Task).where(Task.plan_id == plan.id).order_by(Task.sequence_in_plan))
    ).scalars().all()
    if any(task.status in {"pending", "in_progress"} for task in tasks):
        raise HTTPException(status_code=409, detail="请先完成或跳过当前窗口")
    last_date = max((date.fromisoformat(task.scheduled_date) for task in tasks), default=local_date_for_timezone(current_user.timezone))
    remaining_dates = _get_available_dates(
        last_date + timedelta(days=1),
        _plan_scheduling_deadline(goal),
        goal.work_schedule or "all",
    )
    if not remaining_dates:
        return {"status": "complete", "created_tasks": 0, "contract_version": 2}

    mastery_rows = (
        await db.execute(select(TaskMasteryRecord).where(
            TaskMasteryRecord.goal_id == goal_id,
            TaskMasteryRecord.task_id.in_([task.id for task in tasks] or [""]),
        ).order_by(TaskMasteryRecord.created_at.desc()))
    ).scalars().all()
    mastery_by_task: dict[str, TaskMasteryRecord] = {}
    for row in mastery_rows:
        mastery_by_task.setdefault(row.task_id, row)
    evidence = {
        "tasks": [
            {
                "unit_id": (task.execution_guide or {}).get("id"),
                "status": task.status,
                "estimated_mins": task.estimated_mins,
                "actual_mins": task.actual_mins,
                "mastery_level": task.mastery_level,
                "assessment": (mastery_by_task[task.id].notes if task.id in mastery_by_task else None),
                "locked": bool((task.execution_guide or {}).get("locked")),
                "source_keys": [ref.get("source_key") for ref in (task.execution_guide or {}).get("resources", [])],
            }
            for task in tasks[-7:]
        ],
        "remaining_learning_days": len(remaining_dates),
        "remaining_capacity_minutes": len(remaining_dates) * max(30, round(goal.daily_hours * 60)),
    }
    source_refs = [
        ref
        for task in tasks[-7:]
        for ref in (task.execution_guide or {}).get("resources", [])
        if ref.get("source_key")
    ]
    current = PlanV2.model_validate(plan.baseline or {}).model_dump()
    daily_budget = max(30, round(goal.daily_hours * 60))
    started = time.monotonic()
    output: dict | None = None
    errors: list[dict[str, str]] = []
    failure_kind: str | None = None
    try:
        response = await ainvoke_structured_checked(
            [HumanMessage(content=_plan_v2_prompt(
                goal=goal,
                dates=remaining_dates,
                daily_budget=daily_budget,
                capacity=current["strategy"]["capacity_minutes"],
                buffer=current["strategy"]["buffer_minutes"],
                kb_mode=_plan_lifecycle(plan).get("kb_mode", "kb_reference"),
                intent="保持既有目标策略和阶段门槛，只生成下一窗口",
                sources=source_refs,
                evidence=evidence,
            ))],
            validator=require_json_object,
            max_tokens=8192,
            temperature=0.2,
            model_kwargs={"response_format": {"type": "json_object"}},
        )
        raw = response.content.strip()
        output = json.loads(raw[raw.find("{") : raw.rfind("}") + 1])
        if output:
            output["strategy"] = current["strategy"]
            output["phases"] = current["phases"]
        errors = validate_plan_v2(output or {}, daily_budget_mins=daily_budget, kb_mode=_plan_lifecycle(plan).get("kb_mode", "kb_reference"))
    except Exception as exc:
        failure_kind = type(exc).__name__
        output = None
    fallback_used = output is None or bool(errors)
    if fallback_used:
        fallback = plan_v2_fallback(
            title=goal.title,
            learning_dates=remaining_dates,
            daily_budget_mins=daily_budget,
            capacity_minutes=current["strategy"]["capacity_minutes"],
            buffer_minutes=current["strategy"]["buffer_minutes"],
            kb_mode=_plan_lifecycle(plan).get("kb_mode", "kb_reference"),
            sources=source_refs,
            exclusions=current["strategy"]["exclusions"],
            evidence=evidence,
        )
        fallback["strategy"] = current["strategy"]
        fallback["phases"] = current["phases"]
        output = fallback
    output = PlanV2.model_validate(output).model_dump()
    errors = validate_plan_v2(output, daily_budget_mins=daily_budget, kb_mode=_plan_lifecycle(plan).get("kb_mode", "kb_reference"))
    if errors:
        raise HTTPException(status_code=502, detail={"code": "next_window_hard_gate_failed", "errors": errors})
    history = list((plan.content or {}).get("window_history") or [])
    history.append({
        "window": current["rolling_window"],
        "evidence": evidence,
        "generation": {"kind": "fallback" if fallback_used else "model", "fallback_used": fallback_used, "failure_kind": failure_kind, "latency_ms": round((time.monotonic() - started) * 1000)},
    })
    current["rolling_window"] = output["rolling_window"]
    plan.baseline = current
    plan.content = {**(plan.content or {}), "window_history": history, "lifecycle": {**_plan_lifecycle(plan), "last_window_generation": history[-1]["generation"]}}
    start_sequence = max((task.sequence_in_plan or 0 for task in tasks), default=-1) + 1
    for offset, unit in enumerate(current["rolling_window"]):
        db.add(Task(
            id=str(uuid.uuid4()),
            goal_id=goal_id,
            plan_id=plan.id,
            title=unit["title"],
            description=unit["objective"],
            estimated_mins=unit["estimated_mins"],
            type="practice",
            scheduled_date=unit["scheduled_date"],
            stage_label=next((phase["name"] for phase in current["phases"] if phase["id"] == unit["phase_id"]), None),
            sequence_in_plan=start_sequence + offset,
            status="pending",
            kb_refs=[ref["item_id"] for ref in unit["resources"] if ref.get("item_id")],
            execution_guide={**unit, "contract_version": 2, "evidence": []},
        ))
    await emit(
        db,
        user_id=current_user.id,
        goal_id=goal_id,
        aggregate_type="plan",
        aggregate_id=plan.id,
        event_type="PlanV2WindowExpanded",
        payload={"generation_kind": history[-1]["generation"]["kind"], "fallback_used": fallback_used, "created_count": len(current["rolling_window"]), "evidence_task_count": len(evidence["tasks"]), "contains_user_content": False},
    )
    await db.commit()
    return {"status": "expanded", "created_tasks": len(current["rolling_window"]), "rolling_window": current["rolling_window"], "generation": history[-1]["generation"]}


class ReviewQuestion(BaseModel):
    id: str
    question: str
    hint: str


class GoalReview(BaseModel):
    goalId: str
    goalTitle: str
    questions: list[ReviewQuestion]


class DailyBriefOut(BaseModel):
    date: str
    summary: str
    goalReviews: list[GoalReview]
    insight: str
    recommendedAction: str = ""


async def _generate_review_questions(
    goal_title: str,
    tasks: list,
    kb_items: list,
    count: int = 3,
) -> list[ReviewQuestion]:
    task_lines = "\n".join(f"- {t.title}（约 {t.estimated_mins} 分钟）" for t in tasks)
    kb_context = "\n".join(item.content[:300] for item in kb_items[:2])
    n = count
    prompt = (
        f"目标：{goal_title}\n"
        f"昨日完成的学习任务：\n{task_lines}\n"
        + (f"\n相关知识内容（节选）：\n{kb_context}\n" if kb_context else "")
        + f"\n请针对以上内容生成 {n} 道 10 分钟快速复习题。\n"
        "要求：\n"
        "- question：测试昨日内容理解的简洁问题（30字以内）\n"
        "- hint：答题关键点或提示（60字以内）\n"
        "只输出 JSON 数组，不含其他文字：\n"
        '[{"question":"...","hint":"..."}]'
    )
    llm = create_interactive_llm(temperature=0.3)
    resp = await llm.ainvoke([HumanMessage(content=prompt)])
    raw = resp.content.strip()
    if "```" in raw:
        raw = raw.split("```")[1]
        if raw.startswith("json"):
            raw = raw[4:]
        raw = raw.split("```")[0]
    try:
        parsed = json.loads(raw.strip())
    except (json.JSONDecodeError, ValueError) as e:
        logger.warning("LLM returned invalid JSON for review questions: %s", e)
        raise
    return [
        ReviewQuestion(id=str(uuid.uuid4()), question=item["question"], hint=item["hint"])
        for item in parsed[:n]
    ]


def _fallback_questions(tasks: list) -> list[ReviewQuestion]:
    return [
        ReviewQuestion(
            id=t.id,
            question=f"回顾「{t.title}」，核心要点是什么？",
            hint=f"昨日学习，预计 {t.estimated_mins} 分钟",
        )
        for t in tasks[:3]
    ]


async def _upsert_brief_cache(
    user_id: str, db: AsyncSession, brief_dict: dict, generated_by: str
) -> None:
    today = date.today().isoformat()
    bind = db.get_bind()

    if bind.dialect.name == "postgresql":
        from sqlalchemy.dialects.postgresql import insert as pg_insert

        stmt = (
            pg_insert(DailyBriefCache)
            .values(
                id=str(uuid.uuid4()),
                user_id=user_id,
                date=today,
                content=brief_dict,
                is_read=False,
                generated_by=generated_by,
            )
            .on_conflict_do_update(
                constraint="uq_daily_brief_cache_user_date",
                set_={
                    "content": brief_dict,
                    "generated_by": generated_by,
                    "generated_at": utc_now(),
                },
            )
        )
        await db.execute(stmt)
    else:
        cached = (
            await db.execute(
                select(DailyBriefCache).where(
                    DailyBriefCache.user_id == user_id,
                    DailyBriefCache.date == today,
                )
            )
        ).scalar_one_or_none()
        if cached:
            cached.content = brief_dict
            cached.generated_by = generated_by
            cached.generated_at = utc_now()
        else:
            db.add(
                DailyBriefCache(
                    id=str(uuid.uuid4()),
                    user_id=user_id,
                    date=today,
                    content=brief_dict,
                    is_read=False,
                    generated_by=generated_by,
                )
            )
    await db.commit()


async def _build_daily_brief_for_user(
    user_id: str, db: AsyncSession, count: int = 3
) -> dict | None:
    today = date.today().isoformat()
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    seven_days_ago = (date.today() - timedelta(days=7)).isoformat()

    recent_checkins = (
        (
            await db.execute(
                select(CheckinRecord)
                .where(
                    CheckinRecord.user_id == user_id,
                    CheckinRecord.date >= seven_days_ago,
                    CheckinRecord.mode != "natural",
                )
                .order_by(CheckinRecord.date.desc())
            )
        )
        .scalars()
        .all()
    )

    if not recent_checkins:
        return None

    # 连续打卡天数
    streak = 0
    checkin_dates = {c.date for c in recent_checkins}
    check_date = date.today() if today in checkin_dates else date.today() - timedelta(days=1)
    while check_date.isoformat() in checkin_dates:
        streak += 1
        check_date -= timedelta(days=1)

    # 昨日完成任务（用于 summary 统计）
    yesterday_tasks = (
        (
            await db.execute(
                select(Task)
                .join(Goal, Task.goal_id == Goal.id)
                .where(
                    Goal.user_id == user_id,
                    Task.scheduled_date == yesterday,
                    Task.status == "completed",
                )
                .limit(15)
            )
        )
        .scalars()
        .all()
    )

    # 所有活跃目标（复习题覆盖全部目标，不限于昨天）
    active_goals = (
        (await db.execute(select(Goal).where(Goal.user_id == user_id, Goal.status == "active")))
        .scalars()
        .all()
    )

    # 今日任务统计
    today_tasks = (
        (
            await db.execute(
                select(Task)
                .join(Goal, Task.goal_id == Goal.id)
                .where(Goal.user_id == user_id, Task.scheduled_date == today)
            )
        )
        .scalars()
        .all()
    )
    today_done = sum(1 for t in today_tasks if t.status == "completed")
    today_total = len(today_tasks)

    # 构建 summary
    last = recent_checkins[0]
    avg_rate = sum(c.completion_rate for c in recent_checkins) / len(recent_checkins)
    if last.date == today:
        summary = f"今日已打卡，完成率 {round(last.completion_rate * 100)}%。近7天平均完成率 {round(avg_rate * 100)}%。"
    else:
        mins = sum(t.estimated_mins for t in yesterday_tasks)
        summary = f"昨日完成 {len(yesterday_tasks)} 项任务"
        if mins:
            summary += f"，累计约 {round(mins / 60, 1)} 小时"
        summary += f"。近7天平均完成率 {round(avg_rate * 100)}%"
        summary += (
            "，表现优秀！"
            if avg_rate >= 0.8
            else "，继续加油！"
            if avg_rate >= 0.5
            else "，注意调整节奏。"
        )

    # 构建 goalReviews
    goal_reviews: list[GoalReview] = []
    for goal in active_goals:
        recent_tasks = (
            (
                await db.execute(
                    select(Task)
                    .where(
                        Task.goal_id == goal.id,
                        Task.status == "completed",
                        Task.scheduled_date >= seven_days_ago,
                    )
                    .order_by(Task.scheduled_date.desc())
                    .limit(5)
                )
            )
            .scalars()
            .all()
        )
        if not recent_tasks:
            continue
        kb_items = (
            (
                await db.execute(
                    select(KnowledgeItem)
                    .where(
                        or_(
                            KnowledgeItem.goal_id == goal.id,
                            KnowledgeItem.goal_links.any(KnowledgeItemGoalLink.goal_id == goal.id),
                        ),
                        KnowledgeItem.source_type != "chat_note",
                    )
                    .limit(2)
                )
            )
            .scalars()
            .all()
        )
        effective_count = min(count, max(1, len(recent_tasks)))
        try:
            questions = await _generate_review_questions(
                goal.title, recent_tasks, kb_items, effective_count
            )
        except Exception:
            questions = _fallback_questions(recent_tasks)
        goal_reviews.append(
            GoalReview(
                goalId=goal.id,
                goalTitle=goal.title,
                questions=questions,
            )
        )

    # 构建 insight
    if streak >= 7:
        insight = f"连续打卡 {streak} 天！按当前节奏正稳步推进目标。"
    elif streak >= 3:
        insight = f"已连续打卡 {streak} 天，保持这个节奏！"
    elif streak >= 1:
        insight = f"今天是连续打卡第 {streak} 天，坚持下去！"
    else:
        insight = "今天是重新出发的好时机，完成今日 Check-in 开始积累连续打卡！"

    if today_total > 0:
        insight += f" 今日任务 {today_done}/{today_total} 已完成。"

    # 推荐行动：今日最高优先级未完成任务
    priority_order = {"high": 0, "medium": 1, "low": 2}
    pending = [t for t in today_tasks if t.status != "completed"]
    pending.sort(key=lambda t: priority_order.get(t.priority or "low", 2))
    if pending:
        recommended_action = f"建议先完成：{pending[0].title}"
    elif today_total > 0:
        recommended_action = "今日任务已全部完成，干得漂亮！"
    else:
        recommended_action = "暂无今日任务，可前往目标页添加计划。"

    return DailyBriefOut(
        date=today,
        summary=summary,
        goalReviews=goal_reviews,
        insight=insight,
        recommendedAction=recommended_action,
    ).model_dump()


@router.get("/daily-brief", response_model=DailyBriefOut | None)
async def daily_brief(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    count: int = Query(default=3, ge=1, le=5),
    refresh: bool = Query(default=False),
) -> DailyBriefOut | None:
    today = date.today().isoformat()
    if not refresh:
        cached = (
            await db.execute(
                select(DailyBriefCache).where(
                    DailyBriefCache.user_id == current_user.id,
                    DailyBriefCache.date == today,
                )
            )
        ).scalar_one_or_none()
        if cached:
            if count != 3:
                pass  # bypass cache, regenerate below
            else:
                if not cached.is_read:
                    await db.execute(
                        update(DailyBriefCache)
                        .where(DailyBriefCache.id == cached.id)
                        .values(is_read=True)
                    )
                    await db.commit()
                return DailyBriefOut(**cached.content)

    brief_dict = await _build_daily_brief_for_user(current_user.id, db, count)
    if not brief_dict:
        return None
    await _upsert_brief_cache(current_user.id, db, brief_dict, "on_demand")
    return DailyBriefOut(**brief_dict)


@router.get("/daily-brief/goal/{goal_id}", response_model=GoalReview | None)
async def refresh_goal_review(
    goal_id: str,
    count: int = Query(default=3, ge=1, le=10),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GoalReview | None:
    """单目标重新生成复习题（用户手动调整题数时调用）"""
    seven_days_ago = (date.today() - timedelta(days=7)).isoformat()
    goal = (await db.execute(select(Goal).where(Goal.id == goal_id))).scalar_one_or_none()
    if not goal or goal.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Goal not found")

    goal_tasks = (
        (
            await db.execute(
                select(Task)
                .where(
                    Task.goal_id == goal_id,
                    Task.status == "completed",
                    Task.scheduled_date >= seven_days_ago,
                )
                .order_by(Task.scheduled_date.desc())
                .limit(5)
            )
        )
        .scalars()
        .all()
    )

    if not goal_tasks:
        return None

    kb_items = (
        (
            await db.execute(
                select(KnowledgeItem)
                .where(
                    or_(
                        KnowledgeItem.goal_id == goal_id,
                        KnowledgeItem.goal_links.any(KnowledgeItemGoalLink.goal_id == goal_id),
                    ),
                    KnowledgeItem.source_type != "chat_note",
                )
                .limit(2)
            )
        )
        .scalars()
        .all()
    )

    try:
        questions = await _generate_review_questions(
            goal.title, list(goal_tasks), list(kb_items), count
        )
    except Exception:
        questions = _fallback_questions(list(goal_tasks))

    return GoalReview(goalId=goal_id, goalTitle=goal.title, questions=questions)


class VerifyRequest(BaseModel):
    goal_id: str
    task_id: str


class VerifyAnswerRequest(BaseModel):
    goal_id: str
    task_id: str
    answer: str


def _verification_source_allowed(item: KnowledgeItem) -> bool:
    metadata = item.source_metadata or {}
    if not metadata:
        return True
    return "verify_mastery" in set(metadata.get("learning_use") or [])


async def _verification_grounding(
    db: AsyncSession, task: Task, goal: Goal
) -> tuple[str, list[dict], str | None]:
    """Return (mode, auditable source refs, criterion).

    A title alone is never considered source-grounded.  We only cite actual
    stored content (or a previously generated, item-linked excerpt) and only
    when the source contract permits mastery verification.
    """
    guide = dict(task.execution_guide or {})
    requested_ids = {
        str(value)
        for value in (task.kb_refs or [])
        if value
    }
    requested_ids.update(
        str(ref.get("item_id"))
        for ref in ((guide.get("source_refs") or []) + (guide.get("resources") or []))
        if ref.get("item_id")
    )
    items = []
    if requested_ids:
        items = list(
            (
                await db.execute(
                    select(KnowledgeItem).where(
                        KnowledgeItem.user_id == goal.user_id,
                        KnowledgeItem.id.in_(requested_ids),
                    )
                )
            )
            .scalars()
            .all()
        )
    refs: list[dict] = []
    for item in items:
        if not _verification_source_allowed(item):
            continue
        text = _compact_plan_source_text(
            item.normalized_content or item.content or item.summary, 900
        )
        if not text:
            continue
        refs.append(
            {
                "source_item_id": item.id,
                "source_title": item.title,
                "quote": text[:600],
                "locator": f"《{item.title}》",
                "content_version": int(getattr(item, "content_version", 1) or 1),
            }
        )
    if refs:
        return "source_grounded", refs[:3], None
    criteria = [
        str(value).strip()
        for value in ((guide.get("done_criteria") or []) + (guide.get("pass_criteria") or []))
        if str(value).strip()
    ]
    criteria.extend(
        str(value).strip()
        for value in ((goal.contract or {}).get("success_criteria") or [])
        if str(value).strip()
    )
    if criteria:
        return "criteria_grounded", [], "；".join(dict.fromkeys(criteria))[:600]
    return "reflection_only", [], None


@router.post("/verify")
async def verify_start(
    body: VerifyRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    task = (
        await db.execute(
            select(Task)
            .join(Goal, Task.goal_id == Goal.id)
            .where(
                Task.id == body.task_id,
                Goal.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")

    goal = (
        await db.execute(select(Goal).where(Goal.id == task.goal_id, Goal.user_id == current_user.id))
    ).scalar_one()
    mode, grounding_refs, criterion = await _verification_grounding(db, task, goal)

    guide = dict(task.execution_guide or {})
    prescribed_questions = (guide.get("assessment") or {}).get("must_answer") or []
    source_context = "\n".join(
        f"- {ref.get('locator', ref.get('item_title', '参考资料'))}：{ref.get('snippet', '')}"
        for ref in ((guide.get("source_refs") or []) + (guide.get("resources") or []))[:4]
    )
    if grounding_refs:
        source_context = "\n".join(f"- {ref['locator']}：{ref['quote']}" for ref in grounding_refs)
    task_notes = (
        (
            await db.execute(
                select(KnowledgeItem)
                .where(
                    KnowledgeItem.user_id == current_user.id,
                    KnowledgeItem.task_id == task.id,
                )
                .order_by(KnowledgeItem.updated_at.desc())
                .limit(3)
            )
        )
        .scalars()
        .all()
    )
    note_context = "\n".join(
        f"- {note.title}：{_compact_plan_source_text(note.normalized_content or note.content, 500)}"
        for note in task_notes
    )

    prompt = (
        f"学习者刚完成了任务「{task.title}」。\n\n"
        f"任务目标：{task.description or guide.get('deliverable', '')}\n"
        f"任务产出：{guide.get('deliverable', '')}\n"
        f"验收标准：{json.dumps(guide.get('done_criteria') or [], ensure_ascii=False)}\n"
        + (f"目标成功标准：{criterion}\n" if criterion else "")
        + (f"引用资料：\n{source_context}\n" if source_context else "")
        + (f"学习者笔记：\n{note_context}\n" if note_context else "")
        + "\n"
        "请生成一道深度检验理解的题目，以及该题目的参考答案要点。\n"
        "要求：\n"
        "- 问题聚焦原理理解、应用场景或知识间的联系，而非可以直接搜索到的事实\n"
        "- 参考答案列出3-5个核心要点，每个要点一行，供学习者自我对照\n\n"
        "严格按以下JSON格式输出，不加任何额外内容：\n"
        '{"question": "问题内容", "answer_hint": "要点1\\n要点2\\n要点3"}'
    )
    result = await ainvoke_structured_checked(
        [HumanMessage(content=prompt)],
        validator=require_json_object,
        max_tokens=500,
        model_kwargs={"response_format": {"type": "json_object"}},
    )
    raw = result.content.strip()
    try:
        start, end = raw.find("{"), raw.rfind("}") + 1
        parsed = json.loads(raw[start:end])
        question = parsed.get("question", "").strip()
        answer_hint = parsed.get("answer_hint", "").strip()
    except Exception:
        question = raw
        answer_hint = ""

    if prescribed_questions and mode != "reflection_only":
        question = str(prescribed_questions[0])
        answer_hint = "\n".join(str(item) for item in (guide.get("pass_criteria") or []))

    if mode == "reflection_only":
        question = f"回顾「{task.title}」：你实际做了什么，哪里仍不确定，下一步准备如何补齐？"
        answer_hint = "这次只记录执行回顾。缺少可供核对的资料或验收标准。"
    _verify_cache[f"{current_user.id}:{body.task_id}"] = {
        "question": question,
        "mode": mode,
        "grounding": grounding_refs,
        "criterion": criterion,
    }
    return {
        "question": question,
        "answer_hint": answer_hint,
        "mode": mode,
        "grounding": grounding_refs,
        "criterion": criterion,
        "can_record_mastery": mode != "reflection_only",
        "rationale": {
            "source_grounded": "问题依据任务关联资料中的可引用正文。",
            "criteria_grounded": "没有可引用资料，问题依据任务/目标的验收标准。",
            "reflection_only": "没有可验证的资料或验收标准，只能记录反思。",
        }[mode],
    }


@router.post("/verify/answer")
async def verify_answer(
    body: VerifyAnswerRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    task = (
        await db.execute(
            select(Task)
            .join(Goal, Task.goal_id == Goal.id)
            .where(
                Task.id == body.task_id,
                Goal.user_id == current_user.id,
            )
        )
    ).scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")

    cached = _verify_cache.get(f"{current_user.id}:{body.task_id}", {})
    question = cached.get("question") or f"谈谈你对「{task.title}」的理解"
    mode = cached.get("mode", "reflection_only")
    grounding_refs = cached.get("grounding") or []
    criterion = cached.get("criterion")

    guide = dict(task.execution_guide or {})
    source_context = "\n".join(
        f"- {ref.get('locator', ref.get('item_title', '参考资料'))}：{ref.get('snippet', '')}"
        for ref in ((guide.get("source_refs") or []) + (guide.get("resources") or []))[:4]
    )
    if grounding_refs:
        source_context = "\n".join(f"- {ref['locator']}：{ref['quote']}" for ref in grounding_refs)
    task_notes = (
        (
            await db.execute(
                select(KnowledgeItem)
                .where(
                    KnowledgeItem.user_id == current_user.id,
                    KnowledgeItem.task_id == task.id,
                )
                .order_by(KnowledgeItem.updated_at.desc())
                .limit(3)
            )
        )
        .scalars()
        .all()
    )
    note_context = "\n".join(
        f"- {note.title}：{_compact_plan_source_text(note.normalized_content or note.content, 500)}"
        for note in task_notes
    )

    llm = create_critical_llm(max_tokens=700)
    eval_prompt = (
        f"任务：「{task.title}」\n"
        f"任务目标：{task.description or ''}\n"
        f"任务产出：{guide.get('deliverable') or (guide.get('project_task') or {}).get('deliverable', '')}\n"
        f"验收标准：{json.dumps((guide.get('done_criteria') or []) + (guide.get('pass_criteria') or []), ensure_ascii=False)}\n"
        + (f"目标成功标准：{criterion}\n" if criterion else "")
        + (f"引用资料：\n{source_context}\n" if source_context else "")
        + (f"学习者笔记：\n{note_context}\n" if note_context else "")
        + f"考查问题：{question}\n"
        f"学习者回答：{body.answer}\n\n"
        "你是一位严格但友善的学习导师，请对学习者的回答进行全面评估。\n"
        "评分标准：\n"
        "- 90-100：概念清晰、有深度，能举例或联系实际\n"
        "- 70-89：基本掌握，有少量不准确或遗漏\n"
        "- 60-69：理解浅显，答到了部分要点但缺乏深度\n"
        "- 0-59：答非所问、概念混淆或严重遗漏核心内容\n\n"
        "评分规则：score >= 80 为 passed；60-79 为 partial；0-59 为 failed。"
        "只列出学习者实际缺失的 weak_points，不得泛化到整个任务。\n\n"
        "严格按以下JSON格式输出，不加任何额外内容：\n"
        '{"score": 数字, "result": "passed|partial|failed", "weak_points": ["具体薄弱项"], '
        '"feedback": "2-3句具体评语，指出亮点和不足", '
        '"suggestion": "仅针对薄弱项的最小补救，否则为null", '
        '"follow_up": "部分通过时的一个追问，否则为null"}'
    )
    if mode == "reflection_only":
        eval_prompt += "\n注意：这是反思记录，不是资料掌握验收；不要声称用户已掌握教材内容。\n"
    result = await llm.ainvoke([HumanMessage(content=eval_prompt)])
    raw = result.content.strip()

    assessment_valid = True
    try:
        start, end = raw.find("{"), raw.rfind("}") + 1
        parsed = json.loads(raw[start:end])
        score = max(0, min(100, int(parsed["score"])))
        assessment_result = str(parsed["result"])
        if assessment_result not in {"passed", "partial", "failed"}:
            raise ValueError("invalid assessment result")
        expected_result = "passed" if score >= 80 else "partial" if score >= 60 else "failed"
        if assessment_result != expected_result:
            raise ValueError("assessment result and score disagree")
        passed = assessment_result == "passed"
        weak_points = [compact_text(str(item), 120) for item in (parsed.get("weak_points") or []) if str(item).strip()][:5]
        feedback = parsed.get("feedback", "感谢你的回答！")
        suggestion = parsed.get("suggestion") if assessment_result != "passed" else None
        follow_up = parsed.get("follow_up") if assessment_result == "partial" else None
    except Exception:
        assessment_valid = False
        passed = False
        score = 0
        assessment_result = "failed"
        weak_points = []
        feedback = "本次评分结果无法验证，因此不会记录掌握。请稍后重试验收。"
        suggestion = "重新提交验收；在获得有效评分前不需要重学整个任务。"
        follow_up = None

    if mode == "reflection_only":
        passed = False
        assessment_result = "failed"
        feedback = f"已记录这次反思。{feedback} 当前没有资料或验收标准依据，因此不会写入掌握证据。"

    assessment_key = hashlib.sha256(
        f"{current_user.id}:{task.id}:{question}:{body.answer}".encode("utf-8")
    ).hexdigest()
    await emit(
        db,
        user_id=current_user.id,
        goal_id=task.goal_id,
        aggregate_type="mastery_assessment",
        aggregate_id=task.id,
        event_type="MasteryAssessmentSubmitted",
        payload={
            "task_id": task.id,
            "evidence_type": "explanation",
            "score": score,
            "passed": passed,
            "result": assessment_result,
            "assessment_valid": assessment_valid,
            "weak_point_count": len(weak_points),
            "contains_user_content": False,
        },
        idempotency_key=f"verification-assessment:{assessment_key}",
    )

    if passed and mode != "reflection_only":
        mastery_level = "L3" if score < 90 else "L4"
        evidence_key = assessment_key
        evidence_idempotency_key = f"verification-evidence:{evidence_key}"
        existing_evidence = await db.scalar(
            select(LearningEvent).where(LearningEvent.idempotency_key == evidence_idempotency_key)
        )
        previous_level = task.mastery_level
        task.mastery_level = mastery_level
        if existing_evidence is None:
            await emit(
                db,
                user_id=current_user.id,
                goal_id=task.goal_id,
                aggregate_type="task",
                aggregate_id=task.id,
                event_type="MasteryRecorded",
                payload={
                    "task_title": task.title,
                    "from_level": previous_level,
                    "to_level": mastery_level,
                    "submission_mode": "verification",
                    "score": score,
                    "aggregate_version": task.version + 1,
                },
                idempotency_key=f"verification-mastery:{evidence_key}",
            )
            await emit(
                db,
                user_id=current_user.id,
                goal_id=task.goal_id,
                aggregate_type="mastery_evidence",
                aggregate_id=task.id,
                event_type="MasteryEvidenceAdded",
                payload={
                    "task_id": task.id,
                    "evidence_type": "explanation",
                    "quality": "model_scored",
                    "score": score,
                    "passed": True,
                    "verification_mode": mode,
                    "source_refs": grounding_refs,
                    "criterion": criterion,
                    "mastery_level": mastery_level,
                    "contains_user_content": False,
                },
                idempotency_key=evidence_idempotency_key,
            )
            db.add(
                TaskMasteryRecord(
                    task_id=task.id,
                    goal_id=task.goal_id,
                    user_id=current_user.id,
                    mastery_level=mastery_level,
                    source="ai_assessment",
                    notes=f"verification_score={score}; mode={mode}; sources={','.join(ref.get('source_item_id', '') for ref in grounding_refs)}",
                )
            )
            await KnowledgeGraphService.record_task_evidence(
                db,
                current_user.id,
                goal_id=task.goal_id,
                task_id=task.id,
                execution_guide=guide,
                score=score / 100,
                evidence_source="verification",
                evidence_type="explanation_assessment",
                summary=f"回答掌握检验题，评分 {score}/100",
            )
        review_title = f"间隔复习：{task.title}"
        existing_reviews = (
            await db.execute(
                select(Task).where(
                    Task.goal_id == task.goal_id,
                    Task.type == "review",
                    Task.title == review_title,
                )
            )
        ).scalars().all()
        if not any(
            (candidate.execution_guide or {}).get("review_of_task_id") == task.id
            for candidate in existing_reviews
        ):
            review_day = (
                local_date_for_timezone(current_user.timezone) + timedelta(days=7)
            ).isoformat()
            db.add(Task(
                id=str(uuid.uuid4()),
                goal_id=task.goal_id,
                plan_id=task.plan_id,
                title=review_title,
                description="闭卷复述并完成一道迁移练习",
                estimated_mins=20,
                type="review",
                scheduled_date=review_day,
                status="pending",
                kb_refs=list(task.kb_refs or []),
                execution_guide={
                    "contract_version": 2,
                    "review_of_task_id": task.id,
                    "pass_criteria": [
                        "20 分钟内闭卷复述 3 个要点并完成 1 道迁移题"
                    ],
                },
            ))
    elif mode != "reflection_only" and assessment_valid:
        remediation = (guide.get("remediation") or [])
        weak_summary = "；".join(weak_points) or "本次验收暴露的薄弱项"
        remediation_title = f"针对性补救：{task.title}"
        existing_remediations = (
            await db.execute(
                select(Task).where(
                    Task.goal_id == task.goal_id,
                    Task.type == "review",
                    Task.title == remediation_title,
                    Task.status.in_(["pending", "in_progress"]),
                )
            )
        ).scalars().all()
        if not any(
            (candidate.execution_guide or {}).get("remediation_for_task_id") == task.id
            and (candidate.execution_guide or {}).get("weak_points") == weak_points
            for candidate in existing_remediations
        ):
            db.add(Task(
                id=str(uuid.uuid4()),
                goal_id=task.goal_id,
                plan_id=task.plan_id,
                title=remediation_title,
                description=weak_summary,
                estimated_mins=min(45, max(15, task.estimated_mins // 3)),
                type="review",
                scheduled_date=local_date_for_timezone(current_user.timezone).isoformat(),
                status="pending",
                kb_refs=list(task.kb_refs or []),
                execution_guide={
                    "contract_version": 2,
                    "remediation_for_task_id": task.id,
                    "weak_points": weak_points,
                    "steps": remediation[:3] or [suggestion],
                    "pass_criteria": ["仅对上述薄弱项重新验收并达到 80 分"],
                },
            ))
    await db.commit()

    out: dict = {
        "passed": passed,
        "result": assessment_result,
        "assessment_valid": assessment_valid,
        "score": score if mode != "reflection_only" else None,
        "feedback": feedback,
        "mode": mode,
        "can_record_mastery": mode != "reflection_only",
        "grounding": grounding_refs,
        "criterion": criterion,
        "weak_points": weak_points,
    }
    if suggestion:
        out["suggestion"] = suggestion
    if follow_up:
        out["follow_up"] = follow_up
    return out


# ── Daily Task Generation ─────────────────────────────────────


class DailyTaskSuggestion(BaseModel):
    title: str
    estimated_mins: int
    type: str  # study | review | practice
    source_task_id: str | None = None
    reason: str


class GoalDailyPlan(BaseModel):
    goal_id: str
    goal_title: str
    daily_hours: float
    tasks: list[DailyTaskSuggestion]


@router.post("/daily-tasks", response_model=list[GoalDailyPlan])
async def generate_daily_tasks(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[GoalDailyPlan]:
    goals = (
        (
            await db.execute(
                select(Goal).where(Goal.user_id == current_user.id, Goal.status == "active")
            )
        )
        .scalars()
        .all()
    )
    if not goals:
        return []

    today = date.today().isoformat()
    week_ago = (date.today() - timedelta(days=7)).isoformat()

    # 路由器内部负责本地优先与 Flash 自动回退。
    result: list[GoalDailyPlan] = []

    for goal in goals:
        daily_hours = float(goal.daily_hours or 1.0)

        # 最近7天 checkin
        checkins = (
            (
                await db.execute(
                    select(CheckinRecord)
                    .where(CheckinRecord.goal_id == goal.id, CheckinRecord.date >= week_ago)
                    .order_by(CheckinRecord.date.desc())
                )
            )
            .scalars()
            .all()
        )

        # pending 任务（含过期）
        pending_tasks = (
            (
                await db.execute(
                    select(Task)
                    .where(Task.goal_id == goal.id, Task.status.in_(["pending", "partial"]))
                    .order_by(Task.scheduled_date, Task.created_at)
                    .limit(20)
                )
            )
            .scalars()
            .all()
        )

        # mastery=basic 的任务（需复习）
        weak_tasks = (
            (
                await db.execute(
                    select(Task)
                    .where(Task.goal_id == goal.id, Task.mastery_level == "L2")
                    .order_by(Task.created_at.desc())
                    .limit(10)
                )
            )
            .scalars()
            .all()
        )

        checkin_summary = (
            "\n".join(f"- {c.date}: 完成度{round(c.completion_rate * 100)}%" for c in checkins)
            or "本周暂无打卡记录"
        )

        pending_summary = (
            "\n".join(
                f"- [{t.id}] {t.title} (scheduled:{t.scheduled_date}, priority:{t.priority}, mastery:{t.mastery_level or 'unknown'})"
                for t in pending_tasks
            )
            or "无待完成任务"
        )

        weak_summary = "\n".join(f"- [{t.id}] {t.title}" for t in weak_tasks) or "无"

        budget_mins = int(daily_hours * 60)

        try:
            days_remaining = (date.fromisoformat(goal.deadline) - date.today()).days
        except (ValueError, TypeError):
            days_remaining = 999
        urgency_label = (
            "极高（≤7天）"
            if days_remaining <= 7
            else "高（≤30天）"
            if days_remaining <= 30
            else "中（≤90天）"
            if days_remaining <= 90
            else "低"
        )

        overdue_count = sum(
            1 for t in pending_tasks if t.scheduled_date and t.scheduled_date < today
        )
        eff_hours = max(daily_hours, 0.5)  # 防止 daily_hours=0 导致除零
        pressure_score = round((overdue_count * 2 + len(pending_tasks)) / eff_hours, 1)
        pressure_label = (
            "极高风险"
            if pressure_score >= 4
            else "高风险"
            if pressure_score >= 2
            else "中等"
            if pressure_score >= 1
            else "正常"
        )

        prompt = (
            f"你是一个学习规划助手。请为用户今日（{today}）规划目标「{goal.title}」的学习任务。\n\n"
            f"目标元信息：\n"
            f"- 目标：{goal.title}（截止日期：{goal.deadline} | 距今 {days_remaining} 天，紧迫度：{urgency_label} | 积压状态：{pressure_label} [压力分: {pressure_score}]）\n"
            f"- 当前水平：{goal.current_level}\n"
            f"- 每日学习预算：{budget_mins} 分钟\n\n"
            f"最近7天打卡记录：\n{checkin_summary}\n\n"
            f"待完成任务（含过期，按 priority 降序排列）：\n{pending_summary}\n\n"
            f"掌握薄弱任务（需复习）：\n{weak_summary}\n\n"
            "规划规则（必须全部遵守）：\n"
            "1. 按 priority 降序安排任务，同等优先级优先选择过期任务；当本目标与其他目标截止日期相同时，必须严格参考【积压状态】和【压力分】，压力分越高越优先安排任务\n"
            f"2. 紧迫度为极高/高时，今日任务总时长可上浮至预算的 120%（最多 {int(budget_mins * 1.2)} 分钟）\n"
            "3. mastery=L2 的任务安排 30 分钟复习；mastery=L1 的任务重新学习\n"
            "4. 若最近3天完成率均<50%，减少今日任务数量（最多2个）\n"
            f"5. 【时间总量约束】总时长必须控制在预算 ±10% 以内（{int(budget_mins * 0.9)}~{int(budget_mins * 1.1)} 分钟）；紧迫度极高/高时上限放宽至 120%\n"
            f"6. 【极端时间守卫】若预算 < 120 分钟，输出任务数量不超过 2 个，单任务时长不低于 30 分钟\n"
            "7. 单任务时长范围：30~60 分钟；禁止出现 <30 分钟或 >60 分钟的任务\n"
            "8. 若有合适的 source_task_id（来自待完成任务列表），填写该字段；否则为 null\n\n"
            "请以JSON数组返回，每项格式：\n"
            '{"title":"任务标题","estimated_mins":30,"type":"study|review|practice","source_task_id":"id或null","reason":"简短原因"}\n'
            "只返回JSON数组，不要其他文字。"
        )

        suggestions = []
        try:
            res = await ainvoke_structured_checked(
                [HumanMessage(content=prompt)],
                validator=require_json_array,
                temperature=0.3,
            )
            raw = res.content.strip()
            start, end = raw.find("["), raw.rfind("]") + 1
            suggestions = [DailyTaskSuggestion(**s) for s in json.loads(raw[start:end])]
        except Exception:
            logger.exception("每日任务模型调用失败 goal_id=%s", goal.id)

        result.append(
            GoalDailyPlan(
                goal_id=goal.id,
                goal_title=goal.title,
                daily_hours=daily_hours,
                tasks=suggestions,
            )
        )

    return result


# ── Note Assist ──────────────────────────────────────────────


class NoteAssistRequest(BaseModel):
    command: str  # summarize | expand | quiz | checklist
    context: str = ""  # 用户选中的文字或空
    goal_id: str | None = None


@router.post("/note-assist")
async def note_assist(
    body: NoteAssistRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    goal_ctx = ""
    if body.goal_id:
        goal = (
            await db.execute(
                select(Goal).where(Goal.id == body.goal_id, Goal.user_id == current_user.id)
            )
        ).scalar_one_or_none()
        if goal:
            recent_tasks = (
                (
                    await db.execute(
                        select(Task)
                        .where(Task.goal_id == goal.id)
                        .order_by(Task.scheduled_date.desc())
                        .limit(5)
                    )
                )
                .scalars()
                .all()
            )
            task_titles = "、".join(t.title for t in recent_tasks)
            goal_ctx = f"学习目标：{goal.title}。近期任务：{task_titles}。"

    prompts = {
        "summarize": f"{goal_ctx}请用 3-5 句话总结上述学习内容的核心要点，输出简洁的 Markdown 列表。",
        "expand": f"{goal_ctx}请对以下内容进行展开说明，补充关键细节和示例：\n{body.context}",
        "quiz": f"{goal_ctx}请根据上述学习内容，生成 3 道有深度的思考题（含参考答案要点），用 Markdown 格式输出。",
        "checklist": f"{goal_ctx}请将以下内容整理成可操作的任务清单（Markdown 任务列表格式）：\n{body.context}",
    }
    prompt_text = prompts.get(body.command, prompts["summarize"])

    llm = create_interactive_llm(
        max_tokens=600,
        temperature=0.7,
    )
    resp = await llm.ainvoke([HumanMessage(content=prompt_text)])
    return {"content": resp.content}


@router.post('/meeting-actions/{note_id}/preview')
async def preview_meeting_actions(
    note_id: str, current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db),
):
    from src.services.meeting_actions import preview_actions

    return await preview_actions(db, current_user, note_id)


@router.post('/meeting-actions/{note_id}/confirm')
async def confirm_meeting_actions(
    note_id: str, body: ConfirmMeetingActions, current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    from src.services.meeting_actions import confirm_actions

    return await confirm_actions(db, current_user, note_id, body)
