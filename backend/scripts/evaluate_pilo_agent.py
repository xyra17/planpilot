"""Run from backend with .venv/bin/python -m scripts.evaluate_pilo_agent.

Produces a machine-readable score by capability. Never reads production conversations.
"""

import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from xml.etree import ElementTree

SUITES = {
    "conversation_upgrades": "test_six_stages",
    "local_reply": "test_local_reply",
    "conversation_routing": "test_conversation_routing",
    "memory": "test_chat_memory",
    "preview_edits": "test_preview_followup",
    "mixed_schedule": "test_mixed_schedule",
    "tool_loop": "test_agent_investigation",
    "evidence": "test_complex_boundaries",
    "answer_quality": "test_answer_review",
    "model_routing": "test_llm_router",
}


def main():
    root = Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory() as d:
        report = Path(d) / "results.xml"
        start = time.monotonic()
        run = subprocess.run(
            [
                sys.executable,
                "-m",
                "pytest",
                "-q",
                *[f"tests/{name}.py" for name in SUITES.values()],
                f"--junitxml={report}",
            ],
            cwd=root,
            stdout=sys.stderr,
        )
        if not report.exists():
            return run.returncode or 1
        cases = ElementTree.parse(report).findall(".//testcase")
        scores = {}
        for capability, module in SUITES.items():
            rows = [case for case in cases if module in case.get("classname", "").split(".")]
            failures = [
                case.get("name")
                for case in rows
                if any(case.find(tag) is not None for tag in ("failure", "error", "skipped"))
            ]
            scores[capability] = {
                "passed": len(rows) - len(failures),
                "total": len(rows),
                "needs_review": failures,
            }
        print(
            json.dumps(
                {"seconds": round(time.monotonic() - start, 2), "suites": scores},
                ensure_ascii=False,
                indent=2,
            )
        )
        return run.returncode or int(
            any(not item["total"] or item["needs_review"] for item in scores.values())
        )


if __name__ == "__main__":
    raise SystemExit(main())
