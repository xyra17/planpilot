#!/usr/bin/env bash

set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "${ROOT_DIR}/scripts/release/lib.sh"

if [[ ! -f "${ROOT_DIR}/.env" || ! -f "${ROOT_DIR}/backend/.env" \
  || -z "$(pp_env_get "${ROOT_DIR}/.env" PLANPILOT_SECRET_KEY)" \
  || -z "$(pp_env_get "${ROOT_DIR}/.env" PLANPILOT_DB_PASSWORD)" \
  || -z "$(pp_env_get "${ROOT_DIR}/.env" PLANPILOT_MINIO_PASSWORD)" ]]; then
  pp_info "首次启动，进入配置向导。"
  "${ROOT_DIR}/scripts/release/configure.sh"
fi

if [[ "$(uname -s)" == "Darwin" ]]; then
  domain="gui/$(id -u)"
  launch_agents_dir="${HOME}/Library/LaunchAgents"

  start_model_agent() {
    local label="$1" name="$2" health_url="$3"
    local plist_path="${launch_agents_dir}/${label}.plist"

    if pp_http_ok "${health_url}" 3; then
      return 0
    fi
    if [[ ! -f "${plist_path}" ]]; then
      return 0
    fi

    if launchctl print "${domain}/${label}" >/dev/null 2>&1; then
      pp_info "正在重启${name}……"
      if ! launchctl kickstart -k "${domain}/${label}"; then
        pp_warn "${name}启动失败；PlanPilot 仍会启动基础功能。"
        return 0
      fi
    else
      pp_info "正在启动${name}……"
      if ! launchctl bootstrap "${domain}" "${plist_path}"; then
        pp_warn "${name}启动失败；PlanPilot 仍会启动基础功能。"
        return 0
      fi
    fi

    for _ in $(seq 1 30); do
      if pp_http_ok "${health_url}" 3; then
        pp_ok "${name}连接正常"
        return 0
      fi
      sleep 2
    done
    pp_warn "${name}尚未就绪；PlanPilot 仍会启动基础功能。"
  }

  start_model_agent "com.planpilot.llm" "本地生成模型" "http://127.0.0.1:8080/v1/models"
  embedding_url="$(pp_host_probe_url "$(pp_env_get "${ROOT_DIR}/.env" PLANPILOT_EMBEDDING_URL)")"
  case "${embedding_url%/}" in
    http://127.0.0.1:1234/v1|http://localhost:1234/v1)
      start_model_agent "com.planpilot.embedding" "Embedding 服务" "${embedding_url%/}/models"
      ;;
  esac
fi

"${ROOT_DIR}/scripts/release/preflight.sh"
pp_info "正在构建并启动服务，首次运行可能需要数分钟……"
docker compose -f "${ROOT_DIR}/docker-compose.yml" --env-file "${ROOT_DIR}/.env" up --build -d

api_port="$(pp_env_get "${ROOT_DIR}/.env" PLANPILOT_API_PORT)"
api_port="${api_port:-8000}"
ready=0
for _ in $(seq 1 60); do
  if pp_http_ok "http://127.0.0.1:${api_port}/ready" 3 && pp_http_ok "http://127.0.0.1:3000" 3; then
    ready=1
    break
  fi
  sleep 2
done

if [[ "${ready}" != "1" ]]; then
  docker compose -f "${ROOT_DIR}/docker-compose.yml" --env-file "${ROOT_DIR}/.env" ps
  pp_fail "服务未在预期时间内就绪。请运行 docker compose logs 查看原因。"
fi

pp_ok "PlanPilot 已启动：http://localhost:3000"
if command -v open >/dev/null 2>&1; then
  open "http://localhost:3000"
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "http://localhost:3000" >/dev/null 2>&1 || true
fi
