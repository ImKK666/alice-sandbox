// 季度第 6 步：购买 / 租用 —— 厂房。选择并确认，自动扣现金
//
// image33：大厂房 买 40W / 租 5W 每年 / 容 6 条线；小厂房 买 30W / 租 3W 每年 / 容 4 条线。
//   · **买** —— 钱放盘面的「买」位（S044），计入固定资产，年末还能按原价卖回
//   · **租** —— 钱放费用区的「租金」格（S045），**全额费用化**，不入资产
//
// 租买对比（02 §六）：大厂房租 5W×6 年 = 30W < 买价 40W，但买了年末能按 40W 卖回，
// 所以经营满六年**买比租划算**（净成本 0 vs 30W），代价是期初要一次性掏 40W。
// 示范局第一年选租（−5W），是典型的现金优先策略。
import { addCash, cashOnly, fail, idle, ok, payExpense, spendOnExpense, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Factory, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 6,
  name: '购买/租用--厂房',
  phase: 'quarter',
  group: 2,
  role: '生产总监',
  auto: false,
  actions: ['rentFactory', 'buyFactory'],
  doc: '02-核心玩法.md §六',
  source: 'image33 / S044 / S045',
};

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  if (action === null) return idle(ctx, seat);

  const type = action.factory;
  if (type === undefined) return fail('BAD_ARGUMENT', '必须指定厂房类型（large / small）');
  const rule = ctx.rules.factories[type];

  if (action.type === 'rentFactory') {
    const rent = rule.rentPerYearFen;
    const factory: Factory = {
      id: ctx.nextEntityId,
      type,
      owned: false,
      costFen: 0,
      rentPaidThroughYear: ctx.year,
    };
    const next: Seat = { ...spendOnExpense(seat, '租金', rent), factories: [...seat.factories, factory] };
    return ok(ctx, next, [payExpense('租金', rent, `租${rule.label} ${fenToW(rent)}W/年`)], {
      nextEntityId: ctx.nextEntityId + 1,
    });
  }

  const price = rule.buyPriceFen;
  const factory: Factory = {
    id: ctx.nextEntityId,
    type,
    owned: true,
    costFen: price,
    rentPaidThroughYear: 0,
  };
  const next: Seat = { ...addCash(seat, -price), factories: [...seat.factories, factory] };
  return ok(ctx, next, [cashOnly('厂房', price, -price, `购买${rule.label} ${fenToW(price)}W`)], {
    nextEntityId: ctx.nextEntityId + 1,
  });
}
