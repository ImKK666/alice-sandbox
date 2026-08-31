// engine/draft/driver.ts —— 订货会的**可暂停**驱动器
//
// 04 §2-5 的撮合是蛇形轮次制：每格按广告费排队，第 1 名选一张、第 2 名选一张……
// 转回第 1 名，直到该格订单选完或所有队伍放弃。
//
// `runSelection()` 一次跑完整场 —— 那是给 RuleBot 和批量模拟用的。
// 真人要一张一张点，所以这里把同一个循环**拆成可暂停的状态机**。
//
// ⚠️ 排队与平手裁决**没有第二份实现**：本文件直接调 `buildCellQueue()` / `pickBest()`，
//    和无头那条路径是同一个函数、同一个随机流。meeting.ts 的注释里写的就是这个计划：
//    「M5 的服务端会按格驱动 buildCellQueue + pickBest，在每次挑单之间插入回合令牌与倒计时」。
//
// ---------------------------------------------------------------------------
// 为什么它住在 engine/ 而不是 web/
//
// M3 时它写在 `web/state/draft-driver.ts`，因为当时只有单机热座一条路径。
// M5 的服务端也要按格驱动它 —— 而**服务端不许 import 界面层**（分层是单向的）。
// 挪进引擎之后三条路径共用同一份：单机真人 · 联机真人 · 无头机器人。
//
// 留在界面的只有 `warningsFor()` —— 那是给玩家看的提示文案，不是规则。
//
// ---------------------------------------------------------------------------
// ⚖️ 裁定（R-21，M3 定的，这里原样保留）：真人挑单**不做可接受性过滤**，只做提示
//
// `pickBest()` 会按 prefs 拒掉「量太大」「要 ISO 但没资质」的单。真人版全部放行。
// 依据是 D6 的「放行 + 三级台阶」：接一张交不出的单，年末按 20% 缴违约罚款 ——
// 那是这游戏最该被学生亲身体会的一课，系统替他挡掉就等于把课上没了。

import { orderUnitPriceFen } from '../money.ts';
import { seedRng, type RngState } from '../rng.ts';
import type { Rules } from '../rules.ts';
import type { Session } from '../session.ts';
import { MARKET_INDEX, PRODUCT_INDEX } from '../structure.ts';
import type { AdSpend, GameState, Order } from '../types.ts';
import { buildCellQueue, pickBest, type Award, type Bidder, type CellReport, type PickPreference } from './meeting.ts';
import { buildOrderPool, type Cell, type OrderPool } from './pool.ts';

/** 真人席位的兜底偏好：只在「自动选完剩下的」时用到，尽量宽松 */
export const HUMAN_FALLBACK_PREFS: PickPreference = {
  qtyWeight: 10,
  termPenalty: 4,
  deadlineWeight: 2,
  minUnitPriceFen: 0,
  maxQty: 99,
  maxTotalQty: 999,
  acceptUnqualifiedIso: false,
};

export type DraftRound = 'trial' | 'formal';

export type DraftState = {
  readonly round: DraftRound;
  readonly year: number;
  readonly pool: OrderPool;
  readonly bidders: readonly Bidder[];
  /** 当前在第几格（pool.cells 的下标）。等于 cells.length 表示全场结束 */
  readonly cellIndex: number;
  /** 本格的排队名次（已扣掉未获准入 / 投放不足门槛的队） */
  readonly queue: readonly Bidder[];
  /** 轮到 queue 里的第几位 */
  readonly turn: number;
  /** 本格还剩哪些卡 */
  readonly remaining: readonly Order[];
  /** 本格已放弃的席位 */
  readonly passed: readonly string[];
  /** 全场累计接单量（跨格生效，S205「量力而行」） */
  readonly committed: readonly { readonly seatId: string; readonly qty: number }[];
  readonly awards: readonly Award[];
  readonly reports: readonly CellReport[];
  /** 本格已发出的卡，用于生成 CellReport */
  readonly cellAwards: readonly Award[];
  readonly rng: RngState;
};

export function committedOf(state: DraftState, seatId: string): number {
  for (const c of state.committed) if (c.seatId === seatId) return c.qty;
  return 0;
}

function addCommitted(
  committed: readonly { readonly seatId: string; readonly qty: number }[],
  seatId: string,
  qty: number,
): readonly { readonly seatId: string; readonly qty: number }[] {
  const found = committed.some((c) => c.seatId === seatId);
  if (found) return committed.map((c) => (c.seatId === seatId ? { seatId, qty: c.qty + qty } : c));
  return [...committed, { seatId, qty }];
}

/**
 * 开一场订货会。
 *
 * 订单池与平手骰走**按年派生的子随机流**（`seed:pool:年` / `seed:meeting:年`），
 * 与 runner.ts 逐字相同 —— 这样试探轮与正式轮拿到同一个池、同一组骰子，
 * 「试选」才是忠实的预演；而且不管前面掷过多少骰子，第 N 年的池都不变。
 */
export function startDraft(
  round: DraftRound,
  game: GameState,
  rules: Rules,
  session: Session,
  ads: readonly {
    readonly seatId: string;
    readonly ads: readonly AdSpend[];
    /**
     * 这一队的选单偏好。**不给就用真人兜底那份。**
     *
     * D11-3 定的是「出价调用**同时产出**一组选单偏好权重，选单由规则按权重执行」。
     * 无头那条路（`runner.ts` 的 `bidderOf`）一直是这么走的，联机这条路原来
     * 一律塞 `HUMAN_FALLBACK_PREFS` —— 于是托管席位在联机里会去抢它明明接不下的大单，
     * 而在批量跑局里不会。同一局在两条路上打出两种结果，数值平衡就白调了。
     * 真人席位仍然不给（他们自己点单，偏好函数只在「自动选完剩下的」时才用到）。
     */
    readonly prefs?: PickPreference;
  }[],
): DraftState {
  const year = game.year;
  const poolRng = seedRng(`${session.seed}:pool:${year}`);
  const { pool } = buildOrderPool(year, game.seats.length, rules, poolRng, year * 100000);

  const bidders: Bidder[] = game.seats.map((seat) => ({
    seatId: seat.id,
    ads: ads.find((a) => a.seatId === seat.id)?.ads ?? [],
    prefs: ads.find((a) => a.seatId === seat.id)?.prefs ?? HUMAN_FALLBACK_PREFS,
    marketAccess: seat.marketAccess,
    isoQualified: seat.isoQualified,
    priorYearEquityFen: seat.priorYearEquityFen,
  }));

  const base: DraftState = {
    round,
    year,
    pool,
    bidders,
    cellIndex: 0,
    queue: [],
    turn: 0,
    remaining: [],
    passed: [],
    committed: [],
    awards: [],
    reports: [],
    cellAwards: [],
    rng: seedRng(`${session.seed}:meeting:${year}`),
  };
  return openCell(base, rules);
}

/** 进入第 cellIndex 格：排队、发牌。若该格无人参选就直接记录并跳到下一格 */
function openCell(state: DraftState, rules: Rules): DraftState {
  let s = state;
  for (;;) {
    const entry = s.pool.cells[s.cellIndex];
    if (entry === undefined) return s; // 全场结束

    const built = buildCellQueue(entry.cell, s.bidders, rules, s.rng);
    const next: DraftState = {
      ...s,
      queue: built.queue,
      rng: built.rngState,
      turn: 0,
      remaining: entry.orders,
      passed: [],
      cellAwards: [],
    };
    if (built.queue.length > 0) return next;

    // 无人投放这一格 —— 整格流拍，直接记录后进下一格
    s = closeCell(next);
    if (s.pool.cells[s.cellIndex] === undefined) return s;
  }
}

function closeCell(state: DraftState): DraftState {
  const entry = state.pool.cells[state.cellIndex];
  if (entry === undefined) return state;
  const report: CellReport = {
    cell: entry.cell,
    ranking: state.queue.map((b) => ({
      seatId: b.seatId,
      adFen: b.ads.find((a) => a.market === entry.cell.market && a.product === entry.cell.product)?.amountFen ?? 0,
    })),
    awards: state.cellAwards,
    unsold: state.remaining.length,
  };
  return { ...state, reports: [...state.reports, report], cellIndex: state.cellIndex + 1 };
}

/** 全场是否已经结束 */
export function draftFinished(state: DraftState): boolean {
  return state.cellIndex >= state.pool.cells.length;
}

/** 当前该谁挑；全场结束返回 null */
export function currentTurn(
  state: DraftState,
): { readonly bidder: Bidder; readonly cell: Cell; readonly rank: number } | null {
  if (draftFinished(state)) return null;
  const entry = state.pool.cells[state.cellIndex];
  const bidder = state.queue[state.turn];
  if (entry === undefined || bidder === undefined) return null;
  return { bidder, cell: entry.cell, rank: state.turn + 1 };
}

/** 本格单价（格内所有卡相同：同产品同市场同年份） */
export function cellUnitPriceFen(state: DraftState): number {
  const entry = state.pool.cells[state.cellIndex];
  if (entry === undefined) return 0;
  return orderUnitPriceFen(PRODUCT_INDEX[entry.cell.product], MARKET_INDEX[entry.cell.market], state.year);
}

/** 轮到下一位；一圈转完 / 全员放弃 / 卡发完 → 收格进下一格 */
function advanceTurn(state: DraftState, rules: Rules): DraftState {
  if (state.remaining.length === 0 || state.passed.length >= state.queue.length) {
    return openCell(closeCell(state), rules);
  }
  let turn = state.turn;
  for (let i = 0; i < state.queue.length; i++) {
    turn = (turn + 1) % state.queue.length;
    const b = state.queue[turn];
    if (b !== undefined && !state.passed.includes(b.seatId)) {
      return { ...state, turn };
    }
  }
  return openCell(closeCell(state), rules);
}

/** 当前这位挑走一张 */
export function pick(state: DraftState, orderId: number, rules: Rules): DraftState {
  const turn = currentTurn(state);
  if (turn === null) return state;
  const order = state.remaining.find((o) => o.id === orderId);
  if (order === undefined) return state;

  const award: Award = { seatId: turn.bidder.seatId, order };
  return advanceTurn(
    {
      ...state,
      remaining: state.remaining.filter((o) => o.id !== orderId),
      committed: addCommitted(state.committed, turn.bidder.seatId, order.qty),
      awards: [...state.awards, award],
      cellAwards: [...state.cellAwards, award],
    },
    rules,
  );
}

/** 当前这位放弃本格（本格之后不再轮到他，下一格重新排队） */
export function passCell(state: DraftState, rules: Rules): DraftState {
  const turn = currentTurn(state);
  if (turn === null) return state;
  return advanceTurn({ ...state, passed: [...state.passed, turn.bidder.seatId] }, rules);
}

/**
 * 「剩下的自动选完」。
 *
 * 课堂上订货会本来就能吃掉整节课（07 §D11-2：第 5 年一场订货会 120 张卡），
 * 所以必须有一个让老师提速的出口。自动选用的是引擎的 `pickBest()` +
 * 每席位的 prefs —— 与 RuleBot 走同一条路径，不是另写一套简化逻辑。
 */
export function autoFinish(state: DraftState, rules: Rules): DraftState {
  let s = state;
  let guard = 0;
  while (!draftFinished(s)) {
    if (++guard > 10000) break; // 防死循环。正常情况远远用不到
    const turn = currentTurn(s);
    if (turn === null) break;
    const choice = pickBest(s.remaining, turn.bidder, committedOf(s, turn.bidder.seatId));
    s = choice === null ? passCell(s, rules) : pick(s, choice.id, rules);
  }
  return s;
}

/**
 * 一位超时了：**自动 pass，且本轮不再轮到该队**。
 *
 * 07 §R4 把这条钉在 M5 协议第一版：「订货会每次挑单硬倒计时 20 秒 + 超时自动 pass
 * 且本轮不再轮到该队，这条必须在 M5 的协议第一版就有，事后加会牵动整个 draft 状态机」。
 *
 * 落地上它就**是** passCell —— passed 名单本来就管「本格之后不再轮到」，
 * 所以这里不需要第二套逻辑，只需要一个能说清语义的名字。
 */
export function timeoutPass(state: DraftState, rules: Rules): DraftState {
  return passCell(state, rules);
}

/** 某席位这一场选到的全部订单 */
export function awardsFor(state: DraftState, seatId: string): readonly Order[] {
  return state.awards.filter((a) => a.seatId === seatId).map((a) => a.order);
}

/** 试探轮反馈：每格几家在抢、剩几张。**不含任何金额** —— 密封的是金额不是热度 */
export function heatOf(
  state: DraftState,
): readonly { readonly cell: Cell; readonly contenders: number; readonly unsold: number }[] {
  return state.reports.map((r) => ({ cell: r.cell, contenders: r.ranking.length, unsold: r.unsold }));
}
