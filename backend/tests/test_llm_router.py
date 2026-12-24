from dataclasses import replace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest

from src.core.llm_router import (
    _RouteMetricsCallback,
    ainvoke_structured_checked,
    cloud_circuit,
    create_critical_llm,
    create_interactive_llm,
    create_json_llm,
    create_structured_routine_llm,
    get_model_role_contracts,
    local_circuit,
    model_metrics,
)

pytestmark = pytest.mark.usefixtures("dual_model_config")


def test_routine_route_prefers_flash_and_falls_back_to_local():
    local = MagicMock()
    limited = MagicMock()
    routed = MagicMock()
    flash = MagicMock()
    flash_limited = MagicMock()
    flash_limited.with_fallbacks.return_value = routed

    with (
        patch("src.core.llm_router.ChatOpenAI", side_effect=[flash, local]) as factory,
        patch("src.core.llm_router._limit_local_concurrency", return_value=limited),
        patch("src.core.llm_router._limit_flash_concurrency", return_value=flash_limited),
    ):
        result = create_interactive_llm(max_tokens=123)

    assert result is routed
    assert factory.call_args_list[0].kwargs["model"] == "deepseek-v4-flash"
    assert factory.call_args_list[0].kwargs["max_retries"] == 0
    assert factory.call_args_list[1].kwargs["model"].endswith("Qwen3.5-9B-MLX-4bit")
    assert factory.call_args_list[1].kwargs["max_retries"] == 0
    assert factory.call_args_list[1].kwargs["extra_body"] == {
        "chat_template_kwargs": {"enable_thinking": False}
    }
    flash_limited.with_fallbacks.assert_called_once_with([limited])


def test_routine_route_binds_tools_before_adding_fallback():
    local = MagicMock()
    local_bound = MagicMock()
    local.bind_tools.return_value = local_bound
    flash = MagicMock()
    flash_bound = MagicMock()
    flash.bind_tools.return_value = flash_bound
    limited = MagicMock()
    flash_limited = MagicMock()
    tools = [MagicMock()]

    with (
        patch("src.core.llm_router.ChatOpenAI", side_effect=[flash, local]),
        patch("src.core.llm_router._limit_local_concurrency", return_value=limited),
        patch("src.core.llm_router._limit_flash_concurrency", return_value=flash_limited),
    ):
        create_interactive_llm(tools=tools)

    local.bind_tools.assert_called_once_with(tools)
    flash.bind_tools.assert_called_once_with(tools)
    limited.assert_not_called()
    flash_limited.with_fallbacks.assert_called_once_with([limited])


def test_deepseek_critical_uses_flash_only():
    pro = MagicMock()
    limited = MagicMock()
    with (
        patch("src.core.llm_router.ChatOpenAI", return_value=pro) as factory,
        patch("src.core.llm_router._limit_flash_concurrency", return_value=limited),
    ):
        result = create_critical_llm(max_tokens=700)

    assert result is limited
    assert factory.call_args.kwargs["model"] == "deepseek-v4-flash"
    assert factory.call_args.kwargs["max_retries"] == 0


def test_open_circuit_skips_local_model():
    local_circuit.record_failure()
    local_circuit.record_failure()
    flash = MagicMock()
    flash_limited = MagicMock()

    with (
        patch("src.core.llm_router.ChatOpenAI", return_value=flash) as factory,
        patch("src.core.llm_router._limit_flash_concurrency", return_value=flash_limited),
    ):
        result = create_interactive_llm(max_tokens=20)

    assert result is flash_limited
    assert factory.call_count == 1
    assert factory.call_args.kwargs["model"] == "deepseek-v4-flash"
    assert local_circuit.snapshot()["state"] == "open"


def test_open_cloud_circuit_skips_flash_and_uses_local_model():
    cloud_circuit.record_failure()
    cloud_circuit.record_failure()
    local = MagicMock()
    local_limited = MagicMock()

    with (
        patch("src.core.llm_router.ChatOpenAI", return_value=local) as factory,
        patch("src.core.llm_router._limit_local_concurrency", return_value=local_limited),
    ):
        result = create_interactive_llm(max_tokens=20)

    assert result is local_limited
    assert factory.call_count == 1
    assert factory.call_args.kwargs["model"].endswith("Qwen3.5-9B-MLX-4bit")
    assert cloud_circuit.snapshot()["state"] == "open"


def test_two_cloud_call_failures_open_the_shared_circuit():
    callback = _RouteMetricsCallback("flash")

    callback.on_llm_error(RuntimeError("first"), run_id=uuid4())
    assert cloud_circuit.snapshot()["state"] == "closed"
    callback.on_llm_error(RuntimeError("second"), run_id=uuid4())

    assert cloud_circuit.snapshot()["state"] == "open"


def test_critical_route_reports_error_when_cloud_circuit_is_open():
    cloud_circuit.record_failure()
    cloud_circuit.record_failure()

    with pytest.raises(RuntimeError, match="高质量云端模型暂时不可用"):
        create_critical_llm(max_tokens=700)


def test_metrics_do_not_contain_prompt_or_response_content():
    model_metrics.record("local", "success", 125.0)
    snapshot = model_metrics.snapshot()

    assert snapshot["local"] == {
        "requests": 1,
        "successes": 1,
        "failures": 0,
        "quality_failures": 0,
        "average_latency_ms": 125.0,
    }
    assert "prompt" not in str(snapshot).lower()
    assert "response" not in str(snapshot).lower()


def test_structured_route_enforces_json_object():
    routed = MagicMock()
    with patch("src.core.llm_router.create_structured_llm", return_value=routed) as factory:
        result = create_json_llm(max_tokens=200)

    assert result is routed
    assert factory.call_args.kwargs["model_kwargs"]["response_format"] == {"type": "json_object"}


def test_structured_deepseek_pin_cannot_select_pro():
    configured = MagicMock()
    limited = MagicMock()
    with (
        patch("src.core.llm_router.ChatOpenAI", return_value=configured) as factory,
        patch("src.core.llm_router._limit_flash_concurrency", return_value=limited),
    ):
        result = create_structured_routine_llm(
            provider="smart",
            model_name="deepseek-v4-pro",
            timeout_ms=45000,
            temperature=0.1,
            max_tokens=321,
        )

    assert result is limited
    assert factory.call_args.kwargs["model"] == "deepseek-v4-flash"
    assert factory.call_args.kwargs["timeout"] == 45
    assert factory.call_args.kwargs["model_kwargs"]["response_format"] == {"type": "json_object"}


@pytest.mark.asyncio
async def test_quality_failure_retries_with_local_model():
    cloud_response = MagicMock(
        content="not json",
        response_metadata={"model_name": "deepseek-v4-flash"},
    )
    local_response = MagicMock(
        content='{"ok": true}',
        response_metadata={"model_name": "local-qwen"},
    )
    routed = MagicMock()
    routed.ainvoke = AsyncMock(return_value=cloud_response)
    local = MagicMock()
    local.ainvoke = AsyncMock(return_value=local_response)

    with (
        patch("src.core.llm_router.create_structured_llm", return_value=routed),
        patch("src.core.llm_router._local_llm", return_value=local),
        patch("src.core.llm_router._limit_local_concurrency", return_value=local),
    ):
        result = await ainvoke_structured_checked(
            ["message"],
            validator=lambda content: __import__("json").loads(content),
        )

    assert result is local_response
    local.ainvoke.assert_awaited_once()


def test_model_roles_are_explicit_and_non_overlapping():
    from src.services.runtime_model_config import get_runtime_model_config

    runtime = replace(
        get_runtime_model_config(),
        local_enabled=True,
        local_base_url="http://localhost:8080/v1",
        cloud_enabled=True,
        cloud_base_url="https://models.example.com/v1",
        cloud_api_key="test",
        embedding_enabled=True,
        embedding_base_url="http://localhost:1234/v1",
    )
    roles = get_model_role_contracts(runtime)
    assert roles["interactive"]["primary"] == "local"
    assert roles["structured"]["primary"] == "cloud"
    assert roles["critical"]["primary"] == "cloud"
    assert roles["embedding"]["primary"] == "embedding-local"


def test_model_role_overview_tracks_hot_models_and_concurrency():
    from src.services.runtime_model_config import get_runtime_model_config

    runtime = replace(
        get_runtime_model_config(),
        local_model_name="local-next",
        cloud_model_name="glm-5.3",
        cloud_pro_model_name="glm-5.3-pro",
        embedding_model_name="embedding-next",
        local_enabled=True,
        local_base_url="http://localhost:8080/v1",
        cloud_enabled=True,
        cloud_base_url="https://models.example.com/v1",
        cloud_api_key="test",
        embedding_enabled=True,
        embedding_base_url="http://localhost:1234/v1",
        local_max_concurrency=2,
        cloud_routine_max_concurrency=7,
        cloud_pro_max_concurrency=3,
        embedding_max_concurrency=4,
    )
    roles = get_model_role_contracts(runtime)

    assert roles["interactive"]["primary_model"] == "local-next"
    assert roles["structured"]["primary_model"] == "glm-5.3"
    assert roles["critical"]["primary_model"] == "glm-5.3-pro"
    assert roles["embedding"]["primary_model"] == "embedding-next"
    assert [roles[key]["max_concurrency"] for key in roles] == [2, 7, 3, 4]


def test_model_role_overview_shows_the_actual_local_fallback_when_cloud_is_off():
    from src.services.runtime_model_config import get_runtime_model_config

    runtime = replace(
        get_runtime_model_config(),
        local_enabled=True,
        local_base_url="http://localhost:8080/v1",
        local_model_name="local-only",
        local_max_concurrency=2,
        cloud_enabled=False,
        cloud_api_key="",
    )
    roles = get_model_role_contracts(runtime)

    assert roles["structured"]["primary"] == "local"
    assert roles["structured"]["primary_model"] == "local-only"
    assert roles["structured"]["max_concurrency"] == 2
    assert roles["critical"]["primary"] == "unavailable"
    assert roles["critical"]["max_concurrency"] == 0


@pytest.mark.parametrize("endpoint,model,expected", [
    ("http://127.0.0.1:11434/v1", "qwen3:14b", "none"),
    ("http://localhost:11434/v1", "qwen3.5:9b", "none"),
    ("http://localhost:11434/v1", "qwen2.5:7b", None),
    ("http://localhost:8080/v1", "qwen3:14b", None),
    ("https://models.example.com/v1", "qwen3:14b", None),
])
def test_local_ollama_reasoning(endpoint, model, expected):
    from src.core.llm_router import _local_llm, get_runtime_model_config

    config = replace(get_runtime_model_config(), local_base_url=endpoint, local_model_name=model)
    with patch("src.core.llm_router.ChatOpenAI") as make:
        _local_llm(config)
        assert make.call_args.kwargs.get("reasoning_effort") == expected
        _local_llm(config, reasoning_effort="low")
        assert make.call_args.kwargs["reasoning_effort"] == "low"


def test_pro_opt_in_controls_all_deepseek_routes():
    from src.core.agent_v2.model_scope import model_scope
    from src.services.runtime_model_config import FLASH_MODEL, PRO_MODEL, get_runtime_model_config

    runtime = replace(get_runtime_model_config(), cloud_pro_enabled=True)
    roles = get_model_role_contracts(runtime)
    assert roles["critical"]["primary_model"] == roles["structured"]["primary_model"] == PRO_MODEL
    assert roles["structured"]["fallback_model"] == FLASH_MODEL
    with (
        patch("src.core.llm_router.get_runtime_model_config", return_value=runtime),
        patch("src.core.llm_router.ChatOpenAI") as factory,
    ):

        def models(call, **kwargs):
            factory.reset_mock()
            call(**kwargs)
            return [c.kwargs["model"] for c in factory.call_args_list]

        assert models(create_critical_llm) == [PRO_MODEL]
        assert models(create_structured_routine_llm, provider="smart", model_name=PRO_MODEL) == [
            PRO_MODEL
        ]
        assert models(create_json_llm) == [PRO_MODEL, FLASH_MODEL, runtime.local_model_name]
        assert models(create_interactive_llm, model_choice="cloud") == [FLASH_MODEL]
        assert models(create_interactive_llm, complex_request=True, model_choice="cloud") == [
            PRO_MODEL,
            FLASH_MODEL,
        ]
        assert models(create_interactive_llm, complex_request=True, model_choice="local") == [
            runtime.local_model_name
        ]
        with model_scope("local"):
            assert models(create_critical_llm) == [runtime.local_model_name]
            assert models(create_json_llm) == [runtime.local_model_name]
            assert models(
                create_structured_routine_llm, provider="smart", model_name=PRO_MODEL
            ) == [runtime.local_model_name]


async def test_deepseek_wire_model_and_pro_fallback():
    import json

    import httpx

    from src.services.runtime_model_config import FLASH_MODEL, PRO_MODEL, get_runtime_model_config

    sent = []

    def endpoint(req):
        name = json.loads(req.content)["model"]
        sent.append(name)
        if name == PRO_MODEL:
            return httpx.Response(503, json={"error": {"message": "unavailable"}})
        return httpx.Response(
            200,
            json={
                "id": "synthetic",
                "object": "chat.completion",
                "model": name,
                "created": 1,
                "choices": [
                    {
                        "index": 0,
                        "message": {"role": "assistant", "content": "{}"},
                        "finish_reason": "stop",
                    }
                ],
            },
        )

    runtime = replace(get_runtime_model_config(), local_enabled=False)
    async with httpx.AsyncClient(transport=httpx.MockTransport(endpoint)) as http:
        for flag in (False, True, False):
            with patch(
                "src.core.llm_router.get_runtime_model_config",
                return_value=replace(runtime, cloud_pro_enabled=flag),
            ):
                response = await create_json_llm(http_async_client=http).ainvoke("Return JSON")
                assert response.content == "{}"
    assert sent == [FLASH_MODEL, PRO_MODEL, FLASH_MODEL, FLASH_MODEL]
