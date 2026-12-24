"""Explicitly paired workspaces. Replay-safe domain writes and a versioned pull."""

import hashlib
import html
import json
import re
from datetime import date
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.api import knowledge
from src.core.time import utc_now
from src.models import (
    Device,
    Goal,
    KnowledgeItem,
    OfflineOperation,
    Task,
    User,
    personal_workspace_id,
)
from src.services import goal_service as goals
from src.services import task_service as tasks

NOTES = ("quick_note", "daily_log", "flash_card")


class Entry(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=100)
    kind: Literal["goal", "task", "note"]
    title: str = Field(max_length=500)
    body: str = Field(default="", max_length=100000)
    date: str = ""
    goal: str = Field(default="", max_length=100)
    priority: Literal["low", "medium", "high"] = "medium"
    done: bool = False
    minutes: int = Field(default=30, ge=0, le=1440)
    version: str = Field(default="", max_length=64)
    rich: bool = False


class Change(BaseModel):
    op: str = Field(pattern=r"^[a-zA-Z0-9-]{12,80}$")
    delete: bool = False
    item: Entry


def record(row):
    if isinstance(row, Task):
        result = dict(
            kind="task",
            title=row.title,
            body=row.description or "",
            date=row.scheduled_date,
            priority=row.priority,
            done=row.status == "completed",
            minutes=row.estimated_mins,
            goal=row.goal_id,
        )
        version = row.version
    elif isinstance(row, Goal):
        result = dict(
            kind="goal",
            title=row.title,
            body=row.description or "",
            date=row.deadline or "",
            done=row.status == "completed",
        )
        version = row.version
    else:
        raw = row.content or ""
        body = html.unescape(
            re.sub(r"<[^>]*>", "", re.sub(r"(?i)<br\s*/?>|</(?:p|div|li)>", "\n", raw))
        ).rstrip("\n")
        rich = bool(re.search(r"<(?!/?(?:p|div|br)\s*/?>)[a-z/]", raw, re.I))
        result = dict(
            kind="note",
            title=row.title or "",
            body=body,
            date=row.note_date or "",
            goal=row.goal_id or "",
            rich=rich,
        )
        version = row.content_version
    result.update(id=row.id)
    result["version"] = hashlib.sha256(
        json.dumps([result, version], sort_keys=True).encode()
    ).hexdigest()[:24]
    return result


def query(kind, uid):
    if kind == "goal":
        return select(Goal).where(
            Goal.user_id == uid,
            Goal.id != tasks.work_inbox_goal_id(uid),
            Goal.status.in_(["active", "completed", "paused"]),
        )
    if kind == "task":
        return (
            select(Task)
            .join(Goal, Goal.id == Task.goal_id)
            .where(
                Goal.user_id == uid,
                Task.status.in_(["pending", "in_progress", "completed"]),
                Goal.status != "abandoned",
            )
        )
    return select(KnowledgeItem).where(
        KnowledgeItem.user_id == uid,
        KnowledgeItem.source_type.in_(NOTES),
        KnowledgeItem.file_path.is_(None),
    )


async def pull(db, uid, known):
    changes = []
    missing = set(known)
    goal_info = {}
    for kind in ("goal", "task", "note"):
        for row in await db.scalars(query(kind, uid)):
            if kind == "goal":
                # Read-only metadata stays out of the strict, replayable write contract.
                goal_info[row.id] = {"status": row.status, "type": row.type}
            item = record(row)
            missing.discard(row.id)
            if known.get(row.id) != item["version"]:
                changes.append(item)
    return dict(
        items=changes,
        removed=sorted(missing),
        inbox=tasks.work_inbox_goal_id(uid),
        goalInfo=goal_info,
    )


async def write(db, user, item, old, remove):
    uid = user.id
    if remove:
        if item.kind == "task":
            await tasks.delete_task(uid, item.id, db, expected_version=old.version)
        elif item.kind == "note":
            attached = await db.scalar(
                select(KnowledgeItem.id).where(KnowledgeItem.note_id == item.id)
            )
            if attached or old.task_id or old.kb_id or record(old)["rich"]:
                raise ValueError("这条记录有关联内容，请在电脑端删除")
            await db.delete(old)
            await db.flush()
        else:
            raise ValueError("项目可标记完成，永久删除请在电脑上操作")
        return None
    if not item.title.strip():
        raise ValueError("标题不能为空")
    if item.date and date.fromisoformat(item.date).isoformat() != item.date:
        raise ValueError("日期无效")
    fields = dict(title=item.title.strip(), description=item.body)
    if item.kind == "goal":
        if old:
            patch = {k: v for k, v in fields.items() if getattr(old, k) != v}
            if (old.deadline or "") != item.date:
                patch["deadline"] = item.date
            if item.done != (old.status == "completed"):
                patch["status"] = "completed" if item.done else "active"
            row = await goals.update_goal(
                uid, old.id, goals.GoalPatch(**patch, expected_version=old.version), db
            )
        else:
            row = await goals.create_goal(
                uid, goals.GoalCreate(type="work", deadline=item.date, **fields), db
            )
            if item.done:
                row = await goals.update_goal(uid, row.id, goals.GoalPatch(status="completed"), db)
    elif item.kind == "task":
        if not item.date:
            raise ValueError("需要任务日期")
        fields.update(
            date=item.date, priority=item.priority, estimatedMinutes=item.minutes, done=item.done
        )
        if old:
            if item.goal and item.goal != old.goal_id:
                raise ValueError("请在电脑端移动任务所属项目")
            out = await tasks.update_task(
                uid,
                old.id,
                tasks.TaskPatch(**fields, expectedVersion=old.version),
                db,
                user.timezone,
            )
        else:
            goal = (
                await db.scalar(query("goal", uid).where(Goal.id == item.goal))
                if item.goal
                else await tasks.ensure_work_inbox(uid, db)
            )
            # A project and its finished tasks can be closed offline before
            # first pairing. Never add new open work to a closed project.
            if not goal or not (
                goal.status == "active" or (goal.status == "completed" and item.done)
            ):
                raise ValueError("所属项目不可用")
            out = await tasks.create_task(uid, tasks.TaskCreate(goalId=goal.id, **fields), goal, db)
        row = await db.get(Task, out.id)
    else:
        if old and record(old)["rich"]:
            raise ValueError("富文本记录仅供阅读，请在电脑上编辑")
        body = "<p>" + html.escape(item.body).replace("\n", "<br>") + "</p>"
        data = dict(title=item.title, content=body, noteDate=item.date or None)
        if old:
            if (old.goal_id or "") != item.goal:
                data["goalId"] = item.goal
            out = await knowledge.update_note(old.id, knowledge.NoteUpdate(**data), user, db)
        else:
            out = await knowledge.create_note(
                knowledge.NoteCreate(**data, goalId=item.goal or None, noteType="quick_note"),
                user,
                db,
            )
        row = await db.get(KnowledgeItem, out.id)
    await db.refresh(row)
    return record(row)


async def apply(engine, uid, device_id, change):
    """Apply one replay-safe change through existing domain services."""
    item = change.item
    digest = hashlib.sha256(change.model_dump_json().encode()).hexdigest()
    # Domain services commit internally. Only the outer transaction may publish
    # their writes, so a lost receipt can never leave a duplicated creation.
    async with (
        engine.begin() as connection,
        AsyncSession(
            bind=connection, expire_on_commit=False, join_transaction_mode="rollback_only"
        ) as db,
    ):
        device = await db.scalar(
            select(Device)
            .where(Device.id == device_id, Device.user_id == uid, Device.revoked_at.is_(None))
            .with_for_update()
        )
        user = await db.get(User, uid)
        if not device or not user or not user.is_active:
            raise HTTPException(403)
        previous = await db.scalar(
            select(OfflineOperation).where(
                OfflineOperation.user_id == uid, OfflineOperation.operation_id == change.op
            )
        )
        if previous:
            if previous.device_id != device_id or previous.request_hash != digest:
                raise ValueError("操作编号已经使用")
            return previous.server_snapshot
        model = {"task": Task, "goal": Goal, "note": KnowledgeItem}[item.kind]
        old = await db.scalar(
            query(item.kind, uid).where(model.id == item.id).with_for_update(of=model)
        )
        current = record(old) if old else None
        if (current and current["version"] != item.version) or (
            not current and (item.version or change.delete)
        ):
            return {"conflict": True, "current": current}
        result = await write(db, user, item, old, change.delete)
        receipt = {"old": item.id, "item": result}
        db.add(
            OfflineOperation(
                user_id=uid,
                workspace_id=personal_workspace_id(uid),
                device_id=device_id,
                operation_id=change.op,
                operation_type="delete" if change.delete else "update" if old else "create",
                entity_type=item.kind,
                entity_id=result["id"] if result else item.id,
                request_hash=digest,
                server_snapshot=receipt,
                base_version=0,
                server_version=0,
                status="resolved",
                resolved_at=utc_now(),
            )
        )
        await db.commit()
        return receipt
