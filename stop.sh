#!/usr/bin/env bash

set -u

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${ROOT_DIR}/scripts/release/lib.sh"

exit_status=0

pp_info "正在停止 PlanPilot Docker 服务……"
if docker compose -f "${ROOT_DIR}/docker-compose.yml" --env-file "${ROOT_DIR}/.env" down; then
  pp_ok "PlanPilot Docker 服务已停止"
else
  pp_warn "Docker 服务停止失败；将继续停止本地模型服务。"
  exit_status=1
fi

if [[ "$(uname -s)" == "Darwin" ]]; then
  domain="gui/$(id -u)"

  stop_launch_agent() {
    local label="$1" name="$2"
    if ! launchctl print "${domain}/${label}" >/dev/null 2>&1; then
      pp_ok "${name}已经停止"
      return 0
    fi

    pp_info "正在停止${name}……"
    if launchctl bootout "${domain}/${label}" >/dev/null 2>&1; then
      pp_ok "${name}已停止"
    else
      pp_warn "${name}停止失败：${label}"
      exit_status=1
    fi
  }

  stop_launch_agent "com.planpilot.llm" "本地生成模型"
  stop_launch_agent "com.planpilot.embedding" "Embedding 服务"

  for _ in $(seq 1 10); do
    if ! pp_port_in_use 8080 && ! pp_port_in_use 1234; then
      break
    fi
    sleep 1
  done

  if pp_port_in_use 8080 || pp_port_in_use 1234; then
    pp_warn "端口 8080 或 1234 仍有进程监听；为避免误杀非 PlanPilot 进程，请使用 lsof 检查。"
    exit_status=1
  fi
else
  pp_info "当前不是 macOS，已跳过 PlanPilot LaunchAgent 模型服务。"
fi

if [[ "${exit_status}" == "0" ]]; then
  pp_ok "PlanPilot、生成模型和 Embedding 服务已全部停止；配置、模型和 Docker 数据均已保留。"
fi

exit "${exit_status}"
