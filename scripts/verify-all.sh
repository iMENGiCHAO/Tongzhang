#!/usr/bin/env bash
# 通账全量验证脚本(server + web + e2e + MCP 冒烟 + 迁移漂移)
# 用法: bash scripts/verify-all.sh [worktree_root]
set -euo pipefail

ROOT="${1:-$(cd "$(dirname "$0")/.." && pwd)}"
PORT="${VERIFY_PORT:-3120}"
DB="${VERIFY_DB:-tongzhang_test_verify}"
DB_URL="postgresql://zhouchao@127.0.0.1:5432/${DB}?schema=public"
SHADOW_URL="postgresql://zhouchao@127.0.0.1:5432/${DB}_shadow?schema=public"

step() { printf '\n\033[1m=== %s ===\033[0m\n' "$1"; }

step "1/7 server 单测"
(cd "$ROOT/server" && pnpm test)

step "2/7 server 构建"
(cd "$ROOT/server" && pnpm build)

step "3/7 web 类型检查与测试"
(cd "$ROOT/web" && pnpm typecheck)
(cd "$ROOT/web" && pnpm typecheck:strict)
(cd "$ROOT/web" && pnpm test)
(cd "$ROOT/web" && pnpm build)

step "4/7 干净库迁移部署 + 种子"
psql -d postgres -c "drop database if exists ${DB}" >/dev/null
psql -d postgres -c "create database ${DB}" >/dev/null
(cd "$ROOT/server" && DATABASE_URL="$DB_URL" pnpm exec prisma migrate deploy)
(cd "$ROOT/server" && DATABASE_URL="$DB_URL" DEMO_MODE=1 pnpm run db:seed)

step "5/7 e2e 活体验证"
SERVER_PID=""
cleanup() {
  # 必须回收验证服务:否则脚本退出前会等待后台作业,导致 verify-all 挂死
  if [[ -n "${SERVER_PID}" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  rm -f /tmp/tz-verify-server.pid
}
trap cleanup EXIT
(
  cd "$ROOT/server" || exit 1
  DATABASE_URL="$DB_URL" DEMO_MODE=1 PORT="$PORT" node dist/main.js >/tmp/tz-verify-server.log 2>&1 &
  echo $! > /tmp/tz-verify-server.pid
)
SERVER_PID="$(cat /tmp/tz-verify-server.pid)"
for i in $(seq 1 40); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORT}/api/v1/health" || true)
  [ "$code" = "200" ] && break
  sleep 1
done
(cd "$ROOT/server" && BASE_URL="http://127.0.0.1:${PORT}/api/v1" node scripts/e2e.mjs)

step "6/7 迁移漂移检查(prisma migrate diff 应为空)"
psql -d postgres -c "drop database if exists ${DB}_shadow" >/dev/null
psql -d postgres -c "create database ${DB}_shadow" >/dev/null
# shadow 库先按迁移历史部署,再与 schema.prisma 比对:
# (旧写法拿「已迁移的主库」对比「空库」,必然报 Removed tables,会把漂移检查变成永假)
(cd "$ROOT/server" && DATABASE_URL="$SHADOW_URL" pnpm exec prisma migrate deploy)
(cd "$ROOT/server" && pnpm exec prisma migrate diff \
  --from-url "$SHADOW_URL" \
  --to-schema-datamodel prisma/schema.prisma \
  --exit-code)

step "7/7 MCP 冒烟 + 参数守卫探针(A35)"
(cd "$ROOT/server" && MCP_API_BASE="http://127.0.0.1:${PORT}/api/v1" node scripts/mcp-smoke.mjs)
(cd "$ROOT/server" && MCP_API_BASE="http://127.0.0.1:${PORT}/api/v1" node scripts/mcp-a35-probe.mjs)

# 先停验证服务再删库:否则库仍被会话占用,drop 会失败并让脚本以非 0 退出
cleanup
psql -d postgres -c "drop database if exists ${DB} with (force)" >/dev/null
psql -d postgres -c "drop database if exists ${DB}_shadow with (force)" >/dev/null

printf '\n\033[1;32m全部验证通过\033[0m\n'