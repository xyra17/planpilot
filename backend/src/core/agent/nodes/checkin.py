"""A check-in is a proposal only when the user supplied a completion level."""

import re

from langchain_core.messages import AIMessage

from src.core.agent.state import AgentState
from src.services.checkin_service import reported_rate


async def node(state: AgentState) -> dict:
    msgs = state.get("messages", [])
    text = msgs[-1].content if msgs else ""
    rate = reported_rate(text)
    if re.search("昨天|上周|本周|这周|明天|前天", text):
        rate = None
        reply = "这里可以记录今天的进度。其他日期的记录请在对应日期的打卡页确认。"
    elif rate is None:
        reply = "今天的任务完成了多少？可以说「打卡，完成了 60%」或「打卡，共 5 项，完成 3 项」。"
    else:
        reply = f"今天的完成度是 {rate:.1%}。确认后才会保存。".replace(".0%", "%")
    return {
        "messages": [AIMessage(content=reply)],
        "checkin_rate": rate,
        "checkin_text": text if rate is not None else None,
    }
