// 年初第 8 步：申请长期贷款 —— 输入贷款数额并确认，收入
//
// 长期贷款：每年年初可借，年利率 10%，最多 5 年期（S030）。
// 总额度：(长贷余额 + 短贷余额) ≤ **上年**所有者权益 × 3，按余额算的滚动约束。
//
// 示范局校验（S197）：第一年末权益 53 → 53×3 = 159，已借 30（长贷 10 + 短贷 20）
//                     → 尚可贷 129W。
//
// 最小起借额是 04 §1-2 的裁定项（表图「不少于 10 的整数」vs 正文「≥1W 的整数」），
// 两处说的都是**下限**不是倍数 —— S030 自己的例题就用了 56W。取值走 session.loanMinAmountFen。
import { addCash, cashOnly, fail, idle, ok, type StepContext, type StepMeta } from '../kit.ts';
import { availableCredit } from '../../ledger.ts';
import { fenToW, w } from '../../money.ts';
import type { Action, Loan, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 8,
  name: '申请长期贷款',
  phase: 'yearStart',
  group: 0,
  role: '财务总监',
  auto: false,
  actions: ['applyLongTermLoan'],
  doc: '02-核心玩法.md §五',
  source: 'image30 / S030 / S197',
};

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  if (action === null) return idle(ctx, seat);

  const amountW = action.amount;
  if (amountW === undefined || !Number.isSafeInteger(amountW) || amountW <= 0) {
    return fail('BAD_ARGUMENT', `贷款额必须是正整数 W，收到 ${String(amountW)}`);
  }
  const amountFen = w(amountW);

  const min = ctx.session.loanMinAmountFen;
  if (amountFen < min) {
    return fail('LOAN_BELOW_MINIMUM', `每次贷款不得少于 ${fenToW(min)}W（04 §1-2），本次 ${amountW}W`);
  }

  const termYears = action.termYears ?? ctx.rules.loans.longTermMaxTermYears;
  if (!Number.isSafeInteger(termYears) || termYears < 1 || termYears > ctx.rules.loans.longTermMaxTermYears) {
    return fail('BAD_TERM', `长贷期限必须是 1~${ctx.rules.loans.longTermMaxTermYears} 年，收到 ${String(termYears)}`);
  }

  const available = availableCredit(seat, seat.priorYearEquityFen, ctx.rules);
  if (amountFen > available) {
    return fail(
      'CREDIT_LIMIT_EXCEEDED',
      `超出贷款额度：上年权益 ${fenToW(seat.priorYearEquityFen)}W × ${ctx.rules.loans.creditLimitMultiplier} ` +
        `减已借，尚可贷 ${fenToW(available)}W，本次申请 ${amountW}W`,
    );
  }

  const loan: Loan = {
    id: ctx.nextEntityId,
    kind: 'long',
    principalFen: amountFen,
    rateNum: ctx.rules.loans.longTermRate.num,
    rateDen: ctx.rules.loans.longTermRate.den,
    remaining: termYears,
    takenYear: ctx.year,
    takenQuarter: 0,
  };
  const next: Seat = { ...addCash(seat, amountFen), loans: [...seat.loans, loan] };

  return ok(
    ctx,
    next,
    [cashOnly('长期负债', amountFen, amountFen, `申请 ${termYears} 年期长贷 ${amountW}W（放 FY${termYears} 格）`)],
    { nextEntityId: ctx.nextEntityId + 1 },
  );
}
