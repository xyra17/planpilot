"""Bounded, reversible work patterns. Never retain raw messages or task names."""

import re
from collections import Counter
from datetime import timedelta
from statistics import median

from sqlalchemy import select

from src.core.agent.preferences import PiloPreferences
from src.core.time import to_user_timezone, utc_now
from src.models import AgentFeedbackEvent, ChatMemory, CoachPreference, Goal, Task, User
from src.services import chat_memory
from src.services.privacy_service import personalization_allowed

CATEGORIES = {
    "文档": re.compile("文档|报告|周报|撰写|写作|方案|文案"),
    "沟通": re.compile("会议|开会|沟通|回访|对接|访谈"),
    "数据": re.compile("数据|报表|统计|分析|指标"),
}


def category(title):
    matches = [k for k, pattern in CATEGORIES.items() if pattern.search(title)]
    return matches[0] if len(matches) == 1 else ""


async def patterns(db, user, goal_id=None, *, automatic=False):
    saved = await db.get(CoachPreference, user.id)
    cfg = PiloPreferences.model_validate(saved.preferences if saved else {})
    if (
        cfg.learning == "off"
        or (automatic and cfg.learning != "auto")
        or cfg.memory == "session"
        or (cfg.memory == "project" and not goal_id)
        or not await personalization_allowed(db, user.id)
    ):
        return []
    if goal_id and not await chat_memory.owns_goal(db, user.id, goal_id):
        return []
    now = utc_now()
    since = now - timedelta(days=30)
    stmt = (
        select(Task.completed_at, Task.actual_mins, Task.estimated_mins, Task.title)
        .join(Goal, Task.goal_id == Goal.id)
        .where(
            Goal.user_id == user.id,
            Task.status == "completed",
            Task.completed_at.between(since, now),
        )
    )
    events = select(AgentFeedbackEvent.feedback_type).where(
        AgentFeedbackEvent.user_id == user.id,
        AgentFeedbackEvent.occurred_at.between(since, now),
        AgentFeedbackEvent.feedback_type.in_(
            ["proposal_accepted", "proposal_rejected", "action_approved", "action_rejected"]
        ),
    )
    if goal_id:
        stmt = stmt.where(Goal.id == goal_id)
        events = events.where(AgentFeedbackEvent.goal_id == goal_id)
    rows = (await db.execute(stmt.order_by(Task.completed_at.desc()).limit(200))).all()
    feedback = list(
        await db.scalars(events.order_by(AgentFeedbackEvent.occurred_at.desc()).limit(100))
    )
    known = {
        r.slot: r
        for r in await db.scalars(
            select(ChatMemory).where(ChatMemory.user_id == user.id, ChatMemory.goal_id == goal_id)
        )
    }
    forgotten = {
        value.get("topic")
        for value in await db.scalars(
            select(AgentFeedbackEvent.value).where(
                AgentFeedbackEvent.user_id == user.id,
                AgentFeedbackEvent.goal_id == goal_id,
                AgentFeedbackEvent.feedback_type == "pattern_forgotten",
                AgentFeedbackEvent.occurred_at.between(since, now),
            )
        )
    }
    result = []

    def add(kind, content, evidence):
        if kind in cfg.hiddenPatterns or chat_memory.topic(content) in forgotten:
            return
        old = known.get(chat_memory.slot(goal_id, content))
        if old and automatic:
            return
        if old and old.content == content and (not old.expires_at or old.expires_at > now):
            return
        result.append(
            dict(
                kind=kind,
                content=content,
                goal_id=goal_id,
                evidence=evidence,
                previous=chat_memory.record(old) if old else None,
            )
        )

    days = [to_user_timezone(t, user.timezone) for t, *_ in rows]
    if len({d.date() for d in days}) >= 4:
        period, n = Counter(
            "上午"
            if 6 <= d.hour < 12
            else "下午"
            if 12 <= d.hour < 18
            else "晚上"
            if d.hour >= 18
            else "凌晨"
            for d in days
        ).most_common(1)[0]
        if n / len(days) >= 0.7:
            add(
                "time",
                f"我通常在{period}完成工作",
                f"{len(days)} 项任务中有 {n} 项在{period}完成，按完成时间统计。",
            )
    samples = {"": [], **{k: [] for k in CATEGORIES}}
    for _, actual, estimate, title in rows:
        if not actual or not estimate or estimate <= 0 or not 0.2 <= actual / estimate <= 5:
            continue
        samples[""].append(actual / estimate)
        if group := category(title):
            samples[group].append(actual / estimate)
    for group, ratios in samples.items():
        if len(ratios) < 5:
            continue
        factor = median(ratios)
        # Ignore a historical trend once the latest observations contradict it.
        if (factor >= 1.15 and median(ratios[:3]) >= 1.1) or (
            factor <= 0.85 and median(ratios[:3]) <= 0.9
        ):
            add(
                "duration",
                f"{group}任务耗时可先按原估时的 {min(1.6, max(0.8, factor)):.0%} 预留",
                f"{len(ratios)} 项{group}任务的实际与预计用时之比，中位数为 {factor:.0%}。",
            )
    if len(feedback) >= 5:
        rejected = sum(v.endswith("rejected") for v in feedback)
        if rejected / len(feedback) >= 0.75 or rejected / len(feedback) <= 0.25:
            add(
                "feedback",
                "排期建议先给一个小调整"
                if rejected * 2 > len(feedback)
                else "排期建议可直接列出具体步骤",
                f"{len(feedback)} 次决策中采纳 {len(feedback) - rejected} 次，拒绝 {rejected} 次。",
            )
    return result


async def automatic_hints(db, uid, message, prefs, goal_id):
    if (
        prefs.get("learning") != "auto"
        or not chat_memory.PLAN.search(message)
        or prefs.get("memory") == "session"
        or (prefs.get("memory") == "project" and not goal_id)
    ):
        return []
    user = await db.get(User, uid)
    if not user:
        return []
    return [
        dict(content=p["content"], reason="近 30 天 · " + p["evidence"], goal_id=goal_id)
        for p in await patterns(db, user, goal_id, automatic=True)
        if p["kind"] not in prefs.get("hiddenPatterns", [])
    ]
