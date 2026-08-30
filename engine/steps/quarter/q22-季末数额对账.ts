// 季度第 22 步：季末数额对账 —— `(1) + (20) − (21)`，必须与实际现金相符
//
// 这是流程表自带的一道校验，也是引擎的不变量②（现金守恒）在季度尺度上的体现：
//   季初余额 + 本季收入合计 − 本季支出合计 === 季末实际现金
//
// 对不上就是引擎 bug（不是玩家操作失误），所以这里返回的是硬失败而不是提示。
// D7 的「关键填空」档正是让学生手填这一格，填对才能过季。
import { fail, ok, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import { quarterCashTotals } from './q20-季末收入合计.ts';
import type { Action, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 22,
  name: '季末数额对账',
  phase: 'quarter',
  group: 6,
  role: '总裁',
  auto: true,
  actions: [],
  doc: '02-核心玩法.md §三',
  source: 'image13',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  const { inFen, outFen } = quarterCashTotals(ctx.state, seat.id, ctx.year, ctx.quarter);
  const expected = seat.quarterOpeningCashFen + inFen - outFen;
  if (expected !== seat.cashFen) {
    return fail(
      'QUARTER_RECONCILE_FAILED',
      `第 ${ctx.year} 年 Q${ctx.quarter} 对账不平：` +
        `期初 ${fenToW(seat.quarterOpeningCashFen)} + 收入 ${fenToW(inFen)} − 支出 ${fenToW(outFen)} = ${fenToW(expected)}W，` +
        `实际现金 ${fenToW(seat.cashFen)}W`,
    );
  }
  return ok(ctx, seat, []);
}
