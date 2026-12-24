import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from src import main


async def test_workbench_ready_while_model_loading(client, dual_model_config):
    started = asyncio.Event()
    cancelled = asyncio.Event()

    async def load(**kwargs):
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.set()

    model = MagicMock()
    model.chat.completions.create = load
    storage = SimpleNamespace(status="ok", active_backend="local", fallback_active=False)
    with (
        patch.object(main, "_WARMUP_DELAY_SECONDS", 0),
        patch("src.services.object_storage.initialize_object_storage", AsyncMock(return_value=storage)),
        patch("src.services.object_storage.probe_object_storage", AsyncMock(return_value=storage)),
        patch("src.core.agent.graph.get_agent", AsyncMock()),
        patch("src.core.agent.graph.close_pool", AsyncMock()),
        patch("src.redis_client.close_redis", AsyncMock()),
        patch("src.redis_client.get_redis", return_value=AsyncMock()),
        patch.object(main, "engine", AsyncMock()),
        patch("openai.AsyncOpenAI") as sdk,
    ):
        sdk.return_value.__aenter__.return_value = model
        async with main.lifespan(main.app):
            await asyncio.wait_for(started.wait(), 2)
            response = await asyncio.wait_for(client.get("/ready"), 2)
            assert response.json()["status"] == "ready"
            assert not cancelled.is_set()
        assert cancelled.is_set()
        sdk.return_value.__aexit__.assert_awaited_once()


@pytest.mark.parametrize("enabled", [True, False])
async def test_warmup_offline_or_disabled(enabled, dual_model_config):
    with (
        patch.object(main, "_WARMUP_DELAY_SECONDS", 0),
        patch("src.services.runtime_model_config.get_runtime_model_config") as config,
        patch("openai.AsyncOpenAI", side_effect=ConnectionError) as sdk,
    ):
        config.return_value.local_enabled = enabled
        config.return_value.local_base_url = "http://local.invalid/v1"
        await main._warm_local_model()
        assert sdk.call_count == int(enabled)
