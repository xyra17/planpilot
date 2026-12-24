import json
from typing import Literal

from langchain_core.messages import AIMessage, SystemMessage
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from src.core.agent.nodes.chat import _trim_history
from src.core.agent.state import AgentState
from src.core.llm_router import create_interactive_llm, create_json_llm

_SYSTEM = """你是 Pilo 背后的计划生成工具。根据用户提供的目标信息生成结构化学习计划，不输出陪伴话术，也不向用户暴露内部能力名称。

规划原则（必须遵守）：
1. 每7天安排1个 buffer 日（不排任务，用于复习或缓冲）
2. 前20%时间夯实基础概念，中60%深化与练习，后20%综合复习与模拟
3. 每个学习任务聚焦单一知识点，时长15-60分钟，避免过长
4. 根据用户当前水平调整难度曲线，beginner 从入门资料切入
5. 在难点/高频考点处标注 difficulty_warning，资料类任务附 resource_hint

严格按以下 JSON 格式输出，不加任何多余文字：
{
  "plan_summary": "一句话概述",
  "total_weeks": 数字,
  "weekly_hours": 数字,
  "phases": [{"name": "阶段名", "duration_weeks": 数字, "focus": "重点内容"}],
  "sample_tasks": [{"title": "任务名", "estimated_mins": 数字, "type": "study|review|practice"}],
  "difficulty_warnings": ["注意：XX 是高频难点，建议多留时间"],
  "resource_hints": ["推荐：XX 教材第N章 / XX 视频课"]
}"""


class Phase(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=100)
    duration_weeks: int = Field(ge=1, le=260)
    focus: str = Field(min_length=1, max_length=300)


class SampleTask(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=200)
    estimated_mins: int = Field(ge=5, le=480)
    type: Literal["study", "review", "practice"] = "study"


class PlanDraft(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, allow_inf_nan=False)
    plan_summary: str = Field(min_length=1, max_length=500)
    total_weeks: int = Field(ge=1, le=260)
    weekly_hours: float = Field(ge=0.5, le=84)
    phases: list[Phase] = Field(default_factory=list, max_length=30)
    sample_tasks: list[SampleTask] = Field(default_factory=list, max_length=30)
    difficulty_warnings: list[str] = Field(default_factory=list)
    resource_hints: list[str] = Field(default_factory=list)


async def node(state: AgentState) -> dict:
    choice = (state.get("pilo_preferences") or {}).get("model", "auto")
    options = {"max_tokens": 2048, "streaming": True}
    if choice == "auto":
        llm = create_json_llm(**options)
    else:
        llm = create_interactive_llm(
            model_choice=choice,
            complex_request=True,
            model_kwargs={"response_format": {"type": "json_object"}},
            **options,
        )
    messages = [SystemMessage(content=_SYSTEM)] + _trim_history(list(state.get("messages", [])))
    response = await llm.ainvoke(messages)
    try:
        content = response.content
        if not isinstance(content, str):
            raise ValueError
        payload = json.loads(
            content.strip().removeprefix("```json").removeprefix("```").removesuffix("```").strip()
        )
        draft = PlanDraft.model_validate(payload)
        if not (draft.phases or draft.sample_tasks):
            raise ValueError
    except (ValidationError, ValueError):
        return {
            "messages": [
                AIMessage(
                    content="这次没能生成完整的计划草稿，尚未创建目标。请补充期限和每周可用时间后再试。"
                )
            ],
            "structured_output": None,
        }
    summary = f"{draft.plan_summary}\n预计 {draft.total_weeks} 周，每周 {draft.weekly_hours:g} 小时。以下是计划草稿，尚未保存。"
    return {"messages": [AIMessage(content=summary)], "structured_output": draft.model_dump()}
