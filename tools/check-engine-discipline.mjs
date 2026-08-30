#!/usr/bin/env node
// tools/check-engine-discipline.mjs —— 引擎层的机器检查
//
// 07 号文档给的是两条裸 grep：
//     grep -rnE 'Math\.random|Date\.now|new Date\(|performance\.now|localeCompare|Intl\.|toLocaleString' engine/
//     grep -rnE '[0-9]+\.[0-9]' engine/
//
// 实测这两条在本仓库上会命中 50 多处**全是注释和文档引用**（`§3.2`、`doc: '02-核心玩法.md §3.6'`、
// 「不用 localeCompare」这种反面说明），真实违规为 0。
// 一条永远是红的检查等于没有检查 —— 迟早被人注释掉。
//
// 所以这里先把注释和字符串字面量抹掉再匹配，只看**真正会执行的代码**。
// 模板字符串里的 ${} 表达式**保留**（那是代码，违规藏在里面照样要抓）。

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ENGINE = 'engine';

/** 入口文件，允许 import node: —— 见 engine/cli.ts 顶部说明 */
const ENTRY_POINTS = new Set(['engine/cli.ts']);

/**
 * 入口文件额外放行的 API。
 *
 * 只有 Date.now 一个，而且只用于「批量跑局跑了多少毫秒」这种终端输出。
 * 禁系统时间的理由是「同一份日志两次重放会不一样」——
 * 而 cli.ts 里这个读数既不进状态也不进事件日志，只往 stdout 打一行，风险为零。
 * 放行范围写死在这里，而不是给整个文件开口子。
 */
const ENTRY_ALLOWED = new Set(['Date.now']);

const BANNED_APIS = [
  { name: 'Math.random', re: /\bMath\.random\b/, why: '随机必须走注入的 seed（engine/rng.ts），否则回放与沙箱全部失效' },
  { name: 'Date.now', re: /\bDate\.now\b/, why: '引擎不碰系统时间，否则同一份日志两次重放会不一样' },
  { re: /\bnew\s+Date\s*\(/, why: '引擎不碰系统时间' },
  { re: /\bperformance\.now\b/, why: '引擎不碰系统时间' },
  { re: /\.localeCompare\s*\(/, why: '排序结果依赖运行时 ICU 数据，跨机器不一致；用码位序' },
  { re: /\bIntl\./, why: '格式化依赖运行时 ICU 数据；格式化归界面层' },
  { re: /\.toLocaleString\s*\(/, why: '同上' },
  { re: /\bclass\s+[A-Za-z_$]/, why: 'D8 定的语法子集：无 class' },
  { re: /\benum\s+[A-Za-z_$]/, why: 'D8 定的语法子集：无 enum（也不可 type-strip）' },
];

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
function regexAllowedAt(src, i) {
  let k = i - 1;
  while (k >= 0 && /\s/.test(src[k])) k--;
  if (k < 0) return true;
  return '(,=:[!&|?{};+-*%~^<>'.includes(src[k]);
}

/** 把注释与字符串字面量替换成等长空白，保留行列位置与模板里的 ${} 表达式 */
function stripNonCode(src) {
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
      blank(i, Math.min(j + 1, n));
      i = j + 1;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== c) {
        if (src[j] === '\\') j++;
        j++;
      }
      blank(i + 1, j);
      i = j + 1;
      continue;
    }
    if (c === '`') {
      // 模板字符串：抹掉文本部分，保留 ${ } 里的表达式
      let j = i + 1;
      let textStart = j;
      while (j < n) {
        if (src[j] === '\\') {
          j += 2;
          continue;
        }
        if (src[j] === '`') {
          blank(textStart, j);
          j++;
          break;
        }
        if (src[j] === '$' && src[j + 1] === '{') {
          blank(textStart, j);
          // 跳过表达式（保留原样），处理花括号配对
          let depth = 1;
          j += 2;
          while (j < n && depth > 0) {
            if (src[j] === '{') depth++;
            else if (src[j] === '}') depth--;
            else if (src[j] === '`') {
              // 嵌套模板，交回外层循环处理会太复杂 —— 直接找配对反引号
              let k = j + 1;
              while (k < n && src[k] !== '`') {
                if (src[k] === '\\') k++;
                k++;
              }
              blank(j + 1, k);
              j = k;
            }
            j++;
          }
          textStart = j;
          continue;
        }
        j++;
      }
      i = j;
      continue;
    }
    i++;
  }
  return out.join('');
}

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else if (entry.endsWith('.ts')) files.push(full);
  }
  return files;
}

const problems = [];
const files = walk(ENGINE).sort();
let scanned = 0;

for (const file of files) {
  const rel = relative('.', file);
  const isTest = rel.startsWith(`${ENGINE}/test/`);
  const isEntry = ENTRY_POINTS.has(rel);
  const src = readFileSync(file, 'utf8');
  const code = stripNonCode(src);
  const lines = code.split('\n');
  const rawLines = src.split('\n');
  scanned++;

  lines.forEach((line, idx) => {
    const at = `${rel}:${idx + 1}`;
    const raw = (rawLines[idx] ?? '').trim();

    if (!isTest) {
      for (const b of BANNED_APIS) {
        if (isEntry && b.name !== undefined && ENTRY_ALLOWED.has(b.name)) continue;
        if (b.re.test(line)) problems.push(`${at}  禁用 API —— ${b.why}\n      ${raw}`);
      }
      // 金额一律以「分」为单位的整数，引擎里不该出现小数字面量
      if (/(^|[^\w.])\d+\.\d/.test(line)) {
        problems.push(`${at}  小数字面量 —— 金额一律用整数「分」，1W = 100 分\n      ${raw}`);
      }
    }

    // 依赖纪律：引擎层零运行时依赖
    const imp = /^\s*(?:import|export)[\s\S]*?from\s+['"]([^'"]+)['"]/.exec(rawLines[idx] ?? '');
    if (imp) {
      const spec = imp[1];
      const bare = !spec.startsWith('.') && !spec.startsWith('/');
      if (bare && spec.startsWith('node:') && !isEntry && !isTest) {
        problems.push(`${at}  引擎层禁止 import node: 模块（cli.ts 是唯一例外）\n      ${raw}`);
      } else if (bare && !spec.startsWith('node:') && !isTest) {
        problems.push(`${at}  引擎层零运行时依赖，不得 import npm 包\n      ${raw}`);
      }
    }
  });
}

if (problems.length > 0) {
  console.error(`✗ 引擎纪律检查未通过（扫描 ${scanned} 个文件，${problems.length} 处问题）：\n`);
  for (const p of problems) console.error(`  ${p}\n`);
  process.exit(1);
}
console.log(`✓ 引擎纪律检查通过（${scanned} 个文件：无禁用 API、无小数字面量、无 node:/npm 依赖）`);
