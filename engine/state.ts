// engine/state.ts —— 开局状态
//
// 企业初始状态（S020 / S023 / S026）：
//   · 现金 70W，全部是股东资本（所以开局权益 = 70W，资产 = 70W，恒等式成立）
//   · 本地市场免开拓费直接准入（S023）；其余四个市场要投开拓费
//   · 政府赠送两张订单卡：P1×1 总价 6W（账期 1Q）、P2×2 总价 16W（账期 2Q），
//     最晚交货期都是第 4 季（S026）
//   · 没有厂房、没有产线、没有生产资格 —— 第一年因此被称为「建设年」（S028）

import { seedRng } from './rng.ts';
import type { Rules } from './rules.ts';
import type { Session } from './session.ts';
import { emptyExpenseZone, RECEIVABLE_SLOTS } from './structure.ts';
import type { GameState, Seat } from './types.ts';

export function createSeat(id: string, name: string, rules: Rules): Seat {
  const cash = rules.global.initialCashFen;
  return {
    id,
    name,
    cashFen: cash,
    quarterOpeningCashFen: cash,

    factories: [],
    lines: [],

    materials: { R1: 0, R2: 0, R3: 0, R4: 0 },
    materialOrders: [],
    finishedGoods: { P1: 0, P2: 0, P3: 0, P4: 0 },

    rndPhases: { P1: 0, P2: 0, P3: 0, P4: 0 },
    licenses: [],

    marketPhases: { local: 0, regional: 0, domestic: 0, asian: 0, international: 0 },
    marketLastInvestYear: { local: 0, regional: 0, domestic: 0, asian: 0, international: 0 },
    // 本地企业免开拓费，开局就有本地市场准入（S023）
    marketAccess: ['local'],
    isoPhases: { ISO9000: 0, ISO14000: 0 },
    isoLastInvestYear: { ISO9000: 0, ISO14000: 0 },
    isoQualified: [],

    // 政府赠送的两张初始订单卡（S026）
    orders: rules.initialOrders.map((o) => ({ ...o })),
    // 第一年没有订货会，广告费投放表也是从第二年才开始的（image18）
    adSpend: [],
    receivablesFen: new Array<number>(RECEIVABLE_SLOTS).fill(0),

    loans: [],

    expenseZoneFen: emptyExpenseZone(),
    taxPayableFen: 0,

    revenueYtdFen: 0,
    directCostYtdFen: 0,

    shareCapitalFen: cash,
    // 第一年没有上一年，贷款额度按期初股东资本算
    priorYearEquityFen: cash,
    retainedEarningsFen: 0,
    netProfitOfYearFen: 0,
    lossCarryForwardFen: 0,
    booksClosedYear: 0,

    bankrupt: false,
  };
}

/** 建一局。seatNames 的长度就是队数 —— 队数是局配置，不是架构（D14） */
export function createInitialState(rules: Rules, session: Session, seatNames: readonly string[]): GameState {
  const seats = seatNames.map((name, i) => createSeat(`S${i + 1}`, name, rules));
  return {
    schemaVersion: 1,
    year: 1,
    quarter: 0,
    phase: 'yearStart',
    step: 0,
    seats,
    rngState: seedRng(session.seed),
    eventSeq: 0,
    log: [],
    // 初始订单卡已经占用了 id 1、2，实体 id 从它们之后接着发
    nextEntityId: rules.initialOrders.length + 1,
  };
}
