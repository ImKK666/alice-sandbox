// engine/steps/kit.ts —— 流程步的共用工具
//
// 每个流程步文件都导出同一个形状：
//     export const meta: StepMeta = { step, name, phase, group, role, auto, actions, doc, source }
//     export function run(seat, action, ctx): StepOutcome
//
// 约定：
//   · action === null 表示「自动步在进组时被自动执行」（D4），没有玩家输入
//   · 步函数**只动一个席位**，不碰别人的状态；跨席位的事（订货会撮合）由上层做
//   · 步函数返回新的 seat 与本步产生的事件，绝不就地改
//   · 每一笔现金流动都必须配一条带科目标签的事件（D7），否则不变量②当场抓住

import type { Rules } from '../rules.ts';
import type { RngState } from '../rng.ts';
import type { Session } from '../session.ts';
import { EXPENSE_ACCOUNTS } from '../structure.ts';
import type {
  AccountId,
  Action,
  ActionType,
  EventCause,
  ExpenseAccountId,
  GameState,
  PhaseId,
  Seat,
  StepEvent,
  StepMeta as BaseStepMeta,
} from '../types.ts';

/** 步元信息，比 types.ts 的基础版多一个 actions —— 用于把动作精确定位到步 */
export type StepMeta = BaseStepMeta & {
  /** 本步接受哪些动作类型。空数组 = 纯自动步，不接受玩家动作 */
  readonly actions: readonly ActionType[];
};

export type StepContext = {
  readonly rules: Rules;
  readonly session: Session;
  /** 只读的全局状态，供需要跨席位/跨年查询的步使用（如贷款额度要看上年权益） */
  readonly state: GameState;
  readonly year: number;
  readonly quarter: number;
  readonly phase: PhaseId;
  readonly step: number;
  readonly rngState: RngState;
  readonly nextEntityId: number;
};

export type StepOutcome =
  | {
      readonly ok: true;
      readonly seat: Seat;
      readonly events: readonly StepEvent[];
      readonly rngState: RngState;
      readonly nextEntityId: number;
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

export type StepModule = {
  readonly meta: StepMeta;
  readonly run: (seat: Seat, action: Action | null, ctx: StepContext) => StepOutcome;
};

// ============================================================================
// 结果构造
// ============================================================================

export function ok(
  ctx: StepContext,
  seat: Seat,
  events: readonly StepEvent[],
  patch?: { readonly nextEntityId?: number; readonly rngState?: RngState },
): StepOutcome {
  return {
    ok: true,
    seat,
    events,
    rngState: patch?.rngState ?? ctx.rngState,
    nextEntityId: patch?.nextEntityId ?? ctx.nextEntityId,
  };
}

/** 本步无事发生（自动步空转，或玩家跳过决策步） */
export function idle(ctx: StepContext, seat: Seat): StepOutcome {
  return ok(ctx, seat, []);
}

export function fail(code: string, message: string): StepOutcome {
  return { ok: false, code, message };
}

// ============================================================================
// 事件构造
// ============================================================================

/**
 * 一条科目流水。
 *
 * 符号约定（整个引擎统一，不要在别处另立一套）：
 *   · amountFen    —— 该科目的自然方向。费用科目为正表示发生了费用；销售收入为正表示确认了收入
 *   · cashDeltaFen —— 现金的实际增减。非现金事件为 0
 */
export function event(
  account: AccountId,
  amountFen: number,
  cashDeltaFen: number,
  note: string,
  cause: EventCause = 'player',
  subject?: string,
): StepEvent {
  // 条件展开而不是 `subject: subject` —— exactOptionalPropertyTypes 下写 undefined 是类型错误，
  // 而且 canonicalize 会因为多出一个键让同一份状态产生两种 JSON
  return { account, amountFen, cashDeltaFen, cause, note, ...(subject === undefined ? {} : { subject }) };
}

/** 花钱买一项费用：现金减少、费用区对应格增加 */
export function payExpense(
  account: ExpenseAccountId,
  amountFen: number,
  note: string,
  cause: EventCause = 'player',
  subject?: string,
): StepEvent {
  return event(account, amountFen, -amountFen, note, cause, subject);
}

/** 纯现金流动（不进费用区），如借款、收现、买资产 */
export function cashOnly(
  account: AccountId,
  amountFen: number,
  cashDeltaFen: number,
  note: string,
  cause: EventCause = 'player',
  subject?: string,
): StepEvent {
  return event(account, amountFen, cashDeltaFen, note, cause, subject);
}

/** 不动现金的账务结转，如原料转在制品、在制品转产成品 */
export function nonCash(
  account: AccountId,
  amountFen: number,
  note: string,
  cause: EventCause = 'system',
  subject?: string,
): StepEvent {
  return event(account, amountFen, 0, note, cause, subject);
}

/** 线位主体的写法：`line:3`。产品 / 原料 / 市场 / ISO 直接用它们自己的 id */
export function lineSubject(lineId: number): string {
  return `line:${lineId}`;
}

// ============================================================================
// 席位更新（全部返回新对象）
// ============================================================================

export function addCash(seat: Seat, deltaFen: number): Seat {
  return { ...seat, cashFen: seat.cashFen + deltaFen };
}

/** 往费用区某一格加筹码 */
export function addExpense(seat: Seat, account: ExpenseAccountId, amountFen: number): Seat {
  return {
    ...seat,
    expenseZoneFen: { ...seat.expenseZoneFen, [account]: seat.expenseZoneFen[account] + amountFen },
  };
}

/** 付一笔费用：现金 − amount，费用区 + amount。绝大多数支出走这里 */
export function spendOnExpense(seat: Seat, account: ExpenseAccountId, amountFen: number): Seat {
  return addExpense(addCash(seat, -amountFen), account, amountFen);
}

/** 清空费用区（年末结账） */
export function clearExpenseZone(seat: Seat): Seat {
  const zone: Record<string, number> = {};
  for (const a of EXPENSE_ACCOUNTS) zone[a] = 0;
  return { ...seat, expenseZoneFen: zone as Seat['expenseZoneFen'] };
}

export function replaceLine(seat: Seat, lineId: number, next: Seat['lines'][number]): Seat {
  return { ...seat, lines: seat.lines.map((l) => (l.id === lineId ? next : l)) };
}

export function replaceOrder(seat: Seat, orderId: number, next: Seat['orders'][number]): Seat {
  return { ...seat, orders: seat.orders.map((o) => (o.id === orderId ? next : o)) };
}

/** 现金是否够。D6 定的是「放行 + 三级台阶」，所以这里只做提示性检查，不硬拦 */
export function wouldGoNegative(seat: Seat, deltaFen: number): boolean {
  return seat.cashFen + deltaFen < 0;
}

// ============================================================================
// 常用校验
// ============================================================================

export function requireQuarter(ctx: StepContext, quarter: number, what: string): StepOutcome | null {
  if (ctx.quarter !== quarter) {
    return fail('WRONG_QUARTER', `${what}只能在第 ${quarter} 季操作，当前是第 ${ctx.quarter} 季`);
  }
  return null;
}

export function requirePositiveInt(value: number | undefined, field: string): StepOutcome | null {
  if (value === undefined || !Number.isSafeInteger(value) || value <= 0) {
    return fail('BAD_ARGUMENT', `${field} 必须是正整数，收到 ${String(value)}`);
  }
  return null;
}
