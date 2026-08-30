// web/components/money.ts —— 金额的显示与解析
//
// 07 号文档的目录写着「MoneyInput.tsx  分↔W 换算 + 千分位（**金额只在这里格式化**）」。
// 这条纪律和引擎那条「全项目仅 money.ts 允许舍入」是一对：
//
//     引擎只管算，一分不差；界面只管显示，一处格式化。
//
// 所以本文件不做任何算术判断，只做「分 → 人看的字符串」和「人输入的字符串 → 分」。
//
// ⚠️ 不用 toLocaleString。它的输出依赖运行时的 ICU 数据 ——
//    同一份状态在两台机器上会渲染出不同的字符串，而课堂上「你屏幕上是 1,234 我这是 1234」
//    这类分歧解释起来比 bug 还麻烦。千分位自己插，十行。

import { FEN_PER_W } from '../../engine/money.ts';

/**
 * 分 → W 的数值（可能带小数，因为单价允许半 W）。
 *
 * 名字刻意不叫 `fenToW` —— 引擎的 money.ts 里已经有一个同名函数，但它返回的是**字符串**。
 * 两个同名不同返回类型的函数同时出现在 import 列表里，迟早会有人拿错。
 */
export function wValue(fen: number): number {
  return fen / FEN_PER_W;
}

/** W → 分。输入必须是引擎能接受的整数分 */
export function wToFen(w: number): number {
  return Math.round(w * FEN_PER_W);
}

/** 千分位。自己插，不走 Intl */
function groupThousands(digits: string): string {
  let out = '';
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += ',';
    out += digits[i];
  }
  return out;
}

/**
 * 分 → 显示字符串（单位 W）。
 *
 * 单价允许带半 W（03 §188 的单价公式会产出 7.5），所以保留最多一位小数，
 * 但**整数就不显示小数点** —— 报表上一列 `12` 和 `12.0` 混排很难看，
 * 而这游戏 99% 的金额是整数 W。
 */
export function formatW(fen: number, options?: { readonly sign?: boolean; readonly grouping?: boolean }): string {
  const negative = fen < 0;
  const abs = negative ? -fen : fen;
  const whole = Math.floor(abs / FEN_PER_W);
  const rest = abs - whole * FEN_PER_W;

  let body = options?.grouping === false ? String(whole) : groupThousands(String(whole));
  if (rest !== 0) {
    // 唯一会出现的小数是半 W（单价公式 03 §188 会产出 7.5），即 rest === 50。
    // 但这里按两位小数通用处理并去掉尾随的 0，免得将来改了数值配置就渲染出错的字。
    const frac = String(rest).padStart(2, '0').replace(/0+$/, '');
    body += `.${frac}`;
  }

  if (negative) return `−${body}`; // U+2212 减号，比连字符窄一点但对齐更好
  if (options?.sign === true && fen > 0) return `+${body}`;
  return body;
}

/** 带单位的完整写法，用于正文而不是表格列 */
export function formatWUnit(fen: number): string {
  return `${formatW(fen)}W`;
}

/**
 * 人输入的 W 字符串 → 分。
 * 解析失败返回 null，让调用点决定怎么提示 —— 不在这里抛。
 */
export function parseW(text: string): number | null {
  const trimmed = text.trim().replace(/,/g, '').replace(/[−–—]/g, '-');
  if (trimmed === '' || trimmed === '-') return null;
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return null;
  const fen = value * FEN_PER_W;
  // 引擎只认整数分。0.005W 这类输入直接拒绝，而不是悄悄舍入 ——
  // 「悄悄舍入」正是 D10 裁定优先级第 1 条要防的那类静默出错。
  if (!Number.isInteger(fen)) return null;
  return fen;
}
