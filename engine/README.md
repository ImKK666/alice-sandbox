# engine/ —— 规则引擎

**零运行时依赖 · 纯函数 · 浏览器和 Node 跑同一份 · 给人读的**

一句话跑通：

```bash
npm install
./ci.sh                 # 类型 + 纪律 + 141 个测试 + 渲染冒烟 + golden 重放 + 整局冒烟 + 200 局批量
```

单独跑：

```bash
node engine/cli.ts --replay docs/data/demo-year1.golden.json --trace   # 示范局第一年逐笔
node engine/cli.ts --replay docs/data/demo-year1.golden.json --strict  # 严格档（权益 51 而非 53）
node engine/cli.ts --smoke                                            # 无头快进整局
node engine/cli.ts --batch 200 --seed 1                               # 批量跑局，调数值用
```

`--batch` 是数值平衡的仪表盘，输出**破产率 / 年末权益中位数 / 订单命中率**。
改一个 `rules.config.json` 里的数，一秒半就能看到六年后的后果。
当前读数与它的解读见 [09 号文档 §二](../docs/09-裁定与实现日志.md)。

---

## 目录即索引

`steps/` 下的**文件名逐字对应** `docs/data/rules.config.json` 的 `processFlow`（斜杠换成短横）。
`flow-consistency.test.ts` 会扫目录逐字比对 —— 少一个文件、改错一个字，CI 当场红。

| 文件 | 作用 |
|---|---|
| `types.ts` | 全部数据形状。**顶部三条禁令**（禁 Map/Set、禁数字 id 当对象键、禁 localeCompare）先读这里。事件带 `subject`（这一笔具体涉及哪个产品/原料/线位），盘面动画靠它定位格子 |
| `money.ts` | 分为单位的整数金额。**全项目仅此一处允许舍入** |
| `rng.ts` | sfc32 + cyrb128 + 预热 15 轮。RNG 状态住在 GameState 里 |
| `structure.ts` | D10 的「结构」：市场/产品/原料/线位/费用区/**报表科目名**。凡用到的地方都从这里遍历 |
| `rules.ts` | D10 的「参数」：读 rules.config.json，W→分、小数利率→整数分子分母，**带装载自检** |
| `session.ts` | 局配置：严格/宽松档、贷款下限、信息公开度、报表档位、dev 检查 |
| `flow.ts` | 流程表的位置代数。一年 101 步、六年 606 步压成一个单调整数 |
| `groups.ts` | D4 的六阶段分组。**从各步的 `meta.group` 算出来**，不是第二份表（M3 界面用它生成向导） |
| `dispatch.ts` | ★一批排队动作的下发顺序 + 跨组闸门。**单机热座与联机服务端共用同一份**（M5 R-35） |
| `state.ts` | 开局状态（现金 70W、本地市场准入、两张赠单） |
| `apply.ts` | ★唯一入口。自动步推进 + 不变量校验 + 讲师上帝模式 |
| `ledger.ts` | 科目流水 → 三张报表。**报表一律从事件日志算**，不从费用区算 |
| `invariants.ts` | 三条每步自检的恒等式 + deepFreeze |
| `snapshot.ts` | 规范化序列化 / 快照 / 沙箱 fork / 季内撤销栈 |
| `replay.ts` | 把 golden 当指令流重放（零 node 依赖，浏览器里也能跑回归） |
| `redact.ts` | ★**唯一出站遮蔽计算**。`viewFor()`（真人客户端，宽）+ `redactFor()`（机器人，窄）—— 后者由前者投影出来，一处计算两种形状（M5 R-36） |
|  | 密封由 `test/redact.test.ts`（手写几组）+ `test/redact.property.test.ts`（**要改哪些字段从 `Seat` 对象上现取**，M7 验收第 1 条）两条一起守 |
| `runner.ts` | 无头对局编排：六年全流程 + 订货会两轮 + 破产三级台阶 |
| `liquidate.ts` | D6 的清算梯度与高利贷（只产出动作，全部经 apply 落地） |
| `draft/pool.ts` | 订单池生成（04 §2-4） |
| `draft/meeting.ts` | 按格排序 + 蛇形轮次撮合 + 三级平手裁决（04 §2-5） |
| `draft/driver.ts` | ★同一场撮合的**可暂停**版本：真人一张一张挑。单机 / 联机 / 无头三条路径共用（M5 R-34） |
| `seats/advisor.ts` | D9/D14 的席位抽象。v1 只有 RuleBot；M7 的 AI 席位实现在 `server/llm/`，引擎只多了 `startDraft` 的一个可选 `prefs` 参数 |
| `seats/rule-bot.ts` | 规则机器人。**不用任何随机**，决策是观测的纯函数 |
| `cli.ts` | 无头入口。**引擎层唯一允许 import `node:` 的文件** |
| `steps/kit.ts` | 步函数的共用工具与统一形状 |
| `steps/index.ts` | 35 步的显式注册表 |

### 流程表 → 文件

- `steps/year-start/` —— 年初 8 步 `y1` … `y8`
- `steps/quarter/` —— 每季 22 步 `q01` … `q22`
- `steps/year-end/` —— 年末 5 步 `e1` … `e5`

每个步文件导出同一个形状：

```ts
export const meta: StepMeta = {
  step: 12, name: '按订单交货', phase: 'quarter',
  group: 4,                       // D4 的六阶段分组
  role: '物流总监', auto: false,   // auto = 进组时自动执行（D4）
  actions: ['deliverOrder'],      // 本步接受哪些动作类型
  doc: '02-核心玩法.md §3.6', source: 'S111 / S138',
};
export function run(seat, action, ctx): StepOutcome { … }
```

---

## 五条硬纪律（由 `ci.sh` 机器检查）

1. **禁 import 任何 `node:` 模块与任何 npm 包**（`cli.ts` 是唯一例外，见该文件顶部）
2. **禁小数字面量** —— 金额一律以「分」为单位的整数，1W = 100 分
3. **禁 `Math.random` / `Date.now` / `new Date(` / `performance.now` / `localeCompare` / `Intl.` / `toLocaleString`**
4. **禁 class / enum**（D8 定的语法子集：interface = struct、自由函数、switch、值语义）
5. **失败时 `apply()` 返回的 state 必须 `===` 传入的 state**（引用相等）

> 07 号文档给的是两条裸 `grep`。实测它们在本仓库会命中 50 多处**全是注释和文档引用**
> （`§3.2`、`doc: '02-核心玩法.md §3.6'`、「不用 localeCompare」这种反面说明），真实违规为 0。
> 一条永远是红的检查等于没有检查，所以改成 `tools/check-engine-discipline.mjs`：
> 先抹掉注释与字符串字面量再匹配，**但保留模板串里的 `${}` 表达式**
> （违规藏在里面照样要抓 —— 这一点是拿注入的假违规验证过的）。

---

## 三条每步自检的不变量

| # | 恒等式 | 抓什么 |
|---|---|---|
| ① | 资产 = 负债 + 所有者权益 | D10 裁定优先级第 1 条「不能凭空生钱」唯一的自动化防线 |
| ② | Σ 本步事件的 `cashDeltaFen` = 本步实际现金变动 | 科目流水漏记 —— 否则 D7 的报表展开会与盘面对不上 |
| ③ | 费用区 13 格 ≡ 本年该科目的事件累计 | 盘面与账本分叉。费用区是「显示」，日志是「事实」 |

另外三条（撤销可逆 / 快照往返 / 种子可复现）在 `test/` 里。

**不变量①是真的会响的**：`sellLine` 早期版本漏算了「未完工产线的在建工程」，
建一条自动线付 5W 再立刻变卖，5W 就凭空蒸发而没记成损失 ——
属性测试灌随机动作时当场抓住，见 `invariants.property.test.ts` 的回归用例。

---

## 数据流

```
docs/data/rules.config.json          ← 唯一数值来源（W、小数利率）
        │  rules.ts 编译 + 自检
        ▼
      Rules（分、整数分子/分母）
        │
Action ─┴─→ apply() ──→ steps/ ──→ StepOutcome{seat, events}
                            │
                            ├─→ GameState（不可变，每步新对象）
                            └─→ LedgerEvent[]（带科目标签）
                                        │
                                        ▼
                                   ledger.ts ──→ 三张报表 / 科目流水展开
```

**报表从日志算，不从费用区算** —— 因为年末第 5 步「结账」会把费用区清零收缴银行（S179），
而三张报表恰恰是结账**之后**才填的。日志不清零，是唯一在结账前后口径一致的来源。

---

## 已验证的事实（跑 `./ci.sh` 可复现）

- 示范局第一年现金链 **70 → 80 → 62 → 61 → 47 → 46 → 35 → 56** 逐笔对平（42 条核对）
- 年末 **资产 83 = 负债 30 + 权益 53**，利润表十行全部对上，净利 **−17**
- 第二年可贷额度 **53×3 − 30 = 129W**（S197）
- 加工费 = 空闲产线数 × 1W，四季全中 **0 / 2 / 2 / 4**（04 §2-12）
- 设备维护费 **11W = 1 + 2 + 2 + 6**
- 严格档（租赁线转产照收 2W）年末权益 **51**，与宽松档恰好差那一笔
- 单价公式独立复现 S027 订单登记表的 **P1×2 = 12W、P2×2 = 15W**
