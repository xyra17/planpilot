"""Run a fresh local evaluation after agent, prompt, model or review changes."""

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def signature():
    paths = list((ROOT / "src/core").rglob("*.py"))
    paths += [
        ROOT / "src/services" / name
        for name in (
            "chat_context.py",
            "reply_quality.py",
            "answer_review.py",
            "runtime_model_config.py",
            "chat_memory.py",
            "chat_policy.py",
            "work_patterns.py",
        )
    ]
    paths += [ROOT / "scripts/evaluate_pilo_answers.py", ROOT / "src/api/agent.py"]
    return tuple(sorted((str(p), p.stat().st_mtime_ns) for p in paths if p.is_file()))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default="qwen3:14b")
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    last = None
    baseline = None
    while True:
        current = signature()
        if current != last:
            time.sleep(1)
            if current != signature():
                continue
            last = current
            proc = subprocess.run(
                [sys.executable, "-m", "scripts.evaluate_pilo_answers", "--model", args.model],
                cwd=ROOT,
                capture_output=True,
                text=True,
            )
            if proc.stdout:
                print(proc.stdout, flush=True)
                report = json.loads(proc.stdout)
                if baseline:
                    print(
                        json.dumps(
                            {
                                "delta": {
                                    g: row[0] - baseline[g][0]
                                    for g, row in report["groups"].items()
                                    if g in baseline
                                }
                            },
                            ensure_ascii=False,
                        ),
                        flush=True,
                    )
                baseline = report["groups"]
            else:
                print(proc.stderr, file=sys.stderr)
            if args.once:
                return proc.returncode
        time.sleep(3)


if __name__ == "__main__":
    raise SystemExit(main())
