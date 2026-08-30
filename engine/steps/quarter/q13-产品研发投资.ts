// 季度第 13 步：产品研发投资 —— 1W/季/产品
//
// 累计投满该产品的「开发总额」后翻开生产资格牌，此后才能生产（S056 / S058）。
// 因为是固定 1W/季，开发周期就等于开发总额的季数 —— **研发不能加速，只能早开始**：
//   P1 1W/1 季 · P2 2W/2 季 · P3 3W/3 季 · P4 4W/4 季
// 可以同时研发多个产品（示范局 Q1 同时投 P1 和 P2，−2W）。
//
// 资格在**下一季的季初盘点**生效，不是当季 —— 见 q01。
import { fail, idle, ok, payExpense, spendOnExpense, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 13,
  name: '产品研发投资',
  phase: 'quarter',
  group: 5,
  role: '生产总监',
  auto: false,
  actions: ['investRnD'],
  doc: '02-核心玩法.md §3.7',
  source: 'image31 / S056 / S058',
};

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  if (action === null) return idle(ctx, seat);

  const product = action.product;
  if (product === undefined) return fail('BAD_ARGUMENT', '研发必须指定产品');

  const rule = ctx.rules.products[product];
  const done = seat.rndPhases[product];
  if (done >= rule.devQuarters) {
    return fail('RND_ALREADY_COMPLETE', `${product} 已经研发完毕（${rule.devQuarters} 期投满）`);
  }

  const phase = done + 1;
  if (action.phase !== undefined && action.phase !== `${phase}/${rule.devQuarters}`) {
    return fail('RND_PHASE_MISMATCH', `研发期数对不上：指令写 ${action.phase}，引擎算出的是 ${phase}/${rule.devQuarters}`);
  }

  const cost = rule.devCostPerQuarterFen;
  const next: Seat = {
    ...spendOnExpense(seat, '产品研发费', cost),
    rndPhases: { ...seat.rndPhases, [product]: phase },
  };
  return ok(ctx, next, [
    payExpense('产品研发费', cost, `${product} 研发第 ${phase}/${rule.devQuarters} 期，${fenToW(cost)}W`, 'player', product),
  ]);
}
