from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from src.services.mobile_sync import Change, Entry, record


def test_mobile_change_contract_rejects_bad_operation():
    with pytest.raises(ValueError):
        Change.model_validate({"op": "short", "item": {"id": "x", "kind": "task", "title": "x"}})


def test_mobile_entries_are_strict_and_bounded():
    entry = Entry(id="a", kind="task", title="核对", date="2026-12-18", minutes=15)
    assert entry.done is False
    with pytest.raises(ValueError):
        Entry.model_validate({"id": "a", "kind": "task", "title": "x", "unknown": 1})


def test_mobile_record_keeps_plain_note_text_without_markup():
    note = SimpleNamespace(
        id="note-1",
        content="<p>第一行<br>第二行</p>",
        title="速记",
        note_date="2026-12-17",
        goal_id=None,
        content_version=2,
        file_path=None,
        note_id=None,
        task_id=None,
        kb_id=None,
        source_type="quick_note",
    )
    result = record(note)
    assert (
        result["kind"] == "note" and result["body"] == "第一行\n第二行" and result["rich"] is False
    )


@pytest.mark.asyncio
async def test_mobile_exchange_rejects_public_client():
    from src.api import mobile

    request = MagicMock()
    request.client.host = "8.8.8.8"
    response = await mobile.exchange(request)
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_mobile_pair_and_domain_roundtrip(client, auth, db, monkeypatch):
    import secrets
    import time

    from fastapi import HTTPException
    from sqlalchemy import select

    from src import database
    from src.api import mobile
    from src.models import Device, Task
    from src.services.mobile_sync import apply, pull

    result = await client.put(
        "/api/v1/devices/current",
        headers=auth,
        json={
            "installation_id": secrets.token_hex(16),
            "name": "Test",
            "platform": "darwin",
            "app_version": "1",
        },
    )
    uid = (await db.get(Device, result.json()["id"])).user_id
    data = {"links": {}, "enabled": True}
    monkeypatch.setattr(mobile, "save", lambda _: None)
    monkeypatch.setattr(mobile, "pair", (uid, "fake", time.time() + 180))
    assert await mobile.handle(data, "pair", {"type": "pair", "workspace": "other"}) == {
        "error": "wrong_workspace"
    }
    linked = await mobile.handle(data, "pair", {"type": "pair"})
    assert linked["workspace"] and mobile.pair is None
    did = linked["id"]

    async def send(item, op=None, remove=False):
        return await apply(
            database.engine,
            uid,
            did,
            Change(op=op or secrets.token_hex(16), item=item, delete=remove),
        )

    title = secrets.token_hex(16)
    item = Entry(id="local1", kind="task", title=title, date="2026-12-18")
    op = secrets.token_hex(16)
    first = await send(item, op)
    assert first == await send(item, op)
    assert len((await db.scalars(select(Task).where(Task.title == title))).all()) == 1
    change = {**first["item"], "title": "编辑后", "done": True}
    updated = (await send(change))["item"]
    assert updated["done"] and updated["title"] == "编辑后"
    assert (await send(change)) == {"conflict": True, "current": updated}
    note = (await send(Entry(id="local2", kind="note", title="速记", body="A & B\n<字>")))["item"]
    assert note["body"] == "A & B\n<字>"
    edited = (await send({**note, "body": "手机修改"}))["item"]
    assert edited["body"] == "手机修改"
    desktop = await db.get(Task, updated["id"])
    desktop.title = "桌面修改"
    await db.commit()
    changes = await pull(
        db, uid, {updated["id"]: updated["version"], edited["id"]: edited["version"]}
    )
    assert [x["title"] for x in changes["items"]] == ["桌面修改"]
    assert (await send(changes["items"][0], remove=True))["item"] is None
    assert updated["id"] in (await pull(db, uid, {updated["id"]: updated["version"]}))["removed"]
    project = (await send(Entry(id="phone-project", kind="goal", title="移动版评审")))["item"]
    project_id = project["id"]
    child = (
        await send(
            Entry(
                id="phone-task", kind="task", title="核对流程", goal=project_id, date="2026-12-18"
            )
        )
    )["item"]
    related = (
        await send(
            Entry(id="phone-note", kind="note", title="纪要", body="修改周历", goal=project_id)
        )
    )["item"]
    assert related["goal"] == child["goal"] == project_id
    assert (await send({**child, "date": "2026-12-21"}))["item"]["date"] == "2026-12-21"
    snapshot = await pull(db, uid, {project_id: project["version"]})
    assert snapshot["goalInfo"][project_id] == {"status": "active", "type": "work"}
    assert all(item["id"] != project_id for item in snapshot["items"])
    renamed = (await send({**project, "title": "新版评审"}))["item"]
    assert renamed["title"] == "新版评审"
    closed = (await send(Entry(id="offline", kind="goal", title="离线完成", done=True)))["item"]
    finished = Entry(
        id="offline-task",
        kind="task",
        title="归档",
        goal=closed["id"],
        date="2026-12-19",
        done=True,
    )
    assert (await send(finished))["item"]["done"]
    with pytest.raises(ValueError, match="所属项目不可用"):
        await send(finished.model_copy(update={"done": False, "id": "open-task"}))
    await client.delete("/api/v1/devices/" + did, headers=auth)
    assert await mobile.handle(data, did, {"type": "pull"}) == {"error": "revoked"}
    with pytest.raises(HTTPException):
        await send(item)


@pytest.mark.asyncio
async def test_receipt_failure_rolls_back_domain_write(client, auth, db, monkeypatch):
    import secrets

    from sqlalchemy import select

    from src import database
    from src.models import Device, Task
    from src.services import mobile_sync

    result = await client.put(
        "/api/v1/devices/current",
        headers=auth,
        json={
            "installation_id": secrets.token_hex(16),
            "name": "Phone",
            "platform": "mobile",
            "app_version": "1",
        },
    )
    device = await db.get(Device, result.json()["id"])
    title = secrets.token_hex(16)
    real = mobile_sync.write

    async def fail_after_write(*args):
        await real(*args)
        raise RuntimeError("receipt failure")

    monkeypatch.setattr(mobile_sync, "write", fail_after_write)
    with pytest.raises(RuntimeError, match="receipt failure"):
        await mobile_sync.apply(
            database.engine,
            device.user_id,
            device.id,
            Change(
                op=secrets.token_hex(16),
                item=Entry(id="local", kind="task", title=title, date="2026-12-18"),
            ),
        )
    assert (await db.scalar(select(Task).where(Task.title == title))) is None
