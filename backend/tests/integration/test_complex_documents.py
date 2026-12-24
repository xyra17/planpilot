"""Run the durable document loop against PostgreSQL without network access."""

import uuid
from unittest.mock import patch

import pytest

from src.core.agent_v2.complex_intent import fallback_decomposition
from src.core.agent_v2.orchestrator import advance_run, create_run, run_detail
from src.models import KnowledgeItem, User
from src.services.workspace_service import ensure_default_workspace
from tests.integration.database import IntegrationSessionLocal


@pytest.mark.integration
async def test_local_drafts_use_only_owned_notes_after_worker_handoff():
    async with IntegrationSessionLocal() as db:
        for label in ["本项目", "其他账户"]:
            uid = uuid.uuid4().hex
            user = User(email=f"{uid}@example.com", username=uid, hashed_password="disabled")
            db.add(user)
            await db.flush()
            workspace = await ensure_default_workspace(user, db)
            db.add(
                KnowledgeItem(
                    user_id=user.id,
                    workspace_id=workspace.id,
                    source_role="note",
                    title="星河验收清单",
                    content=f"星河验收：{label}接口联调待确认",
                    processing_status="ready",
                )
            )
            if label == "本项目":
                owner = user.id
        await db.commit()
        request = "先检索星河验收笔记，再写一封邮件，最后生成工作报告"
        intent = fallback_decomposition(request)
        run = await create_run(
            db,
            user_id=owner,
            goal_id=None,
            request=request,
            run_kind="investigation",
            step_budget=12,
            token_budget=40000,
            auto_advance=False,
            trace_context={"model_choice": "local", "complex_intent": intent.model_dump()},
        )
        run_id = run.id

    async with IntegrationSessionLocal() as db, IntegrationSessionLocal() as verification:
        with (
            patch("src.core.llm_router.create_structured_routine_llm") as cloud,
            patch("src.services.retrieval_service.embed_text") as embedding,
            patch(
                "src.core.llm_router.create_interactive_llm", side_effect=RuntimeError("offline")
            ),
        ):
            await advance_run(db, user_id=owner, run_id=run_id)
        cloud.assert_not_called()
        embedding.assert_not_called()
        detail = await run_detail(verification, owner, run_id)
        assert detail["status"] == "completed" and not detail["approvals"]
        drafts = detail["investigation"]["drafts"]
        assert [item["format"] for item in drafts] == ["email", "report"]
        assert all("本项目" in item["body"] and "其他账户" not in item["body"] for item in drafts)
