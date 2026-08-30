// 季度第 4 步：原材料入库 / 更新原料订单 —— 需要确认金额（D4 认定为自动步）
//
// **入库才付钱**（S095「入库要给钱！！！」三个感叹号是原文），对应第 5 步的「下单不付钱」。
//
// ⚠️ 顺序陷阱（D4 点名的三个之一）：流程上第 4 步排在第 5 步**之前**是刻意的 ——
//    本季到货的先付钱，付完才让你下新单，逼你先看现金。两端都落在 D4 的「组 2」内，
//    所以本步被钉成自动步：进组时立即执行，玩家没有「先下单再看付款」的机会。
//
// 提前期（02 §3.3）：R1/R2 = 1 季（示范局验证），R3/R4 = 2 季（盘面只有它们有「在途」格）。
import { addCash, cashOnly, idle, ok, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, MaterialOrder, Seat, StepEvent } from '../../types.ts';

export const meta: StepMeta = {
  step: 4,
  name: '原材料入库/更新原料订单',
  phase: 'quarter',
  group: 2,
  role: '物流总监',
  auto: true,
  actions: ['receiveMaterial'],
  doc: '02-核心玩法.md §3.2',
  source: 'image13 / S095',
};

/** 已到期（本季或更早）的料单 */
function hasArrived(o: MaterialOrder, year: number, quarter: number): boolean {
  return o.arrivesYear < year || (o.arrivesYear === year && o.arrivesQuarter <= quarter);
}

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  // 玩家显式确认某一笔（golden 就是这么记的）；不给参数则自动收下本季全部到货
  const onlyMaterial = action?.material;
  const onlyQty = action?.qty;

  const events: StepEvent[] = [];
  const remaining: MaterialOrder[] = [];
  const stock: Record<string, number> = { ...seat.materials };
  let paid = 0;
  let matched = false;

  for (const o of seat.materialOrders) {
    const arrived = hasArrived(o, ctx.year, ctx.quarter);
    const wanted =
      onlyMaterial === undefined ||
      (o.material === onlyMaterial && (onlyQty === undefined || o.qty === onlyQty) && !matched);

    if (!arrived || !wanted) {
      remaining.push(o);
      continue;
    }
    matched = onlyMaterial !== undefined;

    const cost = ctx.rules.materials[o.material].unitPriceFen * o.qty;
    paid += cost;
    stock[o.material] = (stock[o.material] ?? 0) + o.qty;
    events.push(
      cashOnly('原材料', cost, -cost, `${o.material} × ${o.qty} 入库付款 ${fenToW(cost)}W`, action === null ? 'auto' : 'player', o.material),
    );
  }

  if (events.length === 0) return idle(ctx, seat);

  const next: Seat = {
    ...addCash(seat, -paid),
    materials: stock as Seat['materials'],
    materialOrders: remaining,
  };
  return ok(ctx, next, events);
}
