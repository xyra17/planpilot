"""Read-only work signals. Only explicit feedback and desktop delivery receipts are persisted."""

import re
from collections import Counter, defaultdict
from datetime import timedelta
from hashlib import sha256
from statistics import median

from sqlalchemy import func, select

from src.core.time import to_user_timezone, utc_now
from src.models import AgentFeedbackEvent, KnowledgeItem, LearningEvent, Task, WorkHourEntry
from src.services.privacy_service import personalization_allowed
from src.services.work_review import goals_for, iso, open_tasks, risks

KINDS = {
    "deadline": "delivery",
    "blocker": "delivery",
    "late": "delivery",
    "reply": "reply",
    "load": "load",
}
LABELS = {
    "deadline": "交付期限",
    "blocker": "工作阻塞",
    "late": "逾期任务",
    "reply": "等待回复",
    "load": "工作负荷",
    "missing": "可能遗漏",
    "delay": "反复延期",
    "priority": "优先处理",
    "capacity": "整体负荷",
}


def quiet(settings, local):
    start, end = settings.start, settings.end
    clock = local.strftime("%H:%M")
    return settings.quiet and (
        start <= clock < end if start <= end else clock >= start or clock < end
    )


def minutes(clock):
    h, m = map(int, clock.split(":"))
    return 60 * h + m


def note_action(content, titles):
    for line in re.split(r"[。；！？\n]", content):
        if re.search(
            r"已提交|已发|已完成|已确认|取消|不用|无需|不必|不需要|不再|已处理|\[x\]|https?://|密钥|密码|验证码|sk-",
            line,
            re.I,
        ):
            continue
        match = re.search(
            r"(?:待办[：:]?|TODO[：:]?|\[ \]|需要|记得|务必|请于|别忘了).{0,15}?((?:提交|发送|整理|核对|确认|联系|补交|准备|更新|跟进|安排|汇总|完成|交付)[^，,]{2,45})",
            line,
            re.I,
        )
        if match:
            action = match[1].strip()
            if not any(
                name
                and (name in action or action in name or (len(action) >= 5 and action[2:] in name))
                for name in titles
            ):
                return action
    return None


async def scan(db, user, prefs, goal_id=None, *, desktop=False):
    now = utc_now()
    local = to_user_timezone(now, user.timezone)
    today = local.date()
    tomorrow = str(today + timedelta(days=1))
    cfg = prefs.insights
    if (
        prefs.initiative != "proactive"
        or prefs.autonomy == "answer"
        or prefs.memory == "session"
        or (prefs.memory == "project" and not goal_id)
        or (desktop and quiet(cfg, local))
        or not await personalization_allowed(db, user.id)
    ):
        return []
    history = list(
        await db.scalars(
            select(AgentFeedbackEvent).where(
                AgentFeedbackEvent.user_id == user.id,
                AgentFeedbackEvent.feedback_type.in_(["work_reminder", "work_bubble"]),
                AgentFeedbackEvent.occurred_at >= now - timedelta(days=14),
            )
        )
    )
    seen = set()
    delivered = set()
    muted = set()
    weights = Counter()
    for event in history:
        data = event.value
        if event.feedback_type == "work_bubble":
            if data.get("day") == str(today):
                delivered.add(data.get("key"))
            if desktop and event.occurred_at > now - timedelta(
                hours=2 if cfg.frequency == "active" else 6
            ):
                return []
            continue
        if data.get("day") == str(today):
            seen.add((event.goal_id, data.get("kind")))
        if data.get("choice") == "mute":
            muted.add(data.get("key"))
        elif prefs.learning != "auto" or "feedback" in prefs.hiddenPatterns:
            continue
        elif goal_id and event.goal_id != goal_id:
            continue
        elif data.get("choice") == "dismiss":
            weights[data.get("kind")] -= 1
        elif data.get("choice") == "helpful":
            weights[data.get("kind")] += 1
    if desktop and len(delivered) >= (3 if cfg.frequency == "active" else 1):
        return []
    goals = await goals_for(db, user.id, goal_id)
    if not goals:
        return []
    by_id = {g.id: g for g in goals}
    ids = list(by_id)
    grouped = await open_tasks(db, ids)
    out = []

    def add(g, kind, summary, evidence, score, identity=None):
        key = sha256(f"{g.id}|{kind}|{identity or summary}".encode()).hexdigest()[:24]
        if (g.id, kind) in seen or key in muted or (desktop and key in delivered):
            return
        if cfg.frequency == "critical" and score < 85:
            return
        out.append(
            dict(
                goal_id=g.id,
                title=g.title,
                day=str(today),
                kind=kind,
                key=key,
                label=LABELS[kind],
                summary=summary,
                evidence=evidence,
                urgent=score >= 85,
                rank=score + max(-3, min(3, weights[kind])),
            )
        )

    priorities = []
    workload = []
    for goal in goals:
        tasks = grouped[goal.id]
        due = iso(goal.deadline)
        for kind, summary in risks(goal, tasks, today):
            if kind not in KINDS or not getattr(cfg, KINDS[kind]):
                continue
            if kind == "load" and goal.daily_hours <= 0:
                continue
            if kind == "deadline" and not tasks:
                continue
            score = {
                "deadline": 100
                if due and due <= today
                else 86
                if due == today + timedelta(days=1)
                else 70,
                "late": 87,
                "reply": 90,
                "blocker": 80,
                "load": 78,
            }[kind]
            if kind == "reply":
                waiting = goal.contract["constraints"]["waiting"]
                days = (today - iso(waiting["date"])).days
                evidence = f"约定回复日已过 {days} 天" if days else "今天是约定回复日"
                if waiting.get("request"):
                    evidence += " · " + str(waiting["request"])[:60]
            elif kind == "load":
                evidence = f"按 {tomorrow} 未完成任务的预计用时合计，仅与该事项的每日预算比较。"
            elif kind == "late":
                evidence = "按原定日期早于今天、仍未完成的任务统计。"
            elif kind == "blocker":
                evidence = "来自事项的阻塞记录，需核实是否已解除。"
            else:
                evidence = (
                    f"已过截止日 {(today - due).days} 天，仍有未完成任务。"
                    if due and due < today
                    else "今天截止，仍有未完成任务。"
                    if due == today
                    else "距离截止日期不足四天，仍有未完成任务。"
                )
            identity = None
            if kind == "deadline":
                identity = goal.deadline
            elif kind == "load":
                identity = tomorrow
            elif kind == "late":
                identity = ",".join(
                    sorted(
                        t.id
                        for t in tasks
                        if iso(t.scheduled_date) and iso(t.scheduled_date) < today
                    )
                )
            add(goal, kind, summary, evidence, score, identity)
        units = {
            (t.plan_id, t.execution_guide.get("id")): t.id
            for t in tasks
            if isinstance(t.execution_guide, dict) and isinstance(t.execution_guide.get("id"), str)
        }
        blocked = set()
        unlocks = Counter()
        for dependent in tasks:
            guide = dependent.execution_guide or {}
            refs = guide.get("prerequisites") if isinstance(guide, dict) else None
            if isinstance(refs, list):
                for ref in refs:
                    if isinstance(ref, str) and (dependent.plan_id, ref) in units:
                        blocked.add(dependent.id)
                        unlocks[units[dependent.plan_id, ref]] += 1
        for task in tasks:
            day = iso(task.scheduled_date)
            if task.scheduled_date == tomorrow:
                workload.append((task.estimated_mins, goal))
            if (
                cfg.priority
                and day
                and day <= today
                and task.id not in blocked
                and (
                    unlocks[task.id]
                    or task.priority == "high"
                    or (due and due <= today + timedelta(days=1))
                )
            ):
                priorities.append(
                    (
                        due or today + timedelta(days=3650),
                        -unlocks[task.id],
                        task.priority != "high",
                        day,
                        task.id,
                        goal,
                        task,
                    )
                )
    if priorities:
        _, dependencies, _, _, _, g, t = min(priorities)
        evidence = f"原定 {t.scheduled_date} · 预计 {t.estimated_mins} 分钟"
        if dependencies:
            evidence += f" · 是 {-dependencies} 项未完成任务的前置条件"
        if t.priority == "high":
            evidence += " · 高优先级"
        if iso(g.deadline):
            evidence += f" · 事项 {g.deadline} 截止"
        add(g, "priority", f"优先核对「{t.title[:46]}」", evidence, 55, t.id)
    if cfg.load and workload and prefs.memory == "personal" and not goal_id:
        hours = list(
            await db.scalars(
                select(WorkHourEntry).where(
                    WorkHourEntry.user_id == user.id,
                    WorkHourEntry.work_date < today,
                    WorkHourEntry.work_date >= today - timedelta(days=21),
                )
            )
        )
        spans = [
            minutes(h.end_time) - minutes(h.start_time) + 1440 * int(h.ends_next_day) for h in hours
        ]
        spans = [v for v in spans if 0 < v <= 1440]
        total = sum(v for v, _ in workload)
        if len(spans) >= 3 and total > median(spans):
            g = max(workload, key=lambda x: x[0])[1]
            add(
                g,
                "capacity",
                f"全部事项明天已排 {total} 分钟",
                f"近 21 天有 {len(spans)} 天考勤，中位时长 {int(median(spans))} 分钟，含午休。仅作参考，未扣除会议。",
                89,
                tomorrow,
            )
    if cfg.delay:
        events = await db.scalars(
            select(LearningEvent).where(
                LearningEvent.user_id == user.id,
                LearningEvent.goal_id.in_(ids),
                LearningEvent.event_type == "TaskRescheduled",
                LearningEvent.aggregate_type == "task",
                LearningEvent.occurred_at >= now - timedelta(days=30),
            )
        )
        counts = Counter()
        for e in events:
            before = iso(e.payload.get("from_date") or e.payload.get("before"))
            after = iso(e.payload.get("to_date") or e.payload.get("after"))
            if before and after and after > before:
                counts[(e.goal_id, e.aggregate_id)] += 1
        for g in goals:
            task = max(grouped[g.id], key=lambda t: counts[g.id, t.id], default=None)
            if task and counts[g.id, task.id] >= 2:
                add(
                    g,
                    "delay",
                    f"「{task.title[:42]}」已推迟 {counts[g.id, task.id]} 次",
                    "近 30 天仅统计向后改期。可先确认卡点，再拆出一个能独立完成的小步骤。",
                    76,
                    task.id,
                )
    if cfg.missing:
        titles = defaultdict(list)
        for gid, title in await db.execute(
            select(Task.goal_id, Task.title).where(Task.goal_id.in_(ids))
        ):
            titles[gid].append(title.strip())
        notes = await db.execute(
            select(
                KnowledgeItem.goal_id,
                KnowledgeItem.workspace_id,
                KnowledgeItem.title,
                func.substr(KnowledgeItem.normalized_content, 1, 2500),
                func.substr(KnowledgeItem.content, 1, 2500),
            )
            .where(
                KnowledgeItem.user_id == user.id,
                KnowledgeItem.goal_id.in_(ids),
                KnowledgeItem.source_role == "note",
                KnowledgeItem.task_id.is_(None),
                KnowledgeItem.updated_at >= now - timedelta(days=30),
            )
            .order_by(KnowledgeItem.updated_at.desc(), KnowledgeItem.id)
            .limit(40)
        )
        found = set()
        for gid, workspace, title, plain, raw in notes:
            g = by_id[gid]
            if gid in found or workspace != g.workspace_id:
                continue
            action = note_action(plain or re.sub("<[^>]*>", " ", raw or ""), titles[gid])
            if action:
                add(
                    g,
                    "missing",
                    f"可能还没建任务「{action}」",
                    f"笔记《{title[:46]}》中有待办表述，未匹配到该事项的同名任务，请核实。",
                    65,
                    action,
                )
                found.add(gid)
    out.sort(key=lambda row: (-row["rank"], row["goal_id"], row["kind"]))
    for row in out:
        row.pop("rank")
    return out
