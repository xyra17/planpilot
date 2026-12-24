#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export ENVIRONMENT=test
export SECRET_KEY="$(python -c 'import secrets; print(secrets.token_hex(32))')"
python -m pytest -q --tb=short \
  tests/test_mixed_schedule.py tests/test_conversation_routing.py \
  tests/test_agent_dispatch.py tests/test_agent_investigation.py \
  tests/test_12_agent_v2_core.py tests/test_chat_policy.py \
  tests/test_chat_memory.py tests/test_meeting_routing.py \
  tests/test_workplace_workflows.py tests/test_preview_followup.py \
  tests/test_complex_boundaries.py tests/test_agent_v25_evaluation_gate.py
