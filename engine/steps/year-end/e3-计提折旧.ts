// 年末第 3 步：计提折旧 —— **建成当年不计提，第二年起计提**（S161）
//
// ⚖️ 04 §1-1 的裁定：image59 折旧表的「购置费 / 残值」两列是错的，年折旧额列是对的。
//    只有 image58 的购置费配 image59 的年折旧额，三种线才恰好 4 年折完、完美整除：
//      手工 (5−1)/1 = 4 ✅   自动 (10−2)/2 = 4 ✅   柔性 (15−3)/3 = 4 ✅
//    反过来用 image59 自己的购置费，自动线要 6 年、柔性线 16÷3 除不尽。
//    这条裁定还有一个独立佐证：示范局年末权益 53W 的验算里，
//    生产线要按 5+10+15=30W 入账才对得上（若按 15/20 则资产多 10W，权益变 63）。
//    上面的整除关系由 rules.ts 的装载自检每次启动都验一遍。
//
// 租赁线不是自有资产，**不计提折旧**，盘面上它的「生产线净值」格恒为 0（04 §2-9）。
import { addExpense, idle, ok, nonCash, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Line, Seat, StepEvent } from '../../types.ts';

export const meta: StepMeta = {
  step: 3,
  name: '计提折旧',
  phase: 'yearEnd',
  group: 0,
  role: '财务总监',
  auto: true,
  actions: ['depreciate'],
  doc: '04-规则补全与裁定.md §1-1',
  source: 'image58 + image59 / S161',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  const events: StepEvent[] = [];
  const lines: Line[] = [];
  let total = 0;

  for (const line of seat.lines) {
    const rule = ctx.rules.lines[line.type];
    // 未建成、非自有资产、或还在建成当年 —— 都不计提
    const eligible =
      line.built &&
      rule.isOwnedAsset &&
      rule.annualDepreciationFen > 0 &&
      ctx.year >= line.builtYear + ctx.rules.lineRules.depreciationStartsYear - 1;
    if (!eligible) {
      lines.push(line);
      continue;
    }

    const depreciable = line.costFen - rule.salvageFen;
    const remaining = depreciable - line.accumDepFen;
    if (remaining <= 0) {
      lines.push(line);
      continue;
    }
    const amount = remaining < rule.annualDepreciationFen ? remaining : rule.annualDepreciationFen;
    total += amount;
    lines.push({ ...line, accumDepFen: line.accumDepFen + amount });
    events.push(nonCash('折旧', amount, `${rule.label}计提折旧 ${fenToW(amount)}W`, 'auto'));
  }

  if (total === 0) return idle(ctx, seat);
  // 折旧不动现金：费用区「折旧」格 +，生产线净值 −
  const next: Seat = { ...addExpense(seat, '折旧', total), lines };
  events.push(nonCash('生产线', -total, `折旧冲减生产线净值 ${fenToW(total)}W`, 'auto'));
  return ok(ctx, next, events);
}
