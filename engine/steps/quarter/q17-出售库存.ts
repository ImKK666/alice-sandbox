// 季度第 17 步：出售库存 —— 「随时进行」，输入并确认
//
// ⚙️ 04 §2-8 的补设价格：
//   · 出售原材料 —— 1W/颗，成本价全额回收
//   · 出售产成品 —— **只回收原材料成本**（P1 1W / P2 2W / P3 3W / P4 4W），加工费亏掉
//   · 出售在制品 —— 不允许
//
// 设计理由：产成品只回收料钱，等于把加工费亏掉，这样过量生产有真实代价，但不至于血本无归。
// D6 把它列为破产清算梯度的第 2、3 级（先贴现应收、再卖产成品、再卖原材料）。
import { addCash, addExpense, cashOnly, fail, idle, nonCash, ok, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 17,
  name: '出售库存',
  phase: 'quarter',
  group: 6,
  role: '物流总监',
  auto: false,
  actions: ['sellInventory'],
  doc: '04-规则补全与裁定.md §2-8',
  source: 'image13（定价为补设）',
};

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  if (action === null) return idle(ctx, seat);

  const qty = action.qty;
  if (qty === undefined || !Number.isSafeInteger(qty) || qty <= 0) {
    return fail('BAD_ARGUMENT', `出售数量必须是正整数，收到 ${String(qty)}`);
  }

  // ---- 原材料：成本价全额回收，没有损益
  if (action.material !== undefined) {
    const material = action.material;
    const have = seat.materials[material];
    if (have < qty) return fail('NOT_ENOUGH_MATERIAL', `库里只有 ${have} 颗 ${material}，卖不了 ${qty} 颗`);

    const proceeds = ctx.rules.liquidation.sellMaterialUnitPriceFen * qty;
    const next: Seat = {
      ...addCash(seat, proceeds),
      materials: { ...seat.materials, [material]: have - qty },
    };
    return ok(ctx, next, [
      cashOnly('原材料', -proceeds, proceeds, `出售 ${material} × ${qty}，收回 ${fenToW(proceeds)}W`, 'player', material),
    ]);
  }

  // ---- 产成品：只回收料钱，加工费的差额记为损失
  const product = action.product;
  if (product === undefined) return fail('BAD_ARGUMENT', '出售库存必须指定原材料或产成品');
  const have = seat.finishedGoods[product];
  if (have < qty) return fail('NOT_ENOUGH_GOODS', `库里只有 ${have} 个 ${product}，卖不了 ${qty} 个`);

  const proceeds = ctx.rules.liquidation.sellFinishedGoodsPriceFen[product] * qty;
  const bookValue = ctx.rules.products[product].directCostFen * qty;
  const loss = bookValue - proceeds;

  let next: Seat = {
    ...addCash(seat, proceeds),
    finishedGoods: { ...seat.finishedGoods, [product]: have - qty },
  };
  const events = [
    cashOnly('产成品', -bookValue, proceeds, `出售 ${qty} 个 ${product}，只回收料钱 ${fenToW(proceeds)}W`, 'player', product),
  ];
  if (loss !== 0) {
    next = addExpense(next, '其他', loss);
    events.push(nonCash('其他', loss, `产成品折价损失 ${fenToW(loss)}W（加工费亏掉）`, 'player'));
  }
  return ok(ctx, next, events);
}
