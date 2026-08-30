// engine/invariants.ts —— 恒等式自检
//
// 07 号文档定的六条不变量里，下面这三条是**引擎内每步自检**的（dev 模式）；
// 另外三条（撤销可逆 / 快照往返 / 种子可复现）是测试层的，见 engine/test/。
//
//   ① 资产 = 负债 + 所有者权益
//      —— 唯一能自动抓住 D10 裁定优先级第 1 条「不能凭空生钱」的手段。
//         任何一步凭空造出或吞掉价值，这条当场就不平。
//   ② 现金守恒：Σ 本步事件的 cashDeltaFen === 本步现金变动
//      —— 保证 D7 的科目流水没有漏记，否则报表展开会与盘面对不上。
//   ③ 费用区 ≡ 日志：盘面费用区 13 格的筹码，逐格等于本年该科目的事件累计
//      —— 这条本方案新增。费用区是「显示」，日志是「事实」，两者一旦分叉，
//         D7 的「点开一行看它由哪些操作累加而来」就会骗人。

import { EXPENSE_ACCOUNTS } from './structure.ts';
import { balanceSheet, sumByAccount } from './ledger.ts';
import type { Rules } from './rules.ts';
import type { GameState, LedgerEvent, Seat } from './types.ts';

/** ① 资产 = 负债 + 所有者权益 */
export function checkBalanceSheet(seat: Seat, rules: Rules): string | null {
  const bs = balanceSheet(seat, rules);
  if (bs.totalAssetsFen !== bs.totalLiabilitiesAndEquityFen) {
    return (
      `席位 ${seat.id} 资产负债表不平：资产 ${bs.totalAssetsFen} 分 ≠ ` +
      `负债 ${bs.liabilitiesTotalFen} + 权益 ${bs.ownersEquityTotalFen} = ${bs.totalLiabilitiesAndEquityFen} 分`
    );
  }
  return null;
}

/** ② 现金守恒 */
export function checkCashConservation(
  cashBeforeFen: number,
  cashAfterFen: number,
  events: readonly { readonly cashDeltaFen: number }[],
): string | null {
  let sum = 0;
  for (const e of events) sum += e.cashDeltaFen;
  const actual = cashAfterFen - cashBeforeFen;
  if (sum !== actual) {
    return `现金守恒被破坏：事件累计 ${sum} 分，实际现金变动 ${actual} 分（差 ${actual - sum} 分）`;
  }
  return null;
}

/** ③ 费用区 ≡ 本年日志累计 */
export function checkExpenseZoneMatchesLog(state: GameState, seat: Seat): string | null {
  for (const cell of EXPENSE_ACCOUNTS) {
    const board = seat.expenseZoneFen[cell];
    const logged = sumByAccount(state, seat.id, state.year, cell);
    if (board !== logged) {
      return `席位 ${seat.id} 费用区「${cell}」与日志不一致：盘面 ${board} 分，日志 ${logged} 分`;
    }
  }
  return null;
}

/**
 * 每步跑一遍（dev 模式）。返回第一条被破坏的不变量，全部通过则 null。
 *
 * 不变量③在整局结束后不再检查：年末第 5 步结账把费用区清零收缴银行（S179），
 * 而日志不清零。平时这不成问题 —— 结账后位置立刻推进到下一年，
 * 「本年」的日志是空的，与清零后的费用区仍然相等；只有最后一年结账后停在 finished，
 * 才会出现「盘面已清、日志尚存」这个正常的终局状态。
 */
export function checkAll(state: GameState, rules: Rules): string | null {
  for (const seat of state.seats) {
    const a = checkBalanceSheet(seat, rules);
    if (a !== null) return a;
    if (state.phase !== 'finished') {
      const c = checkExpenseZoneMatchesLog(state, seat);
      if (c !== null) return c;
    }
  }
  return null;
}

/**
 * dev 模式无条件深冻结。
 *
 * 不可变状态最常见的静默 bug 是「就地改了数组里的一个元素」—— 不报错、测试也常测不到、
 * 几个季度后报表才对不平。ESM 是严格模式，冻结后误写会**直接抛
 * "Cannot assign to read only property"**，而不是静默失效（07 号文档 R9）。
 * 实测整局仅 0.044 ms 量级，dev 期无脑开。
 */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value as object)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

/** 供测试用：把一批事件按科目汇总，便于断言 */
export function totalCash(events: readonly LedgerEvent[]): number {
  let sum = 0;
  for (const e of events) sum += e.cashDeltaFen;
  return sum;
}
