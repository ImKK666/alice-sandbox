// web/reports/review-card.ts —— 年末复盘卡（M8）
//
// D3 的验收标准第 2 条是「学生**说得出自己为什么亏钱**」。M1~M6 只完成了机器那一半：
// 报表算得分毫不差，但一张资产负债表回答不了「为什么」——
// 它给的是**结果的快照**，而「为什么」要的是**这一年发生了什么**。
//
// 这张卡就是那另一半。三个问题，三张表：
//
//   ① 年初你押下了什么，年末拿回了什么   → 承诺 vs 兑现
//   ② 接的单变成钱的路上，在哪一层漏光了 → 利润桥
//   ③ 钱到底流去了哪里，最紧张时剩多少   → 现金桥 + 最低点
//
// ---------------------------------------------------------------------------
// 「计划」从哪来 —— 这是本文件唯一需要解释的设计决定
//
// 年初第 2 步「新年度规划会议」在实体沙盘里是**在白纸上做预算**（S198），
// 引擎那一步是 `idle`，不产生任何状态。所以系统里没有一份「玩家填的计划」。
//
// 补一个「计划输入框」要往 `GameState` 上加字段 —— 而 07 号文档的 M8 验收第 1 条是
// 「全部视觉改动只动 web/，engine/ 与 server/ 零改动」。为了一张复盘卡去破分层，
// 换来的还是一份**玩家自己填的、可以随便填的**数字，教学价值接近零。
//
// 所以这里取的是另一个口径，也正是 07 对复盘卡的原话 ——「**纯事件日志生成**」：
//
//     计划 = 你在年初**已经用真金白银押下去的东西**
//            （接了哪些单 = 承诺了多少交货；广告费投了多少；长贷借了多少）
//     实际 = 年末这些承诺兑现了多少
//
// 押下去的每一笔都在事件日志里，不是玩家的自我陈述。「我本来打算……」在复盘课上
// 恰恰是最没有用的一句话；「你接了 8 张单只交出去 5 张」才是能往下追的那一句。
//
// ---------------------------------------------------------------------------
// 两条恒等式，把这张卡钉在账上
//
//   期初现金 + Σ流入 − Σ流出 = 期末现金        （不变量②的逐年切片）
//   期初权益 + 年度净利       = 期末权益        （权益只由损益变动；讲师修正也配平到「其他」）
//
// `web/test/review-card.test.ts` 拿 golden 重放出来的真实状态逐年验这两条。
// 它们成立，就说明这张卡上没有一个数字是「另算的」—— 全部来自同一份流水。

import { eventsOf, incomeStatement } from '../../engine/ledger.ts';
import type { Rules } from '../../engine/rules.ts';
import { ACCOUNT, EXPENSE } from '../../engine/structure.ts';
import type { AccountId, GameState, LedgerEvent, Order, Seat } from '../../engine/types.ts';
import { T } from '../i18n/text.ts';
import { formatW } from '../components/money.ts';

// ============================================================================
// 类型
// ============================================================================

/**
 * 桥上的一行。
 *   open     起点（承诺收入）
 *   sub/add  中间的加减项
 *   subtotal 小计，画细线
 *   close    终点（年度净利），画粗线
 */
export type BridgeKind = 'open' | 'add' | 'sub' | 'subtotal' | 'close';

export type BridgeLine = {
  readonly key: string;
  readonly label: string;
  readonly fen: number;
  readonly kind: BridgeKind;
  /** 有科目的行可以点开看流水 */
  readonly account?: AccountId;
};

/** 现金桥的一行：某个科目这一年进出了多少 */
export type CashFlowRow = {
  readonly account: AccountId;
  readonly inFen: number;
  readonly outFen: number;
  readonly netFen: number;
  readonly count: number;
};

/** 这一年现金最紧张的那一刻 */
export type LowPoint = {
  readonly cashFen: number;
  /**
   * 「年初 / Q2 / 年末」。
   *
   * ⚠️ 存的是**算好的字符串**而不是 `quarter` 那个数字：年初与年末两个阶段的 `quarter` 是 0，
   *    直接渲染就会出现「第 0 季」。第一版就是这么渲出来的 —— 而最低点十有八九落在年末
   *    （维护费、罚款、折旧全在那五步里），也就是说这一条**几乎必错**。
   */
  readonly when: string;
  readonly step: number;
  readonly note: string;
  /** 全年有几笔之后现金是负的 */
  readonly negativeSteps: number;
};

/** 订单的承诺与兑现 */
export type OrderTally = {
  readonly taken: number;
  readonly delivered: number;
  readonly missed: number;
  readonly takenFen: number;
  readonly deliveredFen: number;
  readonly missedFen: number;
};

/**
 * 一句诊断。
 *
 * ⚠️ 每一条都必须是**这张卡上已有数字的重述**，不引入任何新的规则计算 ——
 *    界面里出现第二份规则实现是 web/README.md 明令禁止的。
 *    所以这里没有「你应该建第三条线」这种建议，只有「你接了 8 张交了 5 张」这种事实。
 *    判断留给老师和学生，那才是复盘课要发生的事。
 */
export type Finding = {
  readonly key: string;
  readonly severity: 'good' | 'warn' | 'bad';
  readonly text: string;
};

export type ReviewCard = {
  readonly year: number;
  readonly seatId: string;
  readonly seatName: string;
  /** 这一年是否已经结账。未结账时税还没提，卡上标「进行中」 */
  readonly closed: boolean;

  readonly openingCashFen: number;
  readonly closingCashFen: number;
  readonly openingEquityFen: number;
  readonly closingEquityFen: number;
  readonly netProfitFen: number;

  /** 年初押下去的：广告费与长贷借入 */
  readonly adSpendFen: number;
  readonly longLoanTakenFen: number;

  readonly orders: OrderTally;
  readonly profit: readonly BridgeLine[];
  readonly cash: readonly CashFlowRow[];
  readonly cashInFen: number;
  readonly cashOutFen: number;
  readonly lowPoint: LowPoint | null;
  readonly findings: readonly Finding[];
  readonly eventCount: number;
};

// ============================================================================
// 取数
// ============================================================================

/** 这个席位在这一年的现金净变动 */
function cashDeltaOfYear(state: GameState, seatId: string, year: number): number {
  let total = 0;
  for (const e of eventsOf(state, seatId, year)) total += e.cashDeltaFen;
  return total;
}

/**
 * 第 `year` 年末的现金 —— 从**当前**现金往回倒推。
 *
 * 不变量②保证 `Σ cashDelta === 期末 − 期初`，所以往回减掉之后各年的净变动，
 * 得到的就是那一年年末的真实余额。不需要另存快照，也不会与账本分叉。
 */
function closingCash(state: GameState, seat: Seat, year: number): number {
  let cash = seat.cashFen;
  for (let y = year + 1; y <= state.year; y++) cash -= cashDeltaOfYear(state, seat.id, y);
  return cash;
}

/**
 * 第 `year` 年末的所有者权益。
 *
 * 权益 = 股东资本 + Σ(历年净利)。这个游戏里没有增资减资，权益**只由损益变动** ——
 * 连讲师修正都配平到费用区「其他」（apply.ts），所以这条成立于任何时点，
 * 而不是只在结账后成立。
 */
function closingEquity(state: GameState, seat: Seat, year: number, rules: Rules): number {
  let equity = seat.shareCapitalFen;
  for (let y = 1; y <= year; y++) equity += incomeStatement(state, seat.id, y, rules).netProfitFen;
  return equity;
}

/** 本年接的单。第一年的两张赠单也算在内 —— 它们同样是「年初手里的承诺」（S026） */
function ordersOfYear(seat: Seat, year: number): readonly Order[] {
  return seat.orders.filter((o) => o.year === year);
}

function tallyOrders(orders: readonly Order[]): OrderTally {
  let delivered = 0;
  let deliveredFen = 0;
  let missed = 0;
  let missedFen = 0;
  let takenFen = 0;
  for (const o of orders) {
    takenFen += o.totalPriceFen;
    if (o.deliveredQuarter !== 0) {
      delivered += 1;
      deliveredFen += o.totalPriceFen;
    } else {
      missed += 1;
      missedFen += o.totalPriceFen;
    }
  }
  return { taken: orders.length, delivered, missed, takenFen, deliveredFen, missedFen };
}

/** 某科目本年的现金流出（取正数） */
function cashOutOf(events: readonly LedgerEvent[], account: AccountId): number {
  let total = 0;
  for (const e of events) {
    if (e.account === account && e.cashDeltaFen < 0) total -= e.cashDeltaFen;
  }
  return total;
}

/** 某科目本年的现金流入 */
function cashInOf(events: readonly LedgerEvent[], account: AccountId): number {
  let total = 0;
  for (const e of events) {
    if (e.account === account && e.cashDeltaFen > 0) total += e.cashDeltaFen;
  }
  return total;
}

/**
 * 现金桥：按科目把这一年的进出归堆，按净额绝对值从大到小排。
 *
 * 排序理由：复盘课上第一眼要看到的是**最大的那个口子**，不是科目表的原始顺序。
 */
function cashFlows(events: readonly LedgerEvent[]): readonly CashFlowRow[] {
  const acc = new Map<AccountId, { inFen: number; outFen: number; count: number }>();
  for (const e of events) {
    if (e.cashDeltaFen === 0) continue;
    const row = acc.get(e.account) ?? { inFen: 0, outFen: 0, count: 0 };
    if (e.cashDeltaFen > 0) row.inFen += e.cashDeltaFen;
    else row.outFen -= e.cashDeltaFen;
    row.count += 1;
    acc.set(e.account, row);
  }
  const rows: CashFlowRow[] = [];
  for (const [account, r] of acc) {
    rows.push({ account, inFen: r.inFen, outFen: r.outFen, netFen: r.inFen - r.outFen, count: r.count });
  }
  // 同额时按科目名排，保证同一份状态每次渲染顺序一致（课堂上两块屏幕要一样）
  rows.sort((a, b) => Math.abs(b.netFen) - Math.abs(a.netFen) || (a.account < b.account ? -1 : 1));
  return rows;
}

/**
 * 现金最低点。
 *
 * 这是整张卡上最有教学价值的一个数字：破产不是因为年末亏钱，是因为**年中某一刻付不出钱**。
 * 报表上看不到它 —— 资产负债表只有年末那一列。
 *
 * 事件按 seq 追加，filter 保序，所以这一遍就是这一年现金余额的真实走势。
 */
function lowestCash(events: readonly LedgerEvent[], openingFen: number): LowPoint | null {
  let running = openingFen;
  let negativeSteps = 0;
  let low: LowPoint | null = null;
  for (const e of events) {
    if (e.cashDeltaFen === 0) continue;
    running += e.cashDeltaFen;
    if (running < 0) negativeSteps += 1;
    if (low === null || running < low.cashFen) {
      low = { cashFen: running, when: whenLabel(e), step: e.step, note: e.note, negativeSteps: 0 };
    }
  }
  return low === null ? null : { ...low, negativeSteps };
}

/** 「年初 / Q2 / 年末」。与报表流水那一列同一种写法 */
function whenLabel(e: LedgerEvent): string {
  if (e.phase === 'quarter') return `Q${e.quarter}`;
  return e.phase === 'yearStart' ? T.hud.yearStart : T.hud.yearEnd;
}

// ============================================================================
// 利润桥
// ============================================================================

/**
 * 从「年初接了多少单」一路减到「年度净利」。
 *
 * 头两行是利润表上没有的 —— 利润表从**已确认的销售收入**起算，
 * 而没交出去的那部分订单根本进不了利润表，于是「我明明接了很多单」这个疑问
 * 在三张报表里是无法回答的。复盘卡把它补在最上面。
 */
function profitBridge(
  state: GameState,
  seatId: string,
  year: number,
  rules: Rules,
  orders: OrderTally,
): readonly BridgeLine[] {
  const p = incomeStatement(state, seatId, year, rules);
  const r = T.reports.rows;
  const v = T.review.bridge;

  const lines: BridgeLine[] = [
    { key: 'taken', label: v.promised, fen: orders.takenFen, kind: 'open' },
    { key: 'missed', label: v.notDelivered, fen: -orders.missedFen, kind: 'sub' },
  ];

  // 差额行：确认收入与「接单 − 未交」对不上的部分。
  // 正常应当为 0（订单在自己那一年年末就违约作废，不会跨年交付），
  // 但**不假设它一定是 0** —— 如果哪天规则改成「顺延到下一年」，这一行会自己长出来，
  // 而不是让整张桥无声地对不上。
  const carry = p.salesRevenueFen - (orders.takenFen - orders.missedFen);
  if (carry !== 0) lines.push({ key: 'carry', label: v.otherRevenue, fen: carry, kind: 'add' });

  lines.push(
    { key: 'revenue', label: r.salesRevenue, fen: p.salesRevenueFen, kind: 'subtotal', account: ACCOUNT.salesRevenue },
    { key: 'direct', label: r.directCost, fen: -p.directCostFen, kind: 'sub', account: ACCOUNT.directCost },
    { key: 'gross', label: r.grossProfit, fen: p.grossProfitFen, kind: 'subtotal' },
    { key: 'overhead', label: r.overhead, fen: -p.overheadFen, kind: 'sub' },
    { key: 'dep', label: r.depreciation, fen: -p.depreciationFen, kind: 'sub', account: ACCOUNT.depreciation },
    { key: 'fin', label: r.financialExpense, fen: -p.financialExpenseFen, kind: 'sub' },
    { key: 'tax', label: r.incomeTax, fen: -p.incomeTaxFen, kind: 'sub', account: ACCOUNT.tax },
    { key: 'net', label: r.netProfitOfYear, fen: p.netProfitFen, kind: 'close' },
  );
  return lines;
}

// ============================================================================
// 诊断
// ============================================================================

/** 一年四季。与 engine/structure.ts 同一条纪律：这是结构不是参数 */
const QUARTERS_PER_YEAR = 4;

/** 占比（百分数，整数）。分母为 0 时返回 null，调用点负责不显示这一条 */
function percent(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.round((part * 100) / whole);
}

function findingsOf(
  card: Omit<ReviewCard, 'findings'>,
  profit: readonly BridgeLine[],
): readonly Finding[] {
  const f = T.review.findings;
  const found: Finding[] = [];
  const fenOf = (key: string): number => profit.find((l) => l.key === key)?.fen ?? 0;
  const gross = fenOf('gross');
  // 桥上的费用行是负数（它们是减项），取绝对值来说事
  const overhead = -fenOf('overhead');
  const depreciation = -fenOf('dep');
  const financial = -fenOf('fin');

  // ① 订单：接了多少、交出去多少。这是「为什么亏钱」最常见的第一层答案
  const o = card.orders;
  if (o.taken === 0) {
    found.push({ key: 'noOrders', severity: 'warn', text: f.noOrders() });
  } else if (o.missed === 0) {
    found.push({ key: 'ordersAllDone', severity: 'good', text: f.ordersAllDone(o.taken, formatW(o.takenFen)) });
  } else {
    const share = percent(o.missedFen, o.takenFen) ?? 0;
    found.push({
      key: 'ordersMissed',
      severity: share >= 30 ? 'bad' : 'warn',
      text: f.ordersMissed(o.taken, formatW(o.takenFen), o.missed, formatW(o.missedFen), share),
    });
  }

  // ② 毛利：交出去的货本身赚不赚钱
  if (gross <= 0 && card.orders.deliveredFen > 0) {
    found.push({ key: 'grossNegative', severity: 'bad', text: f.grossNegative(formatW(gross)) });
  }

  // ③ 固定开销：综合费用 + 折旧。这两笔**交不交货都要付**，是新手最容易忽略的一层
  const fixed = overhead + depreciation;
  const fixedShare = percent(fixed, gross);
  if (fixedShare !== null && fixedShare >= 60) {
    found.push({
      key: 'fixedHeavy',
      severity: fixedShare >= 100 ? 'bad' : 'warn',
      text: f.fixedHeavy(formatW(gross), formatW(overhead), formatW(depreciation), fixedShare),
    });
  } else if (gross <= 0 && fixed > 0) {
    // 毛利为零时上面那条算不出占比（分母是 0），可这恰恰是最该说的一年：
    // **一分钱毛利都没有，固定开销照样要付**。第一版漏了这个分支，
    // 于是「一张单都没接」的那些席位只拿到一句「没接单」，看不到代价有多大
    found.push({
      key: 'fixedNoGross',
      severity: 'bad',
      text: f.fixedNoGross(formatW(overhead), formatW(depreciation), formatW(fixed)),
    });
  }

  // ④ 财务费用：利息与贴息。「你在替银行打工」这句话要有数字撑着才说得出口
  const finShare = percent(financial, gross);
  if (financial > 0 && finShare !== null && finShare >= 20) {
    found.push({
      key: 'financialHeavy',
      severity: finShare >= 50 ? 'bad' : 'warn',
      text: f.financialHeavy(formatW(financial), formatW(gross), finShare),
    });
  }

  // ⑤ 现金最低点。破产是现金问题不是利润问题 —— 这一条要放在最后被读到
  const low = card.lowPoint;
  if (low !== null) {
    if (low.cashFen < 0) {
      found.push({
        key: 'cashNegative',
        severity: 'bad',
        text: f.cashNegative(formatW(low.cashFen), low.when, low.negativeSteps),
      });
    } else if (fixed > 0 && low.cashFen * QUARTERS_PER_YEAR < fixed) {
      // 「还剩 6W」听起来没事，直到你发现一个季度的固定开销就要 7.5W。
      // 拿这一年**自己的**固定开销当尺子，而不是拍一个「低于 10W 就警告」的阈值 ——
      // 后者是在界面里发明一条规则，而规则只有引擎能有（web/README.md）。
      // 一年四季是结构不是参数（engine/structure.ts 的同一条纪律），所以除以 4 是安全的。
      found.push({
        key: 'cashThin',
        severity: 'warn',
        text: f.cashThin(formatW(low.cashFen), low.when, formatW(Math.round(fixed / QUARTERS_PER_YEAR))),
      });
    } else {
      found.push({
        key: 'cashLow',
        severity: 'good',
        text: f.cashLow(formatW(low.cashFen), low.when),
      });
    }
  }

  // bad → warn → good。复盘课时间有限，最狠的那条要在最上面
  const rank = { bad: 0, warn: 1, good: 2 };
  return [...found].sort((a, b) => rank[a.severity] - rank[b.severity]);
}

// ============================================================================
// 组装
// ============================================================================

/** 这个席位有流水的年份，升序。没打过的年份不进年份选择器 */
export function playedYears(state: GameState, seatId: string): readonly number[] {
  const years = new Set<number>();
  for (const e of state.log) {
    if (e.seatId === seatId) years.add(e.year);
  }
  return [...years].sort((a, b) => a - b);
}

export function reviewCard(state: GameState, seat: Seat, year: number, rules: Rules): ReviewCard {
  const events = eventsOf(state, seat.id, year);
  const orders = tallyOrders(ordersOfYear(seat, year));

  const closingCashFen = closingCash(state, seat, year);
  const openingCashFen = closingCashFen - cashDeltaOfYear(state, seat.id, year);
  const closingEquityFen = closingEquity(state, seat, year, rules);
  const netProfitFen = incomeStatement(state, seat.id, year, rules).netProfitFen;

  const rows = cashFlows(events);
  let cashInFen = 0;
  let cashOutFen = 0;
  for (const r of rows) {
    cashInFen += r.inFen;
    cashOutFen += r.outFen;
  }

  const profit = profitBridge(state, seat.id, year, rules, orders);

  const base: Omit<ReviewCard, 'findings'> = {
    year,
    seatId: seat.id,
    seatName: seat.name,
    closed: seat.booksClosedYear >= year,
    openingCashFen,
    closingCashFen,
    openingEquityFen: closingEquityFen - netProfitFen,
    closingEquityFen,
    netProfitFen,
    // 科目名是**盘面的词汇**，走 engine/structure.ts 的具名索引，不在界面里写字面量
    adSpendFen: cashOutOf(events, EXPENSE.advertising),
    longLoanTakenFen: cashInOf(events, ACCOUNT.longTermLiabilities),
    orders,
    profit,
    cash: rows,
    cashInFen,
    cashOutFen,
    lowPoint: lowestCash(events, openingCashFen),
    eventCount: events.length,
  };

  return { ...base, findings: findingsOf(base, profit) };
}
