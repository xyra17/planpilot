"""Single-user entry point used only inside PlanPilot.app."""
import os
import secrets

from starlette.responses import Response
from src.main import app as api


async def app(scope, receive, send):
    if scope["type"] == "http":
        headers = dict(scope["headers"])
        if not secrets.compare_digest(headers.get(b"x-planpilot-local", b""), os.environ["LOCAL_CAPABILITY"].encode()):
            return await Response(status_code=403)(scope, receive, send)
    return await api(scope, receive, send)
