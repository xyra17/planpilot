"""Grounded, read-only work reviews and bounded next-day scheduling."""

import re
from datetime import date, timedelta

from sqlalchemy import func, select

from src.core.agent_v2.schemas import ActionIntent, ChangeOperation, ChangeSet
from src.core.time import local_date_for_timezone
from src.models import Goal, KnowledgeItem, Task

OPEN = ("pending", "in_progress")
RISK = re.compile(
    r"交付风险|事项风险|项目风险|(?:项目|事项|工作).{0,20}(?:风险|阻塞|延期隐患)|(?:风险|阻塞).{0,16}(?:项目|事项)|检查跟进"
)
TOMORROW = re.compile(
    r"(?:安排|排到|排期|规划|移到|调到).{0,8}(?:明天|明日)|(?:明天|明日).{0,6}(?:安排|排期|规划)"
)
READ_ONLY = re.compile(
    r"不要|不用|别动|别改|只看|只查|只分析|只建议|仅分析|不调整|不修改|不安排|无需|暂不|不排|只读|先不|不动|不改"
)
NOTE_RISK = re.compile("尚未|待确认|待回复|受阻|卡在|延期|阻塞|未解决|未交付")


def matches(text):
    from src.services.multi_day import horizon

    return bool(
        (RISK.search(text) or horizon(text))
        and not re.search("什么是|是什么意思|如何定义|怎么理解|翻译|润色|改写|写一篇", text)
    )


def iso(value):
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        return None


async def goals_for(db, uid, goal_id=None):
    stmt = select(Goal).where(Goal.user_id == uid, Goal.status == "active")
    if goal_id:
        stmt = stmt.where(Goal.id == goal_id)
    return list(await db.scalars(stmt.order_by(Goal.deadline, Goal.id)))


def risks(goal, tasks, today):
    constraints = (goal.contract or {}).get("constraints") or {}
    if not isinstance(constraints, dict):
        constraints = {}
    waiting = constraints.get("waiting") or {}
    if not isinstance(waiting, dict):
        waiting = {}
    due = iso(goal.deadline)
    reply = iso(waiting.get("date"))
    follow = iso(constraints.get("follow_up_date"))
    overdue = [t for t in tasks if (d := iso(t.scheduled_date)) and d < today]
    tomorrow = (today + timedelta(days=1)).isoformat()
    minutes = sum(t.estimated_mins for t in tasks if t.scheduled_date == tomorrow)
    issues = []
    if reply and reply <= today:
        issues.append(
            ("reply", f"{reply} 需跟进 {str(waiting.get('person') or '对方')[:30]} 的回复")
        )
    if follow and follow <= today and follow != reply:
        issues.append(("follow", f"跟进日期已到（{follow}）"))
    if due and due <= today + timedelta(days=3):
        issues.append(
            (
                "deadline",
                f"{due} 截止，仍有 {len(tasks)} 项未完成"
                if tasks
                else f"事项截止日为 {due}，请核对交付状态",
            )
        )
    if overdue:
        issues.append(("late", f"{len(overdue)} 项逾期，最早为「{overdue[0].title[:55]}」"))
    if minutes > goal.daily_hours * 60:
        issues.append(
            ("load", f"明天已排 {minutes} 分钟，超过事项预算 {int(goal.daily_hours * 60)} 分钟")
        )
    if str(constraints.get("notes") or "").strip():
        issues.append(("blocker", "有待核对的阻塞记录：" + str(constraints["notes"])[:80]))
    return issues


async def open_tasks(db, ids):
    grouped = {key: [] for key in ids}
    if ids:
        rows = await db.scalars(
            select(Task)
            .where(Task.goal_id.in_(ids), Task.status.in_(OPEN))
            .order_by(Task.scheduled_date, Task.id)
        )
        for row in rows:
            grouped[row.goal_id].append(row)
    return grouped


def preview_context(goal, tasks):
    return {
        "goals": [
            dict(
                id=goal.id,
                status=goal.status,
                deadline=goal.deadline,
                daily_hours=goal.daily_hours,
                work_schedule=goal.work_schedule,
            )
        ],
        "tasks": [
            dict(
                id=t.id,
                goal_id=t.goal_id,
                title=t.title,
                version=t.version,
                date=t.scheduled_date,
                status=t.status,
                estimated_minutes=t.estimated_mins,
                priority=t.priority,
                plan=t.plan_id,
                unit=guide.get("id") if isinstance(guide.get("id"), str) else None,
                requires=[v for v in guide["prerequisites"] if isinstance(v, str)]
                if isinstance(guide.get("prerequisites"), list)
                else [],
            )
            for t in tasks
            for guide in [t.execution_guide if isinstance(t.execution_guide, dict) else {}]
        ],
    }


async def recheck(db, user_id, constraints, changes):
    """Re-evaluate capacity against current rows, including non-target tasks."""
    from fastapi import HTTPException

    from src.models import User

    goal = await db.scalar(
        select(Goal)
        .where(Goal.id == constraints["scope"], Goal.user_id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if not goal:
        raise HTTPException(409, "事项已不存在，请重新检查。")
    tasks = await db.scalars(
        select(Task)
        .where(Task.goal_id == goal.id, Task.status.in_((*OPEN, "completed")))
        .order_by(Task.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    user = await db.get(User, user_id)
    fresh = tomorrow_preview(
        preview_context(goal, tasks), constraints, local_date_for_timezone(user.timezone)
    )

    def signature(rows):
        return sorted((op.entity, op.entity_id, op.field, op.before, op.after) for op in rows)

    if not fresh.operations or signature(fresh.operations) != signature(changes.operations):
        raise HTTPException(409, "日期、任务或可用时间已变化，请重新检查。")


def tomorrow_preview(context, constraints, today):
    if constraints.get("days"):
        from src.services.multi_day import plan

        return plan(context, constraints, today)
    offset = constraints.get("offset", 1)
    if offset not in (0, 1):
        return ChangeSet(summary="请重新选择排期日期。")
    target = today + timedelta(days=offset)
    day = "明天" if offset else "今天"
    (goal,) = context["goals"]
    if (
        str(target) != constraints["target"]
        or goal["id"] != constraints["scope"]
        or goal["status"] != "active"
    ):
        return ChangeSet(summary="日期或事项状态已变化，请重新检查风险。")
    if (iso(goal["deadline"]) and iso(goal["deadline"]) < target) or (
        goal.get("work_schedule") == ("weekday" if target.weekday() >= 5 else "weekend")
    ):
        return ChangeSet(summary=f"{day}超出截止日期或可工作日，保留原排期。")
    tasks = [t for t in context["tasks"] if t["status"] in OPEN and t["goal_id"] == goal["id"]]
    remaining = int(goal["daily_hours"] * 60) - sum(
        t["estimated_minutes"] for t in tasks if t["date"] == str(target)
    )
    from src.services.multi_day import dependency_index, ready

    units = dependency_index(context, goal["id"])
    changes = []
    for task in sorted(tasks, key=lambda t: (t["priority"] != "high", t["date"], t["id"])):
        if (
            constraints["versions"].get(task["id"]) != task["version"]
            or not iso(task["date"])
            or iso(task["date"]) >= today
            or not ready(task, units, {}, target, today)
            or not 0 < task["estimated_minutes"] <= remaining
        ):
            continue
        remaining -= task["estimated_minutes"]
        changes.append(
            ChangeOperation(
                entity="task",
                entity_id=task["id"],
                field="scheduled_date",
                before=task["date"],
                after=str(target),
                label=task["title"],
                reason=f"逾期且符合{day}事项预算",
                precondition={"version": task["version"]},
            )
        )
        if len(changes) == constraints.get("limit", 3):
            break
    return ChangeSet(
        summary=f"将 {len(changes)} 项逾期任务排到{day}"
        if changes
        else f"没有符合{day}剩余时间的逾期任务，保留原排期。",
        operations=changes,
    )


async def schedule_run(db, user, goal, turn_id, constraints, steps):
    from src.core.agent_v2.orchestrator import create_run, run_detail

    intent = ActionIntent(
        capability="reschedule_overdue",
        goal_id=goal.id,
        requested_effect="reschedule",
        constraints={"work_review": constraints},
        resolution_quality="exact",
    )
    run = await create_run(
        db,
        user_id=user.id,
        request="预览多日逾期任务安排" if constraints.get("days") else "预览指定日期的逾期任务安排",
        goal_id=goal.id,
        step_budget=8,
        token_budget=6000,
        action_intent=intent,
        deterministic_plan_only=True,
        conversation_turn_id=turn_id,
        trace_context={"source": "pilo", "review_steps": steps},
    )
    return await run_detail(db, user.id, run.id)


async def review(db, user, text, goal_id, turn_id, memory="personal", preferences=None, focus=None):

    today = local_date_for_timezone(user.timezone)
    target = today + timedelta(days=1)
    if memory == "project" and not goal_id:
        return "请先在「本轮聚焦」选择要检查的事项。", [], None
    goals = await goals_for(db, user.id, goal_id)
    named = [g for g in goals if g.title in text]
    if not named:
        named = [
            g
            for g in goals
            if any(word in text for word in re.split(r"[\s·—_-]+", g.title) if len(word) >= 3)
        ]
    if named:
        goals = named
    elif (
        not goal_id
        and "项目" in text
        and "全部" not in text
        and not re.search("这个项目|当前项目|我的项目|项目风险", text)
    ):
        return "没有匹配到明确的项目，请先在「本轮聚焦」选择事项。", [], None
    if not goals:
        return "没有找到可访问的进行中事项，请先选择要检查的事项。", [], None
    prefs = preferences or {}
    autonomy = prefs.get("autonomy", "assist")
    depth = prefs.get("reasoning", "auto")
    brief = prefs.get("detail") == "brief"
    full = prefs.get("detail") == "deep"
    from src.services.multi_day import horizon, prepare

    days = horizon(text)
    schedule = bool(
        TOMORROW.search(text)
        and (
            not READ_ONLY.search(text)
            or (
                autonomy == "suggest"
                and not re.search("不(?:要|用)?(?:安排|排期|调整)|只看|只查", text)
            )
        )
    )
    if len(goals) > 1 and (
        days or schedule or named or ("项目" in text and "全部" not in text and "所有" not in text)
    ):
        return "请在「本轮聚焦」选择一个事项后再检查，避免把不同项目排到一起。", [], None
    grouped = await open_tasks(db, [g.id for g in goals])
    if days:
        return await prepare(
            db, user, goals[0], grouped[goals[0].id], today, days, prefs, memory, text, turn_id
        )
    steps = [f"核对 {len(goals)} 个事项、{sum(map(len, grouped.values()))} 项未完成任务"]
    lines = []
    for g in goals:
        issues = risks(g, grouped[g.id], today)
        if focus is not None and len(goals) == 1:
            late = [
                t for t in grouped[g.id] if iso(t.scheduled_date) and iso(t.scheduled_date) < today
            ]
            rows = []
            for kind, value in issues:
                if kind == "late":
                    for t in late:
                        rows.append(
                            {
                                "kind": kind,
                                "text": f"「{t.title[:70]}」逾期，原定 {t.scheduled_date}",
                                "tasks": [
                                    {"id": t.id, "version": t.version, "title": t.title[:70]}
                                ],
                            }
                        )
                else:
                    rows.append({"kind": kind, "text": value, "tasks": []})
            if brief and len(rows) > 3:
                focus["more"] = len(rows) - 3
                rows = rows[:3]
            focus.update(
                goal=g.id,
                title=g.title,
                rows=rows,
                date=str(today),
                turn=turn_id,
                scope=goal_id,
                memory=memory,
                selected=None,
            )
            if rows:
                lines.append(
                    f"**{g.title[:80]}**\n\n"
                    + "\n".join(f"{i}. {row['text']}" for i, row in enumerate(rows, 1))
                )
        elif issues:
            lines.append(f"- **{g.title[:80]}**　" + "；".join(v for _, v in issues))
    steps.append(f"检查期限、阻塞和跟进日期，{len(lines)} 个事项需要关注")
    shown = len(lines) if full else 1 if brief else 6
    answer = [
        f"按 {today} 的工作记录，{len(goals)} 个事项中有 {len(lines)} 个需要关注。"
        if lines
        else "当前排期和跟进记录中未发现明确风险。",
        *lines[:shown],
    ]
    if brief and len(lines) == 1:
        answer = [lines[0]]
    if focus and focus.get("more"):
        answer.append(f"另有 {focus['more']} 项风险，可切换标准回复重新检查。")
    if len(lines) > shown:
        answer.append(f"另有 {len(lines) - shown} 个事项需要关注。")
    explicit_notes = re.search("笔记|会议纪要|工作记录|相关资料", text)
    if len(goals) == 1 and (explicit_notes or (memory != "session" and depth != "fast")):
        excerpt = 4000 if depth == "deep" else 1800
        hits = 0
        goal = goals[0]
        notes = (
            await db.execute(
                select(
                    KnowledgeItem.title,
                    func.substr(KnowledgeItem.normalized_content, 1, excerpt),
                    func.substr(KnowledgeItem.content, 1, excerpt),
                )
                .where(
                    KnowledgeItem.user_id == user.id,
                    KnowledgeItem.goal_id == goal.id,
                    KnowledgeItem.workspace_id == goal.workspace_id,
                    KnowledgeItem.source_role == "note",
                )
                .order_by(KnowledgeItem.updated_at.desc())
                .limit(15 if depth == "deep" else 5)
            )
        ).all()
        if focus:
            focus["notes"] = len(notes)
        steps.append(f"检索最近 {len(notes)} 条关联笔记的开头片段")
        for title, plain, raw in notes:
            line = next(
                (s for s in re.split("[。！\\n]", plain or raw) if NOTE_RISK.search(s)), None
            )
            if line:
                hits += 1
                if not brief or hits == 1:
                    answer.append(
                        f"笔记《{title[:50]}》曾提到「{line.strip()[: 45 if brief else 90]}」，现状待核实。"
                    )
                if depth != "deep" or hits == 3:
                    break
        if hits > 1 and brief:
            answer.append(f"共找到 {hits} 条相关风险记录。")
    if lines and autonomy != "answer" and not (brief and schedule):
        answer.append(
            "建议先核对到期的回复和阻塞，再处理逾期任务。"
            if any("回复" in line or "阻塞" in line for line in lines)
            else "建议先确认最近的交付期限，再处理高优先级逾期任务。"
        )
    detail = None
    if schedule and len(goals) == 1:
        goal = goals[0]
        tasks = grouped[goal.id]
        minutes = sum(t.estimated_mins for t in tasks if t.scheduled_date == str(target))
        other = (
            None
            if memory != "personal"
            else await db.scalar(
                select(func.sum(Task.estimated_mins))
                .join(Goal)
                .where(
                    Goal.user_id == user.id,
                    Goal.workspace_id == goal.workspace_id,
                    Goal.status == "active",
                    Goal.id != goal.id,
                    Task.status.in_(OPEN),
                    Task.scheduled_date == str(target),
                )
            )
        )
        answer.append(
            f"明天（{target}）「{goal.title}」已排 {minutes} 分钟，事项预算 {int(goal.daily_hours * 60)} 分钟。"
            + (f"其他事项另有 {other or 0} 分钟。" if memory == "personal" else "")
        )
        steps.append("核对明日任务量和事项可工作日")
        constraints = dict(
            target=str(target),
            limit=prefs.get("scheduleLimit", 3),
            scope=goal.id,
            versions={
                t.id: t.version
                for t in tasks
                if iso(t.scheduled_date) and iso(t.scheduled_date) < today
            },
        )
        from src.services.multi_day import load

        context = await load(db, user.id, goal.id)
        proposal = tomorrow_preview(context, constraints, today)
        if depth == "deep" and proposal.operations and autonomy != "answer":
            selected = {op.entity_id for op in proposal.operations}
            added = sum(t.estimated_mins for t in tasks if t.id in selected)
            comparison = (
                f"保留原排期还剩 {max(0, int(goal.daily_hours * 60) - minutes)} 分钟，"
                f"移入 {len(selected)} 项后还剩 {int(goal.daily_hours * 60) - minutes - added} 分钟。"
            )
            steps.append(comparison)
            if not brief:
                answer.append(comparison)
        if autonomy == "answer":
            answer.append("当前仅回答，未调整排期。")
        elif not proposal.operations:
            answer.append(proposal.summary)
        elif autonomy == "suggest":
            labels = [op.label for op in proposal.operations]
            names = "、".join(labels[:1] if brief else labels)
            suffix = f"等 {len(labels)} 项" if brief and len(labels) > 1 else ""
            answer.append(f"建议明天安排「{names}」{suffix}，未修改排期。")
        else:
            constraints["versions"] = {
                op.entity_id: op.precondition["version"] for op in proposal.operations
            }
            detail = await schedule_run(db, user, goal, turn_id, constraints, steps)
            if focus and detail.get("status") == "waiting_approval":
                focus["run_id"] = detail["id"]
    # Keep stored note excerpts and titles inert in the Markdown renderer.
    return (
        "\n\n".join(answer).replace("[", "［").replace("]", "］").replace("<", "＜"),
        steps,
        detail,
    )


# Only bind references to a numbered list emitted by this session's work review.
_ORDINAL = re.compile(r"第([一二两三四五六七八九十]|[1-9]\d?)(?:个|项|条|点|件)")
_FOLLOW = re.compile(
    r"(?:那|就|请|帮我|先|不|还是|只|再|把|给我|麻烦|，|,|好|直接|现在|这次|我想|我|想)*"
    r"(?:处理|查看|看看|说说|展开|解释|分析|安排|调整|改到|移到|放到|排到|改成|换成|改为|调到|挪到|排|安排到|"
    r"第[一二两三四五六七八九十\d]+[个项条点件]|这项|这个|它|今天|明天|今日|明日|上一个|刚才那个|其中)"
)
_DAY = re.compile("今天|今日|明天|明日")
_REF = re.compile("这项|这个|它|刚才那个|上一个|其他.{0,3}别动|其余.{0,3}不动")
_MOVE = re.compile("安排|改到|放到|移到|调到|排到|改成|改为|挪到|换成|排在")


def has_ordinal(text):
    return bool(_ORDINAL.search(text))


def is_followup(text):
    if len(text) > 100 or re.search(
        "翻译|润色|举例|写一篇|怎么理解|这个项目|这个问题|这个词|这项政策", text
    ):
        return False
    return text.strip("。！？? ") in {
        "今天",
        "明天",
        "今日",
        "明日",
        "为什么",
        "然后呢",
        "继续",
        "展开说说",
        "怎么处理",
        "具体点",
    } or bool(
        _FOLLOW.match(text)
        and (
            _ORDINAL.search(text)
            or _REF.search(text)
            or (_DAY.search(text) and _MOVE.search(text) and len(text) < 42)
        )
    )


def public_focus(focus):
    if not focus:
        return {}
    return {
        "title": focus["title"],
        "turn": focus["turn"],
        "notes": focus.get("notes", 0),
        "rows": [row["text"] for row in focus["rows"]],
        "selected": focus["selected"],
        "task": focus.get("task_title"),
    }


async def followup(db, user, text, goal_id, turn_id, memory, prefs, focus):
    from src.core.agent_v2.orchestrator import reject_run, run_detail

    today = local_date_for_timezone(user.timezone)
    steps = []
    if (
        not focus
        or focus.get("scope") != goal_id
        or focus.get("memory") != memory
        or focus.get("date") != str(today)
    ):
        focus.clear()
        return "没有可接续的风险清单。请先选择事项并检查风险，或直接告诉我任务名称。", steps, None
    goals = await goals_for(db, user.id, focus["goal"])
    if not goals or goals[0].title != focus["title"]:
        focus.clear()
        return "原事项已变化，请重新检查风险。", steps, None
    goal = goals[0]
    refs = _ORDINAL.findall(text)
    days = _DAY.findall(text)
    if (
        len(refs) > 1
        or len(days) > 1
        or re.search(
            "昨天|后天|下周|周[一二三四五六日]|不要|不用|别把|不改|不排|不动这|取消|删除|完成它",
            text,
        )
    ):
        return "请确认要查看哪一项、是否需要改期。没有修改任务。", steps, None
    selected = focus.get("selected")
    if refs:
        num = refs[0].replace("两", "二")
        selected = int(num) - 1 if num.isdigit() else "一二三四五六七八九十".index(num)
    if not focus["rows"]:
        return "上次检查没有列出可选择的风险。请说明具体任务。", steps, None
    if selected is None and len(focus["rows"]) == 1 and not refs:
        selected = 0
    if selected is None or not 0 <= selected < len(focus["rows"]):
        return "请按上面的风险清单指定一项，例如「先处理第二项」。", steps, None
    row = focus["rows"][selected]
    tasks = (await open_tasks(db, [goal.id]))[goal.id]
    current = dict(risks(goal, tasks, today))
    if row["kind"] != "late" and current.get(row["kind"]) != row["text"]:
        focus.clear()
        return "这条风险已有变化，请重新检查后再选择。", steps, None
    steps.append(f"重新核对「{goal.title}」第 {selected + 1} 项风险")
    focus.update(selected=selected)
    focus.pop("task_title", None)
    if not row["tasks"]:
        return (
            f"第 {selected + 1} 项是「{row['text']}」。这条记录没有关联可改期的逾期任务。",
            steps,
            None,
        )
    ref = row["tasks"][0]
    task = next((t for t in tasks if t.id == ref["id"]), None)
    if (
        not task
        or task.version != ref["version"]
        or task.title[:70] != ref["title"]
        or not iso(task.scheduled_date)
        or iso(task.scheduled_date) >= today
    ):
        focus.clear()
        return "原任务已变化，请重新检查风险。", steps, None
    focus["task_title"] = task.title
    day = days[0] if days else focus.get("day", "明天")
    offset = int(day in ("明天", "明日"))
    target = today + timedelta(days=offset)
    constraints = dict(
        scope=goal.id, target=str(target), offset=offset, versions={task.id: task.version}, limit=1
    )
    from src.services.multi_day import load

    changes = tomorrow_preview(await load(db, user.id, goal.id), constraints, today)
    steps.append(f"核对{day}的事项工时、工作日和截止日期")
    answer = f"「{task.title}」预计 {task.estimated_mins} 分钟。"
    # A bare ordinal selects an item. Only an explicit date instruction can create a preview.
    rest = _DAY.sub("", _ORDINAL.sub("", text.replace(task.title, "")))
    rest = re.sub(
        r"其他的?先?别动|其余的?先?不动|其[他余]的?保持不变|不，|不,|那|请|把|它|这项|这个|先|仅|只|就|帮我|改到|放到|移到|安排到?|调到|排到|改成|改为|挪到|换成|排在|处理|任务|的|[，。！、,\s]",
        "",
        rest,
    )
    requested = (
        days and not rest and (_MOVE.search(text) or text in ("今天", "明天", "今日", "明日"))
    )
    if text.strip("？?。 ") in {"为什么", "展开说说", "具体点"}:
        used = sum(t.estimated_mins for t in tasks if t.scheduled_date == str(target))
        return (
            answer
            + f"原定 {task.scheduled_date}，到今天还没完成，所以列为逾期。"
            + f"{day}该事项已排 {used} 分钟，预算 {int(goal.daily_hours * 60)} 分钟。",
            steps,
            None,
        )
    if prefs.get("autonomy") == "answer":
        return answer + f"原定 {task.scheduled_date}，目前逾期。", steps, None
    if requested:
        focus["day"] = day
    if requested and prefs.get("autonomy", "assist") == "assist" and focus.get("run_id"):
        previous = await run_detail(db, user.id, focus["run_id"])
        if previous["status"] == "waiting_approval":
            pending = next(a for a in previous["approvals"] if a["status"] == "pending")
            await reject_run(
                db,
                user_id=user.id,
                run_id=previous["id"],
                approval_id=pending["id"],
                reason="本轮已更改排期要求",
            )
            focus["replaced"] = previous["id"]
        elif previous["status"] not in ("rejected", "cancelled", "failed", "rolled_back"):
            focus.clear()
            return "原方案状态已变化，请重新检查当前排期。", steps, None
        focus.pop("run_id", None)
    if not changes.operations:
        return answer + changes.summary, steps, None
    if not requested or prefs.get("autonomy") == "suggest":
        return answer + f"{day}的事项预算能容纳这项任务。尚未修改排期。", steps, None
    detail = await schedule_run(db, user, goal, turn_id, constraints, steps)
    if detail["status"] == "waiting_approval":
        focus["run_id"] = detail["id"]
    return answer + f"本次只预览这项任务移到{day}的变更，其他任务保持不变。", steps, detail
