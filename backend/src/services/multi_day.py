"""One scoped plan, multiple days, one atomic approval and undo."""

import re
from collections import defaultdict
from datetime import timedelta
from math import ceil

from sqlalchemy import select

from src.core.agent_v2.schemas import ChangeOperation, ChangeSet
from src.models import Goal, Task
from src.services.work_review import OPEN, iso, preview_context

REQUEST = re.compile(r"(?:未来|接下来|今后|从明天起)[的 ]?([二两三四五六七2-7])天")


def horizon(text):
    match = REQUEST.search(text)
    if (
        not match
        or not re.search("逾期|积压", text)
        or not re.search("排期|安排|规划|分配|排到|分摊", text)
    ):
        return 0
    return (
        int(match[1])
        if match[1].isdigit()
        else "零一二三四五六七".index(match[1].replace("两", "二"))
    )


async def load(db, uid, scope):
    goal = await db.scalar(select(Goal).where(Goal.id == scope, Goal.user_id == uid))
    if not goal:
        return {"goals": [], "tasks": []}
    tasks = await db.scalars(
        select(Task).where(Task.goal_id == scope, Task.status.in_((*OPEN, "completed")))
    )
    return preview_context(goal, list(tasks))


def dependency_index(context, scope):
    units = defaultdict(list)
    for task in context["tasks"]:
        if task["goal_id"] == scope and task.get("unit"):
            units[task["plan"], task["unit"]].append(task)
    return units


def ready(task, units, placed, day, today):
    for ref in task.get("requires", []):
        matches = units.get((task["plan"], ref), [])
        if len(matches) != 1:
            return False
        dep = matches[0]
        if dep["status"] == "completed":
            continue
        date = placed.get(dep["id"]) or iso(dep["date"])
        if not date or not today <= date < day:
            return False
    return True


def daily_cap(text):
    match = re.search(
        r"(?:每天|每日|一天)(?:最多|只有|不超过|上限|只排|可用|限|安排|预算|为|有|共|\s)*(\d+(?:\.\d+)?)\s*(小时|分钟)",
        text,
    )
    if match:
        from decimal import Decimal

        return min(1440, int(Decimal(match[1]) * (60 if match[2] == "小时" else 1)))
    return None


def plan(context, c, today):
    if (
        len(context["goals"]) != 1
        or c["target"] != str(today + timedelta(days=1))
        or not 2 <= c["days"] <= 7
    ):
        return ChangeSet(summary="日期或事项发生变化，请重新规划。")
    g = context["goals"][0]
    if g["status"] != "active" or g["id"] != c["scope"]:
        return ChangeSet(summary="事项已变更，请重新规划。")
    due = iso(g["deadline"])
    tasks = [t for t in context["tasks"] if t["goal_id"] == g["id"] and t["status"] in OPEN]
    from src.services.work_patterns import category

    budget = min(int(g["daily_hours"] * 60), c.get("daily_cap", 1440))
    factor = max(100, min(c.get("factor", 100), 160))
    used = defaultdict(int)
    units = dependency_index(context, g["id"])
    for t in tasks:
        used[t["date"]] += max(0, t["estimated_minutes"])

    candidates = sorted(
        [t for t in tasks if iso(t["date"]) and iso(t["date"]) < today],
        key=lambda t: (t["priority"] != "high", t["date"], t["id"]),
    )
    placed = {}
    changes = []
    limit = c.get("limit", 3) or len(candidates)
    for i in range(1, c["days"] + 1):
        d = today + timedelta(days=i)
        if (due and d > due) or g["work_schedule"] == (
            "weekday" if d.weekday() >= 5 else "weekend"
        ):
            continue
        for t in candidates:
            if len(changes) >= limit:
                break
            if t["id"] in placed or c["versions"].get(t["id"]) != t["version"]:
                continue
            if not ready(t, units, placed, d, today):
                continue
            rate = c.get("rates", {}).get(category(t["title"]), factor)
            cost = ceil(t["estimated_minutes"] * max(100, min(160, rate)) / 100)
            if cost <= 0 or used[str(d)] + cost > budget:
                continue
            placed[t["id"]] = d
            used[str(d)] += cost
            changes.append(
                ChangeOperation(
                    entity="task",
                    entity_id=t["id"],
                    field="scheduled_date",
                    before=t["date"],
                    after=str(d),
                    label=t["title"],
                    reason=f"预留 {cost} 分钟，当日合计 {used[str(d)]}/{budget} 分钟",
                    precondition={"version": t["version"]},
                )
            )
    return ChangeSet(
        summary=f"未来 {c['days']} 天安排 {len(changes)} 项逾期任务，保留 {len(candidates) - len(changes)} 项原排期",
        operations=changes,
    )


async def prepare(db, user, goal, tasks, today, days, prefs, memory, text, turn_id):
    from src.services.chat_memory import recall
    from src.services.work_patterns import automatic_hints
    from src.services.work_review import READ_ONLY, schedule_run

    c = dict(
        scope=goal.id,
        target=str(today + timedelta(days=1)),
        days=days,
        limit=prefs.get("scheduleLimit", 3),
        versions={t.id: t.version for t in tasks},
    )
    if (cap := daily_cap(text)) is not None:
        c["daily_cap"] = cap
    elif re.search(r"(?:每天|每日|一天).{0,10}(?:小时|分钟)", text):
        return "请用数字注明每日总时长，例如「每天最多 90 分钟」。未修改排期。", [], None
    if memory != "session":
        hints = await recall(db, user.id, "排期", memory, goal.id)
        hints += await automatic_hints(db, user.id, "排期", {**prefs, "memory": memory}, goal.id)
        for h in hints:
            match = re.fullmatch(
                r"(文档|沟通|数据)?任务耗时可先按原估时的 (\d{2,3})% 预留", h["content"]
            )
            if match:
                factor = max(100, min(160, int(match[2])))
                if match[1]:
                    c.setdefault("rates", {}).setdefault(match[1], factor)
                else:
                    c.setdefault("factor", factor)
    result = plan(await load(db, user.id, goal.id), c, today)
    steps = [
        "核对逾期任务和截止日期",
        "按前置关系排序，依赖任务至少间隔一天",
        "逐日扣除本事项已排用时，核对工作日与预算",
    ]
    answer = [result.summary + "。仅计算当前事项的工时预算。"]
    if "daily_cap" in c:
        answer.append(
            f"每天最多 {min(c['daily_cap'], int(goal.daily_hours * 60))} 分钟，含已有安排。"
        )
    if c.get("rates"):
        answer.append(
            "分类预留（不下调原估时）：" + "、".join(f"{k} {v}%" for k, v in c["rates"].items())
        )
    if c.get("factor", 100) > 100:
        answer.append(f"依照近期用时或已保存偏好，按原估时的 {c['factor']}% 预留，不改任务估时。")
    for op in result.operations:
        answer.append(f"{op.after} · {op.label[:65]} · {op.reason}")
    if len(result.operations) < sum(
        bool(iso(t.scheduled_date) and iso(t.scheduled_date) < today) for t in tasks
    ):
        answer.append("受工作日、时长、依赖或调整上限限制，未排入的任务保留原日期。")
    detail = None
    if (
        result.operations
        and prefs.get("autonomy", "assist") == "assist"
        and not READ_ONLY.search(text)
        and not re.search("只.*方案|不执行|不要动|仅.*预览|别排|禁止", text)
    ):
        detail = await schedule_run(db, user, goal, turn_id, c, steps)
    if not detail:
        answer.append("仅供参考，未修改排期。")
    return "\n\n".join(answer).replace("[", "［").replace("<", "＜"), steps, detail
