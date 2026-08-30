// 年初第 2 步：新年度规划会议 —— S181，约 10 分钟，各队在白纸上做预算，**无现金流动**
//
// S198 原话：「我们先来做个预算，看看今年一共花费多钱（在白纸上）」。
// D6 的「完整推演沙箱」就是这一步的数字化：年初 fork 一份状态，按假设把这一年走完再丢弃。
// ⚠️ 沙箱只推演成本侧，**绝不能推演订货会** —— 否则玩家可以反复试出对手出价，
//    D5 的密封两轮投标当场失效。这条约束在调用方，引擎这一步本身什么都不做。
import { idle, type StepContext, type StepMeta } from '../kit.ts';
import type { Action, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 2,
  name: '新年度规划会议',
  phase: 'yearStart',
  group: 0,
  role: '总裁',
  auto: true,
  actions: [],
  doc: '02-核心玩法.md §2.1',
  source: 'S181 / S198',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  return idle(ctx, seat);
}
