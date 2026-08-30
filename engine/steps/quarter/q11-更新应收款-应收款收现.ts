// 季度第 11 步：更新应收款 / 应收款收现 —— 需要输入到期金额（D4 认定为自动步）
//
// 盘面上应收款有四格（一期 … 四期）。本步所有应收款往前挪一格，挪出「一期」的即到期转现金。
//
// ⚠️ 顺序陷阱（D4 点名的三个之一）：**先更新（11）再交货（12）**。
//    所以本季交的货，最早也要下季才可能收现。若允许玩家先交货再更新，
//    就等于平白多收一季的钱 —— 两端都在 D4 的「组 4」内，所以本步被钉成自动步。
//
// 示范局验证：订单① P1×1 总价 6W 账期 1Q，Q3 交货 → Q4 本步收现 +6W。
import { addCash, cashOnly, idle, ok, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 11,
  name: '更新应收款/应收款收现',
  phase: 'quarter',
  group: 4,
  role: '财务总监',
  auto: true,
  actions: ['collectReceivable'],
  doc: '02-核心玩法.md §3.6',
  source: 'image13 / image6',
};

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  const slots = seat.receivablesFen;
  const due = slots[0] ?? 0;

  // 全部往前挪一格，最后一格补 0
  const shifted = [...slots.slice(1), 0];
  const moved = shifted.some((v, i) => v !== (slots[i] ?? 0));
  if (due === 0 && !moved) return idle(ctx, seat);

  const next: Seat = { ...addCash(seat, due), receivablesFen: shifted };
  const events =
    due === 0
      ? []
      : [cashOnly('应收款', -due, due, `应收款一期到期收现 ${fenToW(due)}W`, action === null ? 'auto' : 'player')];
  return ok(ctx, next, events);
}
