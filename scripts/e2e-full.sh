#!/bin/bash
set -e

# 一键全量 E2E 脚本
# 用法：bash scripts/e2e-full.sh

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
API_DIR="$ROOT_DIR/api"
WEB_DIR="$ROOT_DIR/web"
REPORT_DIR="$ROOT_DIR/e2e-report"

mkdir -p "$REPORT_DIR/layer-a" "$REPORT_DIR/layer-b"
# Remove only the previous run's report files before any preparation can fail.
rm -f "$API_DIR/test-reports/junit-e2e.xml" "$API_DIR/test-reports/e2e-report.html" \
  "$WEB_DIR/playwright-report/results.xml" "$REPORT_DIR/summary.md" \
  "$REPORT_DIR/layer-a/junit-e2e.xml" "$REPORT_DIR/layer-a/e2e-report.html" \
  "$REPORT_DIR/layer-b/results.xml"
rm -rf "$WEB_DIR/playwright-report/html" "$REPORT_DIR/layer-b/html"

if command -v python3 >/dev/null 2>&1; then
  PYTHON=python3
elif command -v python >/dev/null 2>&1; then
  PYTHON=python
else
  echo "需要 Python 3 生成本次 E2E 报告。" >&2
  exit 1
fi

LAYER_A_STATUS=skipped
LAYER_B_STATUS=skipped
PG_ID=
DISPOSABLE_MARKER=I_ACKNOWLEDGE_THIS_EXTERNAL_E2E_DATABASE_IS_DISPOSABLE

finish() {
  local run_exit=$?
  trap - EXIT

  if [ -n "$PG_ID" ]; then
    if [ -z "${KEEP_DB:-}" ]; then
      docker rm -f "$PG_ID" >/dev/null || true
    else
      echo "保留本轮 PostgreSQL 容器：$PG_ID"
    fi
  fi

  cp -f "$API_DIR/test-reports/junit-e2e.xml" "$REPORT_DIR/layer-a/" 2>/dev/null || true
  cp -f "$API_DIR/test-reports/e2e-report.html" "$REPORT_DIR/layer-a/" 2>/dev/null || true
  cp -f "$WEB_DIR/playwright-report/results.xml" "$REPORT_DIR/layer-b/" 2>/dev/null || true
  cp -r "$WEB_DIR/playwright-report/html" "$REPORT_DIR/layer-b/" 2>/dev/null || true

  local summary_exit=0
  "$PYTHON" "$ROOT_DIR/scripts/e2e-summary.py" \
    --layer-a-report "$REPORT_DIR/layer-a/junit-e2e.xml" --layer-a-status "$LAYER_A_STATUS" \
    --layer-b-report "$REPORT_DIR/layer-b/results.xml" --layer-b-status "$LAYER_B_STATUS" \
    --output "$REPORT_DIR/summary.md" || summary_exit=$?
  echo "报告目录：$REPORT_DIR"
  if [ "$run_exit" -ne 0 ]; then
    exit "$run_exit"
  fi
  exit "$summary_exit"
}
trap finish EXIT

LAYER_A_STATUS=failure

echo "══════════════════════════════════════════════════"
echo "  HRM 全场景端到端自动化测试"
echo "══════════════════════════════════════════════════"

# ─────────────────────────────────────────────────
# 1. 只使用本轮临时数据库，或由调用者确认可销毁的外部数据库。
# ─────────────────────────────────────────────────
if [ -n "${DATABASE_URL:-}" ] && [ "${E2E_EXTERNAL_DATABASE_DISPOSABLE:-}" != "$DISPOSABLE_MARKER" ]; then
  echo "外部 DATABASE_URL 必须由调用者确认是可销毁的测试数据库。" >&2
  exit 1
fi

random_key() {
  "$PYTHON" -c 'import secrets; print(secrets.token_hex(32))'
}

export NODE_ENV=test
export API_PREFIX=/api/v1
export JWT_SECRET="$(random_key)"
export EMPLOYEE_ARCHIVE_ENCRYPTION_KEY="$(random_key)"
export AI_PROVIDER_ENCRYPTION_KEY="$("$PYTHON" -c 'import secrets, base64; print(base64.b64encode(secrets.token_bytes(32)).decode())')"
export ENABLE_TEST_QUICK_LOGIN=false ENABLE_DEMO_HISTORY_SEED=false
export DINGTALK_NOTIFICATION_ENABLED=false DINGTALK_INTERVIEW_CALENDAR_ENABLED=false
export DINGTALK_BOT_STREAM_ENABLED=false DINGTALK_BOT_PREFLIGHT_CONFIRMED=false
export DINGTALK_APP_KEY= DINGTALK_APP_SECRET= DINGTALK_CORP_ID= DINGTALK_AGENT_ID=
export DINGTALK_BOT_APP_KEY= DINGTALK_BOT_APP_SECRET=
export RECRUITMENT_MAIL_ENABLED=false RECRUITMENT_MAIL_CONFIG_FILE=
export AI_RESUME_PARSING_ENABLED=false ARCHIVE_ASSISTANT_PILOT_ENABLED=false REDIS_URL=

if [ -z "${DATABASE_URL:-}" ]; then
  # A remote Docker daemon's published ports are not local database endpoints.
  docker_host="${DOCKER_HOST:-}"
  if [ -n "${DOCKER_CONTEXT:-}" ] || [ -z "$docker_host" ]; then
    docker_host="$(docker context inspect "$(docker context show)" --format '{{.Endpoints.docker.Host}}')"
  fi
  case "$docker_host" in
    unix://*|npipe://*) ;;
    *) echo "E2E 临时数据库需要本机 Docker daemon。" >&2; exit 1 ;;
  esac

  echo "▶ 启动本轮临时 PostgreSQL"
  export POSTGRES_PASSWORD="$(random_key)"
  new_id="$(docker run --rm -d -e POSTGRES_PASSWORD -e POSTGRES_DB=hrm_e2e -p 127.0.0.1::5432 postgres:15-alpine)"
  if [[ ! "$new_id" =~ ^[0-9a-f]{64}$ ]] || [ "$(docker inspect --format '{{.Id}}' "$new_id")" != "$new_id" ]; then
    echo "无法核验新建 PostgreSQL 容器身份。" >&2
    exit 1
  fi
  PG_ID="$new_id"
  pg_binding="$(docker port "$PG_ID" 5432/tcp)"
  if [[ ! "$pg_binding" =~ ^127\.0\.0\.1:([0-9]+)$ ]]; then
    echo "本轮 PostgreSQL 没有独立回环端口。" >&2
    exit 1
  fi
  pg_port="${BASH_REMATCH[1]}"
  pg_ready=0
  for i in {1..30}; do
    if docker exec "$PG_ID" pg_isready -h 127.0.0.1 -U postgres -d hrm_e2e >/dev/null 2>&1; then
      pg_ready=1
      break
    fi
    sleep 1
  done
  if [ "$pg_ready" -ne 1 ]; then
    echo "本轮 PostgreSQL 未就绪。" >&2
    exit 1
  fi
  export DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@127.0.0.1:$pg_port/hrm_e2e?schema=public"
  export E2E_EXTERNAL_DATABASE_DISPOSABLE="$DISPOSABLE_MARKER"
fi

# ─────────────────────────────────────────────────
# 2. 层A：后端 API E2E
# ─────────────────────────────────────────────────
echo ""
echo "▶ 层A：后端 API E2E"
cd "$API_DIR"
npm run test:e2e
LAYER_A_STATUS=success

# ─────────────────────────────────────────────────
# 3. 层B：只连接调用者明确准备的独立测试对象存储。
# 原应用启动时会访问 MinIO；不从默认或共享预览环境取配置。
# ─────────────────────────────────────────────────
if [ "${E2E_UI_DEPENDENCIES_ISOLATED:-}" != 1 ] || \
   [ "${E2E_UI_MINIO_ENDPOINT:-}" != 127.0.0.1 ] || \
   [[ ! "${E2E_UI_MINIO_PORT:-}" =~ ^[0-9]+$ ]] || \
   [ -z "${E2E_UI_MINIO_ACCESS_KEY:-}" ] || [ -z "${E2E_UI_MINIO_SECRET_KEY:-}" ] || \
   [ -z "${E2E_UI_MINIO_BUCKET:-}" ]; then
  echo "层B未验证：需要明确指定独立回环 MinIO 的 E2E_UI_MINIO_* 参数并设置 E2E_UI_DEPENDENCIES_ISOLATED=1。"
  exit 0
fi
LAYER_B_STATUS=failure
export MINIO_ENDPOINT="$E2E_UI_MINIO_ENDPOINT" MINIO_PORT="$E2E_UI_MINIO_PORT"
export MINIO_ACCESS_KEY="$E2E_UI_MINIO_ACCESS_KEY" MINIO_SECRET_KEY="$E2E_UI_MINIO_SECRET_KEY"
export MINIO_BUCKET="$E2E_UI_MINIO_BUCKET" MINIO_USE_SSL=false
# Redis-backed features require an independently supplied local endpoint.
if [ -n "${E2E_UI_REDIS_URL:-}" ]; then
  "$PYTHON" -c 'import os, sys; from urllib.parse import urlsplit; u=urlsplit(os.environ["E2E_UI_REDIS_URL"]); sys.exit(not (u.scheme=="redis" and u.hostname=="127.0.0.1" and u.port))'
  export REDIS_URL="$E2E_UI_REDIS_URL"
fi

echo "▶ 准备 Playwright 测试数据"
cd "$API_DIR"
npx ts-node prisma/seed-e2e-playwright.ts

# Explicit environment is shared by setup, direct API requests and Vite proxy.
export HRM_E2E_LOCAL=1
export PLAYWRIGHT_BASE_URL=http://127.0.0.1:35173
export PLAYWRIGHT_API_BASE_URL=http://127.0.0.1:33000/api/v1
export PLAYWRIGHT_PREPARE_ACCEPTANCE_DATA=0
export VITE_API_BASE_URL= VITE_DEV_PROXY_TARGET=http://127.0.0.1:33000

echo "▶ 层B：前端 Playwright"
cd "$WEB_DIR"
npx playwright install chromium
npx playwright test
LAYER_B_STATUS=success
