// 季度第 2 步：更新短期贷款 / 短期贷款还本付息 —— 系统自动
//
// 盘面上短贷放在 Q1–Q4 四个格里，每季往前挪一格（「空桶往前挪一格」）。
// 短期贷款：年利率 5%，1 年期（4 季），**到期一次还本付息**（image30）。
// 利息四舍五入（S030），走费用区「利息」格 → 利润表〈财务费用〉。
//
// 示范局第一年 Q2 借的 20W 短贷，到第二年 Q2 才到期，所以第一年末它仍在负债表上。
import { addCash, addExpense, cashOnly, idle, ok, payExpense, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW, rateToWholeW } from '../../money.ts';
import type { Action, Loan, Seat, StepEvent } from '../../types.ts';

export const meta: StepMeta = {
  step: 2,
  name: '更新短期贷款/短期贷款还本付息',
  phase: 'quarter',
  group: 1,
  role: '财务总监',
  auto: true,
  actions: [],
  doc: '02-核心玩法.md §五',
  source: 'image30 / S030',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  const events: StepEvent[] = [];
  const kept: Loan[] = [];
  let principalOut = 0;
  let interestOut = 0;
  let changed = false;

  for (const loan of seat.loans) {
    if (loan.kind !== 'short' && loan.kind !== 'other') {
      kept.push(loan);
      continue;
    }
    changed = true;
    const remaining = loan.remaining - 1;
    if (remaining > 0) {
      kept.push({ ...loan, remaining });
      continue;
    }
    // 挪出最后一格 → 到期，一次还本付息
    const interest = rateToWholeW(loan.principalFen, { num: loan.rateNum, den: loan.rateDen });
    principalOut += loan.principalFen;
    interestOut += interest;
    const label = loan.kind === 'short' ? '短贷' : '其他贷款';
    const account = loan.kind === 'short' ? '短期负债' : '其他负债';
    events.push(
      cashOnly(account, -loan.principalFen, -loan.principalFen, `${label}到期还本 ${fenToW(loan.principalFen)}W`, 'auto'),
    );
    if (interest !== 0) {
      events.push(payExpense('利息', interest, `${label} ${fenToW(loan.principalFen)}W 利息 ${fenToW(interest)}W`, 'auto'));
    }
  }

  if (!changed) return idle(ctx, seat);
  let next = addCash(seat, -(principalOut + interestOut));
  if (interestOut !== 0) next = addExpense(next, '利息', interestOut);
  return ok(ctx, { ...next, loans: kept }, events);
}
