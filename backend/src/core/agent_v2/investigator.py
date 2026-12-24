from __future__ import annotations

import asyncio
import json
import re
from typing import Any

from src.core.agent_v2.schemas import (
    InvestigationEvidence,
    InvestigationHypothesis,
    InvestigationNextAction,
    InvestigationState,
)
from src.core.llm_router import create_json_llm, require_json_object

INVESTIGATION_MAX_ITERATIONS = 8
INVESTIGATION_TOOLS = {
    "context.load",
    "learning.patterns.load",
    "mastery.gaps.analyze",
    "goal.conflicts.analyze",
    "schedule.simulate",
    "knowledge.search",
    "documents.draft",
}

_INVESTIGATION_PATTERNS = (
    r"深入(?:分析|调查|诊断)",
    r"(?:找出|分析).{0,12}(?:根因|真正原因|持续.*原因)",
    r"跨目标",
    r"综合.{0,20}(?:打卡|任务|笔记|掌握度|学习数据)",
    r"比较.{0,16}(?:干预|调整|学习).{0,8}方案",
    r"为什么.{0,20}(?:一直|总是|持续|反复).{0,16}(?:拖延|掉速|完不成|延期)",
)

_EXPLICIT_ACTION_PATTERNS = (
    r"(?:把|将).{0,24}(?:改到|移到|调整为|删除|完成|新增|创建)",
    r"(?:直接|立即)(?:修改|执行|应用)",
)


def is_investigation_request(request: str) -> bool:
    from src.core.agent.turn import split_turn

    turn = split_turn(request)
    normalized = turn.command
    if turn.material or re.search(
        "翻译|改写|润色|模板|举例|什么是|不要调查|别调查|只解释|只分析", normalized
    ):
        return False
    if not re.search(
        "拖延|掉速|延期|完不成|任务|打卡|学习|掌握度|执行率|进度落后|目标冲突|负荷|我的计划|我的进展",
        normalized,
    ):
        return False
    if any(re.search(pattern, normalized) for pattern in _EXPLICIT_ACTION_PATTERNS):
        return False
    return any(re.search(pattern, normalized) for pattern in _INVESTIGATION_PATTERNS)


def initial_investigation_state(request: str) -> InvestigationState:
    return InvestigationState(
        objective=request,
        hypotheses=[
            InvestigationHypothesis(
                id="initial-workload",
                statement="计划负荷、任务粒度或目标冲突可能导致执行持续掉速",
                confidence=0.25,
            )
        ],
    )


def _model_payload(state: InvestigationState) -> dict[str, Any]:
    return {
        "objective": state.objective,
        "constraints": state.constraints,
        "steps": state.subgoals,
        "completed_step_ids": list(state.step_outputs),
        "hypotheses": [item.model_dump(mode="json") for item in state.hypotheses],
        "evidence": [item.model_dump(mode="json") for item in state.evidence[-12:]],
        "attempted_tools": state.attempted_tools,
        "clarification_answers": state.clarification_answers,
        "candidate_interventions": state.candidate_interventions,
        "iteration": state.iteration,
        "remaining_iterations": max(
            0, INVESTIGATION_MAX_ITERATIONS + int(bool(state.subgoals)) - state.iteration
        ),
    }


_TOOLS = {
    "analyze": "goal.conflicts.analyze",
    "search": "knowledge.search",
    "schedule": "schedule.simulate",
    "draft": "documents.draft",
}


def _ready_steps(state: InvestigationState) -> dict[str, dict[str, Any]]:
    ready = {}
    for step in state.subgoals:
        tool = _TOOLS.get(step["capability"])
        if not tool or step["id"] in state.step_outputs:
            continue
        if set(step.get("depends_on", [])) <= state.step_outputs.keys():
            ready.setdefault(tool, step)
            if state.constraints.get("preserve_order"):
                break
    if len(ready) > 1:
        ready.pop("documents.draft", None)
    return ready


def _ready_tools(state: InvestigationState) -> dict[str, str]:
    if "context.load" not in state.observations:
        return {"context.load": "读取当前项目和任务"}
    return {name: step["objective"] for name, step in _ready_steps(state).items()}


def _outputs(state: InvestigationState, capability: str):
    for step in state.subgoals:
        if step["capability"] == capability and step["id"] in state.step_outputs:
            yield step["id"], state.step_outputs[step["id"]]


def _sources(state: InvestigationState):
    searches = [
        result.get("results", [])
        for _, result in _outputs(state, "search")
        if not result.get("broadened_query")
    ]
    # Give each query a chance to contribute evidence before adding further hits.
    seen = set()
    for rank in range(3):
        for hits in searches:
            if rank >= len(hits):
                continue
            item = hits[rank]
            key = item.get("id") or (item.get("title"), item.get("snippet"))
            if key not in seen:
                seen.add(key)
                yield item


def _complex_action(state: InvestigationState) -> InvestigationNextAction:
    ready = _ready_tools(state)
    if ready:
        tool = next(iter(ready))
        return InvestigationNextAction(action="call_tool", tool_name=tool, rationale=ready[tool])
    simulation = state.observations.get("schedule.simulate", {})
    if state.constraints.get("mixed_schedule"):
        return InvestigationNextAction(
            action="draft_proposal", rationale="逐项核对任务名称与指定日期，生成统一预览"
        )
    if any(
        step["capability"] == "task_mutation"
        or (_TOOLS.get(step["capability"]) and step["id"] not in state.step_outputs)
        for step in state.subgoals
    ):
        reason = "部分步骤尚未执行，请单独确认需要变更的任务和操作"
    elif sum(step["capability"] == "schedule" for step in state.subgoals) > 1:
        reason = "有多项排期要求，请分别指定任务和日期，当前未修改任务"
    elif simulation.get("recommended_strategy") == "reschedule_overdue":
        if not re.search("安排|重排|排期|调整|移到|改到", state.objective) or re.search(
            r"(?:不要|不用|别|禁止)(?:再|直接)?(?:改|调|排|安排|移动|重排)|仅分析|只查询",
            state.objective,
        ):
            reason = "已核对逾期任务，未修改排期"
        elif (
            "逾期" not in state.objective
            or not state.constraints.get("schedule")
            or state.constraints["schedule"] == "日期待确认"
        ):
            reason = "请明确要重排的逾期任务和目标日期，当前未修改任务"
        else:
            return InvestigationNextAction(
                action="draft_proposal", rationale="已核对逾期任务，生成排期预览供确认"
            )
    elif "documents.draft" in state.observations:
        reason = f"已生成 {len(list(_outputs(state, 'draft')))} 份草稿，未修改任务"
    else:
        reason = "已汇总查询结果，未修改任务"
    return InvestigationNextAction(action="finish", rationale=reason)


def deterministic_next_action(state: InvestigationState) -> InvestigationNextAction:
    if state.subgoals:
        return _complex_action(state)
    attempted = set(state.attempted_tools)
    if "context.load" not in attempted:
        return InvestigationNextAction(
            action="call_tool",
            tool_name="context.load",
            rationale="先读取目标、任务与近期打卡，建立事实基线",
            expected_information_gain=1,
        )
    context = state.observations.get("context.load", {})
    if not context.get("tasks") and not state.clarification_answers:
        return InvestigationNextAction(
            action="ask_user",
            rationale="当前记录不足以区分没有计划和计划未被记录",
            question="当前没有足够的任务记录。你希望我优先分析哪个目标，以及最近最困扰你的具体表现是什么？",
            expected_information_gain=0.9,
        )
    for tool_name, rationale in (
        ("learning.patterns.load", "检查长期模式与近期表现是否一致"),
        ("mastery.gaps.analyze", "判断掉速是否来自知识或掌握度断层"),
        ("goal.conflicts.analyze", "检查多个目标之间的容量和期限冲突"),
        ("schedule.simulate", "比较保持现状、减负和重新排期的两周影响"),
    ):
        if tool_name not in attempted:
            return InvestigationNextAction(
                action="call_tool",
                tool_name=tool_name,
                rationale=rationale,
                expected_information_gain=0.75,
            )
    simulation = state.observations.get("schedule.simulate", {})
    has_changes = simulation.get("recommended_strategy") == "reschedule_overdue" and bool(
        state.observations.get("context.load", {}).get("tasks")
    )
    return InvestigationNextAction(
        action="draft_proposal" if has_changes else "finish",
        rationale=(
            "证据与模拟已经覆盖主要假设，可以形成受控变更预览"
            if has_changes
            else "现有证据不足以支持安全的数据修改，结束调查并呈现结论"
        ),
        expected_information_gain=0,
    )


async def choose_next_action(state: InvestigationState) -> tuple[InvestigationNextAction, int, str]:
    if state.subgoals and not _ready_tools(state):
        return _complex_action(state), 0, "review"
    if state.iteration >= INVESTIGATION_MAX_ITERATIONS + int(bool(state.subgoals)):
        return (
            InvestigationNextAction(
                action="finish",
                rationale="已达到调查轮次预算，停止继续调用工具",
                expected_information_gain=0,
            ),
            0,
            "budget",
        )
    fallback = deterministic_next_action(state)
    allowed = (
        set(_ready_tools(state)) if state.subgoals else INVESTIGATION_TOOLS - {"documents.draft"}
    )
    prompt = {
        "task": (
            "Decide exactly one next action for the requested project or learning investigation. Choose a read-only tool, "
            "ask one necessary user question, draft a proposal only when evidence is sufficient, or finish. "
            "Each allowed tool serves a pending step. The same tool may serve distinct steps."
        ),
        "allowed_tools": sorted(allowed),
        "state": _model_payload(state),
        "schema": InvestigationNextAction.model_json_schema(),
    }
    try:
        llm = create_json_llm(temperature=0)
        response = await asyncio.wait_for(
            llm.ainvoke(
                [
                    {"role": "system", "content": "Return one JSON object only."},
                    {"role": "user", "content": json.dumps(prompt, ensure_ascii=False)},
                ]
            ),
            timeout=12,
        )
        content = str(response.content)
        require_json_object(content)
        action = InvestigationNextAction.model_validate(
            json.loads(content[content.find("{") : content.rfind("}") + 1])
        )
        if action.action == "call_tool" and (
            action.tool_name not in allowed
            or (not state.subgoals and action.tool_name in state.attempted_tools)
        ):
            raise ValueError("调查规划器选择了无效或重复工具")
        if state.subgoals and action.action in {"finish", "draft_proposal"}:
            raise ValueError("尚有未处理的子任务")
        if action.action == "draft_proposal" and fallback.action != "draft_proposal":
            raise ValueError("尚无可用的重排依据")
        if (
            action.action == "ask_user"
            and state.subgoals
            and (
                "context.load" in allowed or ("documents.draft" in allowed and any(_sources(state)))
            )
        ):
            raise ValueError("已有可用材料，先生成只读草稿")
        if action.action == "ask_user" and not action.question:
            raise ValueError("调查规划器没有提供澄清问题")
        usage = getattr(response, "usage_metadata", None) or {}
        tokens = int(usage.get("total_tokens") or max(1, len(content) // 4))
        return action, tokens, "model"
    except Exception:
        return fallback, 0, "fallback"


def build_tool_input(
    tool_name: str,
    state: InvestigationState,
    *,
    goal_id: str | None,
) -> dict[str, Any]:
    context = state.observations.get("context.load", {})
    if tool_name == "context.load":
        return {"goal_id": goal_id, "lookback_days": state.constraints.get("lookback_days", 42)}
    if tool_name in {"learning.patterns.load", "mastery.gaps.analyze"}:
        return {"goal_id": goal_id, "lookback_days": 42}
    if tool_name == "goal.conflicts.analyze":
        return {"context": context}
    if tool_name == "schedule.simulate":
        return {
            "context": context,
            "constraints": {
                **state.constraints,
                "clarifications": state.clarification_answers[-3:],
            },
        }
    if tool_name == "knowledge.search":
        query = _ready_tools(state).get(tool_name, state.objective)
        # Use the user's literal search phrase when the planner expands it into prose.
        clauses = re.findall(
            r"(?:检索|搜索|查找|查阅)([^，,。；;\n]+?)(?=然后|接着|最后|再(?:写|查|检索|搜索)|并(?:写|起草|生成)|[，,。；;\n]|$)",
            state.objective,
        )
        if (
            len(clauses) == 1
            and sum(step["capability"] == "search" for step in state.subgoals) == 1
        ):
            query = clauses[0]
        quoted = re.search(r'[“「《"]([^”」》"]+)[”」》"]', query)
        query = quoted[1] if quoted else re.split(r"[，,。；;]|作为|以便|用于", query)[0]
        topic = re.sub(r"^(?:先|再|请|帮我|搜索|查询|查找|检索|查阅|相关|有关|关于)+", "", query)
        topic = re.sub(r"(?:的|相关|工作记录|资料|笔记|文档|[。，！ ])+$", "", topic)
        if not topic:
            topic = " ".join(
                str(goal["title"]) for goal in context.get("goals", [])[:3] if goal.get("title")
            )
        return {"query": topic or query, "goal_id": goal_id}
    if tool_name == "documents.draft":
        request = _ready_tools(state)[tool_name]
        fmt = (
            "meeting_notes"
            if "纪要" in request
            else "report"
            if re.search("报告|周报", request)
            else "message"
            if "消息" in request
            else "email"
        )
        return {
            "request": request,
            "format": fmt,
            "evidence": {
                "results": [
                    {"title": item.get("title"), "snippet": item.get("snippet")}
                    for item in list(_sources(state))[:5]
                ],
                "tasks": [
                    task["title"]
                    for task in context.get("tasks", [])
                    if task.get("title")
                    and task.get("status") != "completed"
                    and (goal_id or len(context.get("goals", [])) == 1)
                ][:5],
            },
        }
    raise ValueError(f"不支持的调查工具: {tool_name}")


def _summary(tool_name: str, output: dict[str, Any]) -> str:
    if tool_name == "context.load":
        return f"读取到 {len(output.get('goals', []))} 个目标、{len(output.get('tasks', []))} 项任务和 {len(output.get('checkins', []))} 条打卡"
    if tool_name == "learning.patterns.load":
        return f"读取到 {len(output.get('patterns', []))} 条有效行为观察"
    if tool_name == "mastery.gaps.analyze":
        return f"发现 {output.get('gap_count', 0)} 项掌握度缺口"
    if tool_name == "goal.conflicts.analyze":
        return f"发现 {output.get('conflict_count', 0)} 个跨目标或容量冲突"
    if tool_name == "schedule.simulate":
        label = {
            "keep_current": "保持原排期",
            "reschedule_overdue": "重排逾期任务",
            "reduce_load": "减少任务量",
        }.get(output.get("recommended_strategy"), "继续观察")
        return f"已比较 {len(output.get('strategies', []))} 种方案，建议{label}"
    if tool_name == "knowledge.search":
        if output.get("broadened_query"):
            return "未命中原关键词，已扩大检索范围，结果仅供参考"
        return f"检索到 {len(output.get('results', []))} 条相关资料"
    if tool_name == "documents.draft":
        return f"已生成{output['title']}，未发送"
    return f"{tool_name} 已返回调查证据"


def observe(
    state: InvestigationState, tool_name: str, output: dict[str, Any]
) -> InvestigationState:
    evidence = InvestigationEvidence(
        source_type=tool_name.split(".", 1)[0],
        label=tool_name,
        summary=_summary(tool_name, output),
        tool_name=tool_name,
    )
    if state.subgoals and tool_name != "context.load":
        step = _ready_steps(state)[tool_name]
        state.step_outputs[step["id"]] = output
        if tool_name == "schedule.simulate" and state.constraints.get("mixed_schedule"):
            for move in state.subgoals:
                state.step_outputs[move["id"]] = output
        evidence.label = step["objective"]
    state.evidence.append(evidence)
    state.observations[tool_name] = output
    state.attempted_tools.append(tool_name)
    state.iteration += 1
    state.next_action = None
    if state.subgoals:
        return state

    hypotheses: list[InvestigationHypothesis] = []
    context = state.observations.get("context.load", {})
    checkins = context.get("checkins", [])
    if checkins:
        average = sum(float(item.get("completion_rate") or 0) for item in checkins) / len(checkins)
        # Historical imports may store completion as 0..100 while current
        # check-ins use 0..1. Normalize before deriving confidence.
        if average > 1:
            average /= 100
        hypotheses.append(
            InvestigationHypothesis(
                id="execution-gap",
                statement="近期计划执行稳定性不足",
                confidence=min(0.95, max(0.15, 1 - average)),
                supporting_evidence_ids=[evidence.id] if average < 0.7 else [],
                status="supported" if average < 0.7 else "rejected",
            )
        )
    mastery = state.observations.get("mastery.gaps.analyze", {})
    if mastery:
        count = int(mastery.get("gap_count", 0))
        hypotheses.append(
            InvestigationHypothesis(
                id="mastery-gap",
                statement="知识掌握断层正在拖慢后续任务",
                confidence=min(0.9, 0.25 + count * 0.12),
                supporting_evidence_ids=[evidence.id] if count else [],
                status="supported" if count else "rejected",
            )
        )
    conflicts = state.observations.get("goal.conflicts.analyze", {})
    if conflicts:
        count = int(conflicts.get("conflict_count", 0))
        hypotheses.append(
            InvestigationHypothesis(
                id="goal-conflict",
                statement="跨目标容量或期限冲突造成计划拥堵",
                confidence=min(0.95, 0.2 + count * 0.18),
                supporting_evidence_ids=[evidence.id] if count else [],
                status="supported" if count else "rejected",
            )
        )
    if hypotheses:
        existing = {item.id: item for item in state.hypotheses}
        existing.update({item.id: item for item in hypotheses})
        state.hypotheses = list(existing.values())
    simulation = state.observations.get("schedule.simulate")
    if simulation:
        state.candidate_interventions = list(simulation.get("strategies", []))
    supported = [item.confidence for item in state.hypotheses if item.status == "supported"]
    state.confidence = max(supported, default=min(0.65, len(state.evidence) * 0.1))
    return state


def safe_state_summary(state: InvestigationState) -> dict[str, Any]:
    drafts = [
        {"id": key, **{field: item[field] for field in ("title", "format", "body")}}
        for key, item in _outputs(state, "draft")
    ]
    draft = drafts[0] if drafts else state.observations.get("documents.draft")
    findings = []
    if state.subgoals:
        for _, result in _outputs(state, "search"):
            matches = result.get("results", [])
            names = "、".join(str(hit.get("title") or "未命名资料")[:60] for hit in matches[:3])
            if result.get("broadened_query"):
                findings.append(
                    f"未找到「{result['query']}」原文。改查「{result['broadened_query']}」找到相关资料：{names}。未用于起草。"
                )
                continue
            findings.append(
                f"「{result.get('query', '')}」匹配 {len(matches)} 条资料"
                + (f" · {names}" if names else "")
            )
        for tool in ("goal.conflicts.analyze",):
            if tool in state.observations:
                findings.append(_summary(tool, state.observations[tool]))
        if (
            not state.constraints.get("mixed_schedule")
            and state.observations.get("schedule.simulate", {}).get("recommended_strategy")
            == "keep_current"
        ):
            findings.append("没有逾期任务，已跳过重排。")
    return {
        **({"draft": {k: draft[k] for k in ("title", "format", "body")}} if draft else {}),
        "drafts": drafts,
        "findings": findings,
        "phase": state.phase,
        "objective": state.objective,
        "hypotheses": [item.model_dump(mode="json") for item in state.hypotheses],
        "evidence": [item.model_dump(mode="json") for item in state.evidence],
        "attempted_tools": state.attempted_tools,
        "candidate_interventions": state.candidate_interventions,
        "pending_question": state.pending_question,
        "next_action": state.next_action,
        "confidence": state.confidence,
        "iteration": state.iteration,
        "stop_reason": state.stop_reason,
    }
