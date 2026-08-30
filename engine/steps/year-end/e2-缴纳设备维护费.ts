// 年末第 2 步：缴纳设备维护费 —— 按线型累计
//
// image58：手工 1W/年 · 自动 2W/年 · 柔性 2W/年 · **租赁 6W/年**
//
// 🔍 示范局第一年末维护费 **11W** = 1 + 2 + 2 + 6，与 S131/S134 盘面上的四条线完全吻合。
//
// 租赁线的经济含义：购置费 0W，但 6W/年的「维护费」其实就是租金。第一年它便宜（零现金门槛），
// 但从第二年起比自动线（10W 买断 + 2W/年）贵得多 —— 这是一个明显的
// 「早期救急、长期吃亏」的设计，也是 D10 论证「6 年是结构不是参数」的四条依据之一。
import { addCash, addExpense, idle, ok, payExpense, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Seat, StepEvent } from '../../types.ts';

export const meta: StepMeta = {
  step: 2,
  name: '缴纳设备维护费',
  phase: 'yearEnd',
  group: 0,
  role: '生产总监',
  auto: true,
  actions: ['payMaintenance'],
  doc: '02-核心玩法.md §4.1',
  source: 'image58 / S131 / S134',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  const events: StepEvent[] = [];
  let total = 0;

  for (const line of seat.lines) {
    const rule = ctx.rules.lines[line.type];
    if (rule.maintenancePerYearFen === 0) continue;
    total += rule.maintenancePerYearFen;
    events.push(
      payExpense('维修费', rule.maintenancePerYearFen, `${rule.label}维护费 ${fenToW(rule.maintenancePerYearFen)}W`, 'auto'),
    );
  }

  if (total === 0) return idle(ctx, seat);
  return ok(ctx, addExpense(addCash(seat, -total), '维修费', total), events);
}
