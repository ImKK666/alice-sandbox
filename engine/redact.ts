// engine/redact.ts —— ★唯一出站视图函数
//
// D14 落地约定第 4 条：**所有出站视图都过 redactFor()，没有第二个出口。**
// 界面、机器人、（M7 的）LLM 适配器看到的都是同一个 Observation 类型 ——
// 只要这一个函数是对的，密封就是对的；多一个出口就多一处泄漏的可能。
//
// 为什么密封是硬需求：D5 的订货会是**两轮密封投标**。
// 如果 A 队能看到 B 队的广告投放金额，试探轮就退化成「每格加 1W 通吃」，整个机制作废。
//
// ---------------------------------------------------------------------------
// 怎么验证密封真的成立
//
// 直觉做法是「检查输出里有没有出现那个数字」—— 这**不够**，派生量会漏（比如别队的
// 权益虽然没直接给，但给了「资产」和「负债」，减一下就出来了）。
//
// 本项目用的是**差分不变性**：
//
//     对任意两个仅在其他席位密封信息上不同的状态 s1、s2，
//     serialize(redactFor(s1, viewer)) === serialize(redactFor(s2, viewer))  逐字节相等
//
// 只要别队的任何数字能影响到输出的一个字节，这条就会红。它比关键词搜索强一个量级，
// 而且随便加多少派生量都不会漏检。见 test/redact.test.ts。

import { balanceSheet, ownersEquity } from './ledger.ts';
import type { Rules } from './rules.ts';
import type { Disclosure, Role, Session } from './session.ts';
import { unlockedMarkets } from './draft/pool.ts';
import type {
  AdSpend,
  ByExpense,
  ByIso,
  ByMarket,
  ByMaterial,
  ByProduct,
  Factory,
  GameState,
  IsoId,
  LedgerEvent,
  Line,
  MarketId,
  Order,
  PhaseId,
  ProductId,
  Seat,
} from './types.ts';

/** 自己看得见的全部 —— 一份完整的公司状态 */
export type SelfView = {
  readonly seatId: string;
  readonly name: string;
  readonly cashFen: number;
  readonly quarterOpeningCashFen: number;
  readonly factories: readonly Factory[];
  readonly lines: readonly Line[];
  readonly materials: ByMaterial;
  readonly materialOrders: readonly { readonly material: string; readonly qty: number; readonly arrivesYear: number; readonly arrivesQuarter: number }[];
  readonly finishedGoods: ByProduct;
  readonly rndPhases: ByProduct;
  readonly licenses: readonly ProductId[];
  readonly marketPhases: ByMarket;
  readonly marketAccess: readonly MarketId[];
  readonly isoPhases: ByIso;
  readonly isoQualified: readonly IsoId[];
  readonly orders: readonly Order[];
  /** 自己的广告费投放表看得见；别队的**任何档位都看不见**，这就是 D5 的密封 */
  readonly adSpend: readonly AdSpend[];
  readonly receivablesFen: readonly number[];
  readonly loans: readonly { readonly kind: string; readonly principalFen: number; readonly remaining: number }[];
  readonly expenseZoneFen: ByExpense;
  readonly taxPayableFen: number;
  readonly priorYearEquityFen: number;
  readonly equityFen: number;
  readonly totalAssetsFen: number;
  readonly liabilitiesFen: number;
  readonly bankrupt: boolean;
};

/**
 * 别队看得见的部分。
 *
 * 金额一律 `number | null` 而不是可选属性 —— 这样两种档位下 JSON 的**键集合完全一样**，
 * 只有值不同，差分不变性测试才好写，序列化也不会因为键的有无而抖动。
 */
export type RivalView = {
  readonly seatId: string;
  readonly name: string;
  readonly bankrupt: boolean;
  /** 以下仅在 disclosure === 'full'（讲师讲评档）时有值，否则一律 null */
  readonly cashFen: number | null;
  readonly equityFen: number | null;
  readonly totalAssetsFen: number | null;
  readonly liabilitiesFen: number | null;
  readonly priorYearEquityFen: number | null;
  readonly orderCount: number | null;
  readonly lineCount: number | null;
};

export type Observation = {
  readonly year: number;
  readonly quarter: number;
  readonly phase: PhaseId;
  readonly step: number;
  readonly totalYears: number;
  readonly disclosure: Disclosure;
  readonly role: Role | null;
  readonly self: SelfView;
  readonly rivals: readonly RivalView[];
  /** 本年度广告表允许投放的市场（image18 的年份闸） */
  readonly unlockedMarkets: readonly MarketId[];
};

function selfViewOf(seat: Seat, rules: Rules): SelfView {
  const bs = balanceSheet(seat, rules);
  return {
    seatId: seat.id,
    name: seat.name,
    cashFen: seat.cashFen,
    quarterOpeningCashFen: seat.quarterOpeningCashFen,
    factories: seat.factories,
    lines: seat.lines,
    materials: seat.materials,
    materialOrders: seat.materialOrders.map((o) => ({
      material: o.material,
      qty: o.qty,
      arrivesYear: o.arrivesYear,
      arrivesQuarter: o.arrivesQuarter,
    })),
    finishedGoods: seat.finishedGoods,
    rndPhases: seat.rndPhases,
    licenses: seat.licenses,
    marketPhases: seat.marketPhases,
    marketAccess: seat.marketAccess,
    isoPhases: seat.isoPhases,
    isoQualified: seat.isoQualified,
    orders: seat.orders,
    adSpend: seat.adSpend,
    receivablesFen: seat.receivablesFen,
    loans: seat.loans.map((l) => ({ kind: l.kind, principalFen: l.principalFen, remaining: l.remaining })),
    expenseZoneFen: seat.expenseZoneFen,
    taxPayableFen: seat.taxPayableFen,
    priorYearEquityFen: seat.priorYearEquityFen,
    equityFen: ownersEquity(seat),
    totalAssetsFen: bs.totalAssetsFen,
    liabilitiesFen: bs.liabilitiesTotalFen,
    bankrupt: seat.bankrupt,
  };
}

function rivalViewOf(seat: Seat, rules: Rules, disclosure: Disclosure): RivalView {
  // 只有讲师把公开度打到 full（通常是某一年结束后的讲评）才给数字。
  // 其余档位下每一个金额字段都是 null —— 注意**连派生量也没有**：
  // 不给资产也不给负债，所以减不出权益来。
  if (disclosure !== 'full') {
    return {
      seatId: seat.id,
      name: seat.name,
      bankrupt: seat.bankrupt,
      cashFen: null,
      equityFen: null,
      totalAssetsFen: null,
      liabilitiesFen: null,
      priorYearEquityFen: null,
      orderCount: null,
      lineCount: null,
    };
  }
  const bs = balanceSheet(seat, rules);
  return {
    seatId: seat.id,
    name: seat.name,
    bankrupt: seat.bankrupt,
    cashFen: seat.cashFen,
    equityFen: ownersEquity(seat),
    totalAssetsFen: bs.totalAssetsFen,
    liabilitiesFen: bs.liabilitiesTotalFen,
    priorYearEquityFen: seat.priorYearEquityFen,
    orderCount: seat.orders.length,
    lineCount: seat.lines.length,
  };
}

// ============================================================================
// ClientView —— 联机客户端拿到的那一份（M5）
// ============================================================================

/**
 * 发给一个真人客户端的全部内容。
 *
 * 和给机器人的 `Observation` 是**同一次遮蔽计算的两种形状**：
 * `redactFor()` 在本函数之上实现，所以「有没有第二个出口」这个问题的答案仍然是没有 ——
 * 只有一处计算、一个文件、一条差分不变性测试盯着（D14 落地约定第 4 条）。
 *
 * 与 Observation 的区别只有两点，都是真人界面才需要的：
 *
 *   · `self` 给的是**完整的 `Seat`**，不是逐字段抄出来的窄视图。
 *     逐字段抄的东西加字段时必然会忘 —— M4 就是这么丢掉 `LedgerEvent.subject` 的：
 *     步函数正确地填了、日志里全是空的、编译期一声不吭。自己的数据本来就该全给，
 *     少给一个字段只会让界面少显示一个数，不会让密封更严。
 *   · 多一份 `log`：**只有自己那一份**科目流水。别队的流水一条都不在里面 ——
 *     那里面有金额，等于绕过遮蔽。
 */
export type ClientView = {
  readonly year: number;
  readonly quarter: number;
  readonly phase: PhaseId;
  readonly step: number;
  readonly totalYears: number;
  readonly disclosure: Disclosure;
  readonly role: Role | null;
  /** 自己的公司，完整一份 */
  readonly self: Seat;
  readonly rivals: readonly RivalView[];
  /** 自己的科目流水。联机时按增量推，这里给的是全量 */
  readonly log: readonly LedgerEvent[];
  readonly unlockedMarkets: readonly MarketId[];
};

/**
 * ★ 遮蔽的唯一一处计算。
 *
 * ⚠️ 广告费投放表（`seat.adSpend`）**任何档位下都不出现在别队的视图里**，
 *    这就是 D5 密封两轮投标的全部实现。
 */
export function viewFor(
  viewerSeatId: string,
  state: GameState,
  rules: Rules,
  session: Session,
  role: Role | null = null,
): ClientView {
  const me = state.seats.find((s) => s.id === viewerSeatId);
  if (me === undefined) throw new Error(`redactFor：找不到席位 ${viewerSeatId}`);

  return {
    year: state.year,
    quarter: state.quarter,
    phase: state.phase,
    step: state.step,
    totalYears: rules.global.years,
    disclosure: session.disclosure,
    role,
    self: me,
    rivals: state.seats.filter((s) => s.id !== viewerSeatId).map((s) => rivalViewOf(s, rules, session.disclosure)),
    log: state.log.filter((e) => e.seatId === viewerSeatId),
    unlockedMarkets: unlockedMarkets(state.year, rules),
  };
}

/**
 * 出站视图。viewerSeatId 是「谁在看」；role 是 D14 的第三层（五角色分权），
 * v1 传 null 表示不分角色 —— 队数、每队几个控制者、角色怎么划分全部是局配置。
 *
 * 这是给**机器人 / LLM 适配器**的形状：比 ClientView 更窄（不给流水、贷款不给 id）。
 * 窄的那一份由宽的那一份投影出来，不是另算一遍。
 */
export function redactFor(
  viewerSeatId: string,
  state: GameState,
  rules: Rules,
  session: Session,
  role: Role | null = null,
): Observation {
  const v = viewFor(viewerSeatId, state, rules, session, role);
  return {
    year: v.year,
    quarter: v.quarter,
    phase: v.phase,
    step: v.step,
    totalYears: v.totalYears,
    disclosure: v.disclosure,
    role: v.role,
    self: selfViewOf(v.self, rules),
    rivals: v.rivals,
    unlockedMarkets: v.unlockedMarkets,
  };
}
