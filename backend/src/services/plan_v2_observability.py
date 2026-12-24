"""Machine-readable Plan V2 event contracts and gray-release stop thresholds."""

from __future__ import annotations

from typing import Any

EVENT_DICTIONARY: dict[str, dict[str, Any]] = {
    "PlanV2DraftGenerated": {
        "required": {
            "generation_kind": str,
            "model_success": bool,
            "fallback_used": bool,
            "hard_gate_passed": bool,
            "repair_count": int,
            "latency_ms": int,
            "kb_mode": str,
            "task_count": int,
            "rollout_bucket": int,
            "contains_user_content": bool,
        },
        "forbidden": {"prompt", "response", "user_intent", "source_text"},
    },
    "PlanV2Activated": {
        "required": {
            "created_count": int,
            "replaced_count": int,
            "contract_version": int,
            "contains_user_content": bool,
        },
        "forbidden": {"prompt", "response", "answer"},
    },
    "PlanV2WindowExpanded": {
        "required": {
            "generation_kind": str,
            "fallback_used": bool,
            "created_count": int,
            "evidence_task_count": int,
            "contains_user_content": bool,
        },
        "forbidden": {"assessment", "notes", "answer", "source_text"},
    },
}

STOP_THRESHOLDS = {
    "hard_gate_failures_max": 0,
    "confirmation_error_rate_max": 0.01,
    "model_success_rate_min": 0.90,
    "fallback_rate_max": 0.10,
    "p95_latency_ms_max": 45_000,
    "activation_rate_drop_pp_max": 10.0,
}


def validate_event_payload(event_type: str, payload: dict[str, Any]) -> list[str]:
    contract = EVENT_DICTIONARY[event_type]
    errors = []
    for field, expected_type in contract["required"].items():
        if field not in payload or not isinstance(payload[field], expected_type):
            errors.append(f"{field}:missing_or_invalid")
    for field in contract["forbidden"]:
        if field in payload:
            errors.append(f"{field}:forbidden")
    if payload.get("contains_user_content") is not False:
        errors.append("contains_user_content:must_be_false")
    return errors


def rollout_stop_reasons(metrics: dict[str, float]) -> list[str]:
    checks = {
        "hard_gate_failures": metrics.get("hard_gate_failures", 0)
        > STOP_THRESHOLDS["hard_gate_failures_max"],
        "confirmation_error_rate": metrics.get("confirmation_error_rate", 0)
        >= STOP_THRESHOLDS["confirmation_error_rate_max"],
        "model_success_rate": metrics.get("model_success_rate", 1)
        < STOP_THRESHOLDS["model_success_rate_min"],
        "fallback_rate": metrics.get("fallback_rate", 0)
        > STOP_THRESHOLDS["fallback_rate_max"],
        "p95_latency_ms": metrics.get("p95_latency_ms", 0)
        > STOP_THRESHOLDS["p95_latency_ms_max"],
        "activation_rate_drop_pp": metrics.get("activation_rate_drop_pp", 0)
        > STOP_THRESHOLDS["activation_rate_drop_pp_max"],
    }
    return [name for name, failed in checks.items() if failed]
