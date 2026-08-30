// engine/structure.ts —— D10 的「结构」
//
// D10 划了一条工程纪律：
//   · **参数**（从 rules.config.json 读）：税率、罚款率、贴现率、利率、价格等标量。
//     25% 改 33%，引擎一行不用动。
//   · **结构**（写死在本文件，但引擎里凡用到的地方都从这些定义表遍历、绝不写字面量）：
//     市场数、产品数、原料数、线位数、费用区格数。
//
// 为什么这些是结构不是参数 —— 整套数值围绕它们咬合：
//   · 单价公式的年份项 −0.5(y−2) 专为 6 年设计。外推到第 10 年，
//     本地 P1 单价跌到 2.0W = 直接成本，毛利归零。
//   · 市场解锁表：国际市场第五年才开，6 年里只能用 2 年。
//   · 折旧表：4 年折完，正好卡在 6 年跨度里。
// 年限本身按 D11-2 的修订放在 rules.global.years（换年限 = 换一份 rules 配置文件），
// 不在这里写死。

import type {
  ExpenseAccountId,
  FactoryTypeId,
  IsoId,
  LineTypeId,
  MarketId,
  MaterialId,
  ProductId,
} from './types.ts';

/** 四种产品，顺序即研发阶梯 */
export const PRODUCTS: readonly ProductId[] = ['P1', 'P2', 'P3', 'P4'];

/** 四种原材料。R3/R4 盘面上多一格「在途」 */
export const MATERIALS: readonly MaterialId[] = ['R1', 'R2', 'R3', 'R4'];

/** 五个市场，**由内向外** —— 这个顺序同时是选单的遍历顺序（04 §2-5） */
export const MARKETS: readonly MarketId[] = ['local', 'regional', 'domestic', 'asian', 'international'];

export const ISOS: readonly IsoId[] = ['ISO9000', 'ISO14000'];

export const LINE_TYPES: readonly LineTypeId[] = ['manual', 'automatic', 'flexible', 'leased'];

export const FACTORY_TYPES: readonly FactoryTypeId[] = ['large', 'small'];

/** 费用区 13 格，顺序逐字抄自盘面 image56 / S105 */
export const EXPENSE_ACCOUNTS: readonly ExpenseAccountId[] = [
  '税金',
  '贴息',
  '利息',
  '维修费',
  '产品研发费',
  '租金',
  '管理费',
  '广告费',
  '转产费',
  '市场开拓费',
  'ISO认证费',
  '其他',
  '折旧',
];

/**
 * 报表科目的具名索引。
 *
 * `AccountId` 的取值本身就是中文（'现金'、'应收款'……）—— 它们是**盘面的词汇**，
 * 不是界面文案，所以不进 web 的文案表。但也不该在各处写成字面量：
 * D10 的工程纪律说得很清楚，「结构」写死为常量，**凡用到的地方都从一份定义表遍历**。
 *
 * 有了这张表，界面引用科目时写 `ACCOUNT.cash` 而不是 `'现金'`：
 * 拼错是编译期错误，而不是一个永远查不到流水的空白展开。
 */
export const ACCOUNT = {
  cash: '现金',
  receivables: '应收款',
  rawMaterials: '原材料',
  workInProgress: '在制品',
  finishedGoods: '产成品',
  factory: '厂房',
  productionLines: '生产线',
  constructionInProgress: '在建工程',
  longTermLiabilities: '长期负债',
  shortTermLiabilities: '短期负债',
  otherLiabilities: '其他负债',
  taxPayable: '应交所得税',
  shareCapital: '股东资本',
  salesRevenue: '销售收入',
  directCost: '直接成本',
  depreciation: '折旧',
  tax: '税金',
} as const;

/**
 * 费用区 13 格的具名索引。理由同 `ACCOUNT`：格名是**盘面的词汇**不是界面文案，
 * 但也不该在各处写成字面量。写 `EXPENSE.rent` 而不是 `'租金'`，拼错是编译期错误。
 */
export const EXPENSE = {
  tax: '税金',
  discountInterest: '贴息',
  interest: '利息',
  maintenance: '维修费',
  rnd: '产品研发费',
  rent: '租金',
  admin: '管理费',
  advertising: '广告费',
  changeover: '转产费',
  marketDevelopment: '市场开拓费',
  iso: 'ISO认证费',
  other: '其他',
  depreciation: '折旧',
} as const satisfies { readonly [k: string]: ExpenseAccountId };

/** 单价公式里的产品项 i = 1…4 */
export const PRODUCT_INDEX: { readonly [K in ProductId]: number } = { P1: 1, P2: 2, P3: 3, P4: 4 };

/** 单价公式里的市场项 m = 0…4（本地 = 0） */
export const MARKET_INDEX: { readonly [K in MarketId]: number } = {
  local: 0,
  regional: 1,
  domestic: 2,
  asian: 3,
  international: 4,
};

/** 一年四个季度 */
export const QUARTERS: readonly number[] = [1, 2, 3, 4];

/** 盘面上应收款有四格：一期 … 四期 */
export const RECEIVABLE_SLOTS = 4;

/** 盘面上最多 10 个线位（与厂房容量分开：厂房容量限制的是能放几条） */
export const MAX_LINE_SLOTS = 10;

/** 流程表的步数：年初 8 · 每季 22 · 年末 5 */
export const YEAR_START_STEPS = 8;
export const QUARTER_STEPS = 22;
export const YEAR_END_STEPS = 5;

/** 第 22 步对账公式引用的两步：(1) + (20) − (21) */
export const STEP_QUARTER_OPENING = 1;
export const STEP_QUARTER_INCOME_TOTAL = 20;
export const STEP_QUARTER_EXPENSE_TOTAL = 21;
export const STEP_QUARTER_RECONCILE = 22;

/** 全部为零的费用区（新的一年 / 结账后） */
export function emptyExpenseZone(): { readonly [K in ExpenseAccountId]: number } {
  return {
    税金: 0,
    贴息: 0,
    利息: 0,
    维修费: 0,
    产品研发费: 0,
    租金: 0,
    管理费: 0,
    广告费: 0,
    转产费: 0,
    市场开拓费: 0,
    ISO认证费: 0,
    其他: 0,
    折旧: 0,
  };
}
