from typing import Annotated, Any

from langgraph.graph.message import add_messages
from typing_extensions import TypedDict


class AgentState(TypedDict, total=False):
    messages: Annotated[list, add_messages]
    intent: str
    turn_route: str | None
    goal_id: str
    user_id: str
    structured_output: dict[str, Any]
    pending_confirmation: dict[str, Any]
    user_confirmed: bool
    checkin_rate: float
    checkin_text: str
    debt_items: list[dict[str, Any]]
    pilo_preferences: dict[str, Any]
    chat_context: dict[str, Any]
    conversation_turn_id: str
    need_frame: dict[str, Any]
    review_focus: dict[str, Any] | None
    answer_review: dict[str, Any] | None
    actual_context_trace: dict[str, Any]
