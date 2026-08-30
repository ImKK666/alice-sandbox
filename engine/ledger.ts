// engine/ledger.ts —— 科目标签 → 事件日志 → 三张报表
//
// D7 的核心要求：**每一笔现金流动都要打上科目标签存进事件日志**，
// 这样「点开某一行看它由哪些操作累加而来」就是一次 filter，不是另建一套数据。
// 这一份数据一份投入五处用：撤销 · 回放 · 报表展开 · 年末复盘卡 · AI 试算。
//
// 两个数据源、一条恒等式：
//   · 盘面：seat.expenseZoneFen —— 费用区 13 格里的筹码，玩家看得见，年末结账清零
//   · 账本：state.log —— 审计轨迹，永不清零
// 二者在结账前必须逐格相等，由 invariants.ts 守住。费用区是「显示」，日志是「事实」。
//
// 费用区 13 格 → 报表行的对应关系**不写死在代码里**，从 rules.config.json 的
// expenseAccounts.mapping 读 —— 盘面印「维修费」而综合费用表印「设备维护费」，
// 这类用词漂移只在配置里出现一次（D8 的文案表纪律）。

import type { Rules } from './rules.ts';
import { EXPENSE_ACCOUNTS, MATERIALS, PRODUCTS } from './structure.ts';
import type { ExpenseAccountId, GameState, LedgerEvent, Seat } from './types.ts';
export type { ExpenseAccountId };

// ============================================================================
// 科目流水（D7 的「点开某一行」）
// ============================================================================

/** 某席位某年的全部事件。年份传 0 表示不限年 */
export function eventsOf(state: GameState, seatId: string, year: number): readonly LedgerEvent[] {
  return state.log.filter((e) => e.seatId === seatId && (year === 0 || e.year === year));
}

/** 某席位某年某科目的全部事件 —— 这就是报表上「展开一行」看到的东西 */
export function drillDown(
  state: GameState,
  seatId: string,
  year: number,
  account: string,
): readonly LedgerEvent[] {
  return eventsOf(state, seatId, year).filter((e) => e.account === account);
}

/** 按科目汇总某年发生额 */
export function sumByAccount(state: GameState, seatId: string, year: number, account: string): number {
  let total = 0;
  for (const e of eventsOf(state, seatId, year)) {
    if (e.account === account) total += e.amountFen;
  }
  return total;
}

// ============================================================================
// 资产负债表
// ============================================================================

export type BalanceSheet = {
  readonly cashFen: number;
  readonly receivablesFen: number;
  readonly workInProgressFen: number;
  readonly finishedGoodsFen: number;
  readonly rawMaterialsFen: number;
  readonly currentAssetsTotalFen: number;

  readonly factoryFen: number;
  readonly productionLinesFen: number;
  readonly constructionInProgressFen: number;
  readonly fixedAssetsTotalFen: number;

  readonly totalAssetsFen: number;

  readonly longTermLiabilitiesFen: number;
  readonly shortTermLiabilitiesFen: number;
  readonly otherLiabilitiesFen: number;
  readonly incomeTaxPayableFen: number;
  readonly liabilitiesTotalFen: number;

  readonly shareCapitalFen: number;
  readonly retainedEarningsFen: number;
  readonly netProfitOfYearFen: number;
  readonly ownersEquityTotalFen: number;

  readonly totalLiabilitiesAndEquityFen: number;
};

/** 原材料按成本价计价 */
export function rawMaterialsValue(seat: Seat, rules: Rules): number {
  let total = 0;
  for (const m of MATERIALS) {
    total += seat.materials[m] * rules.materials[m].unitPriceFen;
  }
  return total;
}

/** 产成品按直接成本计价 */
export function finishedGoodsValue(seat: Seat, rules: Rules): number {
  let total = 0;
  for (const p of PRODUCTS) {
    total += seat.finishedGoods[p] * rules.products[p].directCostFen;
  }
  return total;
}

/**
 * 在制品按**直接成本**计价（D7 认知点 4）。
 * 示范局年末那 10W = 2 个 P1 × 2W + 2 个 P2 × 3W。
 */
export function workInProgressValue(seat: Seat): number {
  let total = 0;
  for (const line of seat.lines) {
    if (line.inProgress !== null) total += line.inProgress.directCostFen;
  }
  return total;
}

/** 自有厂房入固定资产；租的不入（S045：租金全额费用化） */
export function factoryValue(seat: Seat): number {
  let total = 0;
  for (const f of seat.factories) {
    if (f.owned) total += f.costFen;
  }
  return total;
}

/**
 * 生产线净值 = 已完工的自有线（原值 − 累计折旧）。
 * 租赁线不是自有资产，盘面上它的「生产线净值」格恒为 0（04 §2-9）。
 */
export function productionLinesValue(seat: Seat, rules: Rules): number {
  let total = 0;
  for (const line of seat.lines) {
    if (!line.built) continue;
    if (!rules.lines[line.type].isOwnedAsset) continue;
    total += line.costFen - line.accumDepFen;
  }
  return total;
}

/**
 * 在建工程 = 安装期内已付但未完工的产线投入（D7 认知点 5）。
 * 完工后整笔转到「生产线」。
 */
export function constructionInProgressValue(seat: Seat, rules: Rules): number {
  let total = 0;
  for (const line of seat.lines) {
    if (line.built) continue;
    if (!rules.lines[line.type].isOwnedAsset) continue;
    total += line.costFen;
  }
  return total;
}

/** 本年至今的累计损益（未结账时的「年度净利」那一行） */
export function runningProfit(seat: Seat): number {
  let expenses = 0;
  for (const a of EXPENSE_ACCOUNTS) expenses += seat.expenseZoneFen[a];
  return seat.revenueYtdFen - seat.directCostYtdFen - expenses;
}

/**
 * 所有者权益 = 股东资本 + 利润留存 + 年度净利。
 * 结账前「年度净利」取本年累计损益，结账后取定格值 —— 两者在结账那一刻相等，
 * 所以这个式子在任何时点都成立，不变量因此可以每步检查。
 */
export function ownersEquity(seat: Seat): number {
  return seat.shareCapitalFen + seat.retainedEarningsFen + seat.netProfitOfYearFen + runningProfit(seat);
}

export function balanceSheet(seat: Seat, rules: Rules): BalanceSheet {
  const receivables = seat.receivablesFen.reduce((a, b) => a + b, 0);
  const wip = workInProgressValue(seat);
  const fg = finishedGoodsValue(seat, rules);
  const rm = rawMaterialsValue(seat, rules);
  const currentAssets = seat.cashFen + receivables + wip + fg + rm;

  const factory = factoryValue(seat);
  const lines = productionLinesValue(seat, rules);
  const cip = constructionInProgressValue(seat, rules);
  const fixedAssets = factory + lines + cip;

  let long = 0;
  let short = 0;
  let other = 0;
  for (const loan of seat.loans) {
    if (loan.kind === 'long') long += loan.principalFen;
    else if (loan.kind === 'short') short += loan.principalFen;
    else other += loan.principalFen;
  }
  const liabilities = long + short + other + seat.taxPayableFen;
  const equity = ownersEquity(seat);

  return {
    cashFen: seat.cashFen,
    receivablesFen: receivables,
    workInProgressFen: wip,
    finishedGoodsFen: fg,
    rawMaterialsFen: rm,
    currentAssetsTotalFen: currentAssets,
    factoryFen: factory,
    productionLinesFen: lines,
    constructionInProgressFen: cip,
    fixedAssetsTotalFen: fixedAssets,
    totalAssetsFen: currentAssets + fixedAssets,
    longTermLiabilitiesFen: long,
    shortTermLiabilitiesFen: short,
    otherLiabilitiesFen: other,
    incomeTaxPayableFen: seat.taxPayableFen,
    liabilitiesTotalFen: liabilities,
    shareCapitalFen: seat.shareCapitalFen,
    retainedEarningsFen: seat.retainedEarningsFen,
    netProfitOfYearFen: seat.netProfitOfYearFen + runningProfit(seat),
    ownersEquityTotalFen: equity,
    totalLiabilitiesAndEquityFen: liabilities + equity,
  };
}

// ============================================================================
// 综合费用表 与 利润表
// ============================================================================

/**
 * `expenseAccounts.mapping` 里「表名.行名」写法的表名。
 *
 * 导出而不是各处写字面量：界面要反查「报表行名 → 费用区格名」（展开看流水），
 * 那边也得认得这个前缀。两处各写一遍就是一次等着发生的漂移。
 */
export const OVERHEAD_TABLE = '综合费用表';

/** 费用区某一格该进报表的哪一行。从配置读，不写死 */
function mappingOf(rules: Rules, cell: ExpenseAccountId): { table: string; row: string } {
  const raw = rules.expenseMapping[cell];
  if (raw === undefined) throw new Error(`费用区「${cell}」在 expenseAccounts.mapping 里没有对应行`);
  const dot = raw.indexOf('.');
  if (dot < 0) throw new Error(`expenseAccounts.mapping 的「${cell}」写法应为 表名.行名，实为 ${raw}`);
  return { table: raw.slice(0, dot), row: raw.slice(dot + 1) };
}

export type OverheadStatement = {
  /** 综合费用表的各行（行名来自配置，保持与盘面/报表用词一致） */
  readonly rows: readonly { readonly row: string; readonly amountFen: number }[];
  readonly totalFen: number;
};

/**
 * 报表一律**从事件日志算**，不从费用区算。
 *
 * 因为年末第 5 步「结账」会把费用区清零收缴银行（S179），而三张报表恰恰是结账**之后**才填的
 * （02 §四）。日志不清零，所以这是唯一能在结账前后都给出同一个答案的口径 ——
 * 也正是 D7 要的那份「一份数据五处用」。
 */
function yearExpense(state: GameState, seatId: string, year: number, cell: ExpenseAccountId): number {
  return sumByAccount(state, seatId, year, cell);
}

/**
 * 综合费用表。
 * 注意它**不含**折旧、利息、贴息、税金 —— 那四格分别走利润表的〈折旧〉〈财务费用〉〈所得税〉。
 * 这正是 D7 手填档要保住的认知点 1~3。
 */
export function overheadStatement(state: GameState, seatId: string, year: number, rules: Rules): OverheadStatement {
  const rows: { row: string; amountFen: number }[] = [];
  let total = 0;
  for (const cell of EXPENSE_ACCOUNTS) {
    const m = mappingOf(rules, cell);
    if (m.table !== OVERHEAD_TABLE) continue;
    const amount = yearExpense(state, seatId, year, cell);
    rows.push({ row: m.row, amountFen: amount });
    total += amount;
  }
  return { rows, totalFen: total };
}

export type IncomeStatement = {
  readonly salesRevenueFen: number;
  readonly directCostFen: number;
  readonly grossProfitFen: number;
  readonly overheadFen: number;
  readonly profitBeforeDepreciationFen: number;
  readonly depreciationFen: number;
  readonly profitBeforeInterestFen: number;
  readonly financialExpenseFen: number;
  readonly profitBeforeTaxFen: number;
  readonly incomeTaxFen: number;
  readonly netProfitFen: number;
};

/** 把费用区 13 格按报表归属分成四堆（口径同 overheadStatement，一律读日志） */
function splitExpenses(
  state: GameState,
  seatId: string,
  year: number,
  rules: Rules,
): { overhead: number; depreciation: number; financial: number; tax: number } {
  let overhead = 0;
  let depreciation = 0;
  let financial = 0;
  let tax = 0;
  for (const cell of EXPENSE_ACCOUNTS) {
    const amount = yearExpense(state, seatId, year, cell);
    const m = mappingOf(rules, cell);
    if (m.table === OVERHEAD_TABLE) overhead += amount;
    else if (m.row === '折旧') depreciation += amount;
    else if (m.row === '财务费用') financial += amount;
    else if (m.row === '所得税') tax += amount;
    else throw new Error(`费用区「${cell}」映射到了未知的利润表行「${m.row}」`);
  }
  return { overhead, depreciation, financial, tax };
}

/**
 * 利润表。结构见 02 号文档 §九：
 *   销售收入 − 直接成本 = 毛利 − 综合费用 = 折旧前利润 − 折旧 = 支付利息前利润
 *   − 财务费用 = 税前利润 − 所得税 = 年度净利润
 *
 * 「利息和贴息走**财务费用**，不进综合费用表」「折旧在利润表单独一行」——
 * D7 手填档要保住的认知点 2、3 就落在这个函数的分堆逻辑里。
 */
export function incomeStatement(state: GameState, seatId: string, year: number, rules: Rules): IncomeStatement {
  const s = splitExpenses(state, seatId, year, rules);
  const revenue = sumByAccount(state, seatId, year, '销售收入');
  const direct = sumByAccount(state, seatId, year, '直接成本');
  const gross = revenue - direct;
  const beforeDep = gross - s.overhead;
  const beforeInterest = beforeDep - s.depreciation;
  const beforeTax = beforeInterest - s.financial;
  return {
    salesRevenueFen: revenue,
    directCostFen: direct,
    grossProfitFen: gross,
    overheadFen: s.overhead,
    profitBeforeDepreciationFen: beforeDep,
    depreciationFen: s.depreciation,
    profitBeforeInterestFen: beforeInterest,
    financialExpenseFen: s.financial,
    profitBeforeTaxFen: beforeTax,
    incomeTaxFen: s.tax,
    netProfitFen: beforeTax - s.tax,
  };
}

// ============================================================================
// 贷款额度（S030 / S197）
// ============================================================================

/**
 * 可贷额度 = 上年所有者权益 × 3 − （长贷余额 + 短贷余额）。
 * 是按**余额**算的滚动约束，不是每年新增额度。
 *
 * 示范局校验（S197）：第一年末权益 53 → 53×3 = 159，已借 30 → 尚可贷 129。
 * 「其他贷款」（D6 的高利贷台阶）不占这个额度。
 */
export function creditLimit(priorYearEquityFen: number, rules: Rules): number {
  return priorYearEquityFen * rules.loans.creditLimitMultiplier;
}

export function outstandingCountedLoans(seat: Seat, rules: Rules): number {
  let total = 0;
  for (const loan of seat.loans) {
    if (loan.kind === 'other' && rules.loans.otherLoans.exemptFromCreditLimit) continue;
    total += loan.principalFen;
  }
  return total;
}

export function availableCredit(seat: Seat, priorYearEquityFen: number, rules: Rules): number {
  return creditLimit(priorYearEquityFen, rules) - outstandingCountedLoans(seat, rules);
}
