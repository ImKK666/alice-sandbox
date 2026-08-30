// 季度第 14 步：厂房 —— 出售（买转租）/ 退租 / 租转买。选择并确认，**自动转应收款**
//
// 02 §六：售价 = 买价，不折价（大 40W / 小 30W）；但本步出售是「自动转应收款」，
// 不是立刻拿现金 —— 想立刻变现要走第 18 步「厂房贴现」（九折）。
// 04 §2-8 补设：转应收款分 4 期。
//
// 退租：把租的厂房还回去，本年已付的租金不退（租金是年度费用）。
import { fail, idle, nonCash, ok, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 14,
  name: '厂房--出售(买转租)/退租/租转买',
  phase: 'quarter',
  group: 5,
  role: '生产总监',
  auto: false,
  actions: ['disposeFactory'],
  doc: '02-核心玩法.md §六 / 04 §2-8',
  source: 'image33 / image13',
};

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  if (action === null) return idle(ctx, seat);

  const factoryId = action.factoryId;
  const factory =
    factoryId !== undefined
      ? seat.factories.find((f) => f.id === factoryId)
      : seat.factories.find((f) => f.type === action.factory);
  if (factory === undefined) return fail('FACTORY_NOT_FOUND', '找不到要处置的厂房');

  const used = seat.lines.filter((l) => l.factoryId === factory.id).length;
  if (used > 0) return fail('FACTORY_OCCUPIED', `厂房里还有 ${used} 条产线，先处置产线才能处置厂房`);

  const rule = ctx.rules.factories[factory.type];
  const remaining = seat.factories.filter((f) => f.id !== factory.id);

  // 退租：租的厂房直接还掉，无现金流动（本年租金已费用化，不退）
  if (!factory.owned) {
    return ok(ctx, { ...seat, factories: remaining }, [nonCash('厂房', 0, `退租${rule.label}`, 'player')]);
  }

  // 出售自有厂房：售价全额转应收款，分 termSlots 期
  const price = rule.sellPriceFen;
  const slots = ctx.rules.liquidation.factorySaleReceivableTerms;
  const perSlot = Math.floor(price / slots);
  const receivables = [...seat.receivablesFen];
  let placed = 0;
  for (let i = 0; i < slots && i < receivables.length; i++) {
    const amount = i === slots - 1 ? price - placed : perSlot;
    receivables[i] = (receivables[i] ?? 0) + amount;
    placed += amount;
  }

  const gain = price - factory.costFen;
  let next: Seat = { ...seat, factories: remaining, receivablesFen: receivables };
  const events = [
    nonCash('厂房', -factory.costFen, `出售${rule.label}，账面 ${fenToW(factory.costFen)}W`, 'player'),
    nonCash('应收款', price, `售价 ${fenToW(price)}W 分 ${slots} 期转应收款`, 'player'),
  ];
  if (gain !== 0) {
    next = { ...next, expenseZoneFen: { ...next.expenseZoneFen, 其他: next.expenseZoneFen.其他 - gain } };
    events.push(nonCash('其他', -gain, `处置${rule.label}的损益 ${fenToW(gain)}W`, 'player'));
  }
  return ok(ctx, next, events);
}
