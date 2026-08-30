// web/state/hotseat.ts —— 单机热座的编排
//
// 「热座」= 一台电脑轮流开 6 队。这一层要解决的其实只有一个问题：
//
//     **引擎是按「步」推进的，而 D4 的界面是按「组」操作的。**
//
// 引擎那边 apply() 的契约是「动作声明自己属于第几步，引擎把光标推到那一步的前一格」。
// 光标只进不退，所以提交顺序错了就会出这个后果：
// 光标已经在第 8 步，再提交一个第 5 步的动作，locate() 会往前扫，
// 把它匹配到**下一季**的第 5 步 —— 不报错，只是悄悄做错。
// M2 时六个席位就是这么各自错开了一年（见 apply.ts locate() 的注释）。
//
// 所以本文件的核心是一条纪律：
//
//     界面收集的是一批「排队动作」，提交时**按流程表步号排序后依次下发**，
//     同一步内按席位顺序。这样「组内自由」在界面上成立，而引擎看到的永远是流程序。
//
// 排序还顺带保住了 D4 那三个顺序陷阱 —— 不过那本来就由引擎的自动步保住了，
// 这里只是不去破坏它。

import { advanceTo, apply } from '../../engine/apply.ts';
import {
  dispatchOrder as orderQueue,
  isAnytimeAction as isAnytime,
  undispatchable as blockedReason,
  type Blocked,
} from '../../engine/dispatch.ts';
import { QUARTER_GROUPS, YEAR_END_GROUP, YEAR_START_GROUP, type StepGroup } from '../../engine/groups.ts';
import { positionIndex, STEPS_PER_YEAR } from '../../engine/flow.ts';
import type { Rules } from '../../engine/rules.ts';
import type { ReportMode, Disclosure, Session } from '../../engine/session.ts';
import { clearUndo, emptyUndoStack, popUndo, pushUndo, type UndoStack } from '../../engine/snapshot.ts';
import { createInitialState } from '../../engine/state.ts';
import { DEFAULT_ANIMATION, type AnimationSettings } from '../board/animate.ts';
import type { Action, GameState, LedgerEvent, RuleViolation } from '../../engine/types.ts';
import { T } from '../i18n/text.ts';

// ============================================================================
// 状态
// ============================================================================

/** 排队里的一条。label 是给玩家看的人话，引擎不关心 */
export type QueuedAction = {
  readonly id: number;
  readonly seatId: string;
  readonly label: string;
  readonly action: Action;
};

/** 一次提交失败的记录。D6 定的是「放行 + 提示」，所以失败要说人话给玩家看 */
export type Rejection = {
  readonly label: string;
  readonly seatId: string;
  readonly reason: RuleViolation;
};

export type HotSeat = {
  readonly game: GameState;
  readonly rules: Rules;
  readonly session: Session;
  readonly activeSeatId: string;
  readonly queue: readonly QueuedAction[];
  readonly nextQueueId: number;
  /** 季内撤销栈。跨季由数据结构清空（D6），不靠 if */
  readonly undo: UndoStack;
  /** 最近一次提交里被引擎拒掉的动作 */
  readonly rejections: readonly Rejection[];
  /** 最近一次提交产生的事件，用于「刚才发生了什么」播报条与盘面回放 */
  readonly lastEvents: readonly LedgerEvent[];
  /**
   * 动画开关。**刻意不放进 `Session`** —— Session 是喂给 `apply()` 的东西，
   * 往里加一个引擎根本不看的字段，会让「同一份 session + 同一个 seed ⇒ 同一个结果」
   * 这句话变得需要额外解释。动画一帧都不影响状态，所以它属于界面。
   */
  readonly animation: AnimationSettings;
};

export function createHotSeat(rules: Rules, session: Session, seatNames: readonly string[]): HotSeat {
  const game = createInitialState(rules, session, seatNames);
  const first = game.seats[0];
  if (first === undefined) throw new Error(T.uiErrors.needSeat);
  return {
    game,
    rules,
    session,
    activeSeatId: first.id,
    queue: [],
    nextQueueId: 1,
    undo: emptyUndoStack(),
    rejections: [],
    lastEvents: [],
    animation: DEFAULT_ANIMATION,
  };
}

// ============================================================================
// 当前该操作哪一组
// ============================================================================

export type Focus =
  | { readonly kind: 'yearStart'; readonly group: StepGroup }
  | { readonly kind: 'quarter'; readonly group: StepGroup }
  | { readonly kind: 'yearEnd'; readonly group: StepGroup }
  | { readonly kind: 'finished' };

/**
 * 光标位置 → 界面该显示哪一组。
 *
 * 注意 `step < lastStep` 而不是 `<=`：位置的语义是「已完成多少步」，
 * 所以做完第 3 步之后光标就是 3，此时第 1 组（1~3 步）已经结束，该显示第 2 组了。
 */
export function focusOf(state: GameState): Focus {
  if (state.phase === 'finished') return { kind: 'finished' };
  if (state.phase === 'yearStart') return { kind: 'yearStart', group: YEAR_START_GROUP };
  if (state.phase === 'yearEnd') return { kind: 'yearEnd', group: YEAR_END_GROUP };
  for (const g of QUARTER_GROUPS) {
    if (state.step < g.lastStep) return { kind: 'quarter', group: g };
  }
  // 22 步全做完 —— 规约会立刻跨到下一季/年末，正常不会停在这里
  return { kind: 'yearEnd', group: YEAR_END_GROUP };
}

/** 目标位置：把光标推到这一组的最后一步 */
export function targetIndexOf(state: GameState, group: StepGroup): number {
  const base = positionIndex({ year: state.year, phase: state.phase, quarter: state.quarter, step: 0 });
  return base + group.lastStep;
}

// ============================================================================
// 排队
// ============================================================================

export function enqueue(hs: HotSeat, action: Action, label: string): HotSeat {
  return {
    ...hs,
    queue: [...hs.queue, { id: hs.nextQueueId, seatId: action.seatId, label, action }],
    nextQueueId: hs.nextQueueId + 1,
    rejections: [],
  };
}

export function dequeue(hs: HotSeat, id: number): HotSeat {
  return { ...hs, queue: hs.queue.filter((q) => q.id !== id) };
}

export function clearQueue(hs: HotSeat): HotSeat {
  return { ...hs, queue: [] };
}

/**
 * 排队的下发顺序。
 *
 * 排序规则**住在 `engine/dispatch.ts`** —— M5 的服务端收到六个客户端的动作后
 * 要做的是同一件事，而这种东西一旦有两份实现，「单机跑得通、联机跑出另一个结果」
 * 就只是时间问题。这里只是把 HotSeat 拆成它要的三个参数。
 */
export function dispatchOrder(hs: HotSeat): readonly QueuedAction[] {
  return orderQueue(
    hs.queue,
    hs.game.seats.map((s) => s.id),
    hs.rules,
  );
}

function isAnytimeAction(hs: HotSeat, action: Action): boolean {
  return isAnytime(action, hs.rules);
}

/** 引擎给的是**代码**，句子在文案表里（D8）。这里是那张映射 */
function blockedText(b: Blocked): string {
  if (b.code === 'ANYTIME_OUTSIDE_QUARTER') return T.uiErrors.anytimeOutsideQuarter;
  return T.uiErrors.outOfGroup(b.step, b.group);
}

// ============================================================================
// 提交
// ============================================================================

/**
 * 提交整个排队，然后把光标推到本组末尾。
 *
 * 失败的动作**不中断**其余动作 —— 引擎保证失败时 `state === 入参`（引用相等），
 * 所以跳过它继续下一条是安全的。全部失败收集起来一次性告诉玩家，
 * 而不是弹六次对话框。
 */
export function submitGroup(hs: HotSeat, group: StepGroup): HotSeat {
  const before = hs.game;
  let state = hs.game;
  const rejections: Rejection[] = [];
  const events: LedgerEvent[] = [];

  // 「随时进行」的步要求本季第 1 步已经跑过（第 1 步才记下期初余额，
  // 在它之前动现金会让第 22 步的对账 (1)+(20)−(21) 对不上）。
  const hasAnytime = dispatchOrder(hs).some((q) => isAnytimeAction(hs, q.action));
  if (hasAnytime && state.phase === 'quarter' && state.step === 0) {
    const warmed = advanceTo(state, positionIndex(state) + 1, hs.rules, hs.session);
    if (warmed.ok) {
      state = warmed.state;
      events.push(...warmed.events);
    }
  }

  for (const q of dispatchOrder(hs)) {
    const blocked = blockedReason(q.action, group, state.phase, hs.rules);
    if (blocked !== null) {
      rejections.push({
        label: q.label,
        seatId: q.seatId,
        reason: { code: blocked.code, message: blockedText(blocked), step: q.action.step, seatId: q.seatId },
      });
      continue;
    }
    const result = apply(state, q.action, hs.rules, hs.session);
    if (result.ok) {
      state = result.state;
      events.push(...result.events);
    } else {
      rejections.push({ label: q.label, seatId: q.seatId, reason: result.reason });
    }
  }

  const target = targetIndexOf(state, group);
  if (positionIndex(state) < target) {
    const advanced = advanceTo(state, target, hs.rules, hs.session);
    if (advanced.ok) {
      state = advanced.state;
      events.push(...advanced.events);
    } else {
      rejections.push({ label: group.title, seatId: '', reason: advanced.reason });
    }
  }

  return {
    ...hs,
    game: state,
    queue: [],
    // 跨季 → 撤销栈整个丢弃（D6：跨季不可逆，靠数据结构不靠 if）
    undo: crossedQuarter(before, state) ? clearUndo() : pushUndo(hs.undo, before),
    rejections,
    lastEvents: events,
  };
}

/** 只推进不提交：「本组没什么要做的」 */
export function skipGroup(hs: HotSeat, group: StepGroup): HotSeat {
  return submitGroup({ ...hs, queue: [] }, group);
}

/** 推进一整个阶段（年初 8 步 / 年末 5 步都是整段走） */
export function advancePhase(hs: HotSeat): HotSeat {
  const focus = focusOf(hs.game);
  if (focus.kind === 'finished') return hs;
  return submitGroup(hs, focus.group);
}

function crossedQuarter(before: GameState, after: GameState): boolean {
  return before.quarter !== after.quarter || before.phase !== after.phase || before.year !== after.year;
}

/** 季内撤销（D6）。跨季后栈是空的，所以这里天然撤不动 */
export function undoLast(hs: HotSeat): HotSeat {
  const popped = popUndo(hs.undo);
  if (popped.state === null) return hs;
  return { ...hs, game: popped.state, undo: popped.stack, queue: [], rejections: [], lastEvents: [] };
}

export function canUndo(hs: HotSeat): boolean {
  return hs.undo.frames.length > 0;
}

// ============================================================================
// 局配置的运行时切换（讲师控台）
// ============================================================================

export function setReportMode(hs: HotSeat, mode: ReportMode): HotSeat {
  return { ...hs, session: { ...hs.session, reportMode: mode } };
}

export function setDisclosure(hs: HotSeat, disclosure: Disclosure): HotSeat {
  return { ...hs, session: { ...hs.session, disclosure } };
}

export function setAnimation(hs: HotSeat, animation: AnimationSettings): HotSeat {
  return { ...hs, animation };
}

export function setActiveSeat(hs: HotSeat, seatId: string): HotSeat {
  return { ...hs, activeSeatId: seatId, rejections: [] };
}

/** 直接落一个动作（讲师修正、订货会登记这类不走排队的） */
export function submitNow(hs: HotSeat, action: Action, label: string): HotSeat {
  const result = apply(hs.game, action, hs.rules, hs.session);
  if (!result.ok) {
    return { ...hs, rejections: [{ label, seatId: action.seatId, reason: result.reason }] };
  }
  return {
    ...hs,
    game: result.state,
    undo: pushUndo(hs.undo, hs.game),
    rejections: [],
    lastEvents: result.events,
  };
}

export function totalSteps(rules: Rules): number {
  return STEPS_PER_YEAR * rules.global.years;
}
