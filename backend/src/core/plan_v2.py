"""Plan generation V2 contract and deterministic release gates.

This module is deliberately independent from FastAPI, SQLAlchemy and the LLM
client.  Model output, deterministic fallback output and draft edits therefore
pass through the exact same validation path.
"""

from __future__ import annotations

import copy
import re
from datetime import date
from typing import Any, Literal

from pydantic import BaseModel, Field

LearningMode = Literal[
    "ai_explanation",
    "short_video",
    "official_docs",
    "follow_along",
    "independent_practice",
    "review",
]


class KnowledgeBoundary(BaseModel):
    must_master: list[str] = Field(min_length=1)
    understand: list[str] = Field(default_factory=list)
    may_skip: list[str] = Field(default_factory=list)


class LearningStep(BaseModel):
    mode: LearningMode
    instruction: str = Field(min_length=2, max_length=240)
    estimated_mins: int = Field(ge=5, le=240)
    ai_prompt: str | None = Field(default=None, max_length=400)


class ProjectTask(BaseModel):
    brief: str = Field(min_length=2, max_length=300)
    deliverable: str = Field(min_length=2, max_length=240)


class AssessmentSpec(BaseModel):
    must_answer: list[str] = Field(min_length=1)
    follow_ups: list[str] = Field(default_factory=list)
    practical: list[str] = Field(min_length=1)


class ResourceRef(BaseModel):
    source_key: str
    item_id: str | None = None
    item_title: str
    locator: str
    source_type: Literal["kb", "official", "video", "book", "tool"]
    content_version: int | None = None
    chunk_id: str | None = None
    snippet: str = ""


class LearningUnit(BaseModel):
    id: str = Field(min_length=1)
    phase_id: str = Field(min_length=1)
    learning_day: int = Field(ge=1)
    scheduled_date: str
    title: str = Field(min_length=2)
    objective: str = Field(min_length=2)
    boundaries: KnowledgeBoundary
    steps: list[LearningStep] = Field(min_length=1)
    project_task: ProjectTask
    assessment: AssessmentSpec
    pass_criteria: list[str] = Field(min_length=1)
    remediation: list[str] = Field(min_length=1)
    resources: list[ResourceRef] = Field(default_factory=list)
    prerequisites: list[str] = Field(default_factory=list)
    estimated_mins: int = Field(ge=10, le=720)
    locked: bool = False


class PhaseBlueprint(BaseModel):
    id: str
    name: str
    outcome: str
    focus: str
    estimated_mins: int = Field(ge=1)
    dependencies: list[str] = Field(default_factory=list)
    gate: list[str] = Field(min_length=1)


class GoalStrategy(BaseModel):
    objective: str
    approach: str
    assumptions: list[str] = Field(default_factory=list)
    must_include: list[str] = Field(default_factory=list)
    exclusions: list[str] = Field(default_factory=list)
    capacity_minutes: int = Field(ge=1)
    buffer_minutes: int = Field(ge=0)


class PlanV2(BaseModel):
    contract_version: Literal[2] = 2
    strategy: GoalStrategy
    phases: list[PhaseBlueprint] = Field(min_length=1)
    rolling_window: list[LearningUnit] = Field(min_length=1, max_length=7)
    next_window_strategy: str = Field(min_length=2)


_MEASURABLE = re.compile(
    r"\d|≥|≤|不查|正确率|完成|解释|写出|说出|通过|成功|运行|创建|回放|无报错|无重复|包含|抽取|数值|口径|提交|复现|对比"
)
_VAGUE = re.compile(r"^(?:熟练掌握|深入理解|全面掌握|充分了解|基本掌握|了解|熟悉)[^\d]*$")


def is_measurable(value: str) -> bool:
    value = value.strip()
    return bool(_MEASURABLE.search(value)) and not bool(_VAGUE.search(value))


def validate_plan(
    payload: dict[str, Any], *, daily_budget_mins: int, kb_mode: str
) -> list[dict[str, str]]:
    """Return field-addressable hard-gate failures; never average them away."""
    try:
        plan = PlanV2.model_validate(payload)
    except Exception as exc:
        return [{"code": "schema", "path": "plan", "message": str(exc)}]

    errors: list[dict[str, str]] = []
    phase_ids = {phase.id for phase in plan.phases}
    graph = {phase.id: set(phase.dependencies) for phase in plan.phases}
    for index, phase in enumerate(plan.phases):
        if phase.id in phase.dependencies or any(item not in phase_ids for item in phase.dependencies):
            errors.append({"code": "phase_dependency", "path": f"phases.{index}.dependencies", "message": "阶段依赖无效"})
        if not all(is_measurable(item) for item in phase.gate):
            errors.append({"code": "phase_gate", "path": f"phases.{index}.gate", "message": "阶段门槛不可测量"})
        seen: set[str] = set()
        stack = list(phase.dependencies)
        while stack:
            dependency = stack.pop()
            if dependency == phase.id:
                errors.append({"code": "phase_cycle", "path": "phases", "message": "阶段依赖成环"})
                break
            if dependency not in seen:
                seen.add(dependency)
                stack.extend(graph.get(dependency, set()))

    if set(plan.strategy.must_include) & set(plan.strategy.exclusions):
        errors.append({"code": "constraint_conflict", "path": "strategy", "message": "必学与排除范围冲突"})
    if plan.strategy.buffer_minutes > plan.strategy.capacity_minutes:
        errors.append({"code": "buffer", "path": "strategy.buffer_minutes", "message": "缓冲超过总容量"})
    if sum(item.estimated_mins for item in plan.phases) > plan.strategy.capacity_minutes - plan.strategy.buffer_minutes:
        errors.append({"code": "phase_capacity", "path": "phases", "message": "阶段总量超过可用容量"})

    dates: set[str] = set()
    unit_ids = {unit.id for unit in plan.rolling_window}
    modes: set[str] = set()
    executable_text = ""
    for index, unit in enumerate(plan.rolling_window):
        path = f"rolling_window.{index}"
        if unit.phase_id not in phase_ids:
            errors.append({"code": "unit_phase", "path": path + ".phase_id", "message": "计划单元未关联有效阶段"})
        if unit.scheduled_date in dates:
            errors.append({"code": "duplicate_day", "path": path + ".scheduled_date", "message": "同一天出现多个计划单元"})
        dates.add(unit.scheduled_date)
        if unit.estimated_mins > daily_budget_mins:
            errors.append({"code": "capacity", "path": path + ".estimated_mins", "message": "单日超过时间上限"})
        if sum(step.estimated_mins for step in unit.steps) > unit.estimated_mins:
            errors.append({"code": "step_capacity", "path": path + ".steps", "message": "步骤时长超过单元时长"})
        modes.update(step.mode for step in unit.steps)
        if set(unit.boundaries.must_master) & set(unit.boundaries.may_skip):
            errors.append({"code": "may_skip_included", "path": path + ".boundaries", "message": "暂不深挖内容进入必学范围"})
        if not all(is_measurable(item) for item in unit.pass_criteria):
            errors.append({"code": "unmeasurable", "path": path + ".pass_criteria", "message": "过关标准不可观察或量化"})
        if any(item not in unit_ids for item in unit.prerequisites):
            errors.append({"code": "unit_dependency", "path": path + ".prerequisites", "message": "单元前置依赖无效"})
        if kb_mode == "kb_only" and (not unit.resources or any(ref.source_type != "kb" or not ref.item_id for ref in unit.resources)):
            errors.append({"code": "kb_only", "path": path + ".resources", "message": "仅资料模式必须逐日引用真实资料"})
        dumped = unit.model_dump()
        dumped["boundaries"]["may_skip"] = []
        executable_text += str(dumped)

    for excluded in plan.strategy.exclusions:
        if excluded and excluded in executable_text:
            errors.append({"code": "excluded_content", "path": "rolling_window", "message": f"执行内容包含排除项：{excluded}"})
    for required in plan.strategy.must_include:
        if required and required not in str(payload):
            errors.append({"code": "missing_required", "path": "strategy.must_include", "message": f"缺少必学项：{required}"})
    if "independent_practice" not in modes:
        errors.append({"code": "practice_distribution", "path": "rolling_window.steps", "message": "窗口缺少独立实操"})
    if len(plan.rolling_window) >= 3 and "review" not in modes:
        errors.append({"code": "review_distribution", "path": "rolling_window.steps", "message": "窗口缺少复盘"})
    return errors


def diagnosis(
    *, title: str, current_level: str, deadline: str, available_days: int,
    daily_budget_mins: int, user_intent: str, kb_mode: str, has_sources: bool,
) -> dict[str, Any]:
    capacity = max(0, available_days * daily_budget_mins)
    buffer = round(capacity * (0.10 if available_days <= 21 else 0.07))
    conflicts: list[str] = []
    questions: list[str] = []
    if kb_mode == "kb_only" and not has_sources:
        conflicts.append("选择了仅从参考资料生成，但没有可引用的已处理资料")
        questions.append("请先关联一份可用资料，或切换资料模式")
    if capacity < 180:
        conflicts.append("总容量不足 3 小时，只适合最小可交付成果")
    if len(title.strip()) < 5 and len(user_intent.strip()) < 8:
        questions.append("请补充最终可验收成果或具体执行范围")
    return {
        "understanding": f"从{current_level}出发，在 {deadline} 前完成「{title}」并形成可验收成果。",
        "capacity": {"available_learning_days": available_days, "daily_minutes": daily_budget_mins, "total_minutes": capacity, "buffer_minutes": buffer},
        "assumptions": ["任务安排遵循目标的可用日设置", "全周期保留阶段蓝图，近期只展开最多 7 个可用日"],
        "conflicts": conflicts,
        "recommended_strategy": "先建立最小知识骨架，再以项目产物和逐日验收暴露薄弱项；未通过只补对应弱项。",
        "requires_clarification": bool(questions),
        "questions": questions,
    }


def safe_fallback(
    *, title: str, learning_dates: list[date], daily_budget_mins: int,
    capacity_minutes: int, buffer_minutes: int, kb_mode: str,
    sources: list[dict[str, Any]], exclusions: list[str] | None = None,
    evidence: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Complete but explicitly degraded plan used only after model failure."""
    dates = learning_dates[:7]
    if not dates:
        raise ValueError("fallback requires at least one learning date")
    exclusions = exclusions or []
    evidence_tasks = list((evidence or {}).get("tasks") or [])
    weak_tasks = [
        item for item in evidence_tasks
        if item.get("mastery_level") in {None, "unknown", "L1", "L2"}
        or item.get("status") == "partial"
    ]
    evidence_focus = ""
    if weak_tasks:
        sample = weak_tasks[0]
        evidence_focus = str(sample.get("assessment") or sample.get("unit_id") or "前窗薄弱项")
    elif evidence_tasks and all(item.get("mastery_level") in {"L3", "L4"} for item in evidence_tasks):
        evidence_focus = "已掌握内容的迁移应用"
    resources: list[dict[str, Any]] = []
    if sources:
        source = sources[0]
        resources = [{
            "source_key": source.get("source_key", "KB-1"),
            "item_id": source.get("item_id"),
            "item_title": source.get("item_title") or "关联资料",
            "locator": source.get("locator") or "资料片段",
            "source_type": "kb",
            "content_version": source.get("content_version"),
            "chunk_id": source.get("chunk_id"),
            "snippet": source.get("snippet", "")[:240],
        }]
    elif kb_mode != "kb_only":
        resources = [{
            "source_key": "OFFICIAL-START",
            "item_id": None,
            "item_title": "对应主题官方文档",
            "locator": "Overview / Getting Started",
            "source_type": "official",
            "snippet": "",
        }]
    unit_minutes = max(30, min(daily_budget_mins, 90))
    units: list[dict[str, Any]] = []
    for index, day in enumerate(dates, 1):
        if index == 1 and evidence_focus:
            topic = f"补强：{evidence_focus}" if weak_tasks else evidence_focus
        else:
            topic = f"{title}核心模块 {index}"
        first_mode = "review" if index == len(dates) and len(dates) >= 3 else "ai_explanation"
        first_instruction = "闭卷复盘前序单元并列出 3 个薄弱点" if first_mode == "review" else f"让 AI 用一个正确例子解释「{topic}」，再追问边界条件"
        first_minutes = max(10, unit_minutes - 25)
        units.append({
            "id": f"window-1-unit-{index}",
            "phase_id": "phase-foundation" if index <= max(1, len(dates) // 2) else "phase-project",
            "learning_day": index,
            "scheduled_date": day.isoformat(),
            "title": topic,
            "objective": f"能在 10 分钟内解释「{topic}」并完成 1 次正确实操",
            "boundaries": {
                "must_master": [f"{topic}的 1 个核心原理和 1 个应用"],
                "understand": [f"{topic}的常见变体"],
                "may_skip": exclusions,
            },
            "steps": [
                {"mode": first_mode, "instruction": first_instruction, "estimated_mins": first_minutes, "ai_prompt": f"请用反例和边界条件解释：{topic}"},
                {"mode": "independent_practice", "instruction": "关闭参考资料，独立完成最小练习并保存证据", "estimated_mins": 25, "ai_prompt": None},
            ],
            "project_task": {"brief": f"将「{topic}」应用到一个最小真实场景", "deliverable": f"第 {index} 日可运行结果、截图或说明文档"},
            "assessment": {
                "must_answer": [f"解释「{topic}」的核心原理并举 1 个正确例子"],
                "follow_ups": ["输入条件改变时，结果为什么会变化？"],
                "practical": ["不查资料独立复现当天项目增量"],
            },
            "pass_criteria": ["10 分钟内不查资料解释 1 个原理，并独立完成 1 次正确实操"],
            "remediation": ["只重学答错的 1 个概念，并在 20 分钟内完成 1 道同类变式题"],
            "resources": resources,
            "prerequisites": [] if index == 1 else [f"window-1-unit-{index - 1}"],
            "estimated_mins": unit_minutes,
            "locked": False,
        })
    usable = max(3, capacity_minutes - buffer_minutes)
    foundation = max(1, usable * 40 // 100)
    project = max(1, usable * 40 // 100)
    review = max(1, usable - foundation - project)
    return PlanV2.model_validate({
        "contract_version": 2,
        "strategy": {
            "objective": title,
            "approach": "阶段蓝图 + 最多 7 个可用日滚动执行",
            "assumptions": ["按当前每日时间上限执行"],
            "must_include": [],
            "exclusions": exclusions,
            "capacity_minutes": capacity_minutes,
            "buffer_minutes": buffer_minutes,
        },
        "phases": [
            {"id": "phase-foundation", "name": "建立知识骨架", "outcome": "形成可解释的核心概念图", "focus": "概念、边界与依赖", "estimated_mins": foundation, "dependencies": [], "gate": ["不查资料解释 3 个核心概念并各举 1 个正确例子"]},
            {"id": "phase-project", "name": "项目化应用", "outcome": "完成可演示项目成果", "focus": "真实任务、反馈与修正", "estimated_mins": project, "dependencies": ["phase-foundation"], "gate": ["完成 1 个可运行成果并通过 3 项验收"]},
            {"id": "phase-review", "name": "综合验收", "outcome": "薄弱项清零并可迁移应用", "focus": "综合题、复盘与补救", "estimated_mins": review, "dependencies": ["phase-project"], "gate": ["综合实操正确率达到 80%，并说明 2 个错误修正原因"]},
        ],
        "rolling_window": units,
        "next_window_strategy": "依据实际分钟、状态、验收得分、薄弱项、补救和锁定内容生成下一窗口；模型失败时才使用已标记 fallback。",
    }).model_dump()


def apply_edit(
    payload: dict[str, Any], *, action: str, instruction: str = "",
    locked_unit_ids: list[str] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    before = PlanV2.model_validate(payload).model_dump()
    after = copy.deepcopy(before)
    locked = set(locked_unit_ids or [])
    changed: list[str] = []
    removed: list[str] = []
    original_locked = {unit["id"]: copy.deepcopy(unit) for unit in before["rolling_window"] if unit["id"] in locked or unit.get("locked")}
    if action == "skip_mastered":
        terms = [item for item in re.split(r"[,，、\s]+", instruction) if len(item) > 1]
        kept = []
        for unit in after["rolling_window"]:
            if unit["id"] not in original_locked and any(term in unit["title"] for term in terms):
                removed.append(unit["id"])
            else:
                kept.append(unit)
        if kept:
            after["rolling_window"] = kept
    else:
        start = 3 if action == "keep_front_change_back" else 0
        for index, unit in enumerate(after["rolling_window"]):
            if unit["id"] in original_locked or index < start:
                continue
            if action == "too_slow":
                unit["estimated_mins"] = max(30, unit["estimated_mins"] * 80 // 100)
                scale = unit["estimated_mins"] / max(1, sum(step["estimated_mins"] for step in unit["steps"]))
                for step in unit["steps"]:
                    step["estimated_mins"] = max(5, int(step["estimated_mins"] * min(1.0, scale)))
            elif action == "reduce_video":
                for step in unit["steps"]:
                    if step["mode"] == "short_video":
                        step.update(mode="official_docs", instruction="阅读对应官方文档并记录 3 条可复述结论")
            elif action == "add_project":
                unit["project_task"]["brief"] = instruction[:300] or "将当天知识应用到真实项目增量"
                unit["project_task"]["deliverable"] = "提交 1 份可运行、截图或文档化的项目增量"
            elif action in {"free_text", "keep_front_change_back"} and instruction:
                unit["project_task"]["brief"] = instruction[:300]
            changed.append(unit["id"])
    for unit in after["rolling_window"]:
        if unit["id"] in original_locked:
            locked_copy = copy.deepcopy(original_locked[unit["id"]])
            locked_copy["locked"] = True
            unit.clear()
            unit.update(locked_copy)
        elif unit["id"] in locked:
            unit["locked"] = True
    result = PlanV2.model_validate(after).model_dump()
    before_mins = sum(item["estimated_mins"] for item in before["rolling_window"])
    after_mins = sum(item["estimated_mins"] for item in result["rolling_window"])
    return result, {
        "preserved": [item["id"] for item in result["rolling_window"] if item["id"] not in changed],
        "modified": changed,
        "deleted": removed,
        "time_change_minutes": after_mins - before_mins,
        "goal_impact": "阶段目标与验收门槛保持不变",
    }


def quality_report(payload: dict[str, Any], *, daily_budget_mins: int, kb_mode: str) -> dict[str, Any]:
    errors = validate_plan(payload, daily_budget_mins=daily_budget_mins, kb_mode=kb_mode)
    if errors:
        return {"hard_gates_passed": False, "score": 0.0, "errors": errors}
    plan = PlanV2.model_validate(payload)
    closure = sum(
        bool(unit.boundaries.must_master and unit.steps and unit.project_task.deliverable and unit.assessment.must_answer and unit.assessment.practical and unit.pass_criteria and unit.remediation)
        for unit in plan.rolling_window
    ) / len(plan.rolling_window)
    return {"hard_gates_passed": True, "score": round(closure, 3), "errors": []}
