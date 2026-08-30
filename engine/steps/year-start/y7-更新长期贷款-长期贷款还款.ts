// 年初第 7 步：更新长期贷款 / 长期贷款还款 —— 系统自动，到期则支出
//
// 盘面上长贷放在 FY1–FY5 五个格里，每年年初往前挪一格（S032）。挪出 FY1 即到期还本。
// 示范局：第一年年初借 5 年期 10W 放 FY5 → 第二年这一步 FY5→FY4，未到期，不还本。
//
// 所有贷款**不允许提前还款**（S030），所以本步是唯一的还本时点。
import { addCash, cashOnly, idle, ok, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Loan, Seat, StepEvent } from '../../types.ts';

export const meta: StepMeta = {
  step: 7,
  name: '更新长期贷款/长期贷款还款',
  phase: 'yearStart',
  group: 0,
  role: '财务总监',
  auto: true,
  actions: ['rollLongTermLoan'],
  doc: '02-核心玩法.md §五',
  source: 'image30 / S032',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  const events: StepEvent[] = [];
  const kept: Loan[] = [];
  let repaid = 0;
  let changed = false;

  for (const loan of seat.loans) {
    if (loan.kind !== 'long') {
      kept.push(loan);
      continue;
    }
    changed = true;
    const remaining = loan.remaining - 1;
    if (remaining > 0) {
      kept.push({ ...loan, remaining });
      continue;
    }
    // 挪出 FY1 → 到期还本
    repaid += loan.principalFen;
    events.push(
      cashOnly('长期负债', -loan.principalFen, -loan.principalFen, `长贷到期还本 ${fenToW(loan.principalFen)}W`, 'auto'),
    );
  }

  if (!changed) return idle(ctx, seat);
  const next: Seat = { ...addCash(seat, -repaid), loans: kept };
  return ok(ctx, next, events);
}
