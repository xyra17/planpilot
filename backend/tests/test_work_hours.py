from datetime import timedelta
from uuid import uuid4

import pytest
from httpx import AsyncClient

from src.config import settings
from src.core.time import local_date_for_timezone

URL = "/api/v1/work-hours"
DAY = "2025-06-18"
WEEK = {"date_from": "2025-06-16", "date_to": "2025-06-22"}


@pytest.mark.asyncio
async def test_work_hours_backfill_edit_and_delete_are_account_scoped(client: AsyncClient, auth):
    normal = {"start_time": "09:05", "end_time": "18:32"}
    saved = await client.put(f"{URL}/{DAY}", headers=auth, json=normal)
    assert saved.status_code == 200, saved.text
    assert saved.json() == {
        **normal,
        "work_date": DAY,
        "ends_next_day": False,
        "duration_minutes": 567,
    }

    overnight = {"start_time": "22:43", "end_time": "05:16", "ends_next_day": True}
    edited = await client.put(f"{URL}/{DAY}", headers=auth, json=overnight)
    assert edited.status_code == 200, edited.text
    assert edited.json()["duration_minutes"] == 393
    assert (await client.get(URL, headers=auth, params=WEEK)).json() == [edited.json()]
    outside_week = {"date_from": "2025-06-19", "date_to": "2025-06-22"}
    assert (await client.get(URL, headers=auth, params=outside_week)).json() == []

    exported = await client.get("/api/v1/privacy/export", headers=auth)
    assert exported.status_code == 200, exported.text
    [record] = exported.json()["data"]["work_hour_entries"]
    assert record["work_date"] == DAY
    assert {key: record[key] for key in overnight} == overnight

    identifier = uuid4().hex[:12]
    registered = await client.post(
        "/api/v1/auth/register",
        json={
            "email": f"{identifier}@test.com",
            "username": identifier,
            "password": "testpass123",
        },
    )
    assert registered.status_code == 201, registered.text
    assert (await client.get(URL, params=WEEK)).json() == []
    csrf = client.cookies.get(settings.auth_csrf_cookie_name)
    assert csrf
    assert (await client.delete(f"{URL}/{DAY}", headers={"X-CSRF-Token": csrf})).status_code == 204
    assert (await client.get(URL, headers=auth, params=WEEK)).json() == [edited.json()]

    assert (await client.delete(f"{URL}/{DAY}", headers=auth)).status_code == 204
    assert (await client.get(URL, headers=auth, params=WEEK)).json() == []


@pytest.mark.asyncio
async def test_work_hours_reject_invalid_times_and_future_start_date(client: AsyncClient, auth):
    for start, end in [
        ("24:00", "09:00"),
        ("09:30", "09:00"),
        ("09:00", "09:00"),
        ("9:00", "18:00"),
    ]:
        response = await client.put(
            f"{URL}/{DAY}",
            headers=auth,
            json={
                "start_time": start,
                "end_time": end,
            },
        )
        assert response.status_code == 422, response.text

    tomorrow = local_date_for_timezone("Asia/Shanghai") + timedelta(days=1)
    response = await client.put(
        f"{URL}/{tomorrow}",
        headers=auth,
        json={
            "start_time": "09:00",
            "end_time": "18:00",
        },
    )
    assert response.status_code == 422, response.text
    assert (await client.get(URL, headers=auth, params=WEEK)).json() == []

    client.cookies.clear()
    assert (await client.get(URL, params=WEEK)).status_code == 401
