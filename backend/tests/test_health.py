from unittest.mock import AsyncMock, MagicMock, patch

from httpx import AsyncClient


async def test_ai_health_exposes_runtime_status_without_secrets(client: AsyncClient, dual_model_config):
    response_mock = MagicMock()
    response_mock.raise_for_status.return_value = None
    http_client = AsyncMock()
    http_client.get.return_value = response_mock
    context = AsyncMock()
    context.__aenter__.return_value = http_client

    with patch("src.main.httpx.AsyncClient", return_value=context):
        response = await client.get("/health/ai")

    assert response.status_code == 200
    data = response.json()
    assert data["local_reachable"] is True
    assert data["circuit"]["state"] in {"closed", "open"}
    assert set(data["metrics"]) == {"local", "flash", "pro"}
    assert data["roles"]["interactive"]["primary"] == "local"
    assert data["roles"]["structured"]["primary"] == "cloud"
    assert data["roles"]["critical"]["primary"] == "cloud"
    assert data["roles"]["embedding"]["primary"] == "embedding-local"
    assert "api_key" not in str(data).lower()


async def test_embedding_health_distinguishes_missing_model(client, dual_model_config):
    from dataclasses import replace

    from src.services.runtime_model_config import get_runtime_model_config

    cfg = replace(get_runtime_model_config(), embedding_enabled=True, embedding_base_url="http://localhost:11434/v1",
                  embedding_model_name="wanted", embedding_api_key="test-only-marker")
    http = AsyncMock()
    response = MagicMock()
    http.get.return_value = response
    manager = AsyncMock()
    manager.__aenter__.return_value = http
    with patch("src.services.runtime_model_config.get_runtime_model_config", return_value=cfg), patch("src.main.httpx.AsyncClient", return_value=manager):
        for models, available in [([], False), (["other"], False), (["wanted:latest"], True)]:
            response.json.return_value = {"data": [{"id":m} for m in models]}
            result = (await client.get("/health/ai")).json()
            assert result["embedding_reachable"] and result["embedding_model_available"] is available
            assert "test-only-marker" not in str(result)
            assert http.get.call_args.kwargs["headers"]["Authorization"] == "Bearer test-only-marker"
