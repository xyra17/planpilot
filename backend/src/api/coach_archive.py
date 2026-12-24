from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.core.agent.preferences import PiloPreferences
from src.core.time import utc_now
from src.database import get_db
from src.deps import get_current_user
from src.models import ChatMemory, CoachConversation, CoachPreference, Goal, User, new_uuid
from src.services import chat_memory
from src.services.privacy_service import personalization_allowed

router = APIRouter(prefix="/api/v1/coach", tags=["coach-archive"])


class CoachMessage(BaseModel):
    id: str = Field(min_length=1, max_length=160)
    role: Literal["user", "assistant"]
    content: str = Field(max_length=100_000)
    created_at: datetime | None = None


class CoachConversationBody(BaseModel):
    id: str = Field(min_length=1, max_length=160)
    session_id: str = Field(min_length=1, max_length=160)
    goal_id: str | None = None
    goal_title: str = Field(min_length=1, max_length=240)
    title: str = Field(min_length=1, max_length=500)
    summary: str = Field(default="", max_length=10_000)
    pilo_feedback: str = Field(default="", max_length=10_000)
    messages: list[CoachMessage] = Field(default_factory=list, max_length=2_000)
    association: str = Field(default="", max_length=1_000)
    is_favorite: bool = False
    created_at: datetime
    updated_at: datetime

    @model_validator(mode="before")
    @classmethod
    def normalize_quickdesk_title(cls, values):
        # Deployed QuickDesk clients send an empty label for unscoped chats.
        if (
            isinstance(values, dict)
            and values.get("association") == "QuickDesk"
            and not values.get("goal_id")
            and values.get("goal_title") == ""
        ):
            return {**values, "goal_title": "跨目标对话"}
        return values


CoachPreferenceBody = PiloPreferences


def conversation_out(record: CoachConversation) -> dict:
    return {
        "id": record.id,
        "session_id": record.session_id,
        "goal_id": record.goal_id,
        "goal_title": record.goal_title,
        "title": record.title,
        "summary": record.summary,
        "pilo_feedback": record.pilo_feedback,
        "messages": record.messages,
        "association": record.association,
        "is_favorite": record.is_favorite,
        "created_at": record.created_at.isoformat(),
        "updated_at": record.updated_at.isoformat(),
    }


@router.get("/models")
async def coach_models(current_user: User = Depends(get_current_user)) -> dict[str, bool]:
    from src.services.runtime_model_config import get_runtime_model_config

    config = get_runtime_model_config()
    return {
        "local": bool(config.local_enabled and config.local_base_url and config.local_model_name),
        "cloud": bool(config.cloud_enabled and config.cloud_api_key and config.cloud_model_name),
    }


@router.get("/archive")
async def get_archive(
    current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
) -> dict:
    conversations = (
        (
            await db.execute(
                select(CoachConversation)
                .where(CoachConversation.user_id == current_user.id)
                .order_by(CoachConversation.updated_at.desc())
            )
        )
        .scalars()
        .all()
    )
    preferences = await db.get(CoachPreference, current_user.id)
    return {
        "version": 2,
        "conversations": [conversation_out(item) for item in conversations],
        "preferences": preferences.preferences if preferences else None,
    }


@router.put("/conversations/{conversation_id}")
async def put_conversation(
    conversation_id: str,
    body: CoachConversationBody,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    if conversation_id != body.id:
        raise HTTPException(400, "会话标识不一致")
    if body.goal_id:
        goal = (
            await db.execute(
                select(Goal.id).where(Goal.id == body.goal_id, Goal.user_id == current_user.id)
            )
        ).scalar_one_or_none()
        if not goal:
            raise HTTPException(400, "会话关联了无权访问的目标")
    record = await db.get(CoachConversation, conversation_id)
    if record and record.user_id != current_user.id:
        raise HTTPException(404, "会话不存在")
    if not record:
        record = CoachConversation(id=conversation_id, user_id=current_user.id)
        db.add(record)
    record.session_id = body.session_id
    record.goal_id = body.goal_id
    record.goal_title = body.goal_title
    record.title = body.title
    record.summary = body.summary
    record.pilo_feedback = body.pilo_feedback
    record.messages = [message.model_dump(mode="json") for message in body.messages]
    record.association = body.association
    record.is_favorite = body.is_favorite
    record.created_at = body.created_at.replace(tzinfo=None)
    record.updated_at = body.updated_at.replace(tzinfo=None)
    await db.commit()
    await db.refresh(record)
    return conversation_out(record)


@router.delete("/conversations/{conversation_id}", status_code=204)
async def delete_conversation(
    conversation_id: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    await db.execute(
        delete(CoachConversation).where(
            CoachConversation.id == conversation_id,
            CoachConversation.user_id == current_user.id,
        )
    )
    await db.commit()
    return Response(status_code=204)


@router.put("/preferences")
async def put_preferences(
    body: CoachPreferenceBody,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    record = await db.get(CoachPreference, current_user.id)
    if not record:
        record = CoachPreference(user_id=current_user.id)
        db.add(record)
    saved = record.preferences or {}
    patch = body.model_dump(exclude_unset=True)
    if "insights" in patch:
        patch["insights"] = {**saved.get("insights", {}), **patch["insights"]}
    record.preferences = PiloPreferences.model_validate({**saved, **patch}).model_dump()
    await db.commit()
    return record.preferences


@router.put("/archive")
async def import_archive(
    conversations: list[CoachConversationBody],
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, int]:
    imported = 0
    for body in conversations[:2_000]:
        record = await db.get(CoachConversation, body.id)
        if record and record.user_id != current_user.id:
            continue
        if not record:
            record = CoachConversation(id=body.id, user_id=current_user.id)
            db.add(record)
        record.session_id = body.session_id
        record.goal_id = None
        record.goal_title = body.goal_title
        record.title = body.title
        record.summary = body.summary
        record.pilo_feedback = body.pilo_feedback
        record.messages = [message.model_dump() for message in body.messages]
        record.association = body.association
        record.is_favorite = body.is_favorite
        record.created_at = body.created_at.replace(tzinfo=None)
        record.updated_at = body.updated_at.replace(tzinfo=None)
        imported += 1
    await db.commit()
    return {"imported": imported}


class MemoryConfirmation(BaseModel):
    content: str = Field(min_length=2, max_length=160)
    goal_id: str | None = None
    revision: str | None = None
    days: Literal[30, 90, 0] | None = None
    confirmed: Literal[True]


@router.get("/memories")
async def list_memories(
    current_user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    rows = await db.scalars(
        select(ChatMemory)
        .where(ChatMemory.user_id == current_user.id)
        .order_by(ChatMemory.updated_at.desc())
    )
    return {
        "enabled": await personalization_allowed(db, current_user.id),
        "items": [chat_memory.record(row) for row in rows],
    }


@router.put("/memories")
async def confirm_memory(
    body: MemoryConfirmation,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    uid = current_user.id
    text = body.content.strip()
    saved = await db.get(CoachPreference, uid)
    prefs = PiloPreferences.model_validate(saved.preferences if saved else {})
    if (
        prefs.memory == "session"
        or (prefs.memory == "project" and not body.goal_id)
        or (prefs.learning == "off" and not body.revision)
    ):
        raise HTTPException(403, "当前学习模式或记忆范围不允许保存。")
    if not chat_memory.valid(text):
        raise HTTPException(422, "请用一句不含敏感信息的话描述长期偏好。")
    if not await personalization_allowed(db, uid):
        raise HTTPException(403, "个性化已关闭，无法保存。")
    if body.goal_id is not None and not await chat_memory.owns_goal(db, uid, body.goal_id):
        raise HTTPException(404, "找不到该项目。")
    now = utc_now()
    conflict = "偏好已变更或与其他记录冲突，请重新查看后确认。"
    if body.revision is not None:
        row = await db.scalar(
            select(ChatMemory)
            .where(
                ChatMemory.user_id == uid,
                ChatMemory.goal_id == body.goal_id,
                ChatMemory.revision == body.revision,
            )
            .with_for_update()
        )
        if not row:
            raise HTTPException(409, conflict)
    else:
        row = ChatMemory(user_id=uid, goal_id=body.goal_id)
        db.add(row)
    row.content = text
    row.updated_at = now
    row.revision = new_uuid()
    row.slot = chat_memory.slot(body.goal_id, text)
    if body.days is not None:
        row.expires_at = now + timedelta(days=body.days) if body.days else None
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, conflict) from None
    return chat_memory.record(row)


@router.delete("/memories/{memory_id}", status_code=204)
async def forget_memory(
    memory_id: str,
    revision: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    from src.models import AgentFeedbackEvent

    removed = await db.execute(
        delete(ChatMemory).where(
            ChatMemory.id == memory_id,
            ChatMemory.user_id == current_user.id,
            ChatMemory.revision == revision,
        ).returning(ChatMemory.goal_id, ChatMemory.slot)
    )
    row = removed.first()
    if row is None:
        raise HTTPException(409, "记录已变更，请刷新后再试。")
    # Suppress re-inference from the same 30-day window without retaining the text.
    topic = row.slot.rsplit(":", 1)[-1]
    if topic in {"时段-工作", "排期建议", "任务耗时", "文档任务耗时", "沟通任务耗时", "数据任务耗时"}:
        db.add(AgentFeedbackEvent(
            user_id=current_user.id, goal_id=row.goal_id, feedback_type="pattern_forgotten",
            value={"topic": topic}, dedupe_key="forget:" + memory_id, occurred_at=utc_now(),
        ))
    await db.commit()
    return Response(status_code=204)


async def _reminders(db, user, goal_id, *, desktop=False):
    from src.services.work_insights import scan

    saved = await db.get(CoachPreference, user.id)
    prefs = PiloPreferences.model_validate(saved.preferences if saved else {})
    return await scan(db, user, prefs, goal_id, desktop=desktop)


@router.get("/reminder")
async def get_reminder(
    goal_id: str | None = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    items = await _reminders(db, current_user, goal_id)
    return {"item": items[0] if items else None, "items": items}


@router.post("/reminder/next")
async def claim_bubble(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    from src.models import AgentFeedbackEvent

    # Serialize competing desktop windows for this account before reserving a slot.
    await db.scalar(
        select(CoachPreference).where(CoachPreference.user_id == current_user.id).with_for_update()
    )
    items = await _reminders(db, current_user, None, desktop=True)
    if not items:
        return {"item": None}
    item = items[0]
    db.add(
        AgentFeedbackEvent(
            user_id=current_user.id,
            goal_id=item["goal_id"],
            feedback_type="work_bubble",
            value={k: item[k] for k in ("day", "key", "kind")},
            occurred_at=utc_now(),
            dedupe_key=f"bubble:{current_user.id}:{item['day']}:{item['key']}",
        )
    )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        return {"item": None}
    return {"item": item}


class ReminderFeedback(BaseModel):
    goal_id: str
    kind: str
    day: str
    choice: Literal["helpful", "dismiss", "mute"]
    key: str | None = None
    scope: str | None = None


@router.post("/reminder")
async def respond_reminder(
    body: ReminderFeedback,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    from src.models import AgentFeedbackEvent

    items = await _reminders(db, current_user, body.scope if body.key else body.goal_id)
    item = next(
        (
            i
            for i in items
            if i["goal_id"] == body.goal_id
            and i["kind"] == body.kind
            and i["day"] == body.day
            and (not body.key or i["key"] == body.key)
        ),
        None,
    )
    if not item:
        raise HTTPException(409, "提醒已经变化，请刷新。")
    db.add(
        AgentFeedbackEvent(
            user_id=current_user.id,
            goal_id=body.goal_id,
            feedback_type="work_reminder",
            value={"kind": body.kind, "day": body.day, "choice": body.choice, "key": item["key"]},
            occurred_at=utc_now(),
            dedupe_key=f"work:{current_user.id}:{body.goal_id}:{body.day}:{body.kind}",
        )
    )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "本次提醒已处理。") from None
    return {"saved": True}


@router.get("/patterns")
async def work_patterns(
    goal_id: str | None = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    from src.services.work_patterns import patterns

    return {"items": await patterns(db, current_user, goal_id)}
