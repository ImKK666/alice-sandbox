// 年初第 5 步：支付应付税 —— 系统自动，支出
//
// 04 §2-1：所得税在**年末结账**时计提、挂「应交所得税」，次年年初这一步才真正付现。
// 所以这里只是清偿一笔已经确认过的负债，**不再计入费用** —— 费用早在去年计提时就记过了。
// 示范局第一年亏损 −17W，所以第二年这一步是 0（S191「要不要支付税呢？」答案为 0）。
import { addCash, cashOnly, idle, ok, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 5,
  name: '支付应付税',
  phase: 'yearStart',
  group: 0,
  role: '财务总监',
  auto: true,
  actions: ['payIncomeTax'],
  doc: '04-规则补全与裁定.md §2-1',
  source: 'image13 / S191',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  const due = seat.taxPayableFen;
  if (due === 0) return idle(ctx, seat);

  const paid: Seat = { ...addCash(seat, -due), taxPayableFen: 0 };
  return ok(ctx, paid, [
    cashOnly('应交所得税', -due, -due, `缴纳上年应交所得税 ${fenToW(due)}W`, 'auto'),
  ]);
}
