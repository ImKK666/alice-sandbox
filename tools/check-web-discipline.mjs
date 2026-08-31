#!/usr/bin/env node
// tools/check-web-discipline.mjs —— 界面层与分层边界的机器检查
//
// 管十条。前两条就是 **M3 验收第 6 条**，⑤~⑧ 是 M5 加的，⑨ 是 M8 加的，⑩ 是第十轮加的：
//
//   ① `web/` 不 import 任何 `node:` 模块
//   ② `engine/` 不 import 任何 React
//   ③ 中文字面量只准出现在登记表里（D8 的文案表纪律）
//   ④ 动画层不 import 任何能改状态的东西（M4 验收第 3 条的结构性保证）
//   ⑤ `server/` 不 import React、不 import `web/`（分层是单向的）
//   ⑥ `server/protocol.ts` 不 import `node:`（它被界面也 import，要能进浏览器打包）
//   ⑦ 服务端只有 `clock.ts` 读系统时钟、只有 `ids.ts` 读随机源
//   ⑧ 联机客户端 `web/net/` 不 import 任何能改状态的东西（M5 验收第 1 条的结构性保证）
//   ⑨ 色值只准出现在 `web/styles.css` 的 `:root` 主题层里（M8 第一项交付）
//   ⑩ 新手引导 `web/tour/` 不 import 任何能改状态的东西（第十轮）
//
// ---------------------------------------------------------------------------
// 第 ⑦ 条：为什么系统时钟只准有一个入口
//
// 引擎禁 `Date.now()` 是为了可复现；服务端**必须**读时钟（订货会有硬倒计时）。
// 但读的地方只准有一个，理由是 **M5 验收第 5 条**：「解冻后倒计时从冻结点续算，
// **无人超时**」。集中之后，冻结可以实现成「时钟暂停」——
// 于是「所有倒计时停止」不是某段代码做到的，而是没有任何代码能不做到。
// 散开的话，冻结就只能是「每处判一下 if (frozen)」，而那是一个会漏的实现：
// 漏掉一处，那处倒计时在讲师讲解的三分钟里照常走完，学生被判超时 ——
// 而现象是「我明明没超时」，**最难在课堂上现场诊断**。
//
// ---------------------------------------------------------------------------
// 第 ⑧ 条：为什么「无失步」是一条 import 规则
//
// 失步的定义是「两端各自算，算出了不同的东西」。M5 验收第 1 条要的是「无失步」——
// 而 07 §状态管理 早就给了答案：**只渲染服务端确认的状态**。
// 所以这条不测「两端哈希相同」（那只能证明这一次相同），而是禁掉第二个计算者：
// 联机客户端拿不到 `apply()`，就**算不出**第二个状态。同 M4 守动画层那一招。
//
// ⚠️ `import type` 放行 —— 类型在构建时被完全抹掉，给不了你一个可调用的东西。
//
// ---------------------------------------------------------------------------
// 为什么第 ①② 条要单独有一道检查，而不是靠 tsconfig
//
// tsconfig 那道保险确实已经买好了：`tsconfig.web.json` 的 `"types": []` 让界面拿不到
// @types/node，`tsconfig.json` 的 `lib: ["es2023"]`（无 dom）让引擎碰不到 document。
// 但它们是**间接**的 —— 有人为了让一个报错消失，加一行 `/// <reference types="vite/client" />`
// 或往 types 里补个 "node"，保险就无声地没了，而 tsc 依然全绿。
//
// 这道检查直接说出那句话本身，改它就得先读懂它为什么在这儿。
// 这与 07 号文档把「引擎不 import node:」称为「跨运行时的免费保险」是同一个道理：
// 那张保险的受益人是将来的 QuickJS / 信创兜底，而受益人不在场，所以得有人替他盯着。
//
// ---------------------------------------------------------------------------
// 第 ④ 条：动画层禁止 import 任何能改状态的东西
//
// M4 验收第 3 条要求「动画播到一半强制 kill + snap，规范化状态与不播动画时**逐字节相同**」。
// 这条**没法在 Node 里跑出来**（要浏览器、要真的播一半打断），所以改成守住它的**成因**：
// 只要动画层拿不到任何能改状态的函数，它就不可能改到状态 —— 这比事后比对快照更硬，
// 因为后者只能证明「这一次没改」，前者证明「改不了」。
//
// ---------------------------------------------------------------------------
// 第 ③ 条的准确措辞：**中文字面量只准出现在「登记表」里**
//
// D8 的原话是「所有中文文案抽成一份文案表，不硬编码在界面里」，并给了现成的漂移例子 ——
// 费用区印的是『维修费』，综合费用表写的是『设备维护费』，其实是同一个格子。
//
// 但这个项目里的中文其实有**三种**，各有各的权威登记处，混在一起谈会出错：
//
//   ① 界面文案（按钮、提示、表头）   → `web/i18n/text.ts`
//   ② 规则词汇（科目名、费用格名）   → `engine/structure.ts` 的 ACCOUNT / EXPENSE
//   ③ 盘面词汇（94 个格位的名字）    → `web/board/board-layout.ts`
//
// 三者都是**登记表**：中文在里面各出现一次，别处一律引用。
// 所以规则不是「除了 i18n 都不许有中文」，而是「除了这三张表都不许有中文」——
// 把盘面格名搬进文案表不会更安全，只会把一份资产劈成两半。
//
// 检查方式：抹掉注释（注释里当然可以写中文），剩下的地方出现汉字就报。
// 这同时盖住了字符串字面量和 JSX 文本节点两种写法。

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const CJK = /[一-鿿㐀-䶿]/;

/**
 * 三张登记表，以及只在 Node 里跑、不进产物的测试。
 *
 * ⚠️ 这个名单**不是给「懒得抽文案」用的出口**。往里加一个文件之前先问：
 *    这个文件是不是某一类中文的唯一权威来源？不是就别加。
 */
const TEXT_EXEMPT = [
  /^web\/i18n\//, // ① 界面文案表
  /^web\/board\/board-layout\.ts$/, // ③ 盘面词汇：94 个格位的名字（② 在 engine/ 侧，本检查不扫）
  /^server\/text\.ts$/, // ④ 服务端文案表：控制台横幅 + 只有服务端会说的话
  /^web\/test\//, // 测试不进产物
  /^server\/test\//,
];

/**
 * 服务端那一半的登记表。
 *
 * `server/text.ts` 是**说给人听**的（启动横幅、排障提示）；
 * `server/llm/prompt.ts` 是**说给模型听**的（M7 新增的第五类）。
 * 两者分开不是洁癖：后者的好坏标准是模型命中率，会被反复调参，
 * 而前者是稳定的；混在一张表里，改 prompt 就要碰运维文案。
 */
const SERVER_TEXT_EXEMPT = [/^server\/text\.ts$/, /^server\/llm\/prompt\.ts$/];

/** 测试跑在 Node 上，import node: 是它的正常工作方式 */
const NODE_EXEMPT = [/^web\/test\//];

/**
 * 动画层：只准读，不准写。
 *
 * 这两个文件的职责是「把已经算完的 A→B 差演出来」，所以它们**不该认识**
 * `apply()`（提交动作）、`hotseat`（编排）、`state`（造局）里的任何东西。
 * 名单是白名单式的黑名单：列的是「一旦出现就说明分层破了」的模块。
 */
const ANIMATION_LAYER = [/^web\/board\/animate\.ts$/, /^web\/board\/routes\.ts$/];

/**
 * 联机客户端：只准渲染，不准算。
 *
 * M5 验收第 1 条「无失步」在这里不是一条断言，是一条 import 规则 ——
 * 拿不到 `apply()` 就算不出第二个状态，于是失步没有发生的余地。
 */
const NET_LAYER = [/^web\/net\//];

/**
 * 新手引导：只准量和画。
 *
 * 与动画层是同一条纪律，同一个理由。引导的铁律是「不替学生做任何一件游戏里的事」——
 * 而这条要是靠人自觉，第一个想「顺手帮他把 20 填进去」的人就会破掉它，
 * 并且**看起来还很贴心**。拿不到 apply/hotseat，就替不了。
 *
 * 替他填过的数，他下一季照样不会填 —— 那这个引导就白做了。
 */
const TOUR_LAYER = [/^web\/tour\//];

const MUTATORS = [
  /\/engine\/apply\.ts$/,
  /\/engine\/state\.ts$/,
  /\/engine\/runner\.ts$/,
  /\/state\/hotseat\.ts$/,
  /\/state\/draft-driver\.ts$/,
  /\/engine\/draft\/driver\.ts$/,
];

/**
 * 服务端里只准这两个文件碰「不确定的东西」。
 *
 * 时钟：见文件头第 ⑦ 条 —— 冻结要能实现成「时钟暂停」，前提是只有一处读时钟。
 * 随机：引擎的随机必须可复现（走 seed），令牌的随机必须不可预测（走 crypto）。
 * 两者混在一起会出「用 seedRng 生成 seatToken」这种看起来能跑的灾难，
 * 所以在**文件级别**把它们分开。
 */
const CLOCK_ONLY = /^server\/clock\.ts$/;
const RANDOM_ONLY = /^server\/ids\.ts$/;
const CLOCK_API = /\b(?:Date\.now|performance\.now|new\s+Date)\s*\(/;
const RANDOM_API = /\b(?:Math\.random|randomBytes|randomUUID|getRandomValues)\s*\(/;

function walk(dir, exts) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full, exts));
    else if (exts.some((e) => entry.endsWith(e))) out.push(full);
  }
  return out;
}

/**
 * `/` 是开始一个正则字面量，还是除号？
 *
 * 没有完整解析器就只能看**前一个非空白字符**：如果它是运算符、开括号、逗号、
 * 分号或行首，那么 `/` 开的是正则。这是各家 lexer 通用的启发式。
 *
 * 不判这一下会出一个很隐蔽的错：`/[",\r\n]/` 里的 `"` 会被当成字符串起点，
 * 扫描器一路吃到几十行之后的下一个引号，中间所有注释与字符串的边界全部错位 ——
 * 于是检查器要么漏报，要么把一堆注释报成违规。**是被这个坑抓到过才补的。**
 */
const REGEX_OK_KEYWORDS = new Set([
  'return', 'typeof', 'case', 'in', 'of', 'delete', 'void',
  'instanceof', 'do', 'else', 'yield', 'await', 'new',
]);

function regexAllowedAt(src, i) {
  let k = i - 1;
  while (k >= 0 && /\s/.test(src[k])) k--;
  if (k < 0) return true;
  if ('(,=:[!&|?{};+-*%~^<>'.includes(src[k])) return true;

  // ⚠️ 只看前一个字符是不够的，而漏掉的那一类恰好就是本文件注释里举的那个例子：
  //
  //     return /[",\r\n]/.test(text) ? … : text;
  //
  // `/` 前面是 `n`（`return` 的尾字母），按字符判会当成除号，
  // 于是里面那个 `"` 被当成字符串起点，扫描器一路吃到几十行之后 ——
  // 中间所有注释与字符串的边界全部错位。
  //
  // **这个坑是本检查器自己踩到的**：把第 ③ 条扩到 server/ 的那一刻，
  // `server/hub.ts` 里 `csvCell()` 后面那句 JSDoc 被报成了硬编码中文。
  // 所以再往前读一个词，认关键字。
  let end = k + 1;
  while (k >= 0 && /[A-Za-z_$]/.test(src[k])) k--;
  return REGEX_OK_KEYWORDS.has(src.slice(k + 1, end));
}

/** 只抹注释，**保留字符串** —— 第 ③ 条要抓的正是字符串里的中文 */
function stripComments(src) {
  const out = Array.from(src);
  const n = src.length;
  let i = 0;
  const blank = (from, to) => {
    for (let k = from; k < to && k < n; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '/' && c2 === '/') {
      let j = i;
      while (j < n && src[j] !== '\n') j++;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === '/' && c2 === '*') {
      let j = i + 2;
      while (j < n && !(src[j] === '*' && src[j + 1] === '/')) j++;
      blank(i, Math.min(j + 2, n));
      i = j + 2;
      continue;
    }
    if (c === '/' && regexAllowedAt(src, i)) {
      // 正则字面量：整段跳过（含字符类里的引号）
      let j = i + 1;
      let inClass = false;
      while (j < n) {
        const ch = src[j];
        if (ch === '\\') { j += 2; continue; }
        if (ch === '[') inClass = true;
        else if (ch === ']') inClass = false;
        else if (ch === '/' && !inClass) break;
        else if (ch === '\n') break; // 没闭合，多半判错了，交回主循环
        j++;
      }
      
      i = j + 1;
      continue;
    }
    // 字符串/模板：跳过内容但**不抹掉**，只是别让里面的 // 被当成注释开头
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < n && src[j] !== c) {
        if (src[j] === '\\') j++;
        j++;
      }
      i = j + 1;
      continue;
    }
    i++;
  }
  return out.join('');
}

const problems = [];
let scanned = 0;

// ------------------------------------------------- ⑨ 颜色只准出现在主题层里（M8）
//
// M8 的第一项交付是「CSS 变量主题层」。但「有一个 :root 块」不等于「有主题层」——
// 只要还有四十处写死的 `#4c9a5f`，改配色就仍然是一次全文搜索加人肉核对，
// 而漏掉的那一处**不会报错**，只会在投影仪上比旁边浅一点点。
//
// 所以这条和 D8 的文案表纪律是同一条，只是把「中文」换成「颜色」：
// **颜色在登记表里各出现一次，别处一律引用。**
//
// 只扫 `web/styles.css`。另外四个地方有各自的理由不受管（见该文件头部注释）：
// print.css 是纸和墨、check.html 不依赖构建、index.html 要在 bundle 之前有样式、
// icon.svg 压根不经过 CSS。
{
  const rel = 'web/styles.css';
  const src = readFileSync(rel, 'utf8');
  scanned++;
  // 注释里当然可以写色值（比如解释「这个绿是抄实体盘的」），先抹掉
  const code = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));

  // :root 块的范围。花括号在 CSS 里不嵌套（本文件没有 @media 包着 :root 的写法）
  const start = code.indexOf(':root');
  const end = start < 0 ? -1 : code.indexOf('}', start);
  const lineOf = (index) => code.slice(0, index).split('\n').length;
  const rootFrom = start < 0 ? 0 : lineOf(start);
  const rootTo = end < 0 ? 0 : lineOf(end);

  code.split('\n').forEach((line, idx) => {
    const no = idx + 1;
    if (no >= rootFrom && no <= rootTo) return; // 登记表本身
    // `:` 之后才算声明值 —— 这样 `#root { … }` 这类 id 选择器不会被误判成颜色
    if (/:[^;{}]*#[0-9a-fA-F]{3,8}\b/.test(line)) {
      problems.push(
        `${rel}:${no}  色值只准写在 :root 的主题层里，别处一律 var(--…)（M8 第一项交付）\n`
          + `      漏掉一处不会报错，只会在投影仪上比旁边浅一点点 —— 那是最没人愿意去查的一类问题\n`
          + `      ${line.trim()}`,
      );
    }
  });
}

// ---------------------------------------------------------------- ① web 不碰 node:
for (const file of walk('web', ['.ts', '.tsx']).sort()) {
  const rel = relative('.', file);
  const src = readFileSync(file, 'utf8');
  const lines = src.split('\n');
  scanned++;

  const nodeExempt = NODE_EXEMPT.some((re) => re.test(rel));
  const textExempt = TEXT_EXEMPT.some((re) => re.test(rel));
  const code = stripComments(src).split('\n');

  lines.forEach((raw, idx) => {
    const at = `${rel}:${idx + 1}`;
    const imp = /^\s*(?:import|export)[\s\S]*?from\s+['"]([^'"]+)['"]/.exec(raw);
    if (imp && imp[1].startsWith('node:') && !nodeExempt) {
      problems.push(
        `${at}  界面层禁止 import node: 模块（M3 验收第 6 条）\n      ${raw.trim()}`,
      );
    }
    if (imp && ANIMATION_LAYER.some((re) => re.test(rel)) && MUTATORS.some((m) => m.test(imp[1]))) {
      problems.push(
        `${at}  动画层禁止 import 能改状态的模块（M4 验收第 3 条：动画只演差，不改状态）\n      ${raw.trim()}`,
      );
    }
    if (!textExempt && CJK.test(code[idx] ?? '')) {
      problems.push(
        `${at}  中文文案必须进 web/i18n/text.ts，不硬编码在界面里（D8）\n      ${raw.trim()}`,
      );
    }
  });
}

// ---------------------------------------------------------------- ② engine 不碰 React
for (const file of walk('engine', ['.ts', '.tsx']).sort()) {
  const rel = relative('.', file);
  const src = readFileSync(file, 'utf8');
  scanned++;
  src.split('\n').forEach((raw, idx) => {
    const imp = /^\s*(?:import|export)[\s\S]*?from\s+['"]([^'"]+)['"]/.exec(raw);
    if (imp && /^react(-dom)?(\/|$)/.test(imp[1])) {
      problems.push(
        `${rel}:${idx + 1}  引擎层禁止 import React（M3 验收第 6 条：这条是 D8 分层是否成立的检验）\n      ${raw.trim()}`,
      );
    }
  });
}

// ------------------------------------------------- ⑤⑥⑦ server 的三条（M5）
for (const file of walk('server', ['.ts']).sort()) {
  const rel = relative('.', file);
  const src = readFileSync(file, 'utf8');
  const code = stripComments(src).split('\n');
  const isTest = /^server\/test\//.test(rel);
  scanned++;

  src.split('\n').forEach((raw, idx) => {
    const at = `${rel}:${idx + 1}`;
    const imp = /^\s*(?:import|export)[\s\S]*?from\s+['"]([^'"]+)['"]/.exec(raw);

    if (imp && /^react(-dom)?(\/|$)/.test(imp[1])) {
      problems.push(`${at}  服务端禁止 import React（分层是单向的：server 不认识 web）\n      ${raw.trim()}`);
    }
    if (imp && /(^|\/)web\//.test(imp[1]) && !isTest) {
      problems.push(
        `${at}  服务端禁止 import 界面层。要共用的东西下沉到 engine/ 或 server/protocol.ts\n      ${raw.trim()}`,
      );
    }
    // ⑥ protocol.ts 被界面也 import —— 有一个 node: 就打不了包
    if (imp && /^server\/protocol\.ts$/.test(rel) && imp[1].startsWith('node:')) {
      problems.push(`${at}  server/protocol.ts 是两端共用的线格式，禁止 import node: 模块\n      ${raw.trim()}`);
    }

    // ③（服务端这一半）中文只准出现在登记表里。
    //
    // 这条原来只扫 `web/`，服务端靠自觉 —— 而自觉在 M7 那天就不够了：
    // 接 LLM 要写一大堆**说给模型听的话**，它们既不是界面文案也不是运维话。
    // 与其让它们散在 `server/llm/` 各处，不如开第五张登记表并且真的扫。
    // 开工时全服务端只有 4 行不合规，说明这条纪律本来就在被遵守，只是没人守着。
    if (!isTest && !SERVER_TEXT_EXEMPT.some((re) => re.test(rel)) && CJK.test(code[idx] ?? '')) {
      problems.push(
        `${at}  中文必须进登记表：运维话进 server/text.ts，说给模型听的话进 server/llm/prompt.ts（D8）\n      ${raw.trim()}`,
      );
    }

    // ⑦ 系统时钟与随机源各只有一个入口
    const line = code[idx] ?? '';
    if (!isTest && !CLOCK_ONLY.test(rel) && CLOCK_API.test(line)) {
      problems.push(
        `${at}  服务端只有 server/clock.ts 可以读系统时钟。\n`
          + `      冻结实现成「时钟暂停」才有 M5 验收第 5 条的「解冻后无人超时」；\n`
          + `      时间散在各处读，冻结就只能靠一堆 if，而那是会漏的\n      ${raw.trim()}`,
      );
    }
    if (!isTest && !RANDOM_ONLY.test(rel) && RANDOM_API.test(line)) {
      problems.push(
        `${at}  服务端只有 server/ids.ts 可以读随机源。\n`
          + `      引擎的随机必须可复现（seed），令牌的随机必须不可预测（crypto），两者不能混\n      ${raw.trim()}`,
      );
    }
  });
}

// -------------------------------------------------- ⑧ 联机客户端只渲染，不算
for (const file of walk('web', ['.ts', '.tsx']).sort()) {
  const rel = relative('.', file);
  const isNet = NET_LAYER.some((re) => re.test(rel));
  const isTour = TOUR_LAYER.some((re) => re.test(rel));
  if (!isNet && !isTour) continue;
  const src = readFileSync(file, 'utf8');
  src.split('\n').forEach((raw, idx) => {
    // `import type` 放行：类型在构建时被完全抹掉，给不了你一个可调用的东西
    if (/^\s*(?:import|export)\s+type\b/.test(raw)) return;
    const imp = /^\s*(?:import|export)[\s\S]*?from\s+['"]([^'"]+)['"]/.exec(raw);
    if (!imp || !MUTATORS.some((m) => m.test(imp[1]))) return;
    problems.push(
      isNet
        ? `${rel}:${idx + 1}  联机客户端禁止 import 能改状态的模块。\n`
          + `      M5 验收第 1 条「无失步」的实现就是这一条：客户端拿不到 apply()，\n`
          + `      就算不出第二个状态 —— 失步不是被防住了，是没有发生的余地\n      ${raw.trim()}`
        : `${rel}:${idx + 1}  新手引导禁止 import 能改状态的模块。\n`
          + `      引导只准量一个盒子、画一层遮罩。它一旦能替学生填数、替学生提交，\n`
          + `      学生下一季照样不会填 —— 而那样的「贴心」看起来完全合理，所以只能靠这条挡\n      ${raw.trim()}`,
    );
  });
}

if (problems.length > 0) {
  console.error(`✗ 界面纪律检查未通过（扫描 ${scanned} 个文件，${problems.length} 处问题）：\n`);
  for (const p of problems) console.error(`  ${p}\n`);
  process.exit(1);
}
console.log(
  `✓ 分层纪律检查通过（${scanned} 个文件：web 不碰 node: · engine 不碰 React · server 不碰 web · `
    + `中文只在四张登记表里 · 色值只在主题层里 · 动画层与联机客户端与新手引导都改不了状态 · `
    + `系统时钟只有一个入口）`,
);
