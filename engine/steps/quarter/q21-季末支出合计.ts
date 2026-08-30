// 季度第 21 步：季末支出合计
//
// 与第 20 步成对，见 q20 的说明与 quarterCashTotals()。不改变任何状态。
import { ok, type StepContext, type StepMeta } from '../kit.ts';
import type { Action, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 21,
  name: '季末支出合计',
  phase: 'quarter',
  group: 6,
  role: '财务总监',
  auto: true,
  actions: [],
  doc: '04-规则补全与裁定.md §1-5',
  source: 'image13',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  return ok(ctx, seat, []);
}
