// 季度第 18 步：厂房贴现 —— 「随时进行」
//
// ⚙️ 04 §2-8：售价 × **90%** 立即变现，10% 计入费用区「贴息」。
// 与应收款贴现统一用 10%，少记一个数。
//
// 注意这与第 14 步「出售厂房」的区别：第 14 步转应收款分 4 期（不折价但要等），
// 本步立刻拿现金（打九折）。D6 把它列为清算梯度的第 4 级。
// 买厂房 40W 再九折贴现拿回 36W 是**亏的** —— 这符合 D10 裁定优先级第 1 条，
// 任何一步都不能凭空生钱。
import { addCash, addExpense, cashOnly, fail, idle, nonCash, ok, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW, rateToWholeW } from '../../money.ts';
import type { Action, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 18,
  name: '厂房贴现',
  phase: 'quarter',
  group: 6,
  role: '财务总监',
  auto: false,
  actions: ['discountFactory'],
  doc: '04-规则补全与裁定.md §2-8',
  source: 'image13（折价率为补设）',
};

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  if (action === null) return idle(ctx, seat);

  const factory =
    action.factoryId !== undefined
      ? seat.factories.find((f) => f.id === action.factoryId)
      : seat.factories.find((f) => f.owned && f.type === action.factory);
  if (factory === undefined) return fail('FACTORY_NOT_FOUND', '找不到要贴现的自有厂房');
  if (!factory.owned) return fail('NOT_OWNED', '租的厂房不能贴现，只能退租（第 14 步）');

  const used = seat.lines.filter((l) => l.factoryId === factory.id).length;
  if (used > 0) return fail('FACTORY_OCCUPIED', `厂房里还有 ${used} 条产线，先处置产线`);

  const rule = ctx.rules.factories[factory.type];
  const price = rule.sellPriceFen;
  const fee = rateToWholeW(price, ctx.rules.liquidation.factoryDiscountRate);
  const proceeds = price - fee;

  let next: Seat = { ...addCash(seat, proceeds), factories: seat.factories.filter((f) => f.id !== factory.id) };
  next = addExpense(next, '贴息', fee);

  const gain = price - factory.costFen;
  const events = [
    cashOnly('厂房', -factory.costFen, proceeds, `${rule.label}贴现，${fenToW(price)}W 打九折得 ${fenToW(proceeds)}W`),
    nonCash('贴息', fee, `厂房贴现贴息 ${fenToW(fee)}W`, 'player'),
  ];
  if (gain !== 0) {
    next = addExpense(next, '其他', -gain);
    events.push(nonCash('其他', -gain, `处置${rule.label}的损益 ${fenToW(gain)}W`, 'player'));
  }
  return ok(ctx, next, events);
}
