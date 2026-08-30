// 季度第 10 步：开始下一批生产 —— 选择并确认，付加工费 1W/个
//
// 加工费 1W/个，所有产品都一样（image31），在投产那一刻付。
// 原材料在这一步从 R 库消耗掉，转成在制品压在生产线上。
//
// 🔍 批次 = **1 个 / 线 / 周期**（04 §2-12）。这条本来要靠猜，但示范局把它验证死了：
//    第一年每季的加工费恰好等于「当季空闲产线数 × 1W」，四个季度全中（0 / 2 / 2 / 4）。
//    想提高产能只能加线 —— 这正是这个沙盘要教的「产能是资本投入换来的」。
//
// 记账：现金 −加工费、原材料 −料钱、在制品 +直接成本。
// 因为 直接成本 = 料钱 + 加工费，三者相抵，资产总额不变、权益不变 ——
// 加工费在这一步是**资本化**进在制品的，要等交货时才随「直接成本」进利润表。
import { addCash, event, fail, idle, lineSubject, nonCash, ok, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Line, ProductId, Seat, StepEvent } from '../../types.ts';

export const meta: StepMeta = {
  step: 10,
  name: '开始下一批生产',
  phase: 'quarter',
  group: 3,
  role: '生产总监',
  auto: false,
  actions: ['startProduction'],
  doc: '02-核心玩法.md §3.5',
  source: 'image31 / S074 / S075',
};

/** 可投产的线：已完工、当前空闲 */
function isIdle(line: Line): boolean {
  return line.built && line.inProgress === null;
}

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  if (action === null) return idle(ctx, seat);

  const units = action.units;
  if (units !== undefined && (!Number.isSafeInteger(units) || units < 0)) {
    return fail('BAD_ARGUMENT', `投产数量必须是非负整数，收到 ${String(units)}`);
  }
  if (units === 0) return idle(ctx, seat);

  // 指定了产线就只动那一条；没指定就让**所有空闲产线各投一批**，各按自己的标识牌
  const wantedType = action.line ?? action.lineType;
  const candidates = seat.lines.filter(
    (l) => isIdle(l) && (wantedType === undefined || l.type === wantedType) && (action.lineId === undefined || l.id === action.lineId),
  );
  const limit = units ?? candidates.length;
  const chosen = candidates.slice(0, limit);

  if (chosen.length === 0) return fail('NO_IDLE_LINE', '没有空闲且已完工的生产线可以投产');
  if (units !== undefined && chosen.length < units) {
    return fail('NOT_ENOUGH_LINES', `只有 ${chosen.length} 条空闲产线，投不了 ${units} 个`);
  }

  const events: StepEvent[] = [];
  const stock: Record<string, number> = { ...seat.materials };
  const lines: Line[] = [...seat.lines];
  let cashOut = 0;

  for (const line of chosen) {
    // 标识牌决定产什么。没有标识牌时可由本次动作**首次指定**（免费）；
    // 想改已有的标识牌必须走第 8 步转产并付转产费。
    const product: ProductId | null = line.product ?? action.product ?? null;
    if (product === null) {
      return fail('NO_PRODUCT_TAG', `产线 #${line.id} 还没有标识牌，请指定要生产的产品`);
    }
    if (line.product !== null && action.product !== undefined && action.product !== line.product) {
      return fail(
        'PRODUCT_TAG_MISMATCH',
        `产线 #${line.id} 的标识牌是 ${line.product}，要改产 ${action.product} 请走第 8 步转产`,
      );
    }
    if (!seat.licenses.includes(product)) {
      return fail('NO_LICENSE', `还没有 ${product} 的生产资格，请先做产品研发投资（第 13 步）`);
    }

    const rule = ctx.rules.products[product];
    for (const item of rule.bom) {
      const have = stock[item.material] ?? 0;
      if (have < item.qty) {
        return fail(
          'NOT_ENOUGH_MATERIAL',
          `${product} 需要 ${item.material} × ${item.qty}，库里只有 ${have} 颗（可用第 9 步紧急采购）`,
        );
      }
      stock[item.material] = have - item.qty;
    }

    const materialCost = rule.directCostFen - rule.processingFeeFen;
    cashOut += rule.processingFeeFen;

    const index = lines.findIndex((l) => l.id === line.id);
    const updated: Line = {
      ...line,
      product,
      inProgress: {
        product,
        remainingQuarters: ctx.rules.lines[line.type].productionQuarters,
        directCostFen: rule.directCostFen,
      },
    };
    lines[index] = updated;

    events.push(nonCash('原材料', -materialCost, `${product} 投产领料 ${fenToW(materialCost)}W`, 'player', product));
    events.push(
      event(
        '在制品',
        rule.directCostFen,
        -rule.processingFeeFen,
        `${ctx.rules.lines[line.type].label}投产 1 个 ${product}，加工费 ${fenToW(rule.processingFeeFen)}W`,
        'player',
        lineSubject(line.id),
      ),
    );
  }

  const next: Seat = { ...addCash(seat, -cashOut), materials: stock as Seat['materials'], lines };
  return ok(ctx, next, events);
}
