from unittest.mock import AsyncMock, patch

from src.models import Goal, UserDataConsent
from src.services.chat_memory import recall, suggest
from src.services.privacy_service import erase_personalization_derivatives

URL = "/api/v1/coach/memories"


async def test_preview_confirm_replace_forget(client, auth, db, goal_id):
    uid = (await db.get(Goal, goal_id)).user_id
    with patch("src.core.agent.graph.get_agent", return_value=AsyncMock()):
        res = await client.post(
            "/api/v1/agent/stream",
            headers=auth,
            json={"message": "请记住，我习惯上午写报告", "session_id": "one"},
        )
        assert "event: memory_suggestion" in res.text
    assert (await client.get(URL, headers=auth)).json()["items"] == []
    body = dict(content="我习惯上午写报告", days=30)
    assert (await client.put(URL, headers=auth, json=body)).status_code == 422
    body["confirmed"] = True
    old = (await client.put(URL, headers=auth, json=body)).json()
    assert old["expires_at"]
    assert not await recall(db, uid, "安排报告", "session", goal_id)
    assert not await recall(db, uid, "安排报告", "project", goal_id)
    assert not await recall(db, uid, "你好", "personal", None)
    assert not await recall(db, "other", "安排报告", "personal", None)
    assert (await recall(db, uid, "安排报告", "personal", None))[0]["content"] == body["content"]
    body["content"] = "我习惯下午写报告"
    _, candidate = await suggest(db, uid, body["content"], "personal", None)
    assert candidate["previous"] == old
    assert (await client.put(URL, headers=auth, json=body)).status_code == 409
    body["revision"] = old["revision"]
    new = (await client.put(URL, headers=auth, json=body)).json()
    assert new["id"] == old["id"]
    assert (await client.put(URL, headers=auth, json=body)).status_code == 409
    path = URL + "/" + new["id"] + "?revision="
    assert (await client.delete(path + old["revision"], headers=auth)).status_code == 409
    assert (await client.delete(path + new["revision"], headers=auth)).status_code == 204
    assert not await recall(db, uid, "安排报告", "personal", None)


async def test_scopes_and_privacy(client, auth, db, goal_id):
    uid = (await db.get(Goal, goal_id)).user_id
    for text in ["请记住密码123", "我喜欢早起吗？", "请记住今天开会", "别记住我的习惯"]:
        assert not (await suggest(db, uid, text, "personal", None))[1]
    for mode in ["session", "project"]:
        assert not (await suggest(db, uid, "请记住上午写报告", mode, None))[1]
    body = dict(content="我习惯上午写报告", goal_id=goal_id, confirmed=True)
    assert (await client.put(URL, headers=auth, json=body)).status_code == 200
    assert await recall(db, uid, "排期", "project", goal_id)
    assert not await recall(db, uid, "排期", "personal", None)
    assert not await recall(db, uid, "排期", "project", "other")
    await db.merge(UserDataConsent(user_id=uid, personalization_enabled=False))
    await db.commit()
    assert not await recall(db, uid, "排期", "personal", goal_id)
    assert (await client.put(URL, headers=auth, json=body)).status_code == 403
    await erase_personalization_derivatives(db, uid)
    assert (await client.get(URL, headers=auth)).json()["items"] == []


async def test_graph_uses_confirmed_data_only_while_active(client, auth, db, goal_id):
    from datetime import timedelta

    from langchain_core.messages import AIMessage, HumanMessage
    from langgraph.graph import END, START, StateGraph
    from sqlalchemy import select

    from src.core.agent.nodes import chat
    from src.core.agent.state import AgentState
    from src.core.time import utc_now
    from src.models import ChatMemory

    uid = (await db.get(Goal, goal_id)).user_id
    text = "我习惯上午写报告"
    await client.put(URL, headers=auth, json=dict(content=text, confirmed=True, days=30))
    graph = StateGraph(AgentState)
    graph.add_node("chat", chat.node)
    graph.add_edge(START, "chat")
    graph.add_edge("chat", END)
    agent = graph.compile()
    model = AsyncMock()
    model.ainvoke.return_value = AIMessage(content="请先写报告。")
    with patch.object(chat, "create_interactive_llm", return_value=model):
        for active in (True, False):
            events = [
                e
                async for e in agent.astream_events(
                    {"user_id": uid, "messages": [HumanMessage(content="怎么安排报告？")]},
                    version="v2",
                )
                if e["event"] == "on_custom_event" and e["name"] == "memory_used"
            ]
            assert bool(events) == active
            assert (text in model.ainvoke.call_args.args[0][0].content) == active
            row = await db.scalar(select(ChatMemory).where(ChatMemory.user_id == uid))
            row.expires_at = utc_now() - timedelta(seconds=1)
            await db.commit()
