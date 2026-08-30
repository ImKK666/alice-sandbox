// 季度第 1 步：季初盘点（产品下线 / 生产线完工）—— 系统自动
//
// image13 备注栏写的是「产品下线，生产线完工（自动）」。这一步是整局最重要的自动结算点，
// 05 §2.2① 用四个季度的加工费把它验证死了：
//
//   | 季 | 手工线      | 自动线        | 柔性线      | 租赁线        | 空闲 | 加工费 |
//   | Q1 | 未建        | 安装 1/2      | 安装 1/3    | 可用但无资格  |  0  |   0   |
//   | Q2 | 新建即用    | 安装 2/2      | 安装 2/3    | ✔            |  2  |  −2   |
//   | Q3 | 忙(2Q 周期) | **季初完工**  | 安装 3/3    | **季初下线**  |  2  |  −2   |
//   | Q4 | **季初下线**| ✔            | **季初完工** | ✔            |  4  |  −4   |
//
// 四个季度全中，同时验证了四件事：批次 = 1 个/线/周期、手工线 2Q 生产周期、
// 自动线 2Q 安装 / 柔性线 3Q 安装、**完工与下线都发生在季初盘点**。
//
// 本步还顺带结算生产资格：研发投满的下一季拿到资格牌（S058）。
// 示范局 Q1 投 P1 第 1/1 期 → Q2 季初「P1 生产资格到手」。
import { lineSubject, nonCash, ok, type StepContext, type StepMeta } from '../kit.ts';
import { PRODUCTS } from '../../structure.ts';
import { fenToW } from '../../money.ts';
import type { Action, Line, ProductId, Seat, StepEvent } from '../../types.ts';

export const meta: StepMeta = {
  step: 1,
  name: '季初盘点(产品下线/生产线完工)',
  phase: 'quarter',
  group: 1,
  role: '总裁',
  auto: true,
  actions: [],
  doc: '02-核心玩法.md §3.1',
  source: 'image13 / S049 / S058',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  const events: StepEvent[] = [];
  const lines: Line[] = [];
  const finished: Record<string, number> = { ...seat.finishedGoods };

  for (const line of seat.lines) {
    let next = line;

    // ① 生产线完工：安装期满，标识牌从背面翻到正面（S049）。
    //    在建工程整笔转「生产线」—— 两个科目一增一减，资产总额不变。
    if (!next.built && next.installPaidPhases >= next.installTotalPhases) {
      next = { ...next, built: true, builtYear: ctx.year };
      if (ctx.rules.lines[next.type].isOwnedAsset && next.costFen > 0) {
        events.push(nonCash('在建工程', -next.costFen, `${ctx.rules.lines[next.type].label}完工，转固定资产`, 'system', lineSubject(next.id)));
        events.push(nonCash('生产线', next.costFen, `${ctx.rules.lines[next.type].label}完工入账 ${fenToW(next.costFen)}W`, 'system', lineSubject(next.id)));
      }
    }

    // ② 产品下线：生产周期已满的批次，产成品进 P 库。
    //    在制品 → 产成品，两者都按直接成本计价，所以资产总额同样不变。
    if (next.inProgress !== null) {
      const remaining = next.inProgress.remainingQuarters - 1;
      if (remaining <= 0) {
        const batch = next.inProgress;
        finished[batch.product] = (finished[batch.product] ?? 0) + 1;
        events.push(nonCash('在制品', -batch.directCostFen, `${batch.product} 下线`, 'system', lineSubject(line.id)));
        events.push(nonCash('产成品', batch.directCostFen, `${batch.product} 入库 ${fenToW(batch.directCostFen)}W`, 'system', batch.product));
        next = { ...next, inProgress: null };
      } else {
        next = { ...next, inProgress: { ...next.inProgress, remainingQuarters: remaining } };
      }
    }

    lines.push(next);
  }

  // ③ 生产资格：研发投满即翻开资格牌，此后才能生产该产品（S056 / S058）
  const licenses: ProductId[] = [...seat.licenses];
  for (const p of PRODUCTS) {
    if (licenses.includes(p)) continue;
    if (seat.rndPhases[p] >= ctx.rules.products[p].devQuarters) {
      licenses.push(p);
      events.push(nonCash('产品研发费', 0, `${p} 生产资格到手`, 'system', p));
    }
  }

  const next: Seat = {
    ...seat,
    lines,
    finishedGoods: finished as Seat['finishedGoods'],
    licenses,
    // 记下期初余额，供第 22 步对账 (1) + (20) − (21) 用
    quarterOpeningCashFen: seat.cashFen,
  };
  return ok(ctx, next, events);
}
