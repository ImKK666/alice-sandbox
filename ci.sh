#!/usr/bin/env bash
# ci.sh —— 一条命令跑完 M1~M5 的全部机器可检验项
#
# 07 号文档：`ci.sh  =  tsc --noEmit && node --test && grep 禁用清单 && 冒烟快进整局`
#
# 建议每次动完代码跑一遍；D10 定的「每周主动汇报裁定摘要」也把这份输出附上，
# 这样几分钟就能确认引擎没有悄悄坏掉（07 号文档 T9）。
#
# 四份 tsconfig 不是啰嗦，是**分层纪律本身**：
#   tsconfig.json         引擎 + 工具  lib 无 dom   → 引擎碰 document 是编译期错误
#   tsconfig.web.json     界面        types 为空    → 界面 import node: 是编译期错误
#   tsconfig.server.json  服务端      lib 无 dom    → 服务端碰 window 是编译期错误
#   tsconfig.webtest      界面测试    两者都给      → 测试跑在 Node 上，不进产物

set -euo pipefail
cd "$(dirname "$0")"

step() { printf '\n\033[1m── %s ─────────────────────────────────────────\033[0m\n' "$1"; }

step "1/11  类型检查 · 引擎层（typescript@6.0.3，故意不用 7.x —— 见 07 号文档 R8）"
./node_modules/.bin/tsc --noEmit
echo "✓ 引擎层 tsc 通过（lib 无 dom：引擎碰不到 document）"

step "2/11  类型检查 · 界面层 · 服务端 · 构建脚本"
./node_modules/.bin/tsc --noEmit -p tsconfig.web.json
echo "✓ 界面层 tsc 通过（types 为空：界面 import node: 会当场红）"
./node_modules/.bin/tsc --noEmit -p tsconfig.server.json
echo "✓ 服务端 tsc 通过（lib 无 dom：服务端碰不到 window）"
./node_modules/.bin/tsc --noEmit -p tsconfig.webtest.json
./node_modules/.bin/tsc --noEmit -p tsconfig.build.json
echo "✓ 界面测试与构建脚本 tsc 通过"

step "3/11  分层纪律（禁用 API / 小数字面量 / node: 与 npm 依赖 / React / 硬编码中文 / 硬编码色值 / 系统时钟）"
node tools/check-engine-discipline.mjs
node tools/check-tracked.mjs
node tools/check-handbook.mjs
node tools/check-web-discipline.mjs

step "4/11  单元与属性测试 · 引擎层"
node --test engine/test/*.test.ts

step "5/11  单元测试 · 界面层（热座 606 步 / 订货会撮合对齐 / 报表判错 / CSV BOM）"
node --test web/test/*.test.ts

step "6/11  单元测试 · 服务端（冻结即暂停时钟 / 组屏障 / 密封 / 帧缓冲 / 崩溃恢复 / 访问控制 / 存档 / LLM 地基）"
# ⚠️ llm.test.ts 一个网络请求都不发（传输是注入的）—— M7 验收第 5 条：
#    golden CI 不许因为网断了或者模型改版而变红。
node --test server/test/clock.test.ts server/test/room.test.ts server/test/stream.test.ts server/test/persist.test.ts server/test/m6.test.ts server/test/llm.test.ts server/test/llm-seat.test.ts

step "7/11  端到端：真起 HTTP + SSE，M5 七条验收逐条检验（含 kill -9 恢复）"
node --test server/test/e2e.test.ts

step "8/11  界面渲染冒烟：每个组件首屏渲一遍（node --test 跑不了 .tsx）"
node tools/render-smoke.mjs

step "9/11  golden 重放：示范局第一年逐笔对平"
node engine/cli.ts --replay docs/data/demo-year1.golden.json | tail -3

step "10/11  冒烟：无头快进整局，全程检查不变量"
node engine/cli.ts --smoke

step "11/11  批量模拟：200 局 × 6 队 × 6 年（M2 验收要求 < 30 秒）"
node engine/cli.ts --batch 200 --seed 1

printf '\n\033[1;32m全部通过。\033[0m\n'
printf '单机：\033[1mnpm run dev\033[0m 起本地服务；\033[1mnpm run build\033[0m 出 dist/。\n'
printf '联机：\033[1mnpm run build && npm run serve\033[0m —— 控制台会打印房间码与讲师令牌。\n'
