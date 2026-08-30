// 季度第 15 步：新市场开拓 / ISO 资格投资 —— **仅第四季允许操作**
//
// 流程表备注栏写死「仅第四季允许操作」，每年只有一次窗口。
// 投资时把标识牌**背面朝上**放，上面压投资额筹码（S143）；年末第 4 步「换证」才翻正面。
//
// 🔍 开拓费 1W/期，期数 = 区域 1 / 国内 2 / 亚洲 3 / 国际 4（02 §八）：
//    示范局第一年 Q4 该步支出 −5W，S143 说明「剩余 4 个市场全开」且当年还买了 ISO9000，
//    恰好 = 区域 1 + 国内 1 + 亚洲 1 + 国际 1 + ISO9000 1 = 5W。
//    每个市场当年只能投 1 期，所以投几个市场不影响每个市场的进度，只影响哪年翻牌。
//
// 期数与「广告解锁年份」严丝合缝对齐（国际市场第一年 Q4 开投 → 第四年 Q4 投满 → 第五年可用，
// 而广告表也正好第五年才允许投国际），这个对齐关系反过来印证了期数推导是对的。
import { fail, idle, ok, payExpense, spendOnExpense, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 15,
  name: '新市场开拓/ISO资格投资',
  phase: 'quarter',
  group: 5,
  role: '营销总监',
  auto: false,
  actions: ['developMarket', 'investISO'],
  doc: '02-核心玩法.md §3.8',
  source: 'image13 / S143 / image18',
};

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  if (action === null) return idle(ctx, seat);

  if (ctx.quarter !== ctx.rules.marketDevelopment.onlyInQuarter) {
    return fail(
      'Q4_ONLY',
      `新市场开拓 / ISO 投资仅第 ${ctx.rules.marketDevelopment.onlyInQuarter} 季允许操作，当前是第 ${ctx.quarter} 季`,
    );
  }

  if (action.type === 'developMarket') {
    const market = action.market;
    if (market === undefined) return fail('BAD_ARGUMENT', '市场开拓必须指定市场');
    const rule = ctx.rules.markets[market];
    if (rule.phasesRequired === 0) {
      return fail('MARKET_FREE', `${rule.label}市场对本地企业免开拓费，直接准入（S023）`);
    }
    if (seat.marketPhases[market] >= rule.phasesRequired) {
      return fail('MARKET_ALREADY_DONE', `${rule.label}市场已经投满 ${rule.phasesRequired} 期`);
    }
    if (seat.marketLastInvestYear[market] === ctx.year) {
      return fail('ONE_PHASE_PER_YEAR', `${rule.label}市场今年已经投过 1 期了`);
    }

    const cost = ctx.rules.marketDevelopment.costPerPhaseFen;
    const phase = seat.marketPhases[market] + 1;
    const next: Seat = {
      ...spendOnExpense(seat, '市场开拓费', cost),
      marketPhases: { ...seat.marketPhases, [market]: phase },
      marketLastInvestYear: { ...seat.marketLastInvestYear, [market]: ctx.year },
    };
    return ok(ctx, next, [
      payExpense('市场开拓费', cost, `${rule.label}市场开拓第 ${phase}/${rule.phasesRequired} 期，${fenToW(cost)}W`, 'player', market),
    ]);
  }

  const iso = action.iso;
  if (iso === undefined) return fail('BAD_ARGUMENT', 'ISO 投资必须指定资格种类');
  const required = ctx.rules.iso.phasesRequired[iso];
  if (seat.isoPhases[iso] >= required) return fail('ISO_ALREADY_DONE', `${iso} 已经投满 ${required} 期`);
  if (seat.isoLastInvestYear[iso] === ctx.year) return fail('ONE_PHASE_PER_YEAR', `${iso} 今年已经投过 1 期了`);

  const cost = ctx.rules.iso.costPerPhaseFen;
  const phase = seat.isoPhases[iso] + 1;
  const next: Seat = {
    ...spendOnExpense(seat, 'ISO认证费', cost),
    isoPhases: { ...seat.isoPhases, [iso]: phase },
    isoLastInvestYear: { ...seat.isoLastInvestYear, [iso]: ctx.year },
  };
  return ok(ctx, next, [payExpense('ISO认证费', cost, `${iso} 认证第 ${phase}/${required} 期，${fenToW(cost)}W`, 'player', iso)]);
}
