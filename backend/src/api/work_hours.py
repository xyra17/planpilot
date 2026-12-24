from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, computed_field
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.core.time import local_date_for_timezone
from src.database import get_db
from src.deps import get_current_user
from src.models import User, WorkHourEntry

router = APIRouter(prefix="/api/v1/work-hours", tags=["work-hours"])


def clock_minutes(value: str) -> int:
    hour, minute = map(int, value.split(":"))
    return hour * 60 + minute


class WorkHoursIn(BaseModel):
    start_time: str = Field(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")
    end_time: str = Field(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")
    ends_next_day: bool = False

    def elapsed_minutes(self) -> int:
        overnight_minutes = 1440 if self.ends_next_day else 0
        return clock_minutes(self.end_time) + overnight_minutes - clock_minutes(self.start_time)


class WorkHoursOut(WorkHoursIn):
    model_config = ConfigDict(from_attributes=True)
    work_date: date

    @computed_field
    @property
    def duration_minutes(self) -> int:
        return self.elapsed_minutes()


@router.get("", response_model=list[WorkHoursOut])
async def list_work_hours(
    date_from: date,
    date_to: date,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if date_to < date_from:
        raise HTTPException(status_code=422, detail="查询结束日期不能早于开始日期")
    rows = await db.scalars(
        select(WorkHourEntry)
        .where(
            WorkHourEntry.user_id == current_user.id,
            WorkHourEntry.work_date.between(date_from, date_to),
        )
        .order_by(WorkHourEntry.work_date)
    )
    return rows.all()


@router.put("/{work_date}", response_model=WorkHoursOut)
async def save_work_hours(
    work_date: date,
    body: WorkHoursIn,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if work_date > local_date_for_timezone(current_user.timezone):
        raise HTTPException(status_code=422, detail="请选择今天或之前的日期")
    if body.elapsed_minutes() <= 0:
        raise HTTPException(
            status_code=422, detail="下班时间须晚于上班时间。跨午夜时请勾选次日下班。"
        )

    fields = body.model_dump()
    insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else pg_insert
    statement = insert(WorkHourEntry).values(user_id=current_user.id, work_date=work_date, **fields)
    await db.execute(
        statement.on_conflict_do_update(
            index_elements=[WorkHourEntry.user_id, WorkHourEntry.work_date],
            set_=fields,
        )
    )
    await db.commit()
    return WorkHoursOut(work_date=work_date, **fields)


@router.delete("/{work_date}", status_code=204)
async def delete_work_hours(
    work_date: date,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await db.execute(
        delete(WorkHourEntry).where(
            WorkHourEntry.user_id == current_user.id, WorkHourEntry.work_date == work_date
        )
    )
    await db.commit()
