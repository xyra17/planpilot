import json
from datetime import date, timedelta
from pathlib import Path
from unittest.mock import patch

import pytest

from src.config import settings
from src.core.plan_v2 import apply_edit, diagnosis, quality_report, safe_fallback, validate_plan
from src.services.plan_v2_observability import rollout_stop_reasons, validate_event_payload
from src.services.plan_v2_rollout import assignment, stable_bucket


def _plan(days: int = 7, budget: int = 120):
    dates = [date(2026, 9, 10) + timedelta(days=index) for index in range(days)]
    return safe_fallback(
        title="软件测试双项目",
        learning_dates=dates,
        daily_budget_mins=budget,
        capacity_minutes=34 * budget,
        buffer_minutes=round(34 * budget * 0.07),
        kb_mode="no_kb",
        sources=[],
    )


def test_fallback_is_complete_but_separately_validated():
    plan = _plan()
    report = quality_report(plan, daily_budget_mins=120, kb_mode="no_kb")
    assert report == {"hard_gates_passed": True, "score": 1.0, "errors": []}
    assert len(plan["rolling_window"]) == 7
    assert all(unit["assessment"]["practical"] for unit in plan["rolling_window"])
    assert any(step["mode"] == "review" for unit in plan["rolling_window"] for step in unit["steps"])


def test_hard_gates_reject_capacity_unmeasurable_and_kb_mismatch():
    plan = _plan()
    plan["rolling_window"][0]["estimated_mins"] = 180
    plan["rolling_window"][0]["pass_criteria"] = ["熟练掌握测试"]
    errors = validate_plan(plan, daily_budget_mins=120, kb_mode="kb_only")
    codes = {item["code"] for item in errors}
    assert {"capacity", "unmeasurable", "kb_only"} <= codes


def test_locked_unit_is_byte_preserved_during_local_edit():
    plan = _plan()
    locked = plan["rolling_window"][0]
    updated, summary = apply_edit(
        plan,
        action="add_project",
        instruction="增加 Medusa 商城接口测试增量",
        locked_unit_ids=[locked["id"]],
    )
    assert {**updated["rolling_window"][0], "locked": False} == locked
    assert updated["rolling_window"][0]["locked"] is True
    assert locked["id"] not in summary["modified"]


def test_diagnosis_blocks_strict_mode_without_sources():
    result = diagnosis(
        title="学习软件测试",
        current_level="beginner",
        deadline="2026-10-10",
        available_days=20,
        daily_budget_mins=120,
        user_intent="完成一个项目",
        kb_mode="kb_only",
        has_sources=False,
    )
    assert result["requires_clarification"] is True
    assert result["conflicts"]


def test_rollout_is_default_off_and_stable():
    assert stable_bucket("same-user") == stable_bucket("same-user")
    with patch.object(settings, "plan_v2_enabled", False), patch.object(settings, "plan_v2_rollout_percent", 100):
        assert assignment("same-user")["enabled"] is False
    with patch.object(settings, "plan_v2_enabled", True), patch.object(settings, "plan_v2_rollout_percent", 0), patch.object(settings, "plan_v2_allowlist", "internal-user"):
        assert assignment("internal-user")["enabled"] is True
        assert assignment("other-user")["enabled"] is False


def test_rollout_percent_validation():
    with pytest.raises(ValueError):
        settings.__class__(
            secret_key="x" * 32,
            plan_v2_rollout_percent=101,
        )


def test_golden_profiles_cover_release_cases():
    payload = json.loads((Path(__file__).parents[1] / "evals" / "plan_v2_golden.json").read_text())
    assert len(payload["profiles"]) >= 10
    assert {item["kb_mode"] for item in payload["profiles"]} == {"kb_only", "kb_reference", "no_kb"}
    assert payload["reference"]["may_count_as_requested_file"] is False


def test_next_window_fallback_changes_with_execution_evidence():
    common = {
        "title": "软件测试双项目",
        "learning_dates": [date(2026, 10, 1) + timedelta(days=index) for index in range(7)],
        "daily_budget_mins": 120,
        "capacity_minutes": 34 * 120,
        "buffer_minutes": round(34 * 120 * 0.07),
        "kb_mode": "no_kb",
        "sources": [],
    }
    weak = safe_fallback(**common, evidence={"tasks": [{
        "unit_id": "api-test",
        "status": "completed",
        "mastery_level": "L2",
        "assessment": "边界值漏测",
    }]})
    strong = safe_fallback(**common, evidence={"tasks": [{
        "unit_id": "api-test",
        "status": "completed",
        "mastery_level": "L4",
        "assessment": "verification_score=95",
    }]})
    assert weak["rolling_window"][0]["title"] == "补强：边界值漏测"
    assert strong["rolling_window"][0]["title"] == "已掌握内容的迁移应用"
    assert weak["rolling_window"] != strong["rolling_window"]


def test_observability_contract_rejects_content_and_stop_thresholds_fail_closed():
    payload = {
        "generation_kind": "model",
        "model_success": True,
        "fallback_used": False,
        "hard_gate_passed": True,
        "repair_count": 0,
        "latency_ms": 1000,
        "kb_mode": "no_kb",
        "task_count": 7,
        "rollout_bucket": 1,
        "contains_user_content": False,
    }
    assert validate_event_payload("PlanV2DraftGenerated", payload) == []
    assert "prompt:forbidden" in validate_event_payload(
        "PlanV2DraftGenerated", {**payload, "prompt": "private"}
    )
    reasons = rollout_stop_reasons({
        "hard_gate_failures": 1,
        "model_success_rate": 0.89,
        "fallback_rate": 0.11,
    })
    assert {"hard_gate_failures", "model_success_rate", "fallback_rate"} <= set(reasons)
