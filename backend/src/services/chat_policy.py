"""Read-only routing, evidence selection and checks for Pilo's conversational path."""

import re
from datetime import timedelta

from sqlalchemy import select

from src.core.agent.turn import split_turn
from src.core.time import local_date_for_timezone
from src.models import Goal, Task, WorkHourEntry
from src.services import today_chat

REVIEW = re.compile(
    r"(?:最近|近期|这几天|本周|这周|过去一周|近[七7]天).{0,14}(?:工作|任务|进展|完成|表现|效率|工时|复盘|做了什么)"
    r"|(?:复盘|总结|回顾|分析).{0,10}(?:最近|近期|本周|这周|工作进展)"
    r"|(?:工作|任务).{0,6}(?:最近|近期|这周|本周).{0,6}(?:如何|怎么样|进展)"
)
TIRED = re.compile(
    r"(?:我|现在|今天|工作).{0,6}(?:有点累|太累|好累|很累|累了|没精力|精力不够|疲惫)"
)
OVERLOAD = re.compile(
    r"(?:事[情儿]?|任务|工作)(?:太多|好多|有点多|很多|做不完)|(?:今天|工作|任务|事情).{0,18}不知道从哪[里儿]?(?:开始|下手)"
)
FOLLOW = re.compile(
    r"^(?:那|如果|我|现在|就){0,5}"
    r"(?:(?:只剩下?|只有|还剩|剩下|有)?(?:\d+\s*(?:分钟|小时)|半小时)|第[一二三四五六七八九十0-9]+项|这几项|这几件|剩下的|"
    r"继续(?:刚才的问题|说|刚才的)?|接着说|具体点|展开说说|为什么|然后呢|还有呢|换一个|接下来呢|怎么做|从哪开始|先做哪项|哪一项|"
    r"(?:再|请|帮我)?(?:展开|解释|细说|分析|说说|看看)?(?:一下)?第[一二三四五六七八九十0-9]+(?:个|条|点|项)(?:方案|建议|原因)?|"
    r"它的依据|这个呢|还有别的方案|换个说法|简短一点|详细一点|按刚才的要求|其他的呢)"
    r"(?:呢|怎么办|怎么安排|能做什么|可以做什么|就够了)?[？?！!。 ]*$"
)


def topic(text: str, prior: list[str]) -> str:
    """Only follow an unbroken chain of short continuations, never an older unrelated topic."""
    if not FOLLOW.fullmatch(text.strip()):
        return text
    for turn in reversed(prior[-4:]):
        if not FOLLOW.fullmatch(turn.strip()):
            return turn
    return text


def review_question(text: str) -> bool:
    return bool(
        REVIEW.search(text)
        and not re.search(r"打卡|记录一下|我(?:刚|已经|已)?完成了|标记为|帮我改", text)
    )


def wants_today(text: str) -> bool:
    return bool(
        today_chat.daily_query(text)
        or today_chat.needs_tasks(text)
        or TIRED.search(text)
        or OVERLOAD.search(text)
    )


async def work_evidence(db, user, text: str, goal_id: str | None) -> dict:
    day = local_date_for_timezone(user.timezone or "Asia/Shanghai")
    review = review_question(text)
    start = (
        day - timedelta(days=day.weekday() if re.search("这周|本周", text) else 6)
        if review
        else day
    )
    result = {"from": start.isoformat(), "through": day.isoformat()}
    if review:
        stmt = (
            select(Task.title, Task.status, Task.scheduled_date)
            .join(Goal, Task.goal_id == Goal.id)
            .where(
                Goal.user_id == user.id,
                Task.scheduled_date.between(start.isoformat(), day.isoformat()),
                Task.status.in_(("pending", "in_progress", "completed")),
            )
            .order_by(Task.scheduled_date.desc(), Task.created_at.desc())
        )
        if goal_id:
            stmt = stmt.where(Task.goal_id == goal_id)
        tasks = (await db.execute(stmt)).all()
        done = [t for t in tasks if t.status == "completed"]
        pending = [t for t in tasks if t.status != "completed"]
        result.update(
            scheduled=len(tasks),
            completed=len(done),
            remaining=len(pending),
            in_progress=sum(t.status == "in_progress" for t in pending),
            finished_examples=[t.title for t in done[:4]],
            pending_examples=[t.title for t in pending[:4]],
        )
    if not goal_id:
        hours = (
            await db.scalars(
                select(WorkHourEntry).where(
                    WorkHourEntry.user_id == user.id, WorkHourEntry.work_date.between(start, day)
                )
            )
        ).all()

        def minutes(value):
            h, m = map(int, value.split(":"))
            return h * 60 + m

        if hours:
            result["attendance_days"] = len(hours)
            result["attendance_minutes"] = sum(
                minutes(h.end_time) - minutes(h.start_time) + 1440 * h.ends_next_day for h in hours
            )
    return result


def focus_today(data: dict, question: str) -> dict:
    """Preserve totals but present a single feasible starting point when overwhelmed."""
    if not data.get("open") or not (TIRED.search(question) or OVERLOAD.search(question)):
        return data
    if re.search(r"全部|列出|比较|不要|除了|不想|不做|逐项|所有", question):
        return data
    budget = today_chat.time_budget(question)
    choices = data["open"]
    if budget:
        choices = [row for row in choices if 0 < (row.get("minutes") or 0) <= budget] or choices
    if TIRED.search(question):
        choices = sorted(choices, key=lambda row: row.get("minutes") or float("inf"))
    return {**data, "open": choices[:1], "finished": []}


def checked_reply(text: str, question: str, data: dict, history: list[str]) -> str:
    """Reject unsupported attributed quotes and inconsistent daily recommendations."""
    turn = split_turn(question)
    question = turn.instruction
    if not re.search(r"示例|举例|翻译|润色|改写|文案|模拟|草稿|模板|代拟", question):
        # When summarizing a to-do list, keep imperative actions pending.
        def status(match):
            if match[0] in turn.material or match[0] in question:
                return match[0]
            if turn.material and match[1] in turn.material:
                return "待" + match[1]
            return "本轮没有执行这项操作"

        text = re.sub(
            r"(?<![\w])已(?:经)?((?:添加|创建|删除|修改|移动|发送|提交|更新|保存)(?:了)?(?:任务|提醒|日程|笔记|会议|邮件|消息|事项))",
            status,
            text,
        )
        if re.search(
            r"(?:^|[。！\n])\s*(?:好的[，,。 ]*)?(?:我已(?:经)?(?:帮你|为你)?|已(?:经)?(?:帮你|为你))"
            r"(?:将.{1,40}?(?:改到|移到|调整|删除|设为|标记)|(?:创建|新增|添加|删除|修改|更新|保存|调整|移动|标记|改好|安排好|发送|提交).{0,30}?(?:任务|事项|排期|日程|提醒|笔记|偏好|记忆|邮件|消息|会议))",
            text,
        ):
            return (
                "这次只进行了对话，没有执行修改或发送消息。需要更改工作数据时，请先核对行动预览。"
            )
    if not re.search(r"提问|反问|问句|原文|翻译|润色", question):
        cleaned = re.sub(
            r"(?<=[。！!])\s*(?:还有什么我?可以帮(?:助)?你[^。！？]{0,14}|有什么我可以帮(?:助)?你[^。！？]{0,14}|你对这些任务有什么具体安排吗)[？?]\s*$",
            "",
            text,
        )
        text = cleaned.strip() or text
    for quote in re.findall(
        r"你(?:之前|刚才|曾经)?(?:说过|提到过?|说)[：:，, ]*[「“\"]([^」”\"\n]+)[」”\"]", text
    ):
        if not any(quote in turn for turn in history):
            return "在当前对话里，我没找到这句原话，不能确认你说过。"
    if not data:
        return text
    if not data.get("available"):
        if re.search(r"今天.{0,6}(?:没有|还有|剩下|已完成|共计|暂无)", text):
            return today_chat.answer(data, "overview")
        return text
    unexpected_change = re.search(r"删除|移除|清空|删掉|标记为完成|标为完成|勾掉", text)
    if unexpected_change and not re.search(r"删除|移除|清空|删掉|标记|勾掉|怎么改", question):
        if data.get("open") and today_chat.time_budget(question):
            fits = [
                row
                for row in data["open"]
                if 0 < (row.get("minutes") or 0) <= today_chat.time_budget(question)
            ]
            if fits:
                return f"建议先做「{fits[0]['title']}」，预计 {fits[0]['minutes']} 分钟。"
        return today_chat.answer(data, "next")
    if data.get("remaining") == 0 and re.search(
        r"先做[「“]|今天还有\s*[1-9]|建议先处理[「“]", text
    ):
        return today_chat.answer(data, "overview")
    count = re.search(r"今天(?:还)?(?:有|剩下?|共有)\s*(\d+)\s*(?:项|件|个)(?:未完成|待办)", text)
    if count and int(count[1]) != data["remaining"]:
        return today_chat.answer(data, "overview")
    budget = today_chat.time_budget(question)
    if (
        budget
        and data.get("open")
        and not re.search(r"不要|别做|除了|只做|必须|不想|优先做|拆解|分解|不做", question)
        and re.search(r"先做|做哪|能做|安排|先处理|只剩|只有|还剩|剩下", question)
    ):
        fits = [row for row in data["open"] if 0 < (row.get("minutes") or 0) <= budget]
        if fits and not any(row["title"] in text.split("。")[0] for row in fits):
            item = fits[0]
            return f"建议先做「{item['title']}」，预计 {item['minutes']} 分钟，能放进你现在的 {budget} 分钟里。"
    return text


def timed_choice(question: str, data: dict) -> str | None:
    """Only handle unconstrained single-choice questions with a concrete time limit."""
    clean = re.sub(r"[，,。？！?!\s]", "", question)
    duration = r"(?:我)?(?:现在)?(?:只有|还剩|只剩下?|剩下|有)?(?:半小时|\d{1,3}(?:分钟|小时))"
    choice = r"(?:今天|现在)?(?:我)?(?:该|应该|能|可以)?(?:先|优先)?(?:做|处理)(?:什么|哪一项|哪项|哪个任务|哪件事)"
    if not re.fullmatch(
        rf"(?:那)?(?:{duration}{choice}|{choice}{duration}|{duration})(?:呢|啊)?", clean
    ):
        return None
    budget = today_chat.time_budget(clean)
    if not budget or not data:
        return None
    if not data.get("available") or not data["remaining"]:
        return today_chat.answer(data, "next")
    for row in data["open"]:
        mins = row.get("minutes") or 0
        if 0 < mins <= budget:
            spare = budget - mins
            return f"先做「{row['title']}」，预计 {mins} 分钟。" + (
                f"按这个估算，还能留出 {spare} 分钟缓冲。"
                if spare
                else "正好用完这段时间，建议先别加其他任务。"
            )
    return None


def check_review(text: str, period: dict) -> str:
    """Keep a model's narrative unless it contradicts the scheduled-task totals."""
    if not period or "scheduled" not in period:
        return text
    counts = {
        "scheduled": r"(?:安排了?|计划了?|排了?|共有|总共)\s*(\d+)\s*项",
        "completed": r"(?<![未没])(?:已经|已)?完成了?\s*(\d+)\s*项",
        "remaining": r"(?:还剩下?|还有|尚有|剩余)\s*(\d+)\s*项(?:任务)?(?:未完成|待完成|待处理)",
        "in_progress": r"(\d+)\s*项(?:任务)?(?:正在进行|进行中|已开始)",
    }
    mismatch = any(
        int(value) != period.get(key, 0)
        for key, pattern in counts.items()
        for value in re.findall(pattern, text)
    )
    if not mismatch:
        return text
    summary = (
        f"{period['from']} 至 {period['through']} 排了 {period['scheduled']} 项任务，"
        f"目前已完成 {period['completed']} 项，还有 {period['remaining']} 项未完成。"
    )
    if period.get("finished_examples"):
        summary += "\n已完成的有「" + "」「".join(period["finished_examples"]) + "」。"
    if period.get("pending_examples"):
        summary += "\n未完成的有「" + "」「".join(period["pending_examples"]) + "」。"
    return summary
