from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from src.core.agent_v2.model_scope import model_scope
from src.services import mobile_pilo as pilo

pytestmark = pytest.mark.asyncio


@pytest.fixture
def model(monkeypatch):
    llm = MagicMock()
    llm.return_value.ainvoke = AsyncMock(
        return_value=SimpleNamespace(content="<think>略</think>先确认范围。")
    )
    monkeypatch.setattr(pilo, "create_interactive_llm", llm)
    monkeypatch.setattr(
        pilo,
        "get_runtime_model_config",
        lambda: SimpleNamespace(cloud_enabled=True, is_deepseek=True, cloud_api_key="fixture"),
    )
    return llm


async def test_scoped_flash_and_follow_up(model):
    result = await pilo.answer_phone(
        {
            "route": "cloud",
            "question": "如何推进？",
            "context": "产品评审",
            "history": [{"question": "上一步", "answer": "准备评审"}],
        },
        local_required=False,
    )
    assert result == {"route": "cloud", "answer": "先确认范围。"}
    assert model.call_args.kwargs["model_choice"] == "cloud"
    assert model.call_args.kwargs["complex_request"] is False
    messages = model.return_value.ainvoke.await_args.args[0]
    assert [m.type for m in messages] == ["system", "human", "ai", "human", "human"]
    assert "产品评审" in messages[-2].content


async def test_privacy_and_validation(model, monkeypatch):
    req = {"route": "cloud", "question": "你好"}
    assert "error" in await pilo.answer_phone(req, local_required=True)
    with model_scope("local"):
        assert "error" in await pilo.answer_phone(req, local_required=False)
    for bad in [
        None,
        {"route": "pro"},
        {"question": " "},
        {"context": "x" * 4001},
        {"history": [{"role": "system", "content": "x"}]},
        {"key": "x"},
    ]:
        assert "error" in await pilo.answer_phone(
            {**req, **bad} if bad else None, local_required=False
        )
    monkeypatch.setattr(
        pilo, "get_runtime_model_config", lambda: SimpleNamespace(cloud_enabled=False)
    )
    assert "error" in await pilo.answer_phone(req, local_required=False)
    model.assert_not_called()
    result = await pilo.answer_phone(dict(req, route="local"), local_required=True)
    assert result["route"] == model.call_args.kwargs["model_choice"] == "local"


async def test_failure_does_not_leak_or_retry(model):
    model.return_value.ainvoke.side_effect = RuntimeError("private error")
    result = await pilo.answer_phone({"route": "cloud", "question": "?"}, local_required=False)
    assert "private" not in result["error"]
    model.assert_called_once()
