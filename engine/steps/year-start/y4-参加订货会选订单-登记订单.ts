// 年初第 4 步：参加订货会选订单 / 登记订单
//
// 完整两轮制（S182–S192，D5 决定严格复刻）：
//   非正式投放 → 非正式选单（试选）→ **全部收回** → 正式投放（密封）→ 正式选单
//
// 撮合本身是**跨席位**的，不适合放在「只动一个席位」的步函数里，所以分工是：
//   · `draft/pool.ts`    生成订单池
//   · `draft/meeting.ts` 按格排序 + 蛇形轮次制撮合（纯函数）
//   · `runner.ts`        编排两轮（试探轮在 fork 出来的沙箱里跑，跑完整个丢弃 = D5 的整体回滚）
//   · **本步**            把撮合结果登记到席位上（S190「营销总监登记下来并把订单放在 P1 订单库里」）
//
// M5 的服务端会用同一套 pool/meeting，只是在每次挑单之间插入回合令牌与倒计时。
//
// 第一年没有订货会：两张赠单（S026）在开局时直接发到席位手里，见 state.ts。
import { fail, idle, nonCash, ok, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Order, Seat, StepEvent } from '../../types.ts';

export const meta: StepMeta = {
  step: 4,
  name: '参加订货会选订单/登记订单',
  phase: 'yearStart',
  group: 0,
  role: '营销总监',
  auto: true,
  actions: ['registerOrders'],
  doc: '02-核心玩法.md §2.2',
  source: 'S182-S192 / S190',
};

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  if (action === null) return idle(ctx, seat);

  const awarded = action.orders;
  if (awarded === undefined) return fail('BAD_ARGUMENT', '登记订单必须给出撮合结果');
  if (awarded.length === 0) return idle(ctx, seat);

  const events: StepEvent[] = [];
  const registered: Order[] = [];
  for (const o of awarded) {
    if (o.year !== ctx.year) {
      return fail('ORDER_WRONG_YEAR', `订单 #${o.id} 是第 ${o.year} 年的，不能登记进第 ${ctx.year} 年`);
    }
    if (!seat.marketAccess.includes(o.market)) {
      return fail('NO_MARKET_ACCESS', `还没有${ctx.rules.markets[o.market].label}市场的准入资格，接不了订单 #${o.id}`);
    }
    registered.push(o);
    events.push(
      nonCash(
        '销售收入',
        0,
        `登记订单 #${o.id}：${ctx.rules.markets[o.market].label} ${o.product}×${o.qty}，` +
          `总价 ${fenToW(o.totalPriceFen)}W，账期 ${o.paymentTermQuarters}Q，最晚 Q${o.deliveryDeadlineQuarter} 交货` +
          (o.isoRequired === null ? '' : `，要求 ${o.isoRequired}`),
        'player',
      ),
    );
  }

  return ok(ctx, { ...seat, orders: [...seat.orders, ...registered] }, events);
}
