// engine/replay.ts —— 把 demo-year1.golden.json **当指令流重放**
//
// 07 号文档的原话：「`demo-year1.golden.json` 直接当指令流重放，引擎 action 名照抄该文件的字符串」。
// 这样做的好处是**该文件本身成为 action schema 的权威定义**，不会与文档漂移。
//
// 本模块零 node 依赖（读文件由 cli.ts 负责），所以浏览器里也能跑同一份回归。

import { apply, advanceTo } from './apply.ts';
import { positionIndex } from './flow.ts';
import { balanceSheet, availableCredit, incomeStatement } from './ledger.ts';
import { fenToW, w } from './money.ts';
import type { Rules } from './rules.ts';
import type { Session } from './session.ts';
import { createInitialState } from './state.ts';
import type { Action, ActionType, GameState, IsoId, LineTypeId, MarketId, MaterialId, ProductId, FactoryTypeId } from './types.ts';

/** golden 文件里的一条指令。字段是各步的并集，未知字段一律忽略 */
type GoldenAction = {
  step: number;
  action: string;
  cashDelta?: number;
  [key: string]: unknown;
};

type GoldenPhase = { actions: GoldenAction[]; cashBefore?: number; cashAfter?: number; openingBalance?: number; closingBalance?: number; quarter?: number };

export type GoldenFile = {
  yearStart: GoldenPhase;
  quarters: GoldenPhase[];
  yearEnd: GoldenPhase;
  year2Start: GoldenPhase & { creditLimitCheck?: { limit: number; outstanding: number; available: number; priorYearEquity: number } };
  expectedStatements?: {
    incomeStatement?: Record<string, unknown>;
    balanceSheet?: Record<string, unknown>;
  };
  assertions?: { id: string; expect: number }[];
};

export type CheckResult = { readonly label: string; readonly expected: number; readonly actual: number; readonly ok: boolean };

export type ReplayReport = {
  readonly state: GameState;
  readonly checks: readonly CheckResult[];
  readonly failures: readonly string[];
  /** 逐条指令的现金轨迹，排查时用 */
  readonly trace: readonly string[];
};

/** golden 的字段名 → 引擎 Action 字段。annotation 类字段（note / detail / _added …）一律丢弃 */
function toAction(raw: GoldenAction, seatId: string): Action {
  const a: Record<string, unknown> = { type: raw.action as ActionType, seatId, step: raw.step };
  if (typeof raw['amount'] === 'number') a['amount'] = raw['amount'];
  if (typeof raw['qty'] === 'number') a['qty'] = raw['qty'];
  if (typeof raw['units'] === 'number') a['units'] = raw['units'];
  if (typeof raw['orderId'] === 'number') a['orderId'] = raw['orderId'];
  if (typeof raw['termYears'] === 'number') a['termYears'] = raw['termYears'];
  if (typeof raw['faceValue'] === 'number') a['faceValue'] = raw['faceValue'];
  if (typeof raw['material'] === 'string') a['material'] = raw['material'] as MaterialId;
  if (typeof raw['product'] === 'string') a['product'] = raw['product'] as ProductId;
  if (typeof raw['market'] === 'string') a['market'] = raw['market'] as MarketId;
  if (typeof raw['iso'] === 'string') a['iso'] = raw['iso'] as IsoId;
  if (typeof raw['factory'] === 'string') a['factory'] = raw['factory'] as FactoryTypeId;
  if (typeof raw['lineType'] === 'string') a['lineType'] = raw['lineType'] as LineTypeId;
  if (typeof raw['line'] === 'string') a['line'] = raw['line'] as LineTypeId;
  if (typeof raw['from'] === 'string') a['from'] = raw['from'] as ProductId;
  if (typeof raw['to'] === 'string') a['to'] = raw['to'] as ProductId;
  if (typeof raw['installment'] === 'string') a['installment'] = raw['installment'];
  // 注意：investRnD 的 phase 是 "1/2" 这样的字符串，而 developMarket / investISO 的 phase 是数字 1。
  // 只有字符串形式才是「第几期 / 共几期」的校验标签，数字形式不带信息，丢弃。
  if (typeof raw['phase'] === 'string') a['phase'] = raw['phase'];
  return a as unknown as Action;
}

function sumCash(events: readonly { cashDeltaFen: number }[]): number {
  let total = 0;
  for (const e of events) total += e.cashDeltaFen;
  return total;
}

export function replayGolden(golden: GoldenFile, rules: Rules, session: Session): ReplayReport {
  const seatId = 'S1';
  let state = createInitialState(rules, session, ['示范局']);
  const checks: CheckResult[] = [];
  const failures: string[] = [];
  const trace: string[] = [];

  const check = (label: string, expectedW: number, actualFen: number): void => {
    const ok = w(expectedW) === actualFen;
    checks.push({ label, expected: expectedW, actual: actualFen, ok });
    if (!ok) failures.push(`${label}：期望 ${expectedW}W，实得 ${fenToW(actualFen)}W`);
  };

  const runActions = (list: GoldenAction[], where: string): boolean => {
    for (const raw of list) {
      const before = state.seats[0]?.cashFen ?? 0;
      const result = apply(state, toAction(raw, seatId), rules, session);
      if (!result.ok) {
        failures.push(`${where} 第 ${raw.step} 步 ${raw.action}：${result.reason.code} — ${result.reason.message}`);
        return false;
      }
      state = result.state;
      const after = state.seats[0]?.cashFen ?? 0;
      const moved = sumCash(result.events);
      trace.push(
        `${where} 步${String(raw.step).padStart(2, ' ')} ${raw.action.padEnd(22, ' ')} ` +
          `${fenToW(before).padStart(5, ' ')} → ${fenToW(after).padStart(5, ' ')}  (${fenToW(moved)})`,
      );
      if (typeof raw.cashDelta === 'number' && w(raw.cashDelta) !== moved) {
        failures.push(
          `${where} 第 ${raw.step} 步 ${raw.action}：golden 记的现金变动是 ${raw.cashDelta}W，引擎算出 ${fenToW(moved)}W`,
        );
      }
      if (after - before !== moved) {
        failures.push(`${where} 第 ${raw.step} 步 ${raw.action}：事件合计与实际现金变动不符（不变量②）`);
      }
    }
    return true;
  };

  // ---- 年初 8 步
  check('年初现金余额', golden.yearStart.cashBefore ?? 70, state.seats[0]?.cashFen ?? 0);
  if (!runActions(golden.yearStart.actions, '年初')) return { state, checks, failures, trace };
  // 年初最后一步做完后位置已经规约到 Q1 步 0
  check('年初结束现金', golden.yearStart.cashAfter ?? 0, state.seats[0]?.cashFen ?? 0);

  // ---- 四个季度
  for (const q of golden.quarters) {
    const label = `Q${q.quarter ?? 0}`;
    check(`${label} 期初`, q.openingBalance ?? 0, state.seats[0]?.cashFen ?? 0);
    if (!runActions(q.actions, label)) return { state, checks, failures, trace };
    // 把本季剩下的自动步（含第 20/21/22 步对账）走完
    const endOfQuarter = positionIndex({ year: state.year, phase: 'quarter', quarter: q.quarter ?? 1, step: 22 });
    const advanced = advanceTo(state, endOfQuarter, rules, session);
    if (!advanced.ok) {
      failures.push(`${label} 收尾：${advanced.reason.code} — ${advanced.reason.message}`);
      return { state, checks, failures, trace };
    }
    state = advanced.state;
    check(`${label} 期末`, q.closingBalance ?? 0, state.seats[0]?.cashFen ?? 0);
  }

  // ---- 年末 5 步（报表要在结账后取，所以先把利润表存下来）
  check('年末前现金', golden.yearEnd.cashBefore ?? 0, state.seats[0]?.cashFen ?? 0);
  if (!runActions(golden.yearEnd.actions, '年末')) return { state, checks, failures, trace };
  check('年末现金', golden.yearEnd.cashAfter ?? 0, state.seats[0]?.cashFen ?? 0);

  const seatAfterClose = state.seats[0];
  if (seatAfterClose !== undefined) {
    const is = incomeStatement(state, seatId, 1, rules);
    const bs = balanceSheet(seatAfterClose, rules);
    const expIs = golden.expectedStatements?.incomeStatement;
    const expBs = golden.expectedStatements?.balanceSheet;
    if (expIs !== undefined) {
      check('利润表 销售收入', Number(expIs['salesRevenue']), is.salesRevenueFen);
      check('利润表 直接成本', Number(expIs['directCost']), is.directCostFen);
      check('利润表 毛利', Number(expIs['grossProfit']), is.grossProfitFen);
      check('利润表 综合费用合计', Number(expIs['overheadTotal']), is.overheadFen);
      check('利润表 折旧前利润', Number(expIs['profitBeforeDepreciation']), is.profitBeforeDepreciationFen);
      check('利润表 折旧', Number(expIs['depreciation']), is.depreciationFen);
      check('利润表 财务费用', Number(expIs['financialExpense']), is.financialExpenseFen);
      check('利润表 税前利润', Number(expIs['profitBeforeTax']), is.profitBeforeTaxFen);
      check('利润表 所得税', Number(expIs['incomeTax']), is.incomeTaxFen);
      check('利润表 年度净利', Number(expIs['netProfit']), is.netProfitFen);
    }
    if (expBs !== undefined) {
      check('资产负债表 现金', Number(expBs['cash']), bs.cashFen);
      check('资产负债表 应收款', Number(expBs['receivables']), bs.receivablesFen);
      check('资产负债表 在制品', Number(expBs['workInProgress']), bs.workInProgressFen);
      check('资产负债表 产成品', Number(expBs['finishedGoods']), bs.finishedGoodsFen);
      check('资产负债表 原材料', Number(expBs['rawMaterials']), bs.rawMaterialsFen);
      check('资产负债表 流动资产合计', Number(expBs['currentAssetsTotal']), bs.currentAssetsTotalFen);
      check('资产负债表 生产线', Number(expBs['productionLines']), bs.productionLinesFen);
      check('资产负债表 在建工程', Number(expBs['constructionInProgress']), bs.constructionInProgressFen);
      check('资产负债表 固定资产合计', Number(expBs['fixedAssetsTotal']), bs.fixedAssetsTotalFen);
      check('资产负债表 资产总计', Number(expBs['totalAssets']), bs.totalAssetsFen);
      check('资产负债表 长期负债', Number(expBs['longTermLiabilities']), bs.longTermLiabilitiesFen);
      check('资产负债表 短期负债', Number(expBs['shortTermLiabilities']), bs.shortTermLiabilitiesFen);
      check('资产负债表 负债合计', Number(expBs['liabilitiesTotal']), bs.liabilitiesTotalFen);
      check('资产负债表 股东资本', Number(expBs['shareCapital']), bs.shareCapitalFen);
      check('资产负债表 年度净利', Number(expBs['netProfitOfYear']), bs.netProfitOfYearFen);
      check('资产负债表 所有者权益合计', Number(expBs['ownersEquityTotal']), bs.ownersEquityTotalFen);
      check('资产负债表 负债和所有者权益总计', Number(expBs['totalLiabilitiesAndEquity']), bs.totalLiabilitiesAndEquityFen);
    }
    if (bs.totalAssetsFen !== bs.totalLiabilitiesAndEquityFen) {
      failures.push('年末资产负债表不平');
    }
  }

  // ---- 第二年年初 8 步
  if (!runActions(golden.year2Start.actions, '第二年年初')) return { state, checks, failures, trace };
  check('第二年开局现金', golden.year2Start.cashAfter ?? 0, state.seats[0]?.cashFen ?? 0);

  const credit = golden.year2Start.creditLimitCheck;
  const seat2 = state.seats[0];
  if (credit !== undefined && seat2 !== undefined) {
    check('上年权益', credit.priorYearEquity, seat2.priorYearEquityFen);
    // 额度校验要按「申请这 30W 之前」的口径，所以把本次新借的长贷去掉再算
    const before: typeof seat2 = { ...seat2, loans: seat2.loans.filter((l) => !(l.kind === 'long' && l.takenYear === 2)) };
    check('尚可贷', credit.available, availableCredit(before, before.priorYearEquityFen, rules));
  }

  return { state, checks, failures, trace };
}
