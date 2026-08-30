#!/usr/bin/env bash
# deploy/backup.sh —— 每天打包一次存档（07 §C.5）
#
# crontab：`0 3 * * * /srv/sandbox/deploy/backup.sh`
#
# ⚠️ 07 §C.5 里那句最重要的话：**定期真的做一次恢复演练，没验证过的备份等于没有。**
#    所以这个脚本备份完会**当场验一次**：把最新那份解开，用引擎重放一遍，
#    重放不出来就非零退出（cron 会发邮件）。
#    只有「打了包」而没验过的备份，会在你最需要它的那天告诉你它是空的。

set -euo pipefail
cd "$(dirname "$0")/.."

DATA="${1:-/srv/sandbox/data}"
DEST="${2:-/srv/sandbox/backup}"
STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$DEST"

tar -czf "$DEST/sandbox-$STAMP.tar.gz" -C "$DATA" .
echo "已备份到 $DEST/sandbox-$STAMP.tar.gz"

# ── 恢复演练 ───────────────────────────────────────────────
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
tar -xzf "$DEST/sandbox-$STAMP.tar.gz" -C "$TMP"
node tools/verify-archive.mjs "$TMP"
echo "✅ 恢复演练通过"

# 只留最近 30 天
find "$DEST" -name 'sandbox-*.tar.gz' -mtime +30 -delete
