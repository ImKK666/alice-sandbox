// web/reports/model.ts —— 三张报表的行模型与判错
//
// D7 定的三档（全自动 / 关键填空 / 全手填判错）**只是同一份数据的不同遮罩**，
// 引擎只实现一份科目流水。所以这里也只有一份行定义：
//
//     Row = { key, label, fen（引擎算出的正确值）, tier（哪一档要玩家填）, kind }
//
// 三档的差别只在 `tier` 上：
//   auto      —— 一个都不填
//   keyFields —— 只填 tier === 'key' 的行（季末对账、两侧合计、年度净利）
//   manual    —— 除小标题外全填
//
// ---------------------------------------------------------------------------
// 判错的两条硬要求（07 号文档 R6，已从「对策」升格为 M3 验收硬项）
//
//   ① **绝不能只靠颜色**。必须同时有符号和差额数字（`✗ 差 3W`）。
//      理由三条：色盲；黑白打印机；`print-color-adjust` 默认 economy
//      且用户在打印预览里的「背景图形」勾选框优先级高于 CSS、JS 无法强制 ——
//      「全手填判错」档打印出来会是一张看不出哪里错的纸。
//   ② 差额要给**方向**（多填还是少填），不能只说「不对」。

import { OVERHEAD_TABLE, balanceSheet, incomeStatement, overheadStatement } from '../../engine/ledger.ts';
import type { Rules } from '../../engine/rules.ts';
import type { ReportMode } from '../../engine/session.ts';
import { ACCOUNT } from '../../engine/structure.ts';
import type { AccountId, GameState, Seat } from '../../engine/types.ts';
import { T } from '../i18n/text.ts';

/** 这一行在哪一档要玩家填 */
export type RowTier = 'never' | 'key' | 'full';

export type ReportRow = {
  readonly key: string;
  readonly label: string;
  /** 引擎算出的正确值（分） */
  readonly fen: number;
  readonly tier: RowTier;
  /** section = 小标题行，不参与判错；total = 合计行，画粗线 */
  readonly kind: 'item' | 'section' | 'total';
  /** 能展开看科目流水的行，给出对应科目 */
  readonly account?: AccountId;
  /** 缩进层级 */
  readonly indent?: number;
};

export type Report = {
  readonly id: string;
  readonly title: string;
  readonly rows: readonly ReportRow[];
};

/** 某一档下这一行要不要玩家填 */
export function isEditable(row: ReportRow, mode: ReportMode): boolean {
  if (row.kind === 'section') return false;
  if (mode === 'auto') return false;
  if (mode === 'keyFields') return row.tier === 'key';
  return row.tier !== 'never';
}

// ============================================================================
// 资产负债表
// ============================================================================

export function balanceSheetReport(seat: Seat, rules: Rules): Report {
  const b = balanceSheet(seat, rules);
  const r = T.reports.rows;
  return {
    id: 'balance',
    title: T.reports.balanceSheet,
    rows: [
      { key: 'ca', label: r.currentAssets, fen: 0, tier: 'never', kind: 'section' },
      { key: 'cash', label: r.cash, fen: b.cashFen, tier: 'full', kind: 'item', account: ACCOUNT.cash, indent: 1 },
      { key: 'ar', label: r.receivables, fen: b.receivablesFen, tier: 'full', kind: 'item', account: ACCOUNT.receivables, indent: 1 },
      { key: 'wip', label: r.workInProgress, fen: b.workInProgressFen, tier: 'full', kind: 'item', account: ACCOUNT.workInProgress, indent: 1 },
      { key: 'fg', label: r.finishedGoods, fen: b.finishedGoodsFen, tier: 'full', kind: 'item', account: ACCOUNT.finishedGoods, indent: 1 },
      { key: 'rm', label: r.rawMaterials, fen: b.rawMaterialsFen, tier: 'full', kind: 'item', account: ACCOUNT.rawMaterials, indent: 1 },
      { key: 'ca_total', label: r.currentAssetsTotal, fen: b.currentAssetsTotalFen, tier: 'key', kind: 'total' },

      { key: 'fa', label: r.fixedAssets, fen: 0, tier: 'never', kind: 'section' },
      { key: 'factory', label: r.factory, fen: b.factoryFen, tier: 'full', kind: 'item', account: ACCOUNT.factory, indent: 1 },
      { key: 'lines', label: r.productionLines, fen: b.productionLinesFen, tier: 'full', kind: 'item', account: ACCOUNT.productionLines, indent: 1 },
      { key: 'cip', label: r.constructionInProgress, fen: b.constructionInProgressFen, tier: 'full', kind: 'item', account: ACCOUNT.constructionInProgress, indent: 1 },
      { key: 'fa_total', label: r.fixedAssetsTotal, fen: b.fixedAssetsTotalFen, tier: 'key', kind: 'total' },

      { key: 'assets', label: r.totalAssets, fen: b.totalAssetsFen, tier: 'key', kind: 'total' },

      { key: 'liab', label: r.liabilities, fen: 0, tier: 'never', kind: 'section' },
      { key: 'long', label: r.longTerm, fen: b.longTermLiabilitiesFen, tier: 'full', kind: 'item', account: ACCOUNT.longTermLiabilities, indent: 1 },
      { key: 'short', label: r.shortTerm, fen: b.shortTermLiabilitiesFen, tier: 'full', kind: 'item', account: ACCOUNT.shortTermLiabilities, indent: 1 },
      { key: 'other', label: r.other, fen: b.otherLiabilitiesFen, tier: 'full', kind: 'item', account: ACCOUNT.otherLiabilities, indent: 1 },
      { key: 'tax', label: r.taxPayable, fen: b.incomeTaxPayableFen, tier: 'full', kind: 'item', account: ACCOUNT.taxPayable, indent: 1 },
      { key: 'liab_total', label: r.liabilitiesTotal, fen: b.liabilitiesTotalFen, tier: 'key', kind: 'total' },

      { key: 'eq', label: r.equity, fen: 0, tier: 'never', kind: 'section' },
      { key: 'capital', label: r.shareCapital, fen: b.shareCapitalFen, tier: 'full', kind: 'item', account: ACCOUNT.shareCapital, indent: 1 },
      { key: 'retained', label: r.retainedEarnings, fen: b.retainedEarningsFen, tier: 'full', kind: 'item', indent: 1 },
      { key: 'net', label: r.netProfit, fen: b.netProfitOfYearFen, tier: 'key', kind: 'item', indent: 1 },
      { key: 'eq_total', label: r.equityTotal, fen: b.ownersEquityTotalFen, tier: 'key', kind: 'total' },

      { key: 'le_total', label: r.liabilitiesAndEquity, fen: b.totalLiabilitiesAndEquityFen, tier: 'key', kind: 'total' },
    ],
  };
}

// ============================================================================
// 利润表
// ============================================================================

export function incomeStatementReport(state: GameState, seatId: string, year: number, rules: Rules): Report {
  const p = incomeStatement(state, seatId, year, rules);
  const r = T.reports.rows;
  return {
    id: 'income',
    title: T.reports.incomeStatement,
    rows: [
      { key: 'revenue', label: r.salesRevenue, fen: p.salesRevenueFen, tier: 'full', kind: 'item', account: ACCOUNT.salesRevenue },
      { key: 'direct', label: r.directCost, fen: p.directCostFen, tier: 'full', kind: 'item', account: ACCOUNT.directCost },
      { key: 'gross', label: r.grossProfit, fen: p.grossProfitFen, tier: 'key', kind: 'total' },
      { key: 'overhead', label: r.overhead, fen: p.overheadFen, tier: 'full', kind: 'item' },
      { key: 'beforeDep', label: r.profitBeforeDepreciation, fen: p.profitBeforeDepreciationFen, tier: 'key', kind: 'total' },
      // 认知点 3：折旧在利润表单独一行，不算综合费用
      { key: 'dep', label: r.depreciation, fen: p.depreciationFen, tier: 'full', kind: 'item', account: ACCOUNT.depreciation },
      { key: 'beforeInt', label: r.profitBeforeInterest, fen: p.profitBeforeInterestFen, tier: 'key', kind: 'total' },
      // 认知点 2：利息和贴息走财务费用，不进综合费用表
      { key: 'financial', label: r.financialExpense, fen: p.financialExpenseFen, tier: 'full', kind: 'item' },
      { key: 'beforeTax', label: r.profitBeforeTax, fen: p.profitBeforeTaxFen, tier: 'key', kind: 'total' },
      { key: 'tax', label: r.incomeTax, fen: p.incomeTaxFen, tier: 'full', kind: 'item', account: ACCOUNT.tax },
      { key: 'net', label: r.netProfitOfYear, fen: p.netProfitFen, tier: 'key', kind: 'total' },
    ],
  };
}

// ============================================================================
// 综合费用表
// ============================================================================

export function overheadReport(state: GameState, seatId: string, year: number, rules: Rules): Report {
  const o = overheadStatement(state, seatId, year, rules);
  // 行名来自 rules.config.json 的 expenseAccounts.mapping —— 那是「维修费 → 设备维护费」
  // 这类盘面/报表用词漂移的唯一登记处，不在界面里再抄一遍。
  const rows: ReportRow[] = o.rows.map((row, i) => {
    const account = expenseCellFor(rules, row.row);
    return {
      key: `oh_${i}`,
      label: row.row,
      fen: row.amountFen,
      tier: 'full',
      kind: 'item',
      // exactOptionalPropertyTypes：可选属性要么不写，要么给真值，不能写 undefined
      ...(account === undefined ? {} : { account }),
    };
  });
  rows.push({ key: 'oh_total', label: T.reports.rows.overheadTotal, fen: o.totalFen, tier: 'key', kind: 'total' });
  return { id: 'overhead', title: T.reports.overheadStatement, rows };
}

/** 报表行名 → 费用区格名（反查 mapping，用于「展开看流水」） */
function expenseCellFor(rules: Rules, reportRow: string): AccountId | undefined {
  for (const [cell, target] of Object.entries(rules.expenseMapping)) {
    if (target === `${OVERHEAD_TABLE}.${reportRow}`) return cell as AccountId;
  }
  return undefined;
}

// ============================================================================
// 判错
// ============================================================================

export type Verdict =
  | { readonly kind: 'empty' }
  | { readonly kind: 'ok' }
  | { readonly kind: 'wrong'; readonly diffFen: number };

/**
 * 判一格。
 * @param entered 玩家填的（分）。null = 没填
 */
export function judge(entered: number | null, correctFen: number): Verdict {
  if (entered === null) return { kind: 'empty' };
  if (entered === correctFen) return { kind: 'ok' };
  return { kind: 'wrong', diffFen: entered - correctFen };
}

/** 整张表还有几处不对（没填的也算不对，否则「空着交卷」就全对了） */
export function wrongCount(report: Report, mode: ReportMode, entries: Readonly<Record<string, number | null>>): number {
  let n = 0;
  for (const row of report.rows) {
    if (!isEditable(row, mode)) continue;
    const v = judge(entries[row.key] ?? null, row.fen);
    if (v.kind !== 'ok') n += 1;
  }
  return n;
}
