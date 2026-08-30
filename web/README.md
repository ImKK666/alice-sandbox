# web/ —— 界面层

**消耗品 · AI 写 · 坏了重写**（D8）

跑起来：

```bash
npm run dev                       # 单机热座：浏览器里直接跑引擎，零服务端零网络
npm run build && npm run serve    # 联机课堂：同进程 serve 前端 + API
./ci.sh                           # 全量检查，界面部分是第 2/3/5/8 步
```

**两个模式，一套组件**（M5）。向导 / 报表 / 盘面 / 面板全部共用，差别只在
「提交之后由谁执行」：单机在本机跑 `apply()`，联机发一个 POST。
单机那条**原样保留** —— 它就是 07 号文档说的「网络挂了退回单机热座」这张课堂保险。

---

## 这一层做什么，不做什么

**做**：把引擎的状态渲染出来，把玩家的点击拼成 `Action` 交给引擎。

**不做**：任何规则判断。合法性、金额、顺序全部由引擎说了算 ——
界面连「现金够不够」都不拦，因为 D6 定的是「放行 + 提示」不是「拦」。
界面里出现一句 `if (cash < price)` 就意味着规则有了第二个实现，而两份实现必然发散。

唯一的例外是 `state/hotseat.ts` 里那道 `undispatchable()` 闸 —— 它判的不是规则，
是「这个动作现在下发会被引擎匹配到错误的位置」，属于协议层。

---

## 目录即索引

| 位置 | 作用 |
|---|---|
| `main.tsx` | 挂载。唯一碰 `document` 的地方 |
| `App.tsx` | 外壳：开局设置 → 对局（五个页签）→ 终局。订货会的闸门也在这里 |
| `i18n/text.ts` | ★**全部界面文案**。别处出现一个汉字字面量，`ci.sh` 当场红（D8） |
| `state/hotseat.ts` | ★热座编排。**排队 → 按流程表步号排序 → 依次下发**，见下 |
| `state/draft-driver.ts` | 订货会的逐次挑单。把 `runSelection()` 的循环拆成可暂停的状态机 |
| `wizard/Wizard.tsx` | D4 六阶段向导。分组来自 `engine/groups.ts`，**这里没有第二份分组表** |
| `wizard/panels.tsx` | 每个决策步一个表单 |
| `wizard/registry.ts` | 面板登记表（纯 TS，不含 JSX）。测试拿它跟 `steps/*.ts` 的 meta 逐条比对 |
| `meeting/Meeting.tsx` | 订货会两轮制 + 密封幕布 |
| `reports/model.ts` | 三张报表的行模型与判错。D7 三档只差一个 `tier` 字段 |
| `reports/Reports.tsx` | 报表 + 科目流水展开 + 打印 + CSV 导出 |
| `reports/review-card.ts` | ★**年末复盘卡**（M8）：利润桥 + 现金桥 + 全年最低点 + 几句诊断。**纯从科目流水算**，见下 |
| `reports/ReviewCard.tsx` | 复盘卡的排版。它是**要打印发下去**的，所以轻重不靠颜色 |
| `board/board-layout.ts` | ★**94 个格位的坐标表**。规则资产，不是界面代码 —— 换配色换框架都不动它 |
| `board/board-values.ts` | 格位取值：几何在上表、状态在引擎，这里是接线 |
| `board/Board.tsx` | 盘面：94 个 CSS 绝对定位的 DOM 格 + 数字 + 高亮 + 回放 |
| `board/routes.ts` | ★事件类型 → `[起始格位, 目标格位]`。靠 `account` + `subject` 定位 |
| `board/animate.ts` | ★View Transitions 状态差 + WAAPI 筹码飞行。**不 import 任何能改状态的东西** |
| `board/pieces.tsx` | 三种实体件：筹码堆 `<Chips>` / 资格牌 `<FlipCard>` / 贷款桶 `<Barrel>` |
| `board/Spike.tsx` | M4 第 1 天的验证页（已完成使命，答案是「有」，动画照做） |
| `net/client.ts` | 联机传输：EventSource 下行 + POST 上行 + `?poll=1` 降级 |
| `net/store.ts` | ★服务端视图 → 界面形状。**不 import `apply`** —— 见下第 5 条 |
| `net/Online.tsx` | 联机外壳：冻结遮罩 / 组屏障提示 / 联机订货会 |
| `net/Host.tsx` | 讲师控台（联机）。第一个按钮是全局冻结 |
| `net/Join.tsx` | 进场页。**永远显示「我是谁 / 换个身份」**（还原卡会抹掉 localStorage） |
| `instructor/Console.tsx` | 讲师控台 = 局配置的编辑器（06 号文档识别出的那个模式） |
| `components/money.ts` | ★**金额只在这里格式化**。不走 `toLocaleString`，千分位自己插 |
| `components/MoneyInput.tsx` | 分 ↔ W 换算。**拒绝而不是悄悄舍入** |
| `export/csv.ts` | CSV + UTF-8 BOM。首三字节 EF BB BF 有测试守着 |
| `styles.css` | ★**主题层**。色值只准写在 `:root` 里，`ci.sh` 第 ⑨ 条按这条扫（M8） |
| `print.css` | `@page A4` / 正文宋体 10pt / 表头跨页重复 / `print-color-adjust` 写在 `.print-root` |
| `check.html` | 纯 HTML 自检页，不依赖 React 与构建。**带去机房开这一页** |

---

## 一条纪律解释：为什么要「排队」而不是点一下发一个

引擎按**步**推进，D4 的界面按**组**操作。`apply()` 的契约是
「动作声明自己属于第几步，引擎把光标推到那一步的前一格」，而光标**只进不退**。

所以点一下发一个会出这个后果：光标已经在第 8 步，再提交一个第 5 步的动作，
`locate()` 往前扫，把它匹配到**下一季**的第 5 步 —— 不报错，只是悄悄做错。
M2 时六个席位就是这么各自错开了一年。

界面因此收集一批排队动作，提交时按步号排序后依次下发：

```
「随时进行」的 9/17/18/19  →  其余按步号升序  →  同一步内按席位顺序
```

于是「组内自由」在界面上成立，而引擎看到的永远是流程序。
见 `state/hotseat.ts` 的 `dispatchOrder()`，测试在 `test/hotseat.test.ts`。

---

## 复盘卡的「计划」从哪来（M8）

D3 验收标准第 2 条是「学生**说得出**自己为什么亏钱」。三张报表回答不了「为什么」——
它们给的是**结果的快照**，而「为什么」要的是这一年发生了什么。

年初第 2 步「新年度规划会议」在实体沙盘里是**在白纸上做预算**（S198），
引擎那一步是 `idle`。所以系统里没有一份「玩家填的计划」，而复盘卡也**不去补一个输入框**：

```
计划 = 你在年初已经用真金白银押下去的（接单 = 承诺交货 · 广告费 · 长贷）
实际 = 年末这些承诺兑现了多少
```

理由两条。一是加字段要动 `GameState`，当场破掉 M8 验收第 1 条「视觉改动只动 web/」；
二是换来的还是一份**玩家自己填的、可以随便填的**数字 ——
复盘课上「我本来打算……」恰恰是最没有用的一句话，
「你接了 8 张单只交出去 5 张」才是能往下追的那一句。

卡上没有一个数字是「另算的」，两条恒等式钉着：

```
期初现金 + Σ流入 − Σ流出 = 期末现金     ← 引擎不变量②的逐年切片
期初权益 + 年度净利       = 期末权益     ← 权益只由损益变动
```

---

## 分层边界（M3 验收第 6 条，由 `ci.sh` 机器检查）

1. **`web/` 不 import 任何 `node:` 模块**（`web/test/` 例外，它本来就跑在 Node 上）
2. **`engine/` 不 import 任何 React**
3. **中文字面量只准出现在四张登记表里**：`i18n/text.ts`（界面文案）、
   `engine/structure.ts` 的 `ACCOUNT`/`EXPENSE`（规则词汇）、`board/board-layout.ts`（盘面词汇）、
   `server/text.ts`（只有服务端会说的话）。
   别处一律引用 —— D8 举的漂移例子就是「维修费 vs 设备维护费」，两个词各有各的正确位置
4. **动画层不 import 任何能改状态的模块**。M4 验收要求「动画播到一半打断，状态逐字节相同」，
   而那条在 Node 里跑不出来 —— 所以守它的成因：拿不到能改状态的函数，就改不到状态
5. **联机客户端 `web/net/` 不 import 任何能改状态的模块**（M5）。
   M5 验收第 1 条要「无失步」—— 而失步的定义是「两端各自算，算出了不同的东西」。
   客户端拿不到 `apply()` 就**算不出**第二个状态：失步不是被防住了，是没有发生的余地。
   `import type` 放行 —— 类型在构建时被抹掉，给不了你一个可调用的东西
6. **`server/` 不 import React、不 import `web/`**；`server/protocol.ts` 不 import `node:`
   （它被界面也 import，要能进浏览器打包）
7. **服务端只有 `clock.ts` 读系统时钟、只有 `ids.ts` 读随机源**。理由见 `server/README.md`
8. **色值只准出现在 `styles.css` 的 `:root` 主题层里**（M8）。与第 3 条是同一条纪律，
   只是把「中文」换成「颜色」：写死一处不会报错，只会在投影仪上比旁边浅一点点 ——
   那是最难被发现、也最没人愿意去查的一类问题。
   `print.css` / `check.html` / `index.html` / `icon.svg` 四个地方不受管，理由写在 `styles.css` 头部

前几条 tsconfig 已经间接买好了保险（界面的 `types` 是空的、引擎与服务端的 `lib` 没有 `dom`），
但那是间接的 —— 有人为了消掉一个报错补一行 `/// <reference types="vite/client" />`，
保险就无声地没了而 tsc 依然全绿。所以 `tools/check-web-discipline.mjs` 把那些话直接说出来。

**每一条都用注入的假违规验证过会红。**

---

## 测试覆盖到哪、没覆盖到哪

| 测的 | 怎么测 |
|---|---|
| 六年 606 步无死路 | `test/hotseat.test.ts` 用界面**自己的管线**跑完整局，逐组断言光标必须前进 |
| 每个决策步都有入口 | `test/wizard-coverage.test.ts` 拿 `steps/*.ts` 的 meta 逐条比对登记表 |
| 订货会真人版 == 无头版 | `test/draft.test.ts` 逐条对齐两条路径的中奖名单 |
| 报表三档与判错 | `test/reports.test.ts`，用 golden 重放出来的真实状态 |
| CSV 首三字节 | `test/csv.test.ts` |
| **复盘卡没有另起一套账** | `test/review-card.test.ts`：六年整局 × 每席位 × 每一年验两条恒等式，末年再与引擎对一次锚 |
| 组件首屏渲得出来 | `tools/render-smoke.mjs`（`node --test` 跑不了 `.tsx`，用 vite 的 SSR 加载器补的） |
| 94 个格位与 01 号文档对得上 | `test/board-layout.test.ts`，另含「两两不重叠」——半格的偏移只有肉眼看得出来 |
| 筹码流与 golden 现金链对平 | `test/routes.test.ts`：`Σ(飞进现金库) − Σ(飞出现金库) === 现金实际变动` |
| 联机的七条验收 | `server/test/e2e.test.ts`：真 HTTP + 真 SSE + 真 `kill -9` |

**没测的**：点击交互、CSS 效果、打印排版。前者要 jsdom（不值得多一个依赖），
后两者要真机 —— 但**不是某一个特定系统**：07 号文档写的「必须在真 Windows 上验」
是当时假定的教室环境，使用者已确认实际是 macOS（09 号文档 R-54）。
准确的说法是「在学生真正会用的那台机器上验」，而 `check.html` 现在报的是
**三条字体栈各自实际落在了哪个字体上**，两种系统同一套判据。
