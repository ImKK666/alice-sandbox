#!/usr/bin/env bash
# deploy/deploy.sh —— 部署（07 §C.5）
#
# 一个脚本，不上 CI/CD —— 单人项目不值得（07 原话）。
# 在服务器上跑：`cd /srv/sandbox && ./deploy/deploy.sh`
#
# 先跑 ci.sh 再重启：**部署脚本自己就是最后一道闸**。
# 少了这一步，一个 tsc 报错就会变成「课上到一半服务起不来」。

set -euo pipefail
cd "$(dirname "$0")/.."

echo "── 拉代码 ─────────────────────────────"
git pull --ff-only

echo "── 装依赖（ci：严格按 lock 文件，不改动它）──"
npm ci

echo "── 全量检查 ───────────────────────────"
./ci.sh

echo "── 构建前端 ───────────────────────────"
npm run build

echo "── 重启服务 ───────────────────────────"
sudo systemctl restart sandbox
sleep 2
sudo systemctl --no-pager status sandbox | head -5

echo "── 健康检查 ───────────────────────────"
curl -fsS http://127.0.0.1:8080/health && echo
echo "✅ 部署完成"
