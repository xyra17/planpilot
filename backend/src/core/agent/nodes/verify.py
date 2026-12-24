import re

from langchain_core.messages import AIMessage, SystemMessage
from sqlalchemy import select

from src.core.agent.nodes.chat import _trim_history
from src.core.agent.persona import PILO_IDENTITY
from src.core.agent.preferences import pilo_preference_context
from src.core.agent.state import AgentState
from src.core.llm_quality import compact_text
from src.core.llm_router import conversation_choice, create_interactive_llm
from src.database import AsyncSessionLocal
from src.models import Goal

_SYSTEM_TPL = (
    PILO_IDENTITY
    + """
用户主动要求自测。不要称呼用户为同学，不扮演老师。作为 Pilo 掌握验证助手，围绕目标「{goal_title}」检验用户的真实理解。
根据该目标的学习内容，生成一道深度检验理解的问题。
要求：
- 聚焦原理理解、应用场景或知识点间的联系，而非可直接搜索的事实
- 问题简洁（30字以内），紧扣「{goal_title}」相关知识
- 直接提出问题，不追加固定的答题提示
只输出问题本身，不加其他内容。"""
)


async def node(state: AgentState) -> dict:
    goal_title = "当前目标"
    goal_id = state.get("goal_id")
    if (
        goal_id
        and state.get("user_id")
        and (state.get("pilo_preferences") or {}).get("memory") != "session"
    ):
        try:
            async with AsyncSessionLocal() as db:
                row = (
                    await db.execute(
                        select(Goal.title).where(
                            Goal.id == goal_id, Goal.user_id == state["user_id"]
                        )
                    )
                ).first()
            if row:
                goal_title = row.title
        except Exception:
            pass

    history = list(state.get("messages", []))
    if (
        goal_title == "当前目标"
        and len(history) <= 1
        and not re.search(
            "针对|围绕|关于|根据|用.{2,20}出题|[\n：:]", str(history[-1].content) if history else ""
        )
    ):
        return {
            "messages": [AIMessage(content="你想自测哪个主题？可以直接说「围绕摄影构图考考我」。")]
        }
    choice = conversation_choice(state.get("pilo_preferences") or {}, complex_request=False)
    llm = create_interactive_llm(max_tokens=200, model_choice=choice)
    system = _SYSTEM_TPL.format(goal_title=goal_title) + pilo_preference_context(state)
    messages = [SystemMessage(content=system)] + _trim_history(list(state.get("messages", [])))
    response = await llm.ainvoke(messages)
    response.content = compact_text(response.content, 120) or "你想围绕哪个主题自测？"
    return {"messages": [response]}
