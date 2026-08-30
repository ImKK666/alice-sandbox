// 季度第 20 步：季末收入合计
//
// 1.5 号裁定：image13 的完整版有第 20、21 步，S103/S106 的简化版从第 19 直接跳到第 22。
// **以 image13 为准** —— 因为第 22 步的对账公式 (1)+(20)−(21) 明确引用了这两步。
//
// 本步不改变任何状态，只是把本季全部**正向**现金事件加总，填在流程表上。
// 数字由 quarterCashTotals() 从事件日志现算 —— D7 已规定每笔现金流动都是带科目标签的事件，
// 所以这里不需要另存一个累加器（另存就会出现两份真相）。
import { ok, type StepContext, type StepMeta } from '../kit.ts';
import type { Action, GameState, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 20,
  name: '季末收入合计',
  phase: 'quarter',
  group: 6,
  role: '财务总监',
  auto: true,
  actions: [],
  doc: '04-规则补全与裁定.md §1-5',
  source: 'image13',
};

/** 本季的现金流入 (20) 与流出 (21)，单位分。流出取正数 */
export function quarterCashTotals(
  state: GameState,
  seatId: string,
  year: number,
  quarter: number,
): { inFen: number; outFen: number } {
  let inFen = 0;
  let outFen = 0;
  for (const e of state.log) {
    if (e.seatId !== seatId || e.year !== year || e.quarter !== quarter) continue;
    if (e.cashDeltaFen > 0) inFen += e.cashDeltaFen;
    else if (e.cashDeltaFen < 0) outFen -= e.cashDeltaFen;
  }
  return { inFen, outFen };
}

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  return ok(ctx, seat, []);
}
