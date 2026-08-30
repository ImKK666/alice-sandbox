// 年末第 1 步：缴纳违约订单罚款
//
// ⚙️ 04 §2-2 的补设：罚款 = 订单总价 × **20%**，订单**作废**（不确认收入，产品留在库里）。
//    判定：订单的「最晚交货期」季度结束仍未交货。
//
// 理由：20% 要足够痛（劝阻乱接单）但不至于一单毁全局。以赠单② 16W 为例，罚 3.2W ≈ 一年管理费。
// 可调方向：想更凶险提到 30%；想让新手局宽容可改成「罚 10% + 订单顺延到下一年」。
import { addCash, addExpense, idle, ok, payExpense, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW, rateToWholeW } from '../../money.ts';
import type { Action, Order, Seat, StepEvent } from '../../types.ts';

export const meta: StepMeta = {
  step: 1,
  name: '缴纳违约订单罚款',
  phase: 'yearEnd',
  group: 0,
  role: '营销总监',
  auto: true,
  actions: ['payOrderDefaultPenalty'],
  doc: '04-规则补全与裁定.md §2-2',
  source: 'image13（比例为补设）',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  const events: StepEvent[] = [];
  const orders: Order[] = [];
  let penalty = 0;

  for (const o of seat.orders) {
    const overdue = o.year <= ctx.year && o.deliveredQuarter === 0 && !o.defaulted;
    if (!overdue) {
      orders.push(o);
      continue;
    }
    const fine = rateToWholeW(o.totalPriceFen, ctx.rules.penalties.orderDefaultRate);
    penalty += fine;
    orders.push({ ...o, defaulted: ctx.rules.penalties.voidsOrder });
    events.push(
      payExpense(
        '其他',
        fine,
        `订单 #${o.id}（${o.product}×${o.qty}，${fenToW(o.totalPriceFen)}W）逾期未交，罚款 ${fenToW(fine)}W`,
        'auto',
      ),
    );
  }

  if (penalty === 0) return idle(ctx, seat);
  const next: Seat = { ...addExpense(addCash(seat, -penalty), '其他', penalty), orders };
  return ok(ctx, next, events);
}
