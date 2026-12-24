"""Run reproducible, non-fallback Plan V2 quality sampling against configured models.

This command never substitutes deterministic fallback output.  Invalid model
output is recorded as a real-model failure so release metrics remain honest.
"""
# ruff: noqa: E402 -- direct script execution needs the backend root on sys.path.

from __future__ import annotations

import argparse
import asyncio
import copy
import dataclasses
import json
import sys
import time
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from langchain_core.messages import HumanMessage

from src.api.agent import _plan_v2_prompt
from src.config import settings
from src.core.llm_router import ainvoke_structured_checked, require_json_object
from src.core.plan_v2 import PlanV2, apply_edit, diagnosis, quality_report, validate_plan
from src.services.runtime_model_config import get_runtime_model_config

GOLDEN = ROOT / "evals" / "plan_v2_golden.json"


def _sources(reference: dict) -> list[dict]:
    path = Path(reference["requested_path"])
    used_substitute = False
    if not path.exists():
        path = Path(reference["substitute_path"])
        used_substitute = True
    if not path.exists():
        return []
    text = path.read_text(encoding="utf-8")
    blocks = [block.strip() for block in text.split("\n\n") if len(block.strip()) >= 80][:16]
    return [
        {
            "source_key": f"V4-C{index}",
            "item_id": "reference-v4-substitute" if used_substitute else "reference-v4",
            "item_title": path.name,
            "locator": f"内容块 {index}",
            "content_version": 1,
            "chunk_id": f"chunk-{index}",
            "snippet": block[:240],
            "requested_path_present": not used_substitute,
        }
        for index, block in enumerate(blocks, 1)
    ]


def _review(plan: dict, budget: int, kb_mode: str) -> dict:
    report = quality_report(plan, daily_budget_mins=budget, kb_mode=kb_mode)
    raw_units = plan.get("rolling_window") or []
    units = raw_units if isinstance(raw_units, list) else []
    unit_dicts = [unit for unit in units if isinstance(unit, dict)]
    structurally_iterable = bool(unit_dicts) and len(unit_dicts) == len(units)
    return {
        **report,
        "knowledge_boundaries_complete": structurally_iterable and all((unit.get("boundaries") or {}).get("must_master") for unit in unit_dicts),
        "project_deliverables_complete": structurally_iterable and all((unit.get("project_task") or {}).get("deliverable") for unit in unit_dicts),
        "interview_review_complete": structurally_iterable and all((unit.get("assessment") or {}).get("must_answer") and (unit.get("assessment") or {}).get("practical") for unit in unit_dicts),
        "remediation_scoped": structurally_iterable and all(unit.get("remediation") for unit in unit_dicts),
        "source_mode_respected": not validate_plan(plan, daily_budget_mins=budget, kb_mode=kb_mode),
    }


async def _run_profile(profile: dict, sources: list[dict]) -> dict:
    started = time.monotonic()
    budget = round(float(profile["daily_hours"]) * 60)
    learning_days = int(profile["learning_days"])
    kb_mode = profile["kb_mode"]
    selected_sources = sources if kb_mode != "no_kb" else []
    intent_parts = list(profile.get("scope") or [])
    if profile.get("must_skip"):
        intent_parts.append("已经掌握，跳过：" + "、".join(profile["must_skip"]))
    intent = "；".join(intent_parts) or str(profile.get("expected") or "形成可验收成果")
    clarification_case = profile["id"] == "missing-or-conflicting"
    preflight = diagnosis(
        title="测试" if clarification_case else "软件测试与 AI 测试学习路线",
        current_level=profile["level"],
        deadline=(date.today() + timedelta(days=learning_days + 10)).isoformat(),
        available_days=learning_days,
        daily_budget_mins=budget,
        user_intent="" if clarification_case else intent,
        kb_mode=kb_mode,
        has_sources=bool(selected_sources),
    )
    if clarification_case:
        if not preflight["requires_clarification"]:
            raise AssertionError("missing-or-conflicting profile did not request clarification")
        return {"profile_id": profile["id"], "outcome": "clarification", "preflight": preflight, "fallback_used": False, "latency_ms": 0}
    goal = SimpleNamespace(
        title="软件测试与 AI 测试学习路线",
        type="skill",
        current_level=profile["level"],
        deadline=(date.today() + timedelta(days=learning_days + 10)).isoformat(),
    )
    dates = [date.today() + timedelta(days=index) for index in range(learning_days)]
    generation_evidence = None
    if profile["id"] == "evidence-responsive-next-window":
        generation_evidence = {"tasks": [{
            "unit_id": "previous-api-test",
            "status": "completed",
            "mastery_level": "L2",
            "assessment": "边界值漏测",
        }]}
    try:
        response = await ainvoke_structured_checked(
            [HumanMessage(content=_plan_v2_prompt(
                goal=goal,
                dates=dates,
                daily_budget=budget,
                capacity=learning_days * budget,
                buffer=round(learning_days * budget * (0.10 if learning_days <= 21 else 0.07)),
                kb_mode=kb_mode,
                intent=intent,
                sources=selected_sources,
                evidence=generation_evidence,
            ))],
            validator=require_json_object,
            max_tokens=8192,
            temperature=0.2,
            model_kwargs={"response_format": {"type": "json_object"}},
        )
        raw = response.content.strip()
        plan = json.loads(raw[raw.find("{") : raw.rfind("}") + 1])
        review = _review(plan, budget, kb_mode)
        repair_count = 0
        if not review["hard_gates_passed"]:
            repair_count = 1
            repair = await ainvoke_structured_checked(
                [HumanMessage(content=(
                    "只修复列出的字段错误并返回完整 JSON；不要改写无关字段。\n"
                    f"错误：{json.dumps(review['errors'], ensure_ascii=False)}\n"
                    "必须直接返回符合 PlanV2 JSON Schema 的计划对象，不得返回 type/json_schema/response_format 包装。"
                    "prerequisites 只能引用同一 rolling_window 内已出现的 unit id；steps 的时间总和不得超过 estimated_mins。\n"
                    f"JSON Schema：{json.dumps(PlanV2.model_json_schema(), ensure_ascii=False, separators=(',', ':'))}\n"
                    f"原计划：{json.dumps(plan, ensure_ascii=False)}"
                ))],
                validator=require_json_object,
                max_tokens=8192,
                temperature=0,
                model_kwargs={"response_format": {"type": "json_object"}},
            )
            raw = repair.content.strip()
            plan = json.loads(raw[raw.find("{") : raw.rfind("}") + 1])
            review = _review(plan, budget, kb_mode)
        profile_checks: dict[str, bool] = {}
        if review["hard_gates_passed"] and profile["id"] == "locked-local-edit":
            normalized_plan = PlanV2.model_validate(plan).model_dump()
            original = copy.deepcopy(normalized_plan["rolling_window"][0])
            edited, _ = apply_edit(
                normalized_plan,
                action="add_project",
                instruction="增加项目并减少视频",
                locked_unit_ids=[original["id"]],
            )
            preserved = copy.deepcopy(edited["rolling_window"][0])
            preserved["locked"] = original["locked"]
            profile_checks["locked_unit_preserved"] = preserved == original
        if review["hard_gates_passed"] and profile["id"] == "evidence-responsive-next-window":
            strong_evidence = {"tasks": [{
                "unit_id": "previous-api-test",
                "status": "completed",
                "mastery_level": "L4",
                "assessment": "verification_score=95",
            }]}
            comparison = await ainvoke_structured_checked(
                [HumanMessage(content=_plan_v2_prompt(
                    goal=goal,
                    dates=dates,
                    daily_budget=budget,
                    capacity=learning_days * budget,
                    buffer=round(learning_days * budget * (0.10 if learning_days <= 21 else 0.07)),
                    kb_mode=kb_mode,
                    intent=intent,
                    sources=selected_sources,
                    evidence=strong_evidence,
                ))],
                validator=require_json_object,
                max_tokens=8192,
                temperature=0.2,
                model_kwargs={"response_format": {"type": "json_object"}},
            )
            comparison_raw = comparison.content.strip()
            comparison_plan = json.loads(
                comparison_raw[comparison_raw.find("{") : comparison_raw.rfind("}") + 1]
            )
            comparison_review = _review(comparison_plan, budget, kb_mode)
            profile_checks["comparison_hard_gates_passed"] = comparison_review[
                "hard_gates_passed"
            ]
            profile_checks["evidence_changes_window"] = (
                plan.get("rolling_window") != comparison_plan.get("rolling_window")
            )
        if profile_checks and not all(profile_checks.values()):
            review = {
                **review,
                "hard_gates_passed": False,
                "score": 0.0,
                "errors": review["errors"] + [
                    {"code": "profile_assertion", "path": key, "message": "黄金画像专项断言失败"}
                    for key, passed in profile_checks.items() if not passed
                ],
            }
        return {
            "profile_id": profile["id"],
            "outcome": "passed" if review["hard_gates_passed"] else "failed_hard_gate",
            "model_name": (response.response_metadata or {}).get("model_name"),
            "fallback_used": False,
            "repair_count": repair_count,
            "latency_ms": round((time.monotonic() - started) * 1000),
            "review": review,
            "profile_checks": profile_checks,
            "plan": plan,
        }
    except Exception as exc:
        return {
            "profile_id": profile["id"],
            "outcome": "model_error",
            "error_type": type(exc).__name__,
            "error": str(exc)[:500],
            "fallback_used": False,
            "latency_ms": round((time.monotonic() - started) * 1000),
        }


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default=str(ROOT / "evals" / "reports" / "plan_v2_live_latest.json"))
    parser.add_argument("--limit", type=int, default=10)
    parser.add_argument("--profile", action="append", help="Run only this profile id; repeatable")
    parser.add_argument("--cloud-model", help="One-run model override; never writes runtime config")
    parser.add_argument("--timeout-seconds", type=float, default=120.0)
    parser.add_argument("--disable-local-fallback", action="store_true")
    parser.add_argument("--concurrency", type=int, default=2)
    args = parser.parse_args()
    golden = json.loads(GOLDEN.read_text(encoding="utf-8"))
    profiles = golden["profiles"]
    if args.profile:
        requested = set(args.profile)
        profiles = [profile for profile in profiles if profile["id"] in requested]
        missing = requested - {profile["id"] for profile in profiles}
        if missing:
            parser.error(f"unknown profile(s): {', '.join(sorted(missing))}")
    profiles = profiles[: args.limit]
    sources = _sources(golden["reference"])
    runtime = get_runtime_model_config()
    overridden = dataclasses.replace(
        runtime,
        cloud_model_name=args.cloud_model or runtime.cloud_model_name,
        local_enabled=False if args.disable_local_fallback else runtime.local_enabled,
    )
    settings.cloud_routine_timeout_seconds = args.timeout_seconds
    limiter = asyncio.Semaphore(max(1, args.concurrency))

    async def run_bounded(profile: dict) -> dict:
        async with limiter:
            return await _run_profile(profile, sources)

    with patch("src.core.llm_router.get_runtime_model_config", return_value=overridden):
        results = await asyncio.gather(*(
            run_bounded(profile)
            for profile in profiles
        ))
    model_rows = [item for item in results if item["outcome"] != "clarification"]
    passed = sum(item["outcome"] == "passed" for item in model_rows)
    report = {
        "schema_version": "planpilot-plan-v2-live-report.v1",
        "generated_at": datetime.now(UTC).isoformat(),
        "requested_reference_present": Path(golden["reference"]["requested_path"]).exists(),
        "reference_used": (
            golden["reference"]["substitute_path"]
            if sources and not sources[0]["requested_path_present"]
            else golden["reference"]["requested_path"] if sources else None
        ),
        "reference_is_substitute": bool(sources and not sources[0]["requested_path_present"]),
        "fallback_outputs_counted_as_model_success": 0,
        "evaluation_model": overridden.cloud_model_name,
        "local_fallback_enabled": overridden.local_enabled,
        "model_cases": len(model_rows),
        "model_hard_gate_passed": passed,
        "model_hard_gate_success_rate": round(passed / len(model_rows), 4) if model_rows else None,
        "results": results,
    }
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({key: report[key] for key in ["model_cases", "model_hard_gate_passed", "model_hard_gate_success_rate", "reference_is_substitute"]}, ensure_ascii=False))


if __name__ == "__main__":
    asyncio.run(main())
