"""One per-turn routing policy shared by the API and direct graph callers."""

import re
from dataclasses import dataclass

from src.core.agent.dispatch import classify_agent_request
from src.core.agent.preferences import resolve_turn_preferences
from src.core.agent.turn import Turn, asks_for_quiz, split_turn
from src.core.agent_v2.complex_intent import looks_complex
from src.core.agent_v2.investigator import is_investigation_request
from src.services import today_chat, work_review
from src.services.chat_policy import review_question
from src.services.multi_day import horizon

# Reports must describe the speaker's own progress. Nouns in a project
# brief (e.g. "进展" or "汇报") do not ask us to record anything.
_REPORT = re.compile(
    r"^(?:我|今天|今日|刚才|刚刚|这周|本周|昨天|已经|刚|又|只|还|才|一共){0,5}"
    r"(?:完成了|完成|没完成|未完成|没有完成|学了|学习了|复习了|背了|读了|没背完|没读完|实际投入|投入了|用时)"
)
_STUDY = re.compile(r"学习|复习|备考|想学|打算学|练习|学会|课程计划")
_PLAN = re.compile(r"制定|做个计划|规划|排个计划|学习计划|怎么开始|设置目标|建立目标|想学|打算学")


def specialist(turn: Turn) -> str | None:
    text = turn.command
    if not text or turn.meeting_import or turn.writing:
        return None
    # Hypothetical impact-analysis requests must stay conversational even when
    # their object contains “完成/未完成”; those words describe task state rather
    # than a submitted check-in.
    if any(
        re.search(pattern, text)
        for pattern in (
            r"(?:只|先)(?:分析|说明|说说|告诉).{0,12}(?:别|不要|不)(?:执行|修改|保存|写入)",
            r"(?:只分析|只说明|只说影响|只看影响|分析影响).{0,12}(?:别执行|不执行)?",
            r"(?:要是|假如|假设|如果).{0,40}(?:影响多大|会怎样|怎么样|什么影响|后果)",
        )
    ):
        return None
    if asks_for_quiz(text):
        return "verification"
    if turn.material or re.search(
        r"打卡记录|打卡规则|打卡方式|打卡功能|打卡失败|学习计划书|总结|提取|梳理|分析|整理|验收标准|项目进展|汇报材料|不要打卡|别打卡|不打卡",
        text,
    ):
        return None
    if review_question(text) or re.search(
        r"哪些|几项|多少|有没有|怎么安排|先做哪|为什么|如何|[？?]|吗[。！]?$", text
    ):
        return None
    if re.search(
        r"重新规划|调整计划|重新制定|重新安排|修改计划|更新计划|计划跟不上|计划太难|进度落后|^想换成",
        text,
    ):
        return "replan_request"
    if re.search(r"不要|不必|不用|无需|不想|别再|不需要|取消打卡|假如|假设|如果|要是", text):
        return None
    if (
        re.search(
            r"^(?:我|今天|今日)?(?:全部完成|全做完|完成了?\s*\d+(?:\.\d+)?[%％]|共\s*\d+\s*项.{0,10}完成)",
            text,
        )
        or re.search(r"^(?:请|我想|帮我|我要|今天|来|现在)*(?:打卡|打个卡)", text)
        or (
            _REPORT.match(text)
            and re.search(r"我|今天|今日|昨天|这周|本周|刚|只|打卡|记录一下", text)
        )
    ):
        return "checkin"
    if (
        _STUDY.search(text)
        and _PLAN.search(text)
        and not re.search(r"不要|不想|无需|不用|不需要|不必|别|评估|评审|解释", text)
    ):
        return "goal_setup"
    return None


_WEEKLY = re.compile(
    r"(?:请)?(?:帮我)?(?:起草|生成|写)(?:一?[份版])?(?:本周(?:的)?)?(?:工作)?周报(?:草稿)?[。！!]?"
)


@dataclass(frozen=True)
class TurnPlan:
    turn: Turn
    preferences: dict
    route: str
    actions: bool = False
    daily: str | None = None
    follow: bool = False

    @property
    def graph_route(self):
        return (
            self.route
            if self.route in {"verification", "checkin", "goal_setup", "replan_request"}
            else "chat"
        )


def route_turn(
    message: str, base: dict, *, goal_id=None, source_type=None, report_kind=None
) -> TurnPlan:
    turn = split_turn(message)
    text = turn.command
    prefs = resolve_turn_preferences(text, base)
    assist = prefs.get("autonomy", "assist") == "assist"

    def plan(route, **kwargs):
        return TurnPlan(turn, prefs, route, **kwargs)

    if report_kind == "weekly_work":
        return plan("weekly")
    if source_type:
        return plan("chat")
    if _WEEKLY.fullmatch(text):
        return plan("weekly")
    daily = today_chat.daily_query(text) if not goal_id and not turn.material else None
    if daily:
        return plan("daily", daily=daily)
    if (
        not turn.material
        and work_review.is_followup(text)
        and not re.search("任务|删除|创建|新增|标记完成", text)
    ):
        return plan("chat", actions=assist, follow=True)
    if assist and not turn.material and not turn.writing and looks_complex(text):
        return plan("complex", actions=assist)
    if not turn.material and not turn.writing and horizon(text):
        return plan("review", actions=assist)
    # A direct action owns its object even if its title mentions a specialist.
    if assist and classify_agent_request(message).mode == "action":
        return plan("action", actions=True)
    if not turn.material and not turn.writing and work_review.matches(text):
        return plan("review", actions=assist)
    if assist:
        kind = specialist(turn)
        if kind:
            return plan(kind, actions=True)
        if (
            not turn.material
            and not turn.writing
            and is_investigation_request(text)
            and prefs.get("memory", "personal") == "personal"
        ):
            return plan("investigation", actions=True)
    return plan(
        "chat",
        actions=assist and not turn.writing and not turn.material,
        follow=not turn.material and not turn.writing and work_review.is_followup(text),
    )
