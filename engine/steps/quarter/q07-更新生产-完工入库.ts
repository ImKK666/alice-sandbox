// 季度第 7 步：更新生产 / 完工入库 —— 系统自动
//
// ⚖️ 裁定（本轮新增，见 engine/README.md 的裁定摘要）：
//
// image13 把「产品下线、生产线完工」标在**第 1 步**的备注栏，而第 7 步又叫「更新生产/完工入库」。
// 05 §2.2① 用四个季度的加工费把这两件事的时点**钉死在第 1 步**（若发生在第 7 步，
// Q3 自动线、Q4 柔性线的完工都会晚一步，加工费就不是 2/2/4 而是别的数）。
//
// 所以第 7 步不能再做一次同样的结算，否则在制品会被多减一个季度。
// 本步只做**幂等的产线完工复查**（已完工的再查一次不产生任何变化），
// 不碰在制品的生产周期计数。实际运行中它总是空转 —— 这是对的，
// 它在流程表上的作用是让 CEO 打钩确认，不是产生新结算。
import { lineSubject, nonCash, ok, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Line, Seat, StepEvent } from '../../types.ts';

export const meta: StepMeta = {
  step: 7,
  name: '更新生产/完工入库',
  phase: 'quarter',
  group: 2,
  role: '生产总监',
  auto: true,
  actions: [],
  doc: '05-核对记录.md §2.2①',
  source: 'image13',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  const events: StepEvent[] = [];
  const lines: Line[] = [];
  let changed = false;

  for (const line of seat.lines) {
    if (line.built || line.installPaidPhases < line.installTotalPhases) {
      lines.push(line);
      continue;
    }
    changed = true;
    const built: Line = { ...line, built: true, builtYear: ctx.year };
    if (ctx.rules.lines[line.type].isOwnedAsset && line.costFen > 0) {
      events.push(nonCash('在建工程', -line.costFen, `${ctx.rules.lines[line.type].label}完工，转固定资产`, 'system', lineSubject(line.id)));
      events.push(nonCash('生产线', line.costFen, `${ctx.rules.lines[line.type].label}完工入账 ${fenToW(line.costFen)}W`, 'system', lineSubject(line.id)));
    }
    lines.push(built);
  }

  if (!changed) return ok(ctx, seat, []);
  return ok(ctx, { ...seat, lines }, events);
}
