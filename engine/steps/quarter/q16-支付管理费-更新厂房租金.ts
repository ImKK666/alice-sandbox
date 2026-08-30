// 季度第 16 步：支付管理费 / 更新厂房租金 —— 系统自动
//
// 管理费固定 1W/季 = 4W/年，示范局四个季度每季 −1W。**这是唯一的无条件固定支出。**
//
// 1.5 号裁定把两版流程表合并了：image13 写「支付管理费/更新厂房租金」、
// S103 写「支付管理费/续租/检测产品开发情况」，两者不矛盾，合并即可。
// 研发进度的检查由 q01 的资格结算完成，这里只管钱。
//
// ⚖️ 租金续期时点（本轮补设，见裁定摘要）：租的厂房在**跨年后的第一个第 16 步**续租一年。
//    判据是 rentPaidThroughYear < 当前年份，所以租入当年不会被重复收费
//    （第 6 步租入时已经付过并把 rentPaidThroughYear 设成当年）。
import { addCash, addExpense, ok, payExpense, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Factory, Seat, StepEvent } from '../../types.ts';

export const meta: StepMeta = {
  step: 16,
  name: '支付管理费/更新厂房租金',
  phase: 'quarter',
  group: 5,
  role: '财务总监',
  auto: true,
  actions: ['payAdminFee'],
  doc: '02-核心玩法.md §3.9 / 04 §1-5',
  source: 'image13 / S103',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  const events: StepEvent[] = [];

  const admin = ctx.rules.global.adminFeePerQuarterFen;
  let next = seat;
  if (admin !== 0) {
    next = addCash(next, -admin);
    next = addExpense(next, '管理费', admin);
    events.push(payExpense('管理费', admin, `第 ${ctx.year} 年 Q${ctx.quarter} 管理费 ${fenToW(admin)}W`, 'auto'));
  }

  const factories: Factory[] = [];
  let rentTotal = 0;
  for (const f of seat.factories) {
    if (f.owned || f.rentPaidThroughYear >= ctx.year) {
      factories.push(f);
      continue;
    }
    const rule = ctx.rules.factories[f.type];
    rentTotal += rule.rentPerYearFen;
    factories.push({ ...f, rentPaidThroughYear: ctx.year });
    events.push(payExpense('租金', rule.rentPerYearFen, `${rule.label}第 ${ctx.year} 年续租 ${fenToW(rule.rentPerYearFen)}W`, 'auto'));
  }
  if (rentTotal !== 0) {
    next = addExpense(addCash(next, -rentTotal), '租金', rentTotal);
  }

  return ok(ctx, { ...next, factories }, events);
}
