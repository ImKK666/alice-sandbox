// web/board/board-layout.ts —— 94 个格位的坐标表
//
// **这是规则资产，不是界面代码。** 它记录的是「这张实体盘上有哪些格子、
// 它们叫什么、彼此挨着谁」—— 换一套配色、换一个前端框架都不该动它。
//
// ---------------------------------------------------------------------------
// 「同构复刻」而不是「1:1 复刻」（D11-1 对 D8 的修订）
//
// 我打开 `沙盘素材/内嵌图片/image6.png` 逐块看过：
//   · 财务中心整块（应收/应付/现金/长贷 FY1-FY5/短贷 Q1-Q4/其他贷款）—— **180° 倒印**
//   · 费用区 12 个绿椭圆 + 折旧 —— **180° 倒印**
//   · 左侧那张业务流程图 —— **180° 倒印**
//   · 营销与规划中心（市场准入 5 张、P1-P4 生产资格、ISO 资格）—— **90° 侧转**
//   · 生产中心、物流中心 —— 正的
//
// 原因不是版式设计，是**桌游家具特性**：这是一张摊在桌上、五个角色围坐四周的实体盘，
// 财务总监坐对面。所以把 image6 当背景位图直接贴的话，屏幕上约 40% 的中文是倒的或侧的。
//
// 本表因此保证的是：**格位集合、名称、分区归属、邻接关系完全一致，朝向统一为可读**。
// 相对位置也照抄（财务在左上、费用区在右上、生产在中、物流在下、营销在右），
// 这样线上线下仍然能一一对上 —— 那才是 D8 要拟物盘面的真正理由。
//
// ---------------------------------------------------------------------------
// 坐标系
//
// 一律用 0~100 的百分比，不写像素。盘面按容器宽度等比缩放，
// D10 定死最小宽度 1440、不做响应式，所以一套坐标够用。
//
// 数字是**算出来的不是手敲的** —— `row()` / `col()` 两个小工具从起点、宽度、间距推。
// 94 个格子手敲坐标必然会有一两个差半格，而那种错在测试里看不出来，只有肉眼能看出来。

import { EXPENSE, ISOS, MARKETS, MATERIALS, PRODUCTS } from '../../engine/structure.ts';
import type { ExpenseAccountId } from '../../engine/types.ts';

export type BoardZone = '财务中心' | '生产中心' | '物流中心' | '营销与规划中心' | '费用区';

/**
 * 格位类型。决定这一格里放什么、怎么取值、动画时筹码往哪飞。
 * 与 `AccountId` 不是一回事 —— 一个科目可能对应多个格子（应收款有四期）。
 */
export type CellKind =
  | 'cash'
  | 'receivable'
  | 'payable'
  | 'loanLong'
  | 'loanShort'
  | 'loanOther'
  | 'line'
  | 'tag'
  | 'netValue'
  | 'materialWarehouse'
  | 'materialTransit'
  | 'materialOrder'
  | 'productWarehouse'
  | 'productOrder'
  | 'market'
  | 'license'
  | 'iso'
  | 'expense';

export type BoardCell = {
  readonly id: string;
  readonly label: string;
  readonly zone: BoardZone;
  readonly kind: CellKind;
  /** 左上角与尺寸，均为 0~100 的百分比 */
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** 关联的规则标识：产品 / 原料 / 市场 / ISO / 费用格名。取值时用 */
  readonly key?: string;
  /** 序号：应收款第几期、贷款第几格、线位第几号 */
  readonly index?: number;
};

export type BoardZoneBox = {
  readonly zone: BoardZone;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
};

// ============================================================================
// 排布工具
// ============================================================================

type Box = { x: number; y: number; w: number; h: number };

/** 横排 n 格 */
function row(x0: number, y: number, w: number, h: number, gap: number, n: number): Box[] {
  return Array.from({ length: n }, (_, i) => ({ x: x0 + i * (w + gap), y, w, h }));
}

/** 竖排 n 格 */
function col(x: number, y0: number, w: number, h: number, gap: number, n: number): Box[] {
  return Array.from({ length: n }, (_, i) => ({ x, y: y0 + i * (h + gap), w, h }));
}

function cells(
  boxes: readonly Box[],
  zone: BoardZone,
  kind: CellKind,
  make: (i: number) => { id: string; label: string; key?: string; index?: number },
): BoardCell[] {
  return boxes.map((b, i) => {
    const m = make(i);
    return {
      id: m.id,
      label: m.label,
      zone,
      kind,
      ...b,
      ...(m.key === undefined ? {} : { key: m.key }),
      ...(m.index === undefined ? {} : { index: m.index }),
    };
  });
}

// ============================================================================
// 五个分区
// ============================================================================

export const ZONES: readonly BoardZoneBox[] = [
  { zone: '财务中心', x: 1.0, y: 3.0, w: 46.0, h: 27.5 },
  { zone: '费用区', x: 48.5, y: 3.0, w: 50.5, h: 27.5 },
  { zone: '生产中心', x: 1.0, y: 32.0, w: 76.0, h: 31.0 },
  { zone: '营销与规划中心', x: 78.5, y: 32.0, w: 20.5, h: 31.0 },
  { zone: '物流中心', x: 1.0, y: 64.5, w: 98.0, h: 34.0 },
];

const AGING = ['一期', '二期', '三期', '四期'] as const;

// ---------------------------------------------------------------- 财务中心（22）
//
// 应收款 4 + 应付款 4 + 现金库 1 + 长贷 FY1-FY5 5 + 短贷 Q1-Q4 4 + 其他贷款 Q1-Q4 4 = 22
//
// ⚠️「其他贷款」这一区盘面上有、PPT 全程未使用（01 §4.1）。D6 把它启用为破产三级台阶的
//    第二级（高利贷），所以格子必须画出来 —— 学生要能看见自己借了高利贷。

const FINANCE: readonly BoardCell[] = [
  // 第 1 行：应收款四期 + 现金库（现金库跨两行，因为它是这张盘上最常被看的一格）
  ...cells(row(2.5, 7.0, 7.4, 5.0, 0.6, 4), '财务中心', 'receivable', (i) => ({
    id: `ar-${i + 1}`,
    label: `应收款 ${AGING[i]}`,
    index: i + 1,
  })),
  { id: 'cash', label: '现金库', zone: '财务中心', kind: 'cash', x: 34.5, y: 7.0, w: 11.9, h: 10.6 },
  // 第 2 行：应付款四期
  ...cells(row(2.5, 12.6, 7.4, 5.0, 0.6, 4), '财务中心', 'payable', (i) => ({
    id: `ap-${i + 1}`,
    label: `应付款 ${AGING[i]}`,
    index: i + 1,
  })),
  // 第 3 行：长期贷款 FY1…FY5。5 年期借入时放 FY5，逐年往 FY1 挪，挪到头即到期还本（S032）
  ...cells(row(2.5, 18.2, 8.3, 5.0, 0.6, 5), '财务中心', 'loanLong', (i) => ({
    id: `loan-long-${i + 1}`,
    label: `长贷 FY${i + 1}`,
    index: i + 1,
  })),
  // 第 4 行：短期贷款 Q1…Q4 与其他贷款 Q1…Q4
  ...cells(row(2.5, 23.8, 5.0, 5.0, 0.5, 4), '财务中心', 'loanShort', (i) => ({
    id: `loan-short-${i + 1}`,
    label: `短贷 Q${i + 1}`,
    index: i + 1,
  })),
  ...cells(row(26.0, 23.8, 4.8, 5.0, 0.4, 4), '财务中心', 'loanOther', (i) => ({
    id: `loan-other-${i + 1}`,
    label: `其他 Q${i + 1}`,
    index: i + 1,
  })),
];

// ---------------------------------------------------------------- 费用区（13）
//
// 12 个费用格 + 1 个折旧格，排布逐字照 01 §4.5（它抄的是 image56 / S105 的盘面）：
//
//     税金      贴息      利息
//     维修费    产品研发费  租金        折旧
//     管理费    广告费    转产费
//     市场开拓费 ISO认证费  其他
//
// 注意格名用的是**盘面上的字**（「维修费」），不是报表上的字（「设备维护费」）——
// 这正是 D8 举的那个漂移例子，两个词各有各的正确位置。

const EXPENSE_GRID: readonly (readonly ExpenseAccountId[])[] = [
  [EXPENSE.tax, EXPENSE.discountInterest, EXPENSE.interest],
  [EXPENSE.maintenance, EXPENSE.rnd, EXPENSE.rent],
  [EXPENSE.admin, EXPENSE.advertising, EXPENSE.changeover],
  [EXPENSE.marketDevelopment, EXPENSE.iso, EXPENSE.other],
];

/** 费用区某一格的格位 id。别处要指向某一格时用它，不要拼字符串 */
export function expenseCellId(account: ExpenseAccountId): string {
  return `expense-${account}`;
}

const EXPENSE_CELLS: readonly BoardCell[] = [
  ...EXPENSE_GRID.flatMap((names, r) =>
    cells(row(50.0, 7.0 + r * 5.6, 11.5, 4.8, 1.0, 3), '费用区', 'expense', (c) => ({
      id: expenseCellId(names[c] ?? EXPENSE.other),
      label: names[c] ?? '',
      key: names[c] ?? '',
    })),
  ),
  // 折旧单独一格，摆在第二行右侧 —— 与盘面一致，也提示它在利润表上是单独一行（D7 认知点 3）
  {
    id: expenseCellId(EXPENSE.depreciation),
    label: EXPENSE.depreciation,
    zone: '费用区',
    kind: 'expense',
    key: EXPENSE.depreciation,
    x: 87.5,
    y: 12.6,
    w: 11.0,
    h: 4.8,
  },
];

// ---------------------------------------------------------------- 生产中心（30）
//
// 大厂房 6 条线位（编号 1–6）+ 小厂房 4 条线位（编号 7–10），
// 每条线位竖排三格：生产线 / 标识 / 生产线净值（01 §4.2）。

const SLOT_W = 6.3;
const SLOT_GAP = 0.7;
const BIG_SLOTS = 6;
const SMALL_SLOTS = 4;

function slotX(n: number): number {
  // 大小厂房之间留一道更宽的缝，对应盘面上那条分隔线
  return n <= BIG_SLOTS ? 2.5 + (n - 1) * (SLOT_W + SLOT_GAP) : 47.0 + (n - BIG_SLOTS - 1) * (SLOT_W + SLOT_GAP);
}

const SLOT_NUMBERS = Array.from({ length: BIG_SLOTS + SMALL_SLOTS }, (_, i) => i + 1);

const PRODUCTION: readonly BoardCell[] = SLOT_NUMBERS.flatMap((n): BoardCell[] => [
  { id: `line-${n}`, label: '生产线', zone: '生产中心', kind: 'line', index: n, x: slotX(n), y: 38.0, w: SLOT_W, h: 12.5 },
  { id: `tag-${n}`, label: '标识', zone: '生产中心', kind: 'tag', index: n, x: slotX(n), y: 51.2, w: SLOT_W, h: 5.0 },
  { id: `netvalue-${n}`, label: '净值', zone: '生产中心', kind: 'netValue', index: n, x: slotX(n), y: 56.9, w: SLOT_W, h: 4.6 },
]);

/** 线位号 → 属于哪个厂房。界面画分隔线、判容量都用它 */
export function factoryOfSlot(slot: number): 'large' | 'small' {
  return slot <= BIG_SLOTS ? 'large' : 'small';
}

// ---------------------------------------------------------------- 物流中心（18）
//
// 库房 8（R1-R4 + P1-P4）+ 在途 2（**只有 R3/R4 有**）+ 订单区 8（R1-R4 + P1-P4）= 18
//
// 「R3/R4 才有在途格」是原材料提前期差异的**盘面证据**（01 §4.3 / 02 §3.3）：
// R1/R2 提前 1 季，R3/R4 提前 2 季，所以后者中途要有个地方待着。

const LOGISTICS: readonly BoardCell[] = [
  ...cells(row(2.5, 69.5, 9.5, 7.0, 1.2, 4), '物流中心', 'materialWarehouse', (i) => ({
    id: `mat-wh-${MATERIALS[i]}`,
    label: `${MATERIALS[i]}原材料库`,
    key: MATERIALS[i] ?? '',
  })),
  // 在途只有 R3/R4 两格，横坐标**对齐它们各自的库房** —— 位置本身就是规则的一部分：
  // 学生看见「只有第 3、4 列上面多一个格子」，就看见了提前期的差异
  ...cells(
    [2, 3].map((i) => ({ x: 2.5 + i * (9.5 + 1.2), y: 78.0, w: 9.5, h: 5.5 })),
    '物流中心',
    'materialTransit',
    (i) => ({ id: `mat-transit-${MATERIALS[i + 2]}`, label: `${MATERIALS[i + 2]}在途`, key: MATERIALS[i + 2] ?? '' }),
  ),
  ...cells(row(2.5, 85.0, 9.5, 7.0, 1.2, 4), '物流中心', 'materialOrder', (i) => ({
    id: `mat-order-${MATERIALS[i]}`,
    label: `${MATERIALS[i]}订单`,
    key: MATERIALS[i] ?? '',
  })),
  ...cells(row(52.0, 69.5, 10.5, 7.0, 1.2, 4), '物流中心', 'productWarehouse', (i) => ({
    id: `prod-wh-${PRODUCTS[i]}`,
    label: `${PRODUCTS[i]}产品库`,
    key: PRODUCTS[i] ?? '',
  })),
  ...cells(row(52.0, 85.0, 10.5, 7.0, 1.2, 4), '物流中心', 'productOrder', (i) => ({
    id: `prod-order-${PRODUCTS[i]}`,
    label: `${PRODUCTS[i]}订单`,
    key: PRODUCTS[i] ?? '',
  })),
];

// ---------------------------------------------------------------- 营销与规划中心（11）
//
// 市场准入 5（本地/区域/国内/亚洲/国际，**由内向外**）+ P1-P4 生产资格 4 + ISO 2 = 11。
// 由内向外这个顺序不是排版偏好 —— 它同时是订货会选单的遍历顺序（04 §2-5）。

const MARKET_LABELS: readonly string[] = ['本地市场准入', '区域市场准入', '国内市场准入', '亚洲市场准入', '国际市场准入'];

const MARKETING: readonly BoardCell[] = [
  ...cells(col(79.8, 37.5, 8.6, 4.4, 0.7, 5), '营销与规划中心', 'market', (i) => ({
    id: `market-${MARKETS[i]}`,
    label: MARKET_LABELS[i] ?? '',
    key: MARKETS[i] ?? '',
  })),
  ...cells(col(89.6, 37.5, 8.6, 3.5, 0.6, 4), '营销与规划中心', 'license', (i) => ({
    id: `license-${PRODUCTS[i]}`,
    label: `${PRODUCTS[i]} 生产资格`,
    key: PRODUCTS[i] ?? '',
  })),
  ...cells(col(89.6, 54.1, 8.6, 3.5, 0.6, 2), '营销与规划中心', 'iso', (i) => ({
    id: `iso-${ISOS[i]}`,
    label: `${ISOS[i]} 资格`,
    key: ISOS[i] ?? '',
  })),
];

// ============================================================================
// 全表
// ============================================================================

export const BOARD_CELLS: readonly BoardCell[] = [
  ...FINANCE,
  ...EXPENSE_CELLS,
  ...PRODUCTION,
  ...LOGISTICS,
  ...MARKETING,
];

/** 01 号文档逐项点出来的分区格数。`board-layout.test.ts` 拿它当断言 */
export const EXPECTED_CELL_COUNT: { readonly [K in BoardZone]: number } = {
  财务中心: 22,
  生产中心: 30,
  物流中心: 18,
  营销与规划中心: 11,
  费用区: 13,
};

export const TOTAL_CELLS = 94;

export function cellById(id: string): BoardCell | null {
  return BOARD_CELLS.find((c) => c.id === id) ?? null;
}

export function cellsOfZone(zone: BoardZone): readonly BoardCell[] {
  return BOARD_CELLS.filter((c) => c.zone === zone);
}

/** 格位中心点，供动画算飞行轨迹 */
export function centerOf(cell: BoardCell): { readonly x: number; readonly y: number } {
  return { x: cell.x + cell.w / 2, y: cell.y + cell.h / 2 };
}
