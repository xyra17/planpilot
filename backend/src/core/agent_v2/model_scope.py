"""Carry the per-turn privacy boundary across async tools without global overrides."""

from contextlib import contextmanager
from contextvars import ContextVar

local_only = ContextVar("agent_local_only", default=False)


@contextmanager
def model_scope(choice: str):
    token = local_only.set(local_only.get() or choice == "local")
    try:
        yield
    finally:
        local_only.reset(token)
