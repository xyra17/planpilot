from datetime import date, timedelta
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from src.core.time import local_date_for_timezone
from src.models import KnowledgeItem, KnowledgeItemGoalLink


async def test_quick_capture_and_arrange_without_duplicate(client, auth):
    today = local_date_for_timezone("Asia/Shanghai")
    captured = await client.post(
        "/api/v1/tasks/inbox", headers=auth, json={"title": "检查客户反馈"}
    )
    assert captured.status_code == 201, captured.text
    task = captured.json()
    assert task["inbox"] and task["unlinked"] and task["estimatedMinutes"] == 0
    assert (await client.get("/api/v1/goals", headers=auth)).json() == []
    assert task["id"] in [
        row["id"] for row in (await client.get(f"/api/v1/tasks?date={today}", headers=auth)).json()
    ]
    goal = (
        await client.post(
            "/api/v1/goals",
            headers=auth,
            json={
                "title": "交付评审",
                "type": "work",
                "deadline": (date.today() + timedelta(days=30)).isoformat(),
            },
        )
    ).json()
    block = {
        "id": "capture-block",
        "label": task["title"],
        "startHour": 10,
        "durationMinutes": 30,
        "color": "#345678",
    }
    body = {
        "title": task["title"],
        "goalId": goal["id"],
        "date": today.isoformat(),
        "inboxTaskId": task["id"],
        "blocks": [block],
    }
    planned = await client.post("/api/v1/tasks/with-schedule", headers=auth, json=body)
    assert planned.status_code == 201, planned.text
    assert planned.json()["id"] == task["id"] and not planned.json()["inbox"]
    assert planned.json()["goalId"] == goal["id"]
    schedule = (await client.get(f"/api/v1/schedule/{today}", headers=auth)).json()
    assert schedule["blocks"][0]["taskId"] == task["id"]
    assert len((await client.get("/api/v1/tasks", headers=auth)).json()) == 1


async def test_date_only_capture_stays_on_its_planned_day(client, auth):
    today = local_date_for_timezone("Asia/Shanghai")
    date_only = (today - timedelta(days=1)).isoformat()
    capture = await client.post(
        "/api/v1/tasks/inbox", headers=auth, json={"title": "补记昨天的交付", "date": date_only}
    )
    assert capture.status_code == 201, capture.text
    assert capture.json()["unlinked"] and not capture.json()["inbox"]
    today_tasks = await client.get(f"/api/v1/tasks?date={today}", headers=auth)
    assert today_tasks.json() == []


async def test_moving_existing_task_to_today_removes_only_its_old_time_block(client, auth):
    today = local_date_for_timezone("Asia/Shanghai")
    tomorrow = today + timedelta(days=1)
    goal = (await client.post("/api/v1/goals", headers=auth, json={
        "title": "客户知识库演示", "type": "work", "deadline": (today + timedelta(days=7)).isoformat(),
    })).json()
    task_ids = []
    for index, title in enumerate(("内部试讲", "核对环境")):
        response = await client.post("/api/v1/tasks/with-schedule", headers=auth, json={
            "title": title, "goalId": goal["id"], "date": tomorrow.isoformat(),
            "blocks": [{"id": f"demo-{index}", "label": title, "startHour": 10 + index, "durationMinutes": 30, "color": "#345678"}],
        })
        assert response.status_code == 201, response.text
        task_ids.append(response.json()["id"])

    response = await client.patch(f"/api/v1/tasks/{task_ids[0]}", headers=auth, json={"date": today.isoformat()})
    assert response.status_code == 200, response.text
    assert response.json()["id"] == task_ids[0]
    assert response.json()["date"] == today.isoformat()
    remaining = (await client.get(f"/api/v1/schedule/{tomorrow}", headers=auth)).json()["blocks"]
    assert [block["taskId"] for block in remaining] == [task_ids[1]]
    today_tasks = (await client.get(f"/api/v1/tasks?date={today}", headers=auth)).json()
    assert [task["id"] for task in today_tasks] == [task_ids[0]]


async def test_meeting_actions_preview_confirmation_and_replay(client, auth):
    note = (
        await client.post(
            "/api/v1/knowledge/notes",
            headers=auth,
            json={"title": "会议纪要", "noteType": "daily_log", "content": "请客户确认验收时间。"},
        )
    ).json()
    url = f"/api/v1/agent/meeting-actions/{note['id']}"
    model = SimpleNamespace(
        content='[{"title":"确认验收时间","date":null,"quote":"请客户确认验收时间。"},{"title":"虚构","quote":"不存在的原文"}]'
    )
    with patch(
        "src.services.meeting_actions.ainvoke_structured_checked", AsyncMock(return_value=model)
    ):
        proposal = (await client.post(f"{url}/preview", headers=auth)).json()
    assert len(proposal["actions"]) == 1
    assert (await client.get("/api/v1/tasks", headers=auth)).json() == []
    first = await client.post(f"{url}/confirm", headers=auth, json=proposal)
    assert first.status_code == 200, first.text
    replay = await client.post(f"{url}/confirm", headers=auth, json=proposal)
    assert replay.json()[0]["id"] == first.json()[0]["id"]
    assert first.json()[0]["executionGuide"]["source_refs"][0]["item_id"] == note["id"]
    assert len((await client.get("/api/v1/tasks", headers=auth)).json()) == 1


async def test_recent_files_can_be_scoped_to_an_owned_work_item(client, auth, db):
    user_id = (await client.get("/api/v1/auth/me", headers=auth)).json()["id"]
    goal = (await client.post("/api/v1/goals", headers=auth, json={
        "title": "售前试讲", "type": "work", "deadline": (date.today() + timedelta(days=7)).isoformat(),
    })).json()
    scoped = KnowledgeItem(user_id=user_id, title="部署手册", content="部署条件", source_type="upload")
    unrelated = KnowledgeItem(user_id=user_id, title="其他资料", content="其他内容", source_type="upload")
    db.add_all([scoped, unrelated])
    await db.flush()
    db.add(KnowledgeItemGoalLink(item_id=scoped.id, goal_id=goal["id"]))
    await db.commit()

    response = await client.get("/api/v1/knowledge/files", headers=auth, params={"goal_id": goal["id"], "limit": 3})
    assert response.status_code == 200, response.text
    assert [item["id"] for item in response.json()["items"]] == [scoped.id]
    response = await client.get("/api/v1/knowledge/files", headers=auth, params={"goal_id": "not-owned"})
    assert response.status_code == 404


def sample_pdf():
    writer = PdfWriter()
    for text in ("Page one introduction", None, "The delivery code is NORCHID-391."):
        page = writer.add_blank_page(width=450, height=450)
        if text:
            name = NameObject
            font = DictionaryObject(
                {
                    name("/Type"): name("/Font"),
                    name("/Subtype"): name("/Type1"),
                    name("/BaseFont"): name("/Helvetica"),
                }
            )
            page[name("/Resources")] = DictionaryObject(
                {name("/Font"): DictionaryObject({name("/F1"): font})}
            )
            data = DecodedStreamObject()
            data.set_data(f"BT /F1 12 Tf 40 400 Td ({text}) Tj ET".encode())
            page[name("/Contents")] = writer._add_object(data)
    result = BytesIO()
    writer.write(result)
    return result.getvalue()


async def test_pdf_question_returns_real_physical_page_and_coverage(client, auth, db):
    user = (await client.get("/api/v1/auth/me", headers=auth)).json()
    item = KnowledgeItem(
        user_id=user["id"],
        title="交付说明.pdf",
        content="",
        source_type="upload",
        file_path="object://qa.pdf",
    )
    db.add(item)
    await db.commit()
    url = f"/api/v1/knowledge/files/{item.id}"
    storage = SimpleNamespace(read=AsyncMock(return_value=sample_pdf()))
    result = SimpleNamespace(
        content='{"answer":"NORCHID-391","citations":[{"page":3,"quote":"The delivery code is NORCHID-391."},{"page":2,"quote":"wrong"}]}'
    )
    with (
        patch("src.services.pdf_questions.get_object_storage", return_value=storage),
        patch(
            "src.services.pdf_questions.ainvoke_structured_checked", AsyncMock(return_value=result)
        ),
    ):
        coverage = await client.get(f"{url}/pdf-coverage", headers=auth)
        assert coverage.json() == {"totalPages": 3, "textPages": [1, 3]}
        answer = await client.post(
            f"{url}/pdf-question", headers=auth, json={"question": "第3页的 delivery code 是什么？"}
        )
    assert answer.json()["answer"] == "NORCHID-391"
    assert [citation["page"] for citation in answer.json()["citations"]] == [3]


async def test_edit_linked_task_and_remove_time_without_duplicates(client, auth):
    today = local_date_for_timezone("Asia/Shanghai")
    goal = (await client.post("/api/v1/goals", headers=auth, json={
        "title": "交付评审", "type": "work", "deadline": (today + timedelta(days=10)).isoformat(),
    })).json()
    body = {"title": "初稿", "date": str(today), "goalId": goal["id"], "blocks": [
        {"id": "draft", "label": "初稿", "startHour": 9, "durationMinutes": 30, "color": "#345678"}
    ]}
    task = (await client.post("/api/v1/tasks/with-schedule", headers=auth, json=body)).json()
    url = f"/api/v1/tasks/{task['id']}/with-schedule"
    body["title"] = "修订稿"
    body["blocks"][0]["startHour"] = 11
    updated = await client.put(url, headers=auth, json=body)
    assert updated.status_code == 200, updated.text
    assert updated.json()["id"] == task["id"]
    blocks = (await client.get(f"/api/v1/schedule/{today}", headers=auth)).json()["blocks"]
    assert len(blocks) == 1 and blocks[0]["label"] == "修订稿" and blocks[0]["startHour"] == 11
    updated = await client.put(url, headers=auth, json={**body, "goalId": "", "blocks": []})
    assert updated.json()["unlinked"]
    assert (await client.get(f"/api/v1/schedule/{today}", headers=auth)).json()["blocks"] == []
    assert len((await client.get("/api/v1/tasks", headers=auth)).json()) == 1
