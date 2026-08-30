// 季度第 5 步：下原料订单 —— 输入并确认。**下单不付钱**（S040「订购不用给钱」）
//
// 提前期（02 §3.3）：R1/R2 = 1 季，R3/R4 = 2 季（盘面只有 R3/R4 画了「在途」卡车）。
// 这条对玩法影响极大：P4 要 4 颗 R4 加 2 季在途，
// 「下单 → 到货付款 → 投产付加工费 → 下线 → 交货 → 账期后收现」最长要 6 个季度以上，跨年。
import { fail, idle, ok, type StepContext, type StepMeta } from '../kit.ts';
import type { Action, MaterialOrder, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 5,
  name: '下原料订单',
  phase: 'quarter',
  group: 2,
  role: '物流总监',
  auto: false,
  actions: ['orderMaterial'],
  doc: '02-核心玩法.md §3.2',
  source: 'S040 / S070',
};

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  if (action === null) return idle(ctx, seat);

  const material = action.material;
  const qty = action.qty;
  if (material === undefined) return fail('BAD_ARGUMENT', '下料单必须指定原材料种类');
  if (qty === undefined || !Number.isSafeInteger(qty) || qty <= 0) {
    return fail('BAD_ARGUMENT', `下料单数量必须是正整数，收到 ${String(qty)}`);
  }

  const lead = ctx.rules.materials[material].leadTimeQuarters;
  const totalQuarters = (ctx.year - 1) * ctx.rules.global.quartersPerYear + ctx.quarter + lead;
  const arrivesYear = Math.floor((totalQuarters - 1) / ctx.rules.global.quartersPerYear) + 1;
  const arrivesQuarter = totalQuarters - (arrivesYear - 1) * ctx.rules.global.quartersPerYear;

  const order: MaterialOrder = {
    id: ctx.nextEntityId,
    material,
    qty,
    arrivesYear,
    arrivesQuarter,
  };

  // 下单不付钱，所以本步没有任何现金事件；订单只是挂到「原料订单」区
  return ok(ctx, { ...seat, materialOrders: [...seat.materialOrders, order] }, [], {
    nextEntityId: ctx.nextEntityId + 1,
  });
}
