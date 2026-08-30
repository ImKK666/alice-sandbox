// 年初第 1 步：年初现金余额 —— image13「余额（= 上年末结账后现金）」，记录，无现金流动
import { ok, type StepContext, type StepMeta } from '../kit.ts';
import type { Action, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 1,
  name: '年初现金余额',
  phase: 'yearStart',
  group: 0,
  role: '财务总监',
  auto: true,
  actions: [],
  doc: '02-核心玩法.md §二',
  source: 'image13',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  // 把上一年结账时定格的净利滚进「利润留存」，本年的损益从零起算。
  // 两项一增一减，所有者权益总额不变 —— 不变量①在这一步照样成立。
  const rolled: Seat = {
    ...seat,
    retainedEarningsFen: seat.retainedEarningsFen + seat.netProfitOfYearFen,
    netProfitOfYearFen: 0,
  };
  return ok(ctx, rolled, []);
}
