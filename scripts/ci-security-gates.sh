#!/usr/bin/env bash
# A41/A4:CI 安全门禁(本地与 CI 共用同一套脚本)
# 覆盖:依赖漏洞(pnpm audit)、密钥泄漏(gitleaks)、静态分析(semgrep)、
#       镜像漏洞(trivy)、迁移漂移(prisma migrate diff)、容器构建(docker build)。
# 用法:
#   bash scripts/ci-security-gates.sh              # 缺失工具时跳过并提示
#   REQUIRE_SECURITY_TOOLS=1 bash scripts/ci-security-gates.sh   # CI 模式:工具缺失即失败
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

REQUIRE="${REQUIRE_SECURITY_TOOLS:-0}"
FAILED=0

log()  { printf '\n=== %s ===\n' "$1"; }
pass() { printf '✅ %s\n' "$1"; }
fail() { printf '❌ %s\n' "$1"; FAILED=1; }
skip() {
  printf '⏭️  %s\n' "$1"
  if [ "$REQUIRE" = "1" ]; then fail "$1(CI 要求该工具可用)"; fi
}

# 1) 依赖漏洞:生产依赖不得有 high/critical
log 'A32 pnpm audit(server + web)'
for d in server web; do
  if [ ! -d "$d" ]; then continue; fi
  if command -v pnpm >/dev/null 2>&1; then
    if (cd "$d" && pnpm audit --prod --audit-level high >/dev/null 2>&1); then
      pass "$d 依赖无 high/critical 漏洞"
    else
      fail "$d 存在 high/critical 依赖漏洞(见下方明细)"
      (cd "$d" && pnpm audit --prod --audit-level high 2>&1 | tail -30) || true
    fi
  else
    skip 'pnpm 不可用,跳过依赖审计'
  fi
done

# 2) 密钥泄漏扫描
log 'A41 gitleaks'
if command -v gitleaks >/dev/null 2>&1; then
  if gitleaks detect --source . --redact --no-banner >/dev/null 2>&1; then
    pass '未发现硬编码密钥'
  else
    fail 'gitleaks 发现疑似硬编码密钥'
    gitleaks detect --source . --redact --no-banner 2>&1 | tail -20 || true
  fi
else
  skip 'gitleaks 未安装,跳过密钥扫描'
fi

# 3) 静态分析(semgrep)
log 'A41 semgrep'
if command -v semgrep >/dev/null 2>&1; then
  if semgrep --config auto --error --quiet server/src web/src >/dev/null 2>&1; then
    pass 'semgrep 未发现高危模式'
  else
    fail 'semgrep 发现高危模式'
    semgrep --config auto --error --quiet server/src web/src 2>&1 | tail -30 || true
  fi
else
  skip 'semgrep 未安装,跳过静态分析'
fi

# 4) 依赖/文件系统漏洞扫描(trivy)
log 'A41 trivy fs'
if command -v trivy >/dev/null 2>&1; then
  if trivy fs --scanners vuln,secret --severity HIGH,CRITICAL --exit-code 1 --quiet . >/dev/null 2>&1; then
    pass 'trivy 未发现 high/critical 漏洞'
  else
    fail 'trivy 发现 high/critical 漏洞'
    trivy fs --scanners vuln,secret --severity HIGH,CRITICAL . 2>&1 | tail -30 || true
  fi
else
  skip 'trivy 未安装,跳过镜像/文件系统漏洞扫描'
fi

# 5) 迁移漂移:schema.prisma 与迁移历史必须一致(A3/A24)
log 'A3/A24 prisma migrate diff'
if [ -d server ] && command -v pnpm >/dev/null 2>&1; then
  TMP_DIR="$(mktemp -d)"
  DB_NAME="tz_gate_$$_"
  if command -v psql >/dev/null 2>&1; then
    if psql -d postgres -c "create database $DB_NAME" >/dev/null 2>&1; then
      export DATABASE_URL="postgresql://${PGUSER:-$(whoami)}@127.0.0.1:5432/$DB_NAME?schema=public"
      (cd server && pnpm exec prisma migrate deploy >/dev/null 2>&1)
      DIFF_OUT="$(cd server && pnpm exec prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code 2>&1)"
      DIFF_CODE=$?
      if [ "$DIFF_CODE" -eq 0 ]; then
        pass '迁移历史与 schema.prisma 一致(无漂移)'
      elif [ "$DIFF_CODE" -eq 2 ]; then
        fail '迁移历史与 schema.prisma 存在漂移'
        printf '%s\n' "$DIFF_OUT" | tail -20
      else
        fail 'prisma migrate diff 执行失败'
        printf '%s\n' "$DIFF_OUT" | tail -20
      fi
      psql -d postgres -c "drop database if exists $DB_NAME" >/dev/null 2>&1 || true
    else
      skip '无法创建临时数据库,跳过迁移漂移检查'
    fi
  else
    skip 'psql 不可用,跳过迁移漂移检查'
  fi
  rm -rf "$TMP_DIR"
else
  skip 'server 目录或 pnpm 不可用,跳过迁移漂移检查'
fi

# 6) 容器构建(确保 Dockerfile 可用)
log 'A41 docker build'
if command -v docker >/dev/null 2>&1; then
  if docker build -q -t tz-gate-server ./server >/dev/null 2>&1; then
    pass 'server 镜像构建成功'
  else
    fail 'server 镜像构建失败'
    docker build -t tz-gate-server ./server 2>&1 | tail -20 || true
  fi
  if docker build -q -t tz-gate-web ./web >/dev/null 2>&1; then
    pass 'web 镜像构建成功'
  else
    fail 'web 镜像构建失败'
    docker build -t tz-gate-web ./web 2>&1 | tail -20 || true
  fi
else
  skip 'docker 不可用,跳过容器构建检查'
fi

printf '\n=== 门禁结果:%s ===\n' "$([ "$FAILED" -eq 0 ] && echo '全部通过' || echo '存在失败项')"
exit "$FAILED"
