// 季度第 19 步：应收款贴现 —— 「随时进行」，输入并确认。贴息 10%
//
// ✅ S151 原文：「这里贴 10 万，1 万的贴息」→ 贴 10W 得 9W，贴息 1W 进费用区「贴息」格。
// 贴息走利润表〈财务费用〉，**不进综合费用表**（D7 认知点 2）。
//
// **可以部分贴现**：示范局第一年 Q4 手上是订单②产生的 16W 应收款（账期 2Q），
// 只贴了其中 10W，剩 6W 留到到期 —— 所以贴现按金额切分，不必整笔。
//
// ⚖️ 从哪一格取（本轮补设，见裁定摘要）：**从账期最远的格子先取**。
//    理由是近期到期的钱马上就能拿全额，先贴远期在经济上才合理；
//    实体盘上玩家伸手去拿的也是最外侧那一格的筹码。
import { addCash, addExpense, cashOnly, fail, idle, nonCash, ok, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW, rateToWholeW, w } from '../../money.ts';
import type { Action, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 19,
  name: '应收款贴现',
  phase: 'quarter',
  group: 6,
  role: '财务总监',
  auto: false,
  actions: ['discountReceivable'],
  doc: '02-核心玩法.md §3.10',
  source: 'S151',
};

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  if (action === null) return idle(ctx, seat);

  const faceW = action.faceValue ?? action.amount;
  if (faceW === undefined || !Number.isSafeInteger(faceW) || faceW <= 0) {
    return fail('BAD_ARGUMENT', `贴现面额必须是正整数 W，收到 ${String(faceW)}`);
  }
  const faceFen = w(faceW);

  const total = seat.receivablesFen.reduce((a, b) => a + b, 0);
  if (faceFen > total) {
    return fail('NOT_ENOUGH_RECEIVABLE', `应收款只有 ${fenToW(total)}W，贴不了 ${faceW}W`);
  }
  if (faceFen < total && !ctx.rules.receivables.allowPartialDiscount) {
    return fail('PARTIAL_NOT_ALLOWED', '本局不允许部分贴现');
  }

  // 从账期最远的格子往回取
  const slots = [...seat.receivablesFen];
  let left = faceFen;
  for (let i = slots.length - 1; i >= 0 && left > 0; i--) {
    const available = slots[i] ?? 0;
    const take = available < left ? available : left;
    slots[i] = available - take;
    left -= take;
  }

  const fee = rateToWholeW(faceFen, ctx.rules.receivables.discountRate);
  const proceeds = faceFen - fee;

  let next: Seat = { ...addCash(seat, proceeds), receivablesFen: slots };
  next = addExpense(next, '贴息', fee);

  return ok(ctx, next, [
    cashOnly('应收款', -faceFen, proceeds, `应收款贴现 ${faceW}W，实得 ${fenToW(proceeds)}W`),
    nonCash('贴息', fee, `贴息 ${fenToW(fee)}W（S151）`, 'player'),
  ]);
}
