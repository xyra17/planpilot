"""Read-only answers using the same local-day task list as QuickDesk."""

import json
import logging
import re

from src.core.time import local_date_for_timezone
from src.services import task_service

logger = logging.getLogger(__name__)

# Full matches only. A time constraint, named project or requested change needs
# the normal conversation/action path, not a generic overview.
_QUERY = re.compile(
    r"(?:你好呀?|您好|嗨|哈喽|pilo)?(?:请问|请|帮我|给我)?(?:看一下|看看|查一下|查查|列出|告诉我)?"
    r"(?:我)?(?:今天|今日|现在|接下来)?(?:我)?(?:的)?"
    r"(?:(?:还有|有|还剩|剩下|剩|还有哪|有哪些|有什么|还有什么|还有哪些|有啥|还有啥|有哪些未完成的|还有多少|还有几项|有多少|还有几个)?"
    r"(?:待办事项|待办任务|待办|任务|工作|安排|事情|事)(?:有哪些|是什么|还有哪些|有多少|还有多少|没做完|没完成|未完成|要做|要处理|清单|进度)?"
    r"|(?:还)?(?:应该|该|可以|需要|要|能|适合)?(?:优先|先)?(?:做|处理|干|忙)(?:什么|啥|哪件事|哪一项|哪个任务|哪些事|什么工作|什么任务|些什么|点什么)"
    r"|(?:还有|有)(?:什么|啥|哪些)(?:事|事情|工作|任务|待办)?(?:要做|要处理|没做|没做完|没完成|未完成|需要做|需要处理)(?:的)?"
    r"|(?:完成了|做完了)(?:什么|哪些|哪些任务|多少|几项)|进度怎么样|怎么安排)(?:呢|啊|呀|吗|吧)?",
    re.I,
)


def daily_query(message: str) -> str | None:
    text = re.sub(r"[\s，,。！？!?、~～]", "", message)
    if text in {"工作", "任务", "安排", "事情", "事"} or not _QUERY.fullmatch(text):
        return None
    if not any(
        word in text
        for word in ("今天", "今日", "待办", "任务", "接下来", "现在", "先做", "先处理", "优先")
    ):
        return None
    if "完成了" in text or "做完了" in text:
        return "done"
    if any(word in text for word in ("先", "该做", "应该做", "怎么安排", "接下来")):
        return "next"
    return "overview"


async def snapshot(db, user) -> dict:
    try:
        day = local_date_for_timezone(user.timezone or "Asia/Shanghai").isoformat()
        tasks = await task_service.list_tasks(user.id, day, db, inbox_day=day)
    except Exception as exc:
        logger.warning("today_chat_unavailable error_type=%s", type(exc).__name__)
        return {"available": False}
    rows = [t for t in tasks if t.status not in ("skipped", "abandoned")]
    pending = [t for t in rows if not t.done and t.status != "completed"]
    pending.sort(
        key=lambda t: (
            {"high": 0, "medium": 1, "low": 2}.get(t.priority, 1),
            t.status != "in_progress",
        )
    )
    done = [t for t in rows if t.done or t.status == "completed"]
    return {
        "available": True,
        "date": day,
        "remaining": len(pending),
        "completed": len(done),
        "open": [
            {
                "title": t.title,
                "priority": t.priority,
                "status": t.status,
                "minutes": t.estimatedMinutes,
            }
            for t in pending[:12]
        ],
        "finished": [t.title for t in done[:12]],
    }


def answer(data: dict, kind: str) -> str:
    if not data["available"]:
        return "暂时没能读取今天的待办，无法确认还有哪些任务。请稍后重试。"
    left, done = data["remaining"], data["completed"]
    if not left and not done:
        return "今天的待办清单是空的。"
    if kind == "done":
        if not done:
            return f"今天还没有标记完成的任务，清单上还有 {left} 项待办。"
        names = data["finished"]
        return (
            f"今天已完成 {done} 项"
            + ("，列出前 12 项" if done > len(names) else "")
            + "：\n"
            + "\n".join(f"• {name}" for name in names)
        )
    if not left:
        return f"今天的 {done} 项任务都已完成，没有剩余待办。"
    items = data["open"]
    first = items[0]
    lines = [f"今天还有 {left} 项待办" + (f"，已完成 {done} 项。" if done else "。")]
    if kind == "next":
        why = "它已标为高优先级" if first["priority"] == "high" else ""
        if first["status"] == "in_progress":
            why = "它已经在进行中，接着做可以少切换一次任务"
        if not why and len(items) > 1 and items[1]["priority"] != first["priority"]:
            why = "它的优先级更高"
        lines.append(f"建议先做「{first['title']}」" + (f"，{why}" if why else "") + "。")
        if first["minutes"] > 0:
            lines.append(f"这项任务预计需要 {first['minutes']} 分钟。")
    else:
        for i, item in enumerate(items, 1):
            labels = []
            if item["priority"] == "high":
                labels.append("高优先级")
            if item["status"] == "in_progress":
                labels.append("进行中")
            lines.append(f"{i}. {item['title']}" + (f"（{'、'.join(labels)}）" if labels else ""))
        if left > len(items):
            lines.append(f"另有 {left - len(items)} 项未列出。")
    return "\n".join(lines)


def needs_tasks(text: str) -> bool:
    return bool(
        re.search(
            r"待办|手头的工作|先做哪|先做什么|工作进度|任务清单|"
            r"(?:今天|今日|现在|接下来).{0,24}(?:做什么|做啥|工作|任务|安排|先做|优先|处理什么|完成哪)|"
            r"(?:任务|工作).{0,16}(?:优先|排序|先做|今天|今日)",
            text,
        )
    )


def time_budget(text: str) -> int | None:
    match = re.search(
        r"(?:只有|只剩下?|还剩下?|剩下|有空|有|^那?)([0-9]{1,3})(分钟|小时)",
        text.replace(" ", "").replace("半小时", "30分钟"),
    )
    return int(match[1]) * (60 if match[2] == "小时" else 1) if match else None


def time_guidance(text: str, data: dict) -> str:
    budget = time_budget(text)
    if not budget or not data.get("available"):
        return ""
    fits = [item for item in data.get("open", []) if 0 < (item.get("minutes") or 0) <= budget]
    if not fits:
        return f"可用时间是{budget}分钟。可见清单中没有预计能在时限内做完的任务，只建议一个小步骤，勿承诺完成。"
    return (
        f"可用时间是{budget}分钟。优先从这些能在时限内做完的任务中选一项，避免推荐超时任务："
        + json.dumps([item["title"] for item in fits], ensure_ascii=False)
    )
