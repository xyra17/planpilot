import json
import uuid
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from src.models import Goal, KnowledgeItem, Task, User
from src.services.workspace_service import ensure_default_workspace


async def test_weekly_report_routes_to_account_owned_facts(client, auth, db):
    me = (await client.get("/api/v1/auth/me", headers=auth)).json()
    user = await db.get(User, me["id"])
    user.timezone = "Asia/Shanghai"

    def goal(title, *, owner=user.id, kind="work", blocker=""):
        row = Goal(
            user_id=owner,
            type=kind,
            title=title,
            deadline="2026-12-31",
            contract={"constraints": {"notes": blocker}},
        )
        db.add(row)
        return row

    outsider = User(
        email=f"outside-{uuid.uuid4()}@test.com",
        username=uuid.uuid4().hex,
        hashed_password="unused",
    )
    db.add(outsider)
    await db.flush()
    await ensure_default_workspace(outsider, db)
    client_project = goal("北辰客户交付")
    purchase = goal("青岚采购评审", blocker="供应商尚未提供盖章报价")
    historical_learning = goal("历史学习目标", kind="exam")
    other_account = goal("他人事项", owner=outsider.id)
    await db.flush()

    def task(project, title, planned, status="pending", completed=None):
        row = Task(
            goal_id=project.id,
            title=title,
            scheduled_date=planned,
            status=status,
            completed_at=completed,
        )
        db.add(row)
        return row

    delivered = task(
        client_project,
        "交付北辰接口验收清单",
        "2026-12-04",
        "completed",
        datetime(2026, 12, 6, 16, 0),
    )
    task(client_project, "上周已经完成", "2026-12-07", "completed", datetime(2026, 12, 6, 15, 59))
    task(client_project, "与客户复核 SLA 指标", "2026-12-09")
    task(purchase, "提交青岚采购评审材料", "2026-12-15")
    task(purchase, "取消的工作", "2026-12-10", "abandoned")
    task(historical_learning, "历史考试任务", "2026-12-09")
    task(other_account, "他人任务", "2026-12-09")
    meeting = KnowledgeItem(
        user_id=user.id,
        goal_id=purchase.id,
        title="青岚评审纪要",
        content="阻塞：等待仓库确认收货窗口。",
        source_type="daily_log",
        note_date="2026-12-08",
    )
    db.add_all(
        [
            meeting,
            KnowledgeItem(
                user_id=user.id,
                goal_id=purchase.id,
                title="上周会议纪要",
                content="阻塞：旧事项。",
                source_type="daily_log",
                note_date="2026-12-04",
            ),
        ]
    )
    await db.commit()

    async def report(**body):
        response = await client.post(
            "/api/v1/agent/stream",
            headers=auth,
            json={
                "session_id": uuid.uuid4().hex,
                "message": "帮我写一份本周周报",
                **body,
            },
        )
        assert response.status_code == 200
        assert "event: done" in response.text
        assert "event: action_run" not in response.text
        return next(
            json.loads(line[6:])["text"]
            for line in response.text.splitlines()
            if line.startswith('data: {"text":')
        )

    fake_model = SimpleNamespace(ainvoke=AsyncMock(return_value=SimpleNamespace(content="[0, 2]")))
    checkpointer = SimpleNamespace(aupdate_state=AsyncMock())
    with (
        patch("src.services.work_weekly_report.utc_now", return_value=datetime(2026, 12, 9, 5)),
        patch("src.services.work_weekly_report.create_structured_llm", return_value=fake_model),
        patch("src.core.agent.graph.get_agent", new=AsyncMock(return_value=checkpointer)),
        patch("src.api.agent.resolve_need_frame", new_callable=AsyncMock) as general_chat,
    ):
        output = await report(report_kind="weekly_work")
        scoped = await report(goal_id=client_project.id)
        inaccessible = await report(goal_id=other_account.id)
        fake_model.ainvoke.side_effect = TimeoutError
        model_unavailable = await report()

    general_chat.assert_not_awaited()
    assert checkpointer.aupdate_state.await_args_list[0].args[1]["messages"][-1].content == output
    assert "### 汇报重点" in output
    completed = output.split("### 已完成", 1)[1].split("### 进行中与待推进", 1)[0]
    assert "交付北辰接口验收清单" in completed and "2026-12-07 实际完成" in completed
    assert f"/studio/work/goals/{client_project.id}?taskId={delivered.id}" in completed
    assert "上周已经完成" not in output
    open_tasks = output.split("### 进行中与待推进", 1)[1].split("### 当前阻塞", 1)[0]
    assert "与客户复核 SLA 指标" in open_tasks and "待开始" in open_tasks
    assert "提交青岚采购评审材料" not in open_tasks
    assert "提交青岚采购评审材料" in output.split("### 下周计划", 1)[1]
    blockers = output.split("### 当前阻塞", 1)[1].split("### 下周计划", 1)[0]
    assert "供应商尚未提供盖章报价" in blockers and "等待仓库确认收货窗口" in blockers
    assert f"/studio/work/notes?noteId={meeting.id}" in blockers
    assert f"/studio/work/goals/{purchase.id}?focus=follow-up" in blockers
    assert all(
        title not in output for title in ("上周会议纪要", "取消的工作", "历史考试任务", "他人任务")
    )
    assert "青岚" not in scoped and "北辰客户交付" in scoped
    assert "请选择一个可访问的工作事项" in inaccessible and "他人事项" not in inaccessible
    assert "### 汇报重点" not in model_unavailable and "供应商尚未提供盖章报价" in model_unavailable
