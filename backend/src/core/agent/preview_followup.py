"""Bind short conversational edits to the exact preview displayed in this session."""

import re
from datetime import date, timedelta

from fastapi import HTTPException
from sqlalchemy import select

from src.core.agent_v2.orchestrator import approve_run, edit_approval, run_detail
from src.core.agent_v2.planner import parse_constraints
from src.core.agent_v2.schemas import ChangeSet
from src.core.time import local_date_for_timezone
from src.models import AgentApproval, AgentRun

SKIP = re.compile(
    r"第([一二三四五六七八九十]|[1-9]\d?)个?(?:任务|项任务|项)?(?:先|暂时)?(?:不动|不改|不调整|保留原样)"
)
AVOID = re.compile(r"(?:下)?(?:周|星期)([一二三四五六日天])(?:不行|没空|不排|不要安排|不可用)")
CONFIRM = re.compile(r"(?:好的?|可以)?[，, ]*(?:确认执行|按(?:这个|此)方案执行|执行吧)")


def revise(changes, text, today, excluded):
    skip = SKIP.fullmatch(text)
    avoid = AVOID.fullmatch(text)
    if skip:
        n = int(skip[1]) if skip[1].isdigit() else "一二三四五六七八九十".index(skip[1]) + 1
        if n > len(changes.operations):
            return "预览中没有这一项，请核对序号。"
        changes.operations.pop(n - 1)
    elif avoid:
        day = "一二三四五六日".index(avoid[1].replace("天", "日"))
        excluded.add(day)
        if not any(date.fromisoformat(op.after).weekday() == day for op in changes.operations):
            return "当前预览没有安排在这一天的任务。"
        loads = {}
        for op in changes.operations:
            loads[op.after] = loads.get(op.after, 0) + 1
        for op in changes.operations:
            old = date.fromisoformat(op.after)
            if old.weekday() != day:
                continue
            monday = old - timedelta(days=day)
            choices = [monday + timedelta(days=i) for i in range(7) if i not in excluded]
            choices = [d for d in choices if d >= today and d.isoformat() != op.before]
            if not choices:
                return "本周没有其他可用日期，原预览已保留。请指定新的日期。"
            target = min(
                choices, key=lambda d: (loads.get(d.isoformat(), 0), abs((d - old).days), d)
            )
            op.after = target.isoformat()
            op.reason = f"按本轮要求避开周{avoid[1]}，调整到 {target}"
            loads[op.after] = loads.get(op.after, 0) + 1
    changes.summary = f"更新排期预览，共 {len(changes.operations)} 项"
    return None


async def follow_preview(db, user, body, *, allow_confirmation):
    text = body.message.strip().rstrip("。！!")
    if not (SKIP.fullmatch(text) or AVOID.fullmatch(text) or CONFIRM.fullmatch(text)):
        return None
    row = (
        await db.execute(
            select(AgentRun, AgentApproval)
            .join(AgentApproval, AgentApproval.run_id == AgentRun.id)
            .where(
                AgentRun.id == body.preview_run_id,
                AgentRun.user_id == user.id,
                AgentRun.status == "waiting_approval",
                AgentApproval.status == "pending",
                AgentApproval.change_hash == body.preview_hash,
            )
            .with_for_update()
        )
    ).one_or_none()
    if not row:
        return "预览已经变化或失效，请查看最新方案。", None
    run, approval = row
    trace = run.trace_context or {}
    if (
        not body.session_id
        or trace.get("session_id") != body.session_id
        or trace.get("focus_goal_id") != body.goal_id
    ):
        return "这份预览不属于当前会话或项目，请重新生成。", None
    changes = ChangeSet.model_validate(approval.change_set)
    if not changes.operations or any(
        op.entity != "task" or op.field != "scheduled_date" for op in changes.operations
    ):
        return "这份方案包含其他类型的操作，请在预览卡片中核对后确认。", None
    if CONFIRM.fullmatch(text):
        if not allow_confirmation or (approval.policy_decision or {}).get("risk") == "high":
            return "请展开变更明细，在卡片中核对后确认执行。", None
        try:
            await approve_run(
                db,
                user_id=user.id,
                run_id=run.id,
                approval_id=approval.id,
                expected_hash=body.preview_hash,
            )
        except HTTPException:
            await db.rollback()
            return "当前方案无法确认，请刷新预览并核对风险提示。", None
        reply = "已提交确认，执行结果以卡片中的核验状态为准。"
    else:
        excluded = set(parse_constraints(run.request_text)["excluded_weekdays"]) | set(
            trace.get("excluded_days", [])
        )
        issue = revise(changes, text, local_date_for_timezone(user.timezone), excluded)
        if issue:
            return issue, await run_detail(db, user.id, run.id)
        run.trace_context = {**trace, "excluded_days": sorted(excluded)}
        await edit_approval(
            db, user_id=user.id, run_id=run.id, approval_id=approval.id, change_set=changes
        )
        reply = (
            "已更新预览，尚未修改任务。"
            if changes.operations
            else "已移除最后一项变更，任务保持原样。"
        )
    return reply, await run_detail(db, user.id, run.id)
