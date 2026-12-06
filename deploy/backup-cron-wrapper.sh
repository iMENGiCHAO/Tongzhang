#!/usr/bin/env bash
# Tongzhang 备份 cron 包装脚本(A37)
#
# cron 的环境极简(没有 PATH/环境变量),这里显式加载配置文件后调用备份脚本。
# 用法:
#   backup-cron-wrapper.sh          -> 执行一次备份
#   backup-cron-wrapper.sh --drill  -> 执行一次恢复演练(取最近一份备份)
set -euo pipefail

APP_DIR="${TONGZHANG_APP_DIR:-/opt/tongzhang}"
ENV_FILE="${TONGZHANG_BACKUP_ENV:-/etc/tongzhang/backup.env}"

if [[ -f "$ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  set -a
  source "$ENV_FILE"
  set +a
else
  echo "[backup-cron] 警告:未找到环境文件 $ENV_FILE,可能缺少 DATABASE_URL" >&2
fi

cd "$APP_DIR/server"

if [[ "${1:-}" == "--drill" ]]; then
  BACKUP_DIR="${BACKUP_DIR:-/var/backups/tongzhang}"
  LATEST="$(ls -1t "$BACKUP_DIR"/fm-backup-*.dump.gz "$BACKUP_DIR"/fm-backup-*.dump.gz.aes256 2>/dev/null | head -1 || true)"
  if [[ -z "$LATEST" ]]; then
    echo "[backup-cron] 没有可演练的备份,退出" >&2
    exit 1
  fi
  exec pnpm exec tsx scripts/backup-restore-drill.ts --backup "$LATEST"
fi

exec pnpm run backup:run
