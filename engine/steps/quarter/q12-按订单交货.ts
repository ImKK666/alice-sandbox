// 季度第 12 步：按订单交货 —— 选择交货订单确认，产生应收款
//
// 把订单卡和对应数量的产品交到裁判处（S111 / S138）。交货后按订单的**账期**产生应收款：
// 账期 1Q 就放「应收款一期」格，账期 2Q 放「二期」格，此后每季往前挪一格（第 11 步）。
//
// 收入与直接成本在**交货**这一刻配比确认，不是收现时 —— 这是权责发生制，
// 也是 D7 手填档要学生看懂的地方：利润表上的销售收入 22W 与资产负债表上的现金对不上，
// 差额就在应收款里。
import { fail, idle, nonCash, ok, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Seat, StepEvent } from '../../types.ts';

export const meta: StepMeta = {
  step: 12,
  name: '按订单交货',
  phase: 'quarter',
  group: 4,
  role: '物流总监',
  auto: false,
  actions: ['deliverOrder'],
  doc: '02-核心玩法.md §3.6',
  source: 'S111 / S138 / S190',
};

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  if (action === null) return idle(ctx, seat);

  const orderId = action.orderId;
  if (orderId === undefined) return fail('BAD_ARGUMENT', '交货必须指定订单号');
  const order = seat.orders.find((o) => o.id === orderId);
  if (order === undefined) return fail('ORDER_NOT_FOUND', `找不到订单 #${orderId}`);
  if (order.deliveredQuarter !== 0) return fail('ALREADY_DELIVERED', `订单 #${orderId} 已经交过货了`);
  if (order.defaulted) return fail('ORDER_VOIDED', `订单 #${orderId} 已因违约作废`);

  if (order.isoRequired !== null && !seat.isoQualified.includes(order.isoRequired)) {
    return fail('ISO_REQUIRED', `订单 #${orderId} 要求 ${order.isoRequired} 资质`);
  }

  const have = seat.finishedGoods[order.product];
  if (have < order.qty) {
    return fail('NOT_ENOUGH_GOODS', `订单 #${orderId} 要 ${order.qty} 个 ${order.product}，库里只有 ${have} 个`);
  }

  const directCost = ctx.rules.products[order.product].directCostFen * order.qty;
  const slotIndex = order.paymentTermQuarters - 1;
  if (slotIndex < 0 || slotIndex >= ctx.rules.receivables.termSlots) {
    return fail('BAD_PAYMENT_TERM', `账期 ${order.paymentTermQuarters}Q 超出应收款的 ${ctx.rules.receivables.termSlots} 个格位`);
  }

  const receivables = [...seat.receivablesFen];
  receivables[slotIndex] = (receivables[slotIndex] ?? 0) + order.totalPriceFen;

  const next: Seat = {
    ...seat,
    finishedGoods: { ...seat.finishedGoods, [order.product]: have - order.qty },
    receivablesFen: receivables,
    orders: seat.orders.map((o) => (o.id === orderId ? { ...o, deliveredQuarter: ctx.quarter } : o)),
    revenueYtdFen: seat.revenueYtdFen + order.totalPriceFen,
    directCostYtdFen: seat.directCostYtdFen + directCost,
  };

  const events: StepEvent[] = [
    nonCash('产成品', -directCost, `交付 ${order.qty} 个 ${order.product}，成本 ${fenToW(directCost)}W`, 'player', order.product),
    nonCash('直接成本', directCost, `订单 #${orderId} 结转直接成本 ${fenToW(directCost)}W`, 'player'),
    nonCash('销售收入', order.totalPriceFen, `订单 #${orderId} 确认收入 ${fenToW(order.totalPriceFen)}W`, 'player'),
    nonCash(
      '应收款',
      order.totalPriceFen,
      `${fenToW(order.totalPriceFen)}W 放入应收款${order.paymentTermQuarters}期格`,
      'player',
    ),
  ];
  return ok(ctx, next, events);
}
