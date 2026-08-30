// 年末第 4 步：新市场 / ISO 资格换证 —— 把投满的标识牌翻正面
//
// 第 15 步投资时标识牌**背面朝上**放、上面压投资额筹码（S143）；本步把投满期数的翻正面。
// 无现金流动。
//
// 注意市场准入是**两道闸**（02 §2.3）：既要该年份已由广告表解锁，又要已经买到准入资格。
// 所以第一年 Q4 就要开始砸市场开拓费，否则第二年区域市场进不去。
import { idle, nonCash, ok, type StepContext, type StepMeta } from '../kit.ts';
import { ISOS, MARKETS } from '../../structure.ts';
import type { Action, IsoId, MarketId, Seat, StepEvent } from '../../types.ts';

export const meta: StepMeta = {
  step: 4,
  name: '新市场/ISO资格换证',
  phase: 'yearEnd',
  group: 0,
  role: '营销总监',
  auto: true,
  actions: ['renewMarketAndIso'],
  doc: '02-核心玩法.md §3.8',
  source: 'image13 / S143',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  const events: StepEvent[] = [];
  const access: MarketId[] = [...seat.marketAccess];
  const iso: IsoId[] = [...seat.isoQualified];

  for (const m of MARKETS) {
    if (access.includes(m)) continue;
    const rule = ctx.rules.markets[m];
    if (seat.marketPhases[m] >= rule.phasesRequired) {
      access.push(m);
      events.push(nonCash('市场开拓费', 0, `${rule.label}市场准入资格换证，翻正面`, 'auto', m));
    }
  }

  for (const i of ISOS) {
    if (iso.includes(i)) continue;
    if (seat.isoPhases[i] >= ctx.rules.iso.phasesRequired[i]) {
      iso.push(i);
      events.push(nonCash('ISO认证费', 0, `${i} 资格换证，翻正面`, 'auto', i));
    }
  }

  if (events.length === 0) return idle(ctx, seat);
  return ok(ctx, { ...seat, marketAccess: access, isoQualified: iso }, events);
}
