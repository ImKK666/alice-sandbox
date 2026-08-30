// web/net/store.ts —— 服务端确认的视图 → 界面能渲染的形状
//
// ┌────────────────────────────────────────────────────────────────────────┐
// │ 铁律：**联机模式下客户端不算状态，只渲染服务端算好的视图。**             │
// │                                                                        │
// │ 本文件不 import `apply`、不 import `state`、不 import `hotseat` ——      │
// │ `ci.sh` 的纪律检查按这条扫它，和 M4 守动画层用的是同一招。               │
// │                                                                        │
// │ 这条纪律就是 **M5 验收第 1 条「无失步」的全部实现**：                    │
// │ 失步的定义是「两端各自算，算出了不同的东西」。这里只有一端在算，         │
// │ 所以失步不是「被防住了」，是**没有发生的余地**。                        │
// │ 07 §状态管理 原话：「只渲染服务端确认的状态能消掉一整类失步 bug」。       │
// └────────────────────────────────────────────────────────────────────────┘
//
// ---------------------------------------------------------------------------
// 为什么要把服务端的视图拼回一个 `GameState`
//
// 因为 M3/M4 写的那二十来个组件（向导 / 报表 / 盘面 / 面板）全都接受
// `seat` + `rules` + `game`。如果联机模式换一套数据形状，就得把它们全改一遍 ——
// 而 D8 明说界面是消耗品、坏了重写，重写的前提是**只有一份**。
//
// 所以这里做的是一次**形状转换**，不是一次计算：
//   · 自己那一份是服务端发来的**完整 `Seat`**，原样放进去
//   · 别队是**残桩**：只有 id / 名字 / 破产标记，金额一律 0
//     —— 这不是「假数据」，这就是遮蔽的样子（D5 密封：别队的金额从没离开服务端）
//   · 流水只有自己的
//
// ⚠️ 拼出来的这个 `GameState` **只能拿去渲染**。它的 rngState 是零、
//    nextEntityId 是零、别队是空壳 —— 喂给 `apply()` 会算出垃圾。
//    而拿不到 `apply` 正是上面那条纪律保证的事。

import { DEFAULT_ANIMATION, type AnimationSettings } from '../board/animate.ts';
import { emptyUndoStack } from '../../engine/snapshot.ts';
import { emptyExpenseZone, RECEIVABLE_SLOTS } from '../../engine/structure.ts';
import type { Rules } from '../../engine/rules.ts';
import type { Session } from '../../engine/session.ts';
import type { GameState, LedgerEvent, Seat } from '../../engine/types.ts';
import type { ClientHead, DraftView, Frame, RoomInfo, WireRejection } from '../../server/protocol.ts';
import type { HotSeat, QueuedAction, Rejection } from '../state/hotseat.ts';

export type Online = {
  readonly seatId: string;
  readonly seatToken: string;
  /** 讲师令牌。学生端为空字符串 */
  readonly hostToken: string;
  readonly head: ClientHead | null;
  readonly room: RoomInfo | null;
  readonly draft: DraftView | null;
  readonly log: readonly LedgerEvent[];
  readonly rejections: readonly WireRejection[];
  /** 本地排队。提交前它只在这台机器上 —— 服务端收到的是整批 */
  readonly queue: readonly QueuedAction[];
  readonly nextQueueId: number;
  readonly animation: AnimationSettings;
  /** 最近一批新事件，给盘面回放用 */
  readonly lastEvents: readonly LedgerEvent[];
};

export function emptyOnline(seatId: string, seatToken: string, hostToken = ''): Online {
  return {
    seatId,
    seatToken,
    hostToken,
    head: null,
    room: null,
    draft: null,
    log: [],
    rejections: [],
    queue: [],
    nextQueueId: 1,
    animation: DEFAULT_ANIMATION,
    lastEvents: [],
  };
}

/**
 * 收下一帧。
 *
 * ⚠️ `frame.head === null` 表示「这一帧只有房间信息变了，状态一个字节没动」——
 *    **必须留着上一份 head，不能跟着置空**。一次组推进要收六个客户端的提交，
 *    其中五帧都是这种；跟着置空的话，界面每收到一次「谁交了」就白屏一下。
 */
export function applyFrame(online: Online, frame: Frame): Online {
  const log = frame.resetLog ? [...frame.newEvents] : [...online.log, ...frame.newEvents];
  return {
    ...online,
    head: frame.head ?? online.head,
    room: frame.room,
    draft: frame.draft,
    log,
    rejections: frame.rejections,
    lastEvents: frame.newEvents,
    // 服务端确认了这一组 → 本地排队作废（它已经进了服务端那一批）
    queue: frame.head === null ? online.queue : [],
  };
}

// ============================================================================
// 形状转换
// ============================================================================

/** 别队的残桩。**这就是遮蔽的样子**，不是占位假数据 */
function stubSeat(seatId: string, name: string, bankrupt: boolean, rules: Rules): Seat {
  void rules;
  return {
    id: seatId,
    name,
    cashFen: 0,
    quarterOpeningCashFen: 0,
    factories: [],
    lines: [],
    materials: { R1: 0, R2: 0, R3: 0, R4: 0 },
    materialOrders: [],
    finishedGoods: { P1: 0, P2: 0, P3: 0, P4: 0 },
    rndPhases: { P1: 0, P2: 0, P3: 0, P4: 0 },
    licenses: [],
    marketPhases: { local: 0, regional: 0, domestic: 0, asian: 0, international: 0 },
    marketLastInvestYear: { local: 0, regional: 0, domestic: 0, asian: 0, international: 0 },
    marketAccess: [],
    isoPhases: { ISO9000: 0, ISO14000: 0 },
    isoLastInvestYear: { ISO9000: 0, ISO14000: 0 },
    isoQualified: [],
    orders: [],
    adSpend: [],
    receivablesFen: new Array<number>(RECEIVABLE_SLOTS).fill(0),
    loans: [],
    expenseZoneFen: emptyExpenseZone(),
    taxPayableFen: 0,
    revenueYtdFen: 0,
    directCostYtdFen: 0,
    shareCapitalFen: 0,
    priorYearEquityFen: 0,
    retainedEarningsFen: 0,
    netProfitOfYearFen: 0,
    lossCarryForwardFen: 0,
    booksClosedYear: 0,
    bankrupt,
  };
}

/**
 * 把服务端视图拼成一个**只读用**的 `GameState`。
 *
 * 席位按 id 的码位序排 —— 与服务端的 `state.seats` 顺序一致（S1…S6），
 * 这样席位条上的次序在每台机器上都一样。
 */
export function viewState(online: Online, rules: Rules): GameState | null {
  const head = online.head;
  if (head === null) return null;
  const rivals = head.rivals.map((r) => stubSeat(r.seatId, r.name, r.bankrupt, rules));
  const seats = [head.self, ...rivals].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    schemaVersion: 1,
    year: head.year,
    quarter: head.quarter,
    phase: head.phase,
    step: head.step,
    seats,
    // 下面四个字段在渲染里用不到，也**不该**被用到 —— 它们只对权威状态有意义
    rngState: [0, 0, 0, 0],
    eventSeq: online.log.reduce((m, e) => Math.max(m, e.seq), 0),
    log: online.log,
    nextEntityId: 0,
  };
}

/**
 * 拼成 `HotSeat` 的形状，好让 M3/M4 的组件原样复用。
 *
 * 这里 import 的是 `type HotSeat` —— **类型在构建时就被抹掉了**，
 * 拿不到 hotseat.ts 里任何一个能改状态的函数。纪律检查放行 `import type`
 * 正是基于这一点：类型给不了你一个可调用的东西。
 */
export function asHotSeat(online: Online, rules: Rules, session: Session): HotSeat | null {
  const game = viewState(online, rules);
  if (game === null) return null;
  return {
    game,
    rules,
    session,
    activeSeatId: online.seatId,
    queue: online.queue,
    nextQueueId: online.nextQueueId,
    // 联机没有本地撤销：撤销的权威也在服务端（D6 的季内可撤要全班一致，
    // 否则一队撤了别队的账面还在，对不平）
    undo: emptyUndoStack(),
    rejections: online.rejections.map(toRejection),
    lastEvents: online.lastEvents,
    animation: online.animation,
  };
}

function toRejection(r: WireRejection): Rejection {
  return { label: r.label, seatId: r.seatId, reason: r.reason };
}

// ============================================================================
// 本地排队
// ============================================================================

export function enqueueLocal(online: Online, action: QueuedAction['action'], label: string): Online {
  return {
    ...online,
    queue: [...online.queue, { id: online.nextQueueId, seatId: online.seatId, label, action }],
    nextQueueId: online.nextQueueId + 1,
  };
}

export function dequeueLocal(online: Online, id: number): Online {
  return { ...online, queue: online.queue.filter((q) => q.id !== id) };
}

export function clearLocal(online: Online): Online {
  return { ...online, queue: [] };
}

export function setAnimation(online: Online, animation: AnimationSettings): Online {
  return { ...online, animation };
}

/** 我这一组交了没有 */
export function isReady(online: Online): boolean {
  return online.room?.seats.find((s) => s.seatId === online.seatId)?.ready === true;
}

/** 还在等谁 —— 全班同步推进时这是最想知道的一件事 */
export function waitingFor(online: Online): readonly string[] {
  return (online.room?.seats ?? []).filter((s) => !s.ready && s.controller === 'human' && s.online).map((s) => s.name);
}
