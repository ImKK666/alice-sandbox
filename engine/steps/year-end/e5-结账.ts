// 年末第 5 步：结账 —— 「把财务中心里的费用全部清理掉，收给银行」（S179）
//
// 这一步做四件事，顺序不能换：
//   ① 算税前利润 = 销售收入 − 直接成本 − 费用区 13 格合计
//   ② 计提所得税（04 §2-1：税率 25%、亏损年不缴、亏损可无限期向后结转弥补），
//      挂「应交所得税」负债，**次年年初第 5 步才付现**
//   ③ 定格本年净利，清空费用区与本年收入/成本累加器
//   ④ 定格「上年末所有者权益」—— 下一年的贷款额度按它算（S197）
//
// 亏损结转是必须补的：第一年必亏（建设年），若不许结转，第二年一转正就要交税，
// 会让所有队伍在第二年现金断裂。
//
// 示范局第一年校验：收入 22 − 直接成本 8 − 费用区 31（综合费用 30 + 贴息 1）= **−17W**，
// 亏损免税，权益 = 股本 70 + 留存 0 + 净利 −17 = **53W**。
import { clearExpenseZone, idle, nonCash, ok, type StepContext, type StepMeta } from '../kit.ts';
import { ownersEquity, runningProfit } from '../../ledger.ts';
import { fenToW, rateToWholeW } from '../../money.ts';
import type { Action, Seat, StepEvent } from '../../types.ts';

export const meta: StepMeta = {
  step: 5,
  name: '结账',
  phase: 'yearEnd',
  group: 0,
  role: '财务总监',
  auto: true,
  actions: ['closeBooks'],
  doc: '02-核心玩法.md §四 / 04 §2-1',
  source: 'S179 / S197',
};

export function run(seat: Seat, _action: Action | null, ctx: StepContext) {
  // 一年只能结一次账。第二次会读到已经清零的费用区、算出净利 0、
  // 把第一次定格的数字盖掉，而钱早就花出去了 —— 恒等式当场不平。
  if (seat.booksClosedYear === ctx.year) return idle(ctx, seat);

  const events: StepEvent[] = [];

  // ① 税前利润（此刻费用区的「税金」格还是 0，所以 runningProfit 正是税前口径）
  const profitBeforeTax = runningProfit(seat);

  // ② 所得税：亏损不缴，先补完累计亏损再计税
  let tax = 0;
  let lossCarry = seat.lossCarryForwardFen;
  if (profitBeforeTax > 0) {
    const offset = lossCarry < profitBeforeTax ? lossCarry : profitBeforeTax;
    const taxable = profitBeforeTax - offset;
    lossCarry = ctx.rules.tax.lossCarryForward ? lossCarry - offset : 0;
    tax = taxable > 0 ? rateToWholeW(taxable, ctx.rules.tax.incomeTaxRate) : 0;
    if (offset > 0) {
      events.push(nonCash('税金', 0, `以前年度亏损弥补 ${fenToW(offset)}W，应税额 ${fenToW(taxable)}W`, 'auto'));
    }
  } else if (ctx.rules.tax.lossCarryForward) {
    lossCarry = lossCarry - profitBeforeTax; // profitBeforeTax 为负，等于把亏损加进去
  }

  if (tax !== 0) {
    events.push(nonCash('税金', tax, `计提所得税 ${fenToW(tax)}W，挂「应交所得税」，次年年初付现`, 'auto'));
    events.push(nonCash('应交所得税', tax, `应交所得税 +${fenToW(tax)}W`, 'auto'));
  }

  const netProfit = profitBeforeTax - tax;

  // ③④ 清空费用区与本年累加器，定格净利与上年末权益
  const closed: Seat = {
    ...clearExpenseZone(seat),
    taxPayableFen: seat.taxPayableFen + tax,
    revenueYtdFen: 0,
    directCostYtdFen: 0,
    netProfitOfYearFen: netProfit,
    lossCarryForwardFen: lossCarry,
    booksClosedYear: ctx.year,
    priorYearEquityFen: 0, // 占位，下一行用结账后的口径重算
  };
  const finalSeat: Seat = { ...closed, priorYearEquityFen: ownersEquity(closed) };

  events.push(
    nonCash(
      '其他',
      0,
      `第 ${ctx.year} 年结账：净利 ${fenToW(netProfit)}W，年末权益 ${fenToW(finalSeat.priorYearEquityFen)}W，费用区清零收缴银行（S179）`,
      'auto',
    ),
  );

  return ok(ctx, finalSeat, events);
}
