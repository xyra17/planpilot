"""Parse explicit, independently dated task moves. Never widen an ambiguous request."""

import re
from datetime import date

from src.core.agent.turn import command_text
from src.core.agent_v2.schemas import ChangeOperation, ChangeSet

MOVE = r"(?:移到|改到|改为|安排到|安排在|调整到|调整至|排到|挪到)"
WHEN = r"(?:20\d\d-\d\d-\d\d|大后天|明天|明日|后天|今天|(?:下下|下|本|这)?(?:周|星期)[一二三四五六日天])"
ITEM = re.compile(
    rf'(?:请|帮我|先|再|然后|把|将|任务|同时|并且|并|最后)*[“「"]?(.+?)[”」"]?\s*{MOVE}\s*({WHEN})'
)


def moves(message):
    command = command_text(message)
    if len(re.findall(MOVE, command)) < 2 or re.search(
        "不要|别改|禁止|假如|如果|是否|怎么|如何|[？?]", command
    ):
        return []
    # Split only outside quoted task titles.
    parts = re.split(r'([“「"][^”」"]+[”」"])', message)
    clauses = [""]
    for i, part in enumerate(parts):
        segments = (
            [part] if i % 2 else re.split(r"[，,；;。]|然后|同时|并且|再把|再将|并把|并将", part)
        )
        clauses[-1] += segments[0]
        clauses.extend(segments[1:])
    matches = [ITEM.fullmatch(c.strip()) for c in clauses if c.strip()]
    if not 2 <= len(matches) <= 8 or not all(matches):
        return []
    return [(m[1].strip(), m[2]) for m in matches]


def preview(request, context, today, excluded):
    from src.core.agent.dispatch import _requested_date

    entries = moves(request)
    if not entries:
        return ChangeSet(summary="请分别提供任务名称和日期，未生成变更")
    seen = set()
    changes = []
    for title, when in entries:
        candidates = [
            t
            for t in context["tasks"]
            if t["title"] == title and t["status"] in {"pending", "in_progress", "partial"}
        ]
        if len(candidates) != 1 or candidates[0]["id"] in seen:
            return ChangeSet(summary=f"无法唯一确定未完成任务「{title}」，请核对名称或选择项目")
        task = candidates[0]
        seen.add(task["id"])
        target = _requested_date(when, today)
        if (
            not target
            or target < today.isoformat()
            or date.fromisoformat(target).weekday() in excluded
        ):
            return ChangeSet(summary=f"「{title}」的日期不可用，请重新指定")
        if target != task["date"]:
            changes.append(
                ChangeOperation(
                    entity="task",
                    entity_id=task["id"],
                    field="scheduled_date",
                    before=task["date"],
                    after=target,
                    label=title,
                    reason=f"按要求调整到{when}",
                    precondition={"version": task["version"]},
                )
            )
    return ChangeSet(
        summary=f"分别调整 {len(changes)} 项任务的日期" if changes else "日期已符合要求，无需调整",
        operations=changes,
    )
