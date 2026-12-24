"""LangGraph adapter. The stream endpoint already resolved this turn."""

from src.core.agent.routing import specialist
from src.core.agent.state import AgentState
from src.core.agent.turn import split_turn


def _keyword_intent(text: str) -> str | None:
    return specialist(split_turn(text))


async def node(state: AgentState) -> dict:
    route = state.get("turn_route")
    if (state.get("pilo_preferences") or {}).get("autonomy", "assist") != "assist":
        return {"intent": "chat"}
    if route:
        return {"intent": route, "turn_route": None}
    messages = state.get("messages", [])
    return {"intent": _keyword_intent(messages[-1].content if messages else "") or "chat"}
