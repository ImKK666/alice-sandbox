// engine/draft/meeting.ts —— 订货会的撮合（04 号文档 §2-5）
//
// 广告费投放表是**产品 × 市场**的网格（image18），所以排序也按格子来：
//
//     for 市场 in [本地, 区域, 国内, 亚洲, 国际]:        # 由内向外
//         for 产品 in [P1, P2, P3, P4]:
//             参选队伍 = 该格广告费 ≥ 1W 且已获该市场准入的队
//             按该格广告费 降序 排队
//             轮次制：第1名选1张 → 第2名选1张 → … → 回到第1名，
//                     直到该格订单选完，或所有队伍放弃
//
// 平手裁决顺序：① 该市场的广告费总额 → ② 上年所有者权益（**低者优先，扶弱**）→ ③ 掷骰
//
// 由内向外的市场顺序让本地单先被分完，逼着有野心的队去开拓外圈；
// 「权益低者优先」是个温和的追赶机制，防止第一名滚雪球到游戏失去悬念。
//
// ---------------------------------------------------------------------------
// 关于「选单由偏好函数执行」（D11-3 对 D9 的修正）
//
// D9 原本写「订货会出价**与选单**」16 次模型调用/局。但选单是轮次制蛇形选秀，
// 一格可能轮 3~5 次、5 市场 × 4 产品 = 20 格，若每轮调一次模型，单次订货会就是几十次调用、
// 每次等 3~10 秒，课堂彻底卡死。
//
// 改为：**出价调用同时产出一组选单偏好权重**，轮到谁时由规则按权重打分取最高。
// 调用次数锁死在 16 次，AI 的意志仍然完整传达。本文件就是那个「规则」。
// 真人席位在 M5 里则是把 pickBest() 换成等待玩家点击 —— 排队与轮次逻辑完全复用。

import { orderUnitPriceFen } from '../money.ts';
import { compareCodePoints, nextInt, rollDie, type RngState } from '../rng.ts';
import type { Rules } from '../rules.ts';
import { MARKET_INDEX, PRODUCT_INDEX } from '../structure.ts';
import type { AdSpend, IsoId, MarketId, Order } from '../types.ts';
import type { Cell, OrderPool } from './pool.ts';

/** 广告费投放表的一格。就是 types.ts 的 AdSpend，别名只为读起来贴近盘面 */
export type AdCell = AdSpend;

/**
 * 选单偏好权重（D11-3）。全部是整数 —— 引擎里不出现小数。
 * 一格之内所有卡的单价是一样的（同产品同市场同年份），所以格内比较看的是后四项。
 */
export type PickPreference = {
  /** 数量权重：正 = 喜欢大单 */
  readonly qtyWeight: number;
  /** 账期权重：正 = 讨厌长账期（打分时取负） */
  readonly termPenalty: number;
  /** 交货期权重：正 = 喜欢宽松的交货期 */
  readonly deadlineWeight: number;
  /** 保底单价下限（分）。该格单价低于它就整格放弃 */
  readonly minUnitPriceFen: number;
  /** 单张最大数量（产能上限），超过就不碰这张 */
  readonly maxQty: number;
  /**
   * 本次订货会**总共**敢接多少个产品。
   *
   * 这一条比 maxQty 重要得多：蛇形轮次制会一圈一圈地发牌，只限制单张大小的话，
   * 一支队伍能在 20 个格子里攒下远超产能的订单，年末全部违约。
   * 「卖的单子多，产能高，但是费用也高……**量力而行**」—— S205/S206 的原话。
   */
  readonly maxTotalQty: number;
  /** 没有资质时要不要接需要 ISO 的单（一般 false —— 接了必然违约） */
  readonly acceptUnqualifiedIso: boolean;
};

export type Bidder = {
  readonly seatId: string;
  readonly ads: readonly AdCell[];
  readonly prefs: PickPreference;
  readonly marketAccess: readonly MarketId[];
  readonly isoQualified: readonly IsoId[];
  /** 平手裁决第二顺位：低者优先 */
  readonly priorYearEquityFen: number;
};

export type Award = { readonly seatId: string; readonly order: Order };

/** 一格的撮合结果，供讲评与「每格几家在抢」的公开视图用 */
export type CellReport = {
  readonly cell: Cell;
  readonly ranking: readonly { readonly seatId: string; readonly adFen: number }[];
  readonly awards: readonly Award[];
  readonly unsold: number;
};

export type MeetingResult = {
  readonly awards: readonly Award[];
  readonly reports: readonly CellReport[];
  readonly rngState: RngState;
};

function adOf(bidder: Bidder, cell: Cell): number {
  for (const a of bidder.ads) {
    if (a.market === cell.market && a.product === cell.product) return a.amountFen;
  }
  return 0;
}

function marketTotalOf(bidder: Bidder, market: MarketId): number {
  let total = 0;
  for (const a of bidder.ads) if (a.market === market) total += a.amountFen;
  return total;
}

/** 这张卡这支队能不能接、值不值得接。committed = 本场已经接下了多少个 */
function acceptable(order: Order, bidder: Bidder, committed: number): boolean {
  if (order.qty > bidder.prefs.maxQty) return false;
  if (committed + order.qty > bidder.prefs.maxTotalQty) return false;
  if (order.isoRequired !== null && !bidder.isoQualified.includes(order.isoRequired)) {
    return bidder.prefs.acceptUnqualifiedIso;
  }
  return true;
}

/** 格内打分。单价在格内是常数，所以只比数量 / 账期 / 交货期 */
export function scoreOrder(order: Order, prefs: PickPreference): number {
  return (
    prefs.qtyWeight * order.qty -
    prefs.termPenalty * order.paymentTermQuarters +
    prefs.deadlineWeight * order.deliveryDeadlineQuarter
  );
}

/** 从剩下的卡里挑最合意的一张；没有可接受的就返回 null（= 本格放弃） */
export function pickBest(orders: readonly Order[], bidder: Bidder, committed = 0): Order | null {
  let best: Order | null = null;
  let bestScore = 0;
  for (const o of orders) {
    if (!acceptable(o, bidder, committed)) continue;
    const s = scoreOrder(o, bidder.prefs);
    // 同分时取 id 小的，保证确定性
    if (best === null || s > bestScore || (s === bestScore && o.id < best.id)) {
      best = o;
      bestScore = s;
    }
  }
  return best;
}

/**
 * 一格的排队。返回按名次排好的席位 id。
 *
 * 参选门槛：该格广告费 ≥ minAdSpendToParticipate 且**已获该市场准入**。
 * 投 0 就不能在那个格子选单 —— 包括本地市场。
 */
export function buildCellQueue(
  cell: Cell,
  bidders: readonly Bidder[],
  rules: Rules,
  rngState: RngState,
): { queue: readonly Bidder[]; rngState: RngState } {
  const eligible = bidders.filter(
    (b) => adOf(b, cell) >= rules.orderMeeting.minAdSpendToParticipateFen && b.marketAccess.includes(cell.market),
  );

  // 掷骰放在排序**之前**、按席位 id 的码位序逐个掷 —— 这样骰子的消耗顺序与
  // 广告费大小无关，同一个种子下永远一致。
  const ordered = [...eligible].sort((a, b) => compareCodePoints(a.seatId, b.seatId));
  let rng = rngState;
  const dice = new Map<string, number>();
  for (const b of ordered) {
    const [d, next] = rollDie(rng);
    dice.set(b.seatId, d);
    rng = next;
  }

  const queue = ordered.slice().sort((a, b) => {
    const byCell = adOf(b, cell) - adOf(a, cell);
    if (byCell !== 0) return byCell;
    const byMarket = marketTotalOf(b, cell.market) - marketTotalOf(a, cell.market);
    if (byMarket !== 0) return byMarket;
    // 扶弱：上年权益低者优先
    const byEquity = a.priorYearEquityFen - b.priorYearEquityFen;
    if (byEquity !== 0) return byEquity;
    const byDie = (dice.get(b.seatId) ?? 0) - (dice.get(a.seatId) ?? 0);
    if (byDie !== 0) return byDie;
    return compareCodePoints(a.seatId, b.seatId);
  });

  return { queue, rngState: rng };
}

/**
 * 跑完整场撮合。
 *
 * M2（无头 / RuleBot）直接用它一次跑完；
 * M5 的服务端会按格驱动 buildCellQueue + pickBest，在每次挑单之间插入回合令牌与倒计时 ——
 * 排队与轮次逻辑是同一份，不存在第二个实现。
 */
export function runSelection(
  pool: OrderPool,
  bidders: readonly Bidder[],
  rules: Rules,
  rngState: RngState,
): MeetingResult {
  let rng = rngState;
  const awards: Award[] = [];
  const reports: CellReport[] = [];
  // 本场累计接了多少个 —— 产能约束是跨格生效的，不是每格各算各的
  const committed = new Map<string, number>();

  for (const entry of pool.cells) {
    const cell = entry.cell;
    const built = buildCellQueue(cell, bidders, rules, rng);
    rng = built.rngState;
    const queue = built.queue;

    const unitPriceFen = orderUnitPriceFen(PRODUCT_INDEX[cell.product], MARKET_INDEX[cell.market], pool.year);
    let remaining = [...entry.orders];
    const cellAwards: Award[] = [];
    // 保底单价下限：整格放弃的队一开始就不进轮次
    const active = queue.filter((b) => unitPriceFen >= b.prefs.minUnitPriceFen);
    const passed = new Set<string>();

    // 轮次制：第 1 名选 1 张 → 第 2 名选 1 张 → … → 回到第 1 名
    let guard = 0;
    while (remaining.length > 0 && passed.size < active.length) {
      if (++guard > active.length * entry.orders.length + active.length + 1) break;
      for (const bidder of active) {
        if (remaining.length === 0) break;
        if (passed.has(bidder.seatId)) continue;
        const choice = pickBest(remaining, bidder, committed.get(bidder.seatId) ?? 0);
        if (choice === null) {
          passed.add(bidder.seatId);
          continue;
        }
        remaining = remaining.filter((o) => o.id !== choice.id);
        committed.set(bidder.seatId, (committed.get(bidder.seatId) ?? 0) + choice.qty);
        const award: Award = { seatId: bidder.seatId, order: choice };
        awards.push(award);
        cellAwards.push(award);
      }
    }

    reports.push({
      cell,
      ranking: queue.map((b) => ({ seatId: b.seatId, adFen: adOf(b, cell) })),
      awards: cellAwards,
      unsold: remaining.length,
    });
  }

  return { awards, reports, rngState: rng };
}

/**
 * 试探轮之后向玩家展示什么（D5 的待定细节之一）。
 * 默认只给「每格几家在抢 + 自己拿到了什么」，不公开别队的金额 ——
 * 具体由 session.disclosure 决定，见 redact.ts。
 */
export function heatMap(reports: readonly CellReport[]): readonly { cell: Cell; contenders: number; unsold: number }[] {
  return reports.map((r) => ({ cell: r.cell, contenders: r.ranking.length, unsold: r.unsold }));
}

/** 掷骰次数（测试用：确认平手裁决真的消耗了随机流） */
export function diceConsumed(cellCount: number, biddersPerCell: number): number {
  return cellCount * biddersPerCell;
}

/** 供测试构造 Bidder 时用的稳妥默认值 */
export function defaultPreference(rules: Rules): PickPreference {
  return {
    qtyWeight: 10,
    termPenalty: 6,
    deadlineWeight: 3,
    minUnitPriceFen: rules.products.P1.directCostFen,
    maxQty: 6,
    maxTotalQty: 24,
    acceptUnqualifiedIso: false,
  };
}

/** 一次性抽一个 0~n-1 的下标（供 M5 的「超时自动 pass」等场景复用） */
export function pickIndex(rngState: RngState, n: number): [number, RngState] {
  return nextInt(rngState, 0, n - 1);
}
