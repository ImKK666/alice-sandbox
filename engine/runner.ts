// engine/runner.ts —— 无头对局编排
//
// 把「35 个流程步」「订货会两轮」「破产三级台阶」串成一整局六年，全程不需要界面。
// D1 说得很直接：引擎必须能无头运行 —— 这是「单人测全功能」的前提，
// 也顺带白得了批量跑几百局做数值平衡的能力（D3 验收标准第 3 条）。
//
// ---------------------------------------------------------------------------
// 订货会的两轮制在这里落地（D5 严格复刻 S182–S192）
//
//   ① 非正式投放广告        advisor.bid(…, trial = null)
//   ② 非正式选单（试选）     runSelection() —— **在纯函数里跑，压根没碰真实状态**
//   ③ 全部收回              丢弃试选结果即可
//   ④ 正式投放广告（密封）    advisor.bid(…, trial = 试探轮反馈)  → 第 3 步真正花钱
//   ⑤ 正式选单              runSelection() → 第 4 步登记进订单库
//
// D5 说「全部收回、重来一次」要求选单能整体回滚，而**因为状态是不可变的，
// 回滚就是丢弃一个对象**。这里连丢弃都省了：试选走的是纯函数，真实状态从未被改动。
//
// ---------------------------------------------------------------------------
// ⚖️ 裁定：订单池与平手骰用「按年派生的子随机流」，不从 state.rngState 取
//
// `seedRng(seed + ':pool:' + 年份)`。两个好处：
//   · 试探轮与正式轮拿到**同一个订单池、同一组平手骰** —— 试选才是忠实的预演，
//     否则玩家在试探轮看到的局势与正式轮不是一回事，D5 的教学意图就没了
//   · 第 N 年的订单池与「前面掷过多少骰子」无关，回放和调数值时更好定位问题
// state.rngState 仍然保留在状态里（D6 的沙箱 fork 要用），只是订货会不消耗它。

import { advanceTo, apply } from './apply.ts';
import { buildOrderPool } from './draft/pool.ts';
import { runSelection, type Bidder, type MeetingResult } from './draft/meeting.ts';
import { STEPS_PER_YEAR, positionAt, positionIndex } from './flow.ts';
import { emergencyLoan, liquidationPlan } from './liquidate.ts';
import { ownersEquity } from './ledger.ts';
import { seedRng } from './rng.ts';
import { redactFor } from './redact.ts';
import type { Rules } from './rules.ts';
import type { Advisor, TrialFeedback, YearPlan } from './seats/advisor.ts';
import type { Session } from './session.ts';
import { createInitialState } from './state.ts';
import { stepModule } from './steps/index.ts';
import type { Action, GameState, Order, Seat } from './types.ts';

export type SeatStats = {
  readonly seatId: string;
  readonly name: string;
  readonly finalEquityFen: number;
  readonly finalCashFen: number;
  readonly cumulativeNetProfitFen: number;
  readonly ordersWon: number;
  readonly ordersDelivered: number;
  readonly ordersDefaulted: number;
  readonly bankrupt: boolean;
};

export type GameResult = {
  readonly state: GameState;
  readonly stats: readonly SeatStats[];
  /** 被引擎拒绝的动作数。机器人偶尔会试探性地提交不合法的动作，这是正常的 */
  readonly rejected: number;
  /** 触发过自动清算的次数 */
  readonly liquidations: number;
};

function seatOf(state: GameState, seatId: string): Seat {
  const s = state.seats.find((x) => x.id === seatId);
  if (s === undefined) throw new Error(`找不到席位 ${seatId}`);
  return s;
}

// ============================================================================
// 订货会
// ============================================================================

export type MeetingOutcome = {
  readonly trial: MeetingResult;
  readonly formal: MeetingResult;
  readonly formalAds: ReadonlyMap<string, readonly { market: Order['market']; product: Order['product']; amountFen: number }[]>;
};

function bidderOf(state: GameState, seatId: string, bid: ReturnType<Advisor['bid']>): Bidder {
  const seat = seatOf(state, seatId);
  return {
    seatId,
    ads: bid.ads,
    prefs: bid.prefs,
    marketAccess: seat.marketAccess,
    isoQualified: seat.isoQualified,
    priorYearEquityFen: seat.priorYearEquityFen,
  };
}

function feedbackOf(result: MeetingResult, seatId: string): TrialFeedback {
  return {
    heat: result.reports.map((r) => ({
      market: r.cell.market,
      product: r.cell.product,
      contenders: r.ranking.length,
      unsold: r.unsold,
    })),
    wouldWin: result.awards.filter((a) => a.seatId === seatId).length,
  };
}

/**
 * 跑一整场订货会（两轮），返回试探轮与正式轮的结果。
 * **不改变任何状态** —— 广告费的扣款与订单登记由调用方经 apply() 落地。
 */
export function runOrderMeeting(
  state: GameState,
  rules: Rules,
  session: Session,
  advisors: readonly Advisor[],
  plans: ReadonlyMap<string, YearPlan>,
): MeetingOutcome {
  const year = state.year;
  const poolRng = seedRng(`${session.seed}:pool:${year}`);
  const { pool } = buildOrderPool(year, state.seats.length, rules, poolRng, year * 100000);
  const meetingRng = seedRng(`${session.seed}:meeting:${year}`);

  const obsOf = (seatId: string) => redactFor(seatId, state, rules, session);
  const planOf = (seatId: string): YearPlan => {
    const p = plans.get(seatId);
    if (p === undefined) throw new Error(`席位 ${seatId} 没有年度规划`);
    return p;
  };

  // ① 非正式投放 → ② 非正式选单（试选）
  const informal = state.seats.map((seat, i) => {
    const advisor = advisors[i];
    if (advisor === undefined) throw new Error(`席位 ${seat.id} 没有控制者`);
    return bidderOf(state, seat.id, advisor.bid(obsOf(seat.id), planOf(seat.id), rules, null));
  });
  const trial = runSelection(pool, informal, rules, meetingRng);

  // ③ 全部收回 —— 试选走的是纯函数，真实状态从未被改动，所以这里什么都不用做。
  //    这就是 D5「整体回滚」在不可变状态下的样子。

  // ④ 正式投放（带着试探轮的反馈）→ ⑤ 正式选单
  const formal = state.seats.map((seat, i) => {
    const advisor = advisors[i];
    if (advisor === undefined) throw new Error(`席位 ${seat.id} 没有控制者`);
    return bidderOf(state, seat.id, advisor.bid(obsOf(seat.id), planOf(seat.id), rules, feedbackOf(trial, seat.id)));
  });
  const formalResult = runSelection(pool, formal, rules, meetingRng);

  const ads = new Map<string, readonly { market: Order['market']; product: Order['product']; amountFen: number }[]>();
  for (const b of formal) ads.set(b.seatId, b.ads);

  return { trial, formal: formalResult, formalAds: ads };
}

// ============================================================================
// 一整局
// ============================================================================

export function playGame(
  rules: Rules,
  session: Session,
  advisors: readonly Advisor[],
  seatNames: readonly string[],
  /**
   * 跑到第几步就停手（含）。不给就跑完整局。
   *
   * M6 的「预置存档开局」用它：让 RuleBot 替学生把前两年真打一遍，学生从第 3 年接手。
   * 07 §R4 定的是**跳过前 N 年用预置存档，不是缩短年限** —— D10 已论证六年是结构不是参数
   * （单价公式 −0.5(y−2)、国际市场第 5 年才解锁、折旧 4 年折完，全部围绕六年咬合）。
   *
   * 开这个口子而不是在 server/ 里另写一遍循环：另写一遍就是第二个实现，
   * 而两份实现必然发散 —— 那样「预置出来的第 3 年」与「真打到第 3 年」会是两个不同的局。
   */
  stopAtIndex?: number,
): GameResult {
  let state = createInitialState(rules, session, seatNames);
  let rejected = 0;
  let liquidations = 0;
  const plans = new Map<string, YearPlan>();
  const insolventYears = new Map<string, number>();
  let meeting: MeetingOutcome | null = null;

  const submit = (action: Action): void => {
    const result = apply(state, action, rules, session);
    if (result.ok) state = result.state;
    else rejected += 1;
  };

  /** 现金为负就走 D6 第一级：按流动性梯度自动清算 */
  const rescue = (): void => {
    for (const seat of state.seats) {
      if (seat.bankrupt || seat.cashFen >= 0) continue;
      const plan = liquidationPlan(seat, rules, -seat.cashFen, state.step);
      if (plan.length === 0) continue;
      liquidations += 1;
      for (const step of plan) {
        if (seatOf(state, seat.id).cashFen >= 0) break;
        submit(step.action);
      }
    }
  };

  const total = Math.min(stopAtIndex ?? Number.MAX_SAFE_INTEGER, STEPS_PER_YEAR * rules.global.years);
  for (let i = 1; i <= total; i++) {
    const pos = positionAt(i);
    const module = stepModule(pos.phase, pos.step);
    if (module === null) continue;

    // 年初第 2 步「新年度规划会议」：各队在白纸上做预算（S198），无现金流动。
    // 年度规划就在这一刻产生 —— M7 接 LLM 时，这里就是那 6 次调用之一。
    if (pos.phase === 'yearStart' && pos.step === 2) {
      for (let s = 0; s < state.seats.length; s++) {
        const seat = state.seats[s];
        const advisor = advisors[s];
        if (seat === undefined || advisor === undefined) continue;
        plans.set(seat.id, advisor.planYear(redactFor(seat.id, state, rules, session), rules));
      }
      // 第一年没有订货会 —— 两张赠单直接给，广告费投放表也是从第二年开始的（image18）
      const hasMeeting = pos.year >= 2 || !rules.orderMeeting.year1HasNoOrderMeeting;
      meeting = hasMeeting ? runOrderMeeting(state, rules, session, advisors, plans) : null;
    }

    // 决策步：让各席位提交
    if (module.meta.actions.length > 0) {
      for (let s = 0; s < state.seats.length; s++) {
        const seat = state.seats[s];
        const advisor = advisors[s];
        if (seat === undefined || advisor === undefined || seat.bankrupt) continue;
        const plan = plans.get(seat.id);
        if (plan === undefined) continue;

        // 年初第 3 步：正式轮的广告投放（密封表 + 真正扣款）
        if (pos.phase === 'yearStart' && pos.step === 3) {
          const ads = meeting?.formalAds.get(seat.id) ?? [];
          if (ads.length > 0) submit({ type: 'payAdvertising', seatId: seat.id, step: 3, ads });
          continue;
        }
        // 年初第 4 步：登记正式轮选到的订单
        if (pos.phase === 'yearStart' && pos.step === 4) {
          const won = meeting?.formal.awards.filter((a) => a.seatId === seat.id).map((a) => a.order) ?? [];
          if (won.length > 0) submit({ type: 'registerOrders', seatId: seat.id, step: 4, orders: won });
          continue;
        }
        // 季初第 3 步：现金为负就走 D6 第二级 —— 高利贷
        if (pos.phase === 'quarter' && pos.step === 3 && seat.cashFen < 0) {
          const loan = emergencyLoan(seat, rules);
          if (loan !== null) submit(loan);
        }

        for (const action of advisor.act(redactFor(seat.id, state, rules, session), plan, module.meta, rules)) {
          submit(action);
        }
      }
    }

    // 把光标推到本步（跑掉沿途的自动步）
    const advanced = advanceTo(state, i, rules, session);
    if (advanced.ok) state = advanced.state;
    else rejected += 1;

    // 光标绝不能跑到本步之后 —— 跑过头意味着某个动作把流程拖快了，
    // 中间那些步的决策机会会被静默吞掉（早期就踩过一次，见 apply.ts 里「随时进行」那段注释）。
    if (positionIndex(state) !== i) {
      throw new Error(`流程失步：处理到第 ${i} 步，光标却在第 ${positionIndex(state)} 步`);
    }

    if (state.phase === 'quarter' && state.step >= 1) rescue();

    // D6 第三级：年末结账后仍为负，记一个「资不抵债年」；连续两年出局
    if (pos.phase === 'yearEnd' && pos.step === 5) {
      const seats = state.seats.map((seat) => {
        if (seat.bankrupt) return seat;
        if (seat.cashFen >= 0) {
          insolventYears.set(seat.id, 0);
          return seat;
        }
        const streak = (insolventYears.get(seat.id) ?? 0) + 1;
        insolventYears.set(seat.id, streak);
        return streak >= 2 ? { ...seat, bankrupt: true } : seat;
      });
      state = { ...state, seats };
    }
  }

  return { state, stats: statsOf(state), rejected, liquidations };
}

function statsOf(state: GameState): readonly SeatStats[] {
  return state.seats.map((seat) => ({
    seatId: seat.id,
    name: seat.name,
    finalEquityFen: ownersEquity(seat),
    finalCashFen: seat.cashFen,
    // 结账后本年净利定格在 netProfitOfYearFen，以前年度都已滚进 retainedEarningsFen
    cumulativeNetProfitFen: seat.retainedEarningsFen + seat.netProfitOfYearFen,
    ordersWon: seat.orders.length,
    ordersDelivered: seat.orders.filter((o) => o.deliveredQuarter !== 0).length,
    ordersDefaulted: seat.orders.filter((o) => o.defaulted).length,
    bankrupt: seat.bankrupt,
  }));
}

/** 把光标一路推到终局（不提交任何动作），供冒烟脚本用 */
export function fastForward(state: GameState, rules: Rules, session: Session): GameState {
  const result = advanceTo(state, STEPS_PER_YEAR * rules.global.years, rules, session);
  return result.ok ? result.state : state;
}

/** 当前位置的序号，便于外部（服务端 / 界面）显示进度 */
export function progressOf(state: GameState, rules: Rules): { done: number; total: number } {
  return { done: positionIndex(state), total: STEPS_PER_YEAR * rules.global.years };
}
