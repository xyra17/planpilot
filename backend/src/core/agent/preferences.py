import re
from typing import Literal

from pydantic import BaseModel, Field

from src.core.agent.state import AgentState


class InsightSettings(BaseModel):
    delivery: bool = True
    load: bool = True
    missing: bool = True
    reply: bool = True
    delay: bool = False
    priority: bool = True
    frequency: Literal["critical", "balanced", "active"] = "balanced"
    quiet: bool = True
    start: str = Field(default="22:00", pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    end: str = Field(default="08:00", pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")


class PiloPreferences(BaseModel):
    learning: Literal["off", "confirm", "auto"] = "confirm"
    hiddenPatterns: list[Literal["time","duration","feedback"]] = Field(default_factory=list, max_length=3)
    insights: InsightSettings = Field(default_factory=InsightSettings)
    autonomy: Literal["answer", "suggest", "assist"] = "assist"
    scheduleLimit: Literal[1, 3, 5, 10, 0] = 3
    expandSteps: bool = False
    followContext: bool = True
    tone: Literal["natural", "warm", "direct", "socratic"] = "warm"
    initiative: Literal["quiet", "balanced", "proactive"] = "balanced"
    detail: Literal["brief", "balanced", "deep"] = "balanced"
    celebrateProgress: bool = True
    motion: Literal["calm", "lively"] = "calm"
    reasoning: Literal["fast", "auto", "deep"] = "auto"
    memory: Literal["session", "project", "personal"] = "personal"
    model: Literal["auto", "local", "cloud"] = "auto"


def resolve_turn_preferences(message: str, saved: dict) -> dict:
    prefs = saved.copy()
    if re.search("只(?:告诉我|给我|说|看|要)?(?:核心|结论|结果)|简短回答|一句话回答", message):
        prefs["detail"] = "brief"
    elif re.search("详细(?:解释|说明|分析|回答)|完整展开|展开.{0,10}依据", message):
        prefs["detail"] = "deep"
    if re.search("深入(?:分析|推演)|详细分析|所有相关资料.{0,6}(?:检查|核对)|全面检查", message):
        prefs["reasoning"] = "deep"
    elif re.search("快速回答|简单回答", message):
        prefs["reasoning"] = "fast"
    if re.search("展开.{0,10}(?:依据|过程|步骤)", message):
        prefs["expandSteps"] = True
    elif re.search("不(?:用|要)展示过程|只(?:告诉我|给我|说|看|要)?结论", message):
        prefs["expandSteps"] = False
    if re.search("仅回答|只回答|只看事实|不(?:用|要)给?建议", message):
        prefs["autonomy"] = "answer"
    elif prefs.get("autonomy", "assist") == "assist" and re.search(
        "不(?:用|要|必|需)?执行|别执行|只(?:给我?|要|做)?建议|建议就行|仅分析|只分析|不要修改|不要改动|别改",
        message,
    ):
        prefs["autonomy"] = "suggest"
    return prefs


def direct_style(text: str, preferences: dict, *, suggestion: bool = False) -> str:
    if not preferences or "无法确认" in text or "清单是空的" in text:
        return text
    lines = text.splitlines()
    if suggestion and preferences.get("detail") == "brief":
        lines = [next((line for line in lines if "先做「" in line), lines[0]).split("。")[0] + "。"]
    elif preferences.get("detail") == "brief" and len(lines) > 1:
        return lines[0] + " ".join(lines[1:])
    if suggestion and preferences.get("tone") == "socratic":
        lines = [
            line.replace("建议先做「", "要不要先做「").replace("先做「", "要不要先做「", 1)
            if line.startswith("先做「")
            else line.replace("建议先做「", "要不要先做「")
            for line in lines
        ]
        lines = [line.replace("。", "？", 1) if "要不要先做" in line else line for line in lines]
    elif suggestion and preferences.get("tone") == "direct":
        lines = [line.replace("建议先做「", "先做「") for line in lines]
    if (
        preferences.get("celebrateProgress")
        and "都已完成" in text
        and preferences.get("tone") == "warm"
    ):
        lines.append("辛苦了，今天的清单已清空。")
    return "\n".join(lines)


def pilo_preference_context(state: AgentState) -> str:
    preferences = state.get("pilo_preferences") or {}

    tone = {
        "natural": "像熟悉工作的同事一样自然交流，使用日常用语，避免套话和固定模板",
        "warm": "温暖、具体，不空泛鼓励",
        "direct": "直接给结论和下一步",
        "socratic": "遇到选择时先问一个具体的取舍问题，再给建议。事实查询直接回答",
    }.get(preferences.get("tone"), "清晰、友好")

    initiative = {
        "quiet": "只答当前问题",
        "balanced": "必要时补一个轻量下一步",
        "proactive": "补一个具体跟进动作及原因",
    }.get(preferences.get("initiative"), "必要时补一个轻量下一步")

    detail = {
        "brief": "2-4 句，只留结论和下一步",
        "balanced": "简短说明结论、依据和下一步",
        "deep": "说明依据、取舍和备选方案，避免重复",
    }.get(preferences.get("detail"), "简短说明结论和下一步")

    celebration = "具体肯定真实进展" if preferences.get("celebrateProgress", True) else "不主动庆祝"

    reasoning = {
        "fast": "直接回答核心问题，省略无关背景。",
        "deep": "先核对限制和依据，比较可行方案及代价，再给最合适的结论，不展示内部推理。",
    }.get(preferences.get("reasoning"), "按问题复杂度决定分析深度。")
    autonomy = preferences.get("autonomy", "assist")
    if autonomy == "answer":
        initiative = "只回答所问，不追加建议或反问，不发起行动，不声称已经执行"
        detail = {"brief": "只保留核心事实", "deep": "完整说明事实、依据和限制"}.get(
            preferences.get("detail"), "简述结论和依据"
        )
    elif autonomy == "suggest":
        initiative = "提供可选建议，不发起行动，不声称已执行或生成待审批操作"
    return f"\n【回答偏好】用户当轮明确要求优先。以下偏好覆盖默认表达风格，不改变事实和权限。{reasoning}语气：{tone}；主动性：{initiative}；篇幅：{detail}；进展：{celebration}。"
