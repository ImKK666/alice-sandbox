// 年初第 6 步：支付长贷利息 —— 系统自动，支出
//
// 长期贷款：年利率 10%，**年初付息、到期还本**（image30 + S030）。利息四舍五入（S030）。
// 利息走费用区「利息」格 → 利润表〈财务费用〉，**不进综合费用表**（D7 认知点 2）。
//
// 顺序很重要：本步排在第 8 步「申请长期贷款」**之前**。所以第一年年初申请的长贷，
// 第一年不付息，第二年才首次付息 —— 示范局正是如此（05 §2.2⑤：第二年 −1W = 10W×10%）。
// 这条验证了年初 8 步的顺序确实是有意义的，不是随便排的。
import { addCash, addExpense, idle, ok, payExpense, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW, rateToWholeW } from '../../money.ts';
import type { Action, Seat, StepEvent } from '../../types.ts';

export const meta: StepMeta = {
  step: 6,
  name: '支付长贷利息',
  phase: 'yearStart',
  group: 0,
  role: '财务总监',
  auto: true,
  actions: ['payLongTermInterest'],
  doc: '02-核心玩法.md §五',
  source: 'image30 / S030',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  const events: StepEvent[] = [];
  let next = seat;
  let total = 0;

  for (const loan of seat.loans) {
    if (loan.kind !== 'long') continue;
    const interest = rateToWholeW(loan.principalFen, { num: loan.rateNum, den: loan.rateDen });
    if (interest === 0) continue;
    total += interest;
    events.push(
      payExpense('利息', interest, `长贷 ${fenToW(loan.principalFen)}W 年息 ${fenToW(interest)}W`, 'auto'),
    );
  }

  if (total === 0) return idle(ctx, seat);
  next = addExpense(addCash(next, -total), '利息', total);
  return ok(ctx, next, events);
}
