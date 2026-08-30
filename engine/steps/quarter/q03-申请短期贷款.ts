// 季度第 3 步：申请短期贷款 —— 输入贷款数额并确认
//
// 每季度初可借，年利率 5%，1 年期（4 季）到期一次还本付息。
// 与长贷共用同一个额度：(长贷余额 + 短贷余额) ≤ 上年所有者权益 × 3。
import { addCash, cashOnly, fail, idle, ok, type StepContext, type StepMeta } from '../kit.ts';
import { availableCredit } from '../../ledger.ts';
import { fenToW, w } from '../../money.ts';
import type { Action, Loan, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 3,
  name: '申请短期贷款',
  phase: 'quarter',
  group: 1,
  role: '财务总监',
  auto: false,
  actions: ['applyShortTermLoan', 'applyOtherLoan'],
  doc: '02-核心玩法.md §五 / 04 §2-10',
  source: 'image30 / S030 / image6 的「其他贷款」区',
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

  // 「其他贷款」= D6 破产三级台阶的第二级：盘面 image6 有这块区但 PPT 全程没用过，
  // 04 §2-10 建议把它当高利贷（20% 年息、1 年期、**不占权益 3 倍额度**），
  // 只在队伍现金为负、面临破产时由裁判放款。D6 §6.1 决定启用，本步是它唯一的入口。
  const isOther = action.type === 'applyOtherLoan';
  if (isOther) {
    if (!ctx.rules.loans.otherLoans.enabled) return fail('OTHER_LOAN_DISABLED', '本局未启用「其他贷款」');
    if (seat.cashFen >= 0) {
      return fail('OTHER_LOAN_NOT_NEEDED', '「其他贷款」是破产边缘的救命通道，现金没有为负时不放款');
    }
    const loan: Loan = {
      id: ctx.nextEntityId,
      kind: 'other',
      principalFen: amountFen,
      rateNum: ctx.rules.loans.otherLoans.rate.num,
      rateDen: ctx.rules.loans.otherLoans.rate.den,
      remaining: ctx.rules.loans.otherLoans.termQuarters,
      takenYear: ctx.year,
      takenQuarter: ctx.quarter,
    };
    return ok(
      ctx,
      { ...addCash(seat, amountFen), loans: [...seat.loans, loan] },
      [cashOnly('其他负债', amountFen, amountFen, `裁判特批「其他贷款」${amountW}W（年息 20%，不占额度）`, 'auto')],
      { nextEntityId: ctx.nextEntityId + 1 },
    );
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
    kind: 'short',
    principalFen: amountFen,
    rateNum: ctx.rules.loans.shortTermRate.num,
    rateDen: ctx.rules.loans.shortTermRate.den,
    remaining: ctx.rules.loans.shortTermTermQuarters,
    takenYear: ctx.year,
    takenQuarter: ctx.quarter,
  };
  const next: Seat = { ...addCash(seat, amountFen), loans: [...seat.loans, loan] };

  return ok(
    ctx,
    next,
    [cashOnly('短期负债', amountFen, amountFen, `申请短贷 ${amountW}W（放 Q${ctx.quarter} 格）`)],
    { nextEntityId: ctx.nextEntityId + 1 },
  );
}
