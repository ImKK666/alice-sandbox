// server/room.ts —— ★房间：M5 的权威状态机
//
// 这个文件是**纯的**：不 import 任何 `node:` 模块、不碰网络、不碰文件、不读时钟
// （时间从参数里的 `Clock` 进来）。所有转换都是 `Room → Room`。
//
// 这么写不是洁癖，是因为课堂上最难复现的三类故障 —— 掉线重连、冻结解冻、超时判定 ——
// 全部是**时序**问题。时序问题只有在能被一行代码推着走的时候才测得动：
// 测试里给一个手动时钟，「等 20 秒」就是一次函数调用，一毫秒都不用真等，
// 而且同样的输入永远给同样的输出。带 I/O 的那一半在 `index.ts`，薄得几乎没有逻辑。
//
// ---------------------------------------------------------------------------
// 联机相对单机热座，多出来的那件事：**组屏障**
//
// 引擎的光标是全局的（`apply()` 推的是整局的 step），而 D4 的推进单位是「组」。
// 单机热座下一个人按顺序替六队操作，天然没有并发。联机下六个客户端同时在填表，
// 所以必须有一个屏障：
//
//     各席位各自提交本组的排队 → 全部到齐（或讲师强推 / 组倒计时到点）
//     → 服务端把所有排队**合并成一批**，按 `engine/dispatch.ts` 的顺序下发
//     → 推进光标到本组末尾 → 广播新的一帧
//
// 07 §通信 说的「D4 的组间强制顺序使全班同步推进，每个阶段边界都是 30 人同时提交的尖峰」
// 讲的就是这个屏障。**合并成一批**是关键：六队的动作混在一起按步号排序，
// 引擎看到的仍然是一条流程序，与单机热座和无头批量跑局逐字节同构。

import { advanceTo, apply } from '../engine/apply.ts';
import { dispatchOrder, undispatchable } from '../engine/dispatch.ts';
import {
  autoFinish,
  awardsFor,
  cellUnitPriceFen,
  currentTurn,
  draftFinished,
  heatOf,
  passCell,
  pick,
  startDraft,
  timeoutPass,
  type DraftState,
} from '../engine/draft/driver.ts';
import { pickBest, type PickPreference } from '../engine/draft/meeting.ts';
import { positionIndex } from '../engine/flow.ts';
import { nextQuarterGroup, YEAR_END_GROUP, YEAR_START_GROUP, type StepGroup } from '../engine/groups.ts';
import { ownersEquity } from '../engine/ledger.ts';
import { emergencyLoan, liquidationPlan } from '../engine/liquidate.ts';
import { redactFor, viewFor } from '../engine/redact.ts';
import type { Rules } from '../engine/rules.ts';
import type { Advisor, Bid, YearPlan } from '../engine/seats/advisor.ts';
import { createRuleBot } from '../engine/seats/rule-bot.ts';
import { bidTag, planTag, type SeatDecision } from './llm/seat.ts';
import type { Role, Session } from '../engine/session.ts';
import { createInitialState } from '../engine/state.ts';
import { stepModule } from '../engine/steps/index.ts';
import type { Action, AdSpend, GameState, MarketId, Order, ProductId } from '../engine/types.ts';
import { canSubmit } from './acl.ts';
import { S } from './text.ts';
import { deadlineIn, expired, remainingMs, type Clock, type Deadline } from './clock.ts';
import type {
  ClientHead,
  ControllerKind,
  DraftView,
  GroupInfo,
  JoinErrorCode,
  Persona,
  RoomInfo,
  RoomPhase,
  SeatSummary,
  SubmitErrorCode,
  WireQueued,
  WireRejection,
} from './protocol.ts';

// ============================================================================
// 房间状态
// ============================================================================

/** 一条已入库、尚未下发的排队。`label` 只为回执报错时说人话，引擎不看 */
export type Staged = {
  readonly id: number;
  readonly seatId: string;
  readonly label: string;
  readonly action: Action;
};

/** 一个席位插槽 = D14 的「席位 + 控制者」两层。经济状态在 GameState 里，这里只管「谁在操作」 */
export type SeatSlot = {
  readonly seatId: string;
  readonly name: string;
  readonly token: string;
  readonly controller: ControllerKind;
  /** D15：默认 null（不分角色）。ACL 表照建但默认关，见 acl.ts */
  readonly role: Role | null;
  readonly online: boolean;
  /** 最后一次听到这个客户端的虚拟时刻 */
  readonly lastSeenMs: number;
  /** 本组已提交 */
  readonly ready: boolean;
  readonly queue: readonly Staged[];
  /** 本年度两轮的广告投放。**密封物**：只在服务端进程里，不进任何出站视图 */
  readonly trialAds: readonly AdSpend[];
  readonly formalAds: readonly AdSpend[];
  readonly adsSubmittedRound: 'none' | 'trial' | 'formal';
  /**
   * 这一队的选单偏好（D11-3：出价那一次调用同时产出）。null = 真人，用兜底那份。
   * 只有托管席位（RuleBot / 模型）会填 —— 真人自己点单，偏好只在「自动选完」时用得上。
   */
  readonly trialPrefs: PickPreference | null;
  readonly formalPrefs: PickPreference | null;
  /**
   * 这个席位的模型性格。null = 用讲师控台里那个全局默认。
   *
   * 之所以下放到席位一级，是单人对战局逼出来的：N−1 个 AI 全用同一种性格时
   * 它们会给出**几乎一样**的年度规划和投放表 —— 同样的观测、同样的 prompt、
   * 同样的模型。于是「五个对手」实际上只有一个对手，重复了五遍。
   * 一人一个性格之后，抢格子的分布才散得开，那一局才有得打。
   *
   * 只进 prompt，**不进规则**：它改的是偏好，不是这个席位能做什么。
   */
  readonly persona: Persona | null;
};

export type PendingJoin = {
  readonly waitId: string;
  readonly name: string;
  readonly seatId: string | null;
  readonly atMs: number;
  /**
   * 讲师放行到哪个席位；null = 还在等。
   *
   * 放行**不当场发令牌**：讲师点的那一下发生在讲师的机器上，而令牌只有到学生的
   * 浏览器里才有用。所以放行只是在这里记一笔，学生下一次复查（带 waitId 的进场请求）
   * 时才真的落座、拿到令牌。M6 把令牌发回给了讲师，学生那边永远收不到 —— 断的就是这一步。
   */
  readonly approvedSeatId: string | null;
};

/** 持久化与回放的单位。**日志里存的是这个，不是状态也不是事件** —— 见 persist.ts */
export type Move =
  | { readonly t: 'action'; readonly action: Action }
  | { readonly t: 'advance'; readonly index: number };

export type HeatEntry = {
  readonly market: MarketId;
  readonly product: ProductId;
  readonly contenders: number;
  readonly unsold: number;
};

export type Room = {
  readonly code: string;
  readonly hostToken: string;
  readonly rules: Rules;
  readonly session: Session;
  /** D15：五角色 ACL **默认关闭**。别的老师要分角色，开这个开关即可 */
  readonly roleAclEnabled: boolean;
  readonly requireJoinApproval: boolean;
  readonly state: GameState;
  readonly seats: readonly SeatSlot[];
  readonly roomPhase: RoomPhase;
  readonly draft: DraftState | null;
  readonly draftRound: 'trial' | 'formal';
  /** 试探轮的热度反馈，留给正式轮看。**不含任何金额** —— 密封的是金额不是热度 */
  readonly trialHeat: readonly HeatEntry[];
  /** 本组的截止；null = 不限时 */
  readonly groupDeadline: Deadline | null;
  /** 订货会这一次挑单的截止 */
  readonly turnDeadline: Deadline | null;
  readonly rejections: readonly WireRejection[];
  readonly pendingJoins: readonly PendingJoin[];
  readonly moves: readonly Move[];
  readonly meetingDoneYear: number;
  readonly plans: readonly { readonly seatId: string; readonly plan: YearPlan }[];
  readonly nextId: number;
  /** D6 第三级：连续两年资不抵债出局 */
  readonly insolventYears: readonly { readonly seatId: string; readonly years: number }[];
  /**
   * M7：模型正在替某个托管席位想。**到点就不等了。**
   *
   * 房间是纯的 —— 网络调用在 `rooms.ts` 的 `pump()` 里发，答案回来时经
   * `settleLlmPlan/Bid` 这两个纯转换写回来。这里存的只是「在等谁、等到什么时候」。
   */
  readonly llmWait: readonly LlmWait[];
  /** M7：每次战略决策的来源与理由，给讲师控台。**不影响回放**（回放看 `moves`） */
  readonly llmLog: readonly SeatDecision[];
};

/** 一次等待。`tag` 与 `SeatDecision.tag` 同一套（`plan:3` / `bid:3:trial`） */
export type LlmWait = {
  readonly seatId: string;
  readonly tag: string;
  readonly until: Deadline;
};

/** 两个时限随房间走，**不进 `Session`** —— Session 是喂给 `apply()` 的，加引擎不看的字段会让「同 seed 同结果」变得需要解释（同 R-33） */
export type Timings = { readonly groupTimeoutMs: number; readonly turnTimeoutMs: number };

export type RoomOptions = {
  readonly code: string;
  readonly hostToken: string;
  readonly rules: Rules;
  readonly session: Session;
  readonly seatNames: readonly string[];
  /** 每组的作答时限（毫秒）。0 = 不限时（默认：讲师自己掌握节奏） */
  readonly groupTimeoutMs?: number;
  /** 每次挑单的硬倒计时（毫秒）。07 §R4 定的是 20 秒 */
  readonly turnTimeoutMs?: number;
  readonly requireJoinApproval?: boolean;
  readonly roleAclEnabled?: boolean;
};

export const DEFAULT_TURN_TIMEOUT_MS = 20_000;

export function createRoom(opts: RoomOptions): { room: Room; timings: Timings } {
  const state = createInitialState(opts.rules, opts.session, opts.seatNames);
  const seats: readonly SeatSlot[] = state.seats.map((s) => ({
    seatId: s.id,
    name: s.name,
    token: '',
    controller: 'human' as const,
    role: null,
    online: false,
    lastSeenMs: 0,
    ready: false,
    queue: [],
    trialAds: [],
    formalAds: [],
    adsSubmittedRound: 'none' as const,
    trialPrefs: null,
    formalPrefs: null,
    persona: null,
  }));
  return {
    room: {
      code: opts.code,
      hostToken: opts.hostToken,
      rules: opts.rules,
      session: opts.session,
      roleAclEnabled: opts.roleAclEnabled ?? false,
      requireJoinApproval: opts.requireJoinApproval ?? true,
      state,
      seats,
      roomPhase: 'lobby',
      draft: null,
      draftRound: 'trial',
      trialHeat: [],
      groupDeadline: null,
      turnDeadline: null,
      rejections: [],
      pendingJoins: [],
      moves: [],
      meetingDoneYear: 0,
      plans: [],
      nextId: 1,
      insolventYears: [],
      llmWait: [],
      llmLog: [],
    },
    timings: {
      groupTimeoutMs: opts.groupTimeoutMs ?? 0,
      turnTimeoutMs: opts.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS,
    },
  };
}

// ============================================================================
// 当前组
// ============================================================================

/**
 * 当前该操作哪一组，以及它的**组键**。
 *
 * 组键把「第几年、哪个阶段、第几季、第几组」压成一个字符串，作用只有一个：
 * 客户端提交时带上它，服务端一比对就能发现「这是上一组的提交」——
 * 网络慢一拍、或者学生在断线期间点了提交，都会产生这种迟到的包。
 * **不比对的话，那一批动作会被当成本组的，悄悄做进错误的位置** ——
 * 与 M2 那个「六个席位各自错开一年」是同一类错误，只是入口从界面换成了网络。
 */
export function currentGroup(room: Room): { group: StepGroup; key: string } | null {
  const s = room.state;
  if (s.phase === 'finished') return null;
  const group =
    s.phase === 'yearStart' ? YEAR_START_GROUP : s.phase === 'yearEnd' ? YEAR_END_GROUP : nextQuarterGroup(s.step);
  if (group === null) return null;
  return { group, key: `${s.year}:${s.phase}:${s.quarter}:${group.group}` };
}

function groupInfoOf(room: Room): GroupInfo | null {
  const g = currentGroup(room);
  if (g === null) return null;
  const phase = g.group.phase;
  if (phase !== 'yearStart' && phase !== 'quarter' && phase !== 'yearEnd') return null;
  const steps = [...g.group.autoSteps, ...g.group.decisionSteps].map((m) => m.step);
  return {
    key: g.key,
    title: g.group.title,
    firstStep: steps.length === 0 ? 0 : Math.min(...steps),
    lastStep: g.group.lastStep,
    phase,
  };
}

// ============================================================================
// 进场
// ============================================================================

export function findSeatByToken(room: Room, token: string): SeatSlot | null {
  if (token === '') return null;
  return room.seats.find((s) => s.token === token) ?? null;
}

export type JoinOutcome =
  | { readonly room: Room; readonly ok: true; readonly seat: SeatSlot }
  | { readonly room: Room; readonly ok: false; readonly code: JoinErrorCode; readonly waitId?: string };

/**
 * 进场。
 *
 * 三个真实威胁里的两个在这里挡（07 §持久化与认证）：
 *   · **进错队** —— 席位是明选的，且进场页永远显示「我是谁 / 换个身份」
 *   · **冒充别队** —— 默认要讲师点一下才发 seatToken
 *
 * 还原卡会抹掉 localStorage、机房常用共享账号，所以**不能**把「这台机器是谁」
 * 存在浏览器里当权威。权威在服务端的席位表上，浏览器里那份只是省一次输入。
 */
export function join(
  room: Room,
  req: { readonly name: string; readonly seatId?: string; readonly waitId?: string },
  clock: Clock,
  newToken: () => string,
): JoinOutcome {
  // ---- 复查：「我上次交了申请，放行了没有？」
  //
  // 学生端每隔两秒问一次。三种答案，都不含猜测：
  //   名单里没有他   → 讲师拒绝了，或者房间重开了。对学生来说是同一件事
  //   还没放行       → 继续等，waitId 原样奉还
  //   已放行         → 就地落座、发令牌，并把这条申请从名单里划掉
  const waitId = req.waitId;
  if (waitId !== undefined) {
    const pending = room.pendingJoins.find((p) => p.waitId === waitId);
    if (pending === undefined) return { room, ok: false, code: 'REJECTED' };
    if (pending.approvedSeatId === null) return { room, ok: false, code: 'AWAITING_APPROVAL', waitId };

    // 放行到落座之间可能过了几秒，那个席位有可能已经被别人坐上。
    // 这时**不划掉申请** —— 讲师换一个席位再放行一次就行，学生不用重新排队
    const slot = room.seats.find((s) => s.seatId === pending.approvedSeatId);
    if (slot === undefined) return { room, ok: false, code: 'NO_SUCH_ROOM' };
    if (slot.token !== '' && slot.online) return { room, ok: false, code: 'SEAT_TAKEN', waitId };

    const cleaned: Room = { ...room, pendingJoins: room.pendingJoins.filter((p) => p.waitId !== waitId) };
    return seatTo(cleaned, pending.approvedSeatId, pending.name, clock, newToken);
  }

  const wanted = req.seatId;
  if (wanted !== undefined) {
    const slot = room.seats.find((s) => s.seatId === wanted);
    if (slot === undefined) return { room, ok: false, code: 'NO_SUCH_ROOM' };
    if (slot.token !== '' && slot.online) return { room, ok: false, code: 'SEAT_TAKEN' };
  }

  if (room.requireJoinApproval) {
    const newWaitId = `W${room.nextId}`;
    const pending: PendingJoin = {
      waitId: newWaitId,
      name: req.name,
      seatId: wanted ?? null,
      atMs: clock.now(),
      approvedSeatId: null,
    };
    return {
      room: { ...room, pendingJoins: [...room.pendingJoins, pending], nextId: room.nextId + 1 },
      ok: false,
      code: 'AWAITING_APPROVAL',
      waitId: newWaitId,
    };
  }

  const seatId = wanted ?? freeSeatId(room);
  if (seatId === null) return { room, ok: false, code: 'ROOM_FULL' };
  return seatTo(room, seatId, req.name, clock, newToken);
}

function freeSeatId(room: Room): string | null {
  return room.seats.find((s) => s.token === '' || !s.online)?.seatId ?? null;
}

function seatTo(room: Room, seatId: string, name: string, clock: Clock, newToken: () => string): JoinOutcome {
  const target = room.seats.find((s) => s.seatId === seatId);
  if (target === undefined) return { room, ok: false, code: 'NO_SUCH_ROOM' };
  // 名字用学生自己填的 —— 讲师在控台上按名字找人比按 S3 找快
  const seated: SeatSlot = {
    ...target,
    token: newToken(),
    online: true,
    lastSeenMs: clock.now(),
    name: name === '' ? target.name : name,
    controller: 'human',
  };
  return {
    room: { ...room, seats: room.seats.map((s) => (s.seatId === seatId ? seated : s)) },
    ok: true,
    seat: seated,
  };
}

/**
 * 讲师放行一个申请。**只是记一笔，不发令牌** —— 令牌由学生自己带 waitId 来取（见 join）。
 *
 * 三种拒绝，都不是「悄悄成功」：
 *   · 名单里没有这个 waitId —— 多半是刚被拒绝过，或者点了两下
 *   · 没有这个席位
 *   · 席位上正坐着一个在线的人 —— 放行会把他顶下线，而他不会收到任何解释。
 *     讲师要换人，得先「转托管」或者等对方掉线，不该由一次放行悄悄完成
 */
export function approveJoin(room: Room, waitId: string, seatId: string): { readonly room: Room; readonly ok: boolean } {
  const pending = room.pendingJoins.find((p) => p.waitId === waitId);
  if (pending === undefined) return { room, ok: false };
  const slot = room.seats.find((s) => s.seatId === seatId);
  if (slot === undefined) return { room, ok: false };
  if (slot.token !== '' && slot.online) return { room, ok: false };
  return {
    room: {
      ...room,
      pendingJoins: room.pendingJoins.map((p) => (p.waitId === waitId ? { ...p, approvedSeatId: seatId } : p)),
    },
    ok: true,
  };
}

export function rejectJoin(room: Room, waitId: string): Room {
  return { ...room, pendingJoins: room.pendingJoins.filter((p) => p.waitId !== waitId) };
}

export function markSeen(room: Room, seatId: string, clock: Clock, online: boolean): Room {
  return {
    ...room,
    seats: room.seats.map((s) => (s.seatId === seatId ? { ...s, online, lastSeenMs: clock.now() } : s)),
  };
}

/**
 * 掉线转 RuleBot 托管。
 *
 * 课堂上一台机器死机、全班等它 —— 07 §R3 点名的头号故障模式之一。
 * 转托管之后那一队照常出牌（RuleBot 是确定的、瞬时的、免费的），
 * 学生修好机器重新进场就自动收回控制权（`seatTo` 把 controller 改回 human）。
 *
 * ⚠️ 转托管**不改变任何经济状态**，只改「谁来决定」。所以可以随时来回切，
 *    账上不留痕迹 —— 留痕迹的是它替你做的那些动作，那些照常进事件日志。
 */
export function takeOverOffline(room: Room, clock: Clock, graceMs: number): Room {
  const now = clock.now();
  const due = (s: SeatSlot): boolean =>
    s.controller === 'human' && s.token !== '' && !s.online && now - s.lastSeenMs > graceMs;
  // 没人该转就**原样返回**（引用相等）。调用方拿它当「有没有变」的判据，
  // 每次都造新对象会让每一次心跳都触发一次全班广播
  if (!room.seats.some(due)) return room;
  return {
    ...room,
    seats: room.seats.map((s) => (due(s) ? { ...s, controller: 'bot' as const } : s)),
  };
}

export function setController(room: Room, seatId: string, controller: ControllerKind): Room {
  return { ...room, seats: room.seats.map((s) => (s.seatId === seatId ? { ...s, controller } : s)) };
}

/** 给一个席位定性格。null = 回到讲师控台里那个全局默认 */
export function setPersona(room: Room, seatId: string, persona: Persona | null): Room {
  return { ...room, seats: room.seats.map((s) => (s.seatId === seatId ? { ...s, persona } : s)) };
}

// ============================================================================
// 组提交
// ============================================================================

export type StageOutcome =
  | { readonly room: Room; readonly ok: true; readonly staged: number }
  | { readonly room: Room; readonly ok: false; readonly code: SubmitErrorCode };

/**
 * 收下一个席位本组的排队。**只入库，不执行** —— 执行要等屏障凑齐。
 *
 * 冻结时拒收（M5 验收第 5 条「所有提交被拒」）。这里拒的是**提交**不是**编辑**：
 * 学生可以继续在自己屏幕上填表，只是按不下去提交键 ——
 * 讲师讲解时把大家的输入也冻掉，只会换来一片「我打不了字」。
 */
export function stageGroup(
  room: Room,
  token: string,
  groupKey: string,
  queue: readonly WireQueued[],
  clock: Clock,
): StageOutcome {
  if (clock.frozen()) return { room, ok: false, code: 'FROZEN' };
  const seat = findSeatByToken(room, token);
  if (seat === null) return { room, ok: false, code: 'BAD_TOKEN' };
  if (room.roomPhase !== 'playing') return { room, ok: false, code: 'NOT_PLAYING' };

  const g = currentGroup(room);
  if (g === null) return { room, ok: false, code: 'NOT_PLAYING' };
  if (g.key !== groupKey) return { room, ok: false, code: 'WRONG_GROUP' };

  // D14 第三层 / D15：默认不分角色，这道闸整体是关的
  for (const q of queue) {
    if (!canSubmit(seat.role, q.action, room.roleAclEnabled)) {
      return { room, ok: false, code: 'ROLE_DENIED' };
    }
  }

  // ⚠️ 席位只能替自己提交。客户端可以手搓一个 POST，所以**不信它给的 seatId**，
  //    一律按 token 认出来的席位覆盖掉。
  const staged: readonly Staged[] = queue.map((q, i) => ({
    id: room.nextId + i,
    seatId: seat.seatId,
    label: q.label,
    action: { ...q.action, seatId: seat.seatId },
  }));

  return {
    room: {
      ...room,
      nextId: room.nextId + staged.length,
      seats: room.seats.map((s) =>
        s.seatId === seat.seatId ? { ...s, ready: true, queue: staged, lastSeenMs: clock.now(), online: true } : s,
      ),
    },
    ok: true,
    staged: staged.length,
  };
}

/**
 * 这个席位是**自动驾驶**的吗 —— 也就是「不需要任何人来应」。
 *
 * 两种情况，课堂上的含义完全不同，但对流程的要求一模一样：
 *   · `controller === 'bot'` —— 有人坐过，掉线转了托管，或讲师手动转的
 *   · `token === ''`         —— 从头到尾没人坐。**6 个席位来了 4 个学生是常态**
 *
 * ⚠️ 这个判断原来在三处各写了一遍，而**挑单那一处漏了后半句**：
 *    `barrierMet` 与 `maybeStartSelection` 都写了 `|| token === ''`，
 *    `openTurn` / `tick` 的挑单分支只看了 controller。于是空席位轮到时
 *    会挂一个 20 秒倒计时，而永远没有人会来应它 ——
 *    蛇形轮次制一格轮 3~5 次、20 个格，订货会会拖到几十分钟，
 *    全班盯着一个根本不存在的队的倒计时。
 *
 *    抽成一个有名字的函数不是为了少写几个字，是为了**让下一个人没法只改其中两处**。
 */
function autopilot(slot: SeatSlot | undefined): boolean {
  return slot === undefined || slot.controller === 'bot' || slot.token === '';
}

/** 屏障是否凑齐：所有还在场的人类席位都提交了（自动驾驶与破产席位不等） */
export function barrierMet(room: Room): boolean {
  return !room.seats.some((s) => {
    const seat = room.state.seats.find((x) => x.id === s.seatId);
    if (seat?.bankrupt === true) return false;
    if (autopilot(s)) return false;
    return !s.ready;
  });
}

/**
 * 屏障凑齐（或被强推）→ 把本组所有排队合并下发，然后推进光标。
 *
 * 失败的动作**不中断**其余动作：引擎保证失败时 `state === 入参`（引用相等），
 * 所以跳过它继续下一条是安全的。拒绝理由收集起来一次性广播，
 * 而不是让某一队的手滑把全班卡住。
 */
export function runGroup(room: Room, clock: Clock, timings: Timings): Room {
  const g = currentGroup(room);
  if (g === null) return room;

  let state = room.state;
  const rejections: WireRejection[] = [];
  const moves: Move[] = [];

  // 托管席位现推现填 —— 那一队不该因为「没人点提交」把全班卡住
  const all: readonly Staged[] = [...room.seats.flatMap((s) => [...s.queue]), ...botActionsFor(room, g.group)];

  // 「随时进行」的步要求本季第 1 步已经跑过（第 1 步才记下期初余额，
  // 在它之前动现金会让第 22 步的对账 (1)+(20)−(21) 对不上）
  const hasAnytime = all.some((q) => room.rules.processFlow.quarterlyAnytimeSteps.includes(q.action.step));
  if (hasAnytime && state.phase === 'quarter' && state.step === 0) {
    const warmed = advanceTo(state, positionIndex(state) + 1, room.rules, room.session);
    if (warmed.ok) {
      state = warmed.state;
      moves.push({ t: 'advance', index: positionIndex(state) });
    }
  }

  const ordered = dispatchOrder(
    all,
    room.state.seats.map((s) => s.id),
    room.rules,
  );
  for (const q of ordered) {
    const blocked = undispatchable(q.action, g.group, state.phase, room.rules);
    if (blocked !== null) {
      rejections.push({
        label: q.label,
        seatId: q.seatId,
        reason: { code: blocked.code, message: blocked.code, step: q.action.step, seatId: q.seatId },
      });
      continue;
    }
    const result = apply(state, q.action, room.rules, room.session);
    if (result.ok) {
      state = result.state;
      moves.push({ t: 'action', action: q.action });
    } else {
      rejections.push({ label: q.label, seatId: q.seatId, reason: result.reason });
    }
  }

  // 推到本组末尾
  const base = positionIndex({ year: state.year, phase: state.phase, quarter: state.quarter, step: 0 });
  const target = base + g.group.lastStep;
  if (positionIndex(state) < target) {
    const advanced = advanceTo(state, target, room.rules, room.session);
    if (advanced.ok) {
      state = advanced.state;
      moves.push({ t: 'advance', index: target });
    } else {
      rejections.push({ label: g.group.title, seatId: '', reason: advanced.reason });
    }
  }

  let next: Room = {
    ...room,
    state,
    seats: room.seats.map((s) => ({ ...s, ready: false, queue: [] })),
    rejections,
    moves: [...room.moves, ...moves],
    groupDeadline: null,
  };
  next = rescue(next);
  next = settleInsolvency(next);
  next = openGroupDeadline(next, clock, timings);
  return maybeOpenDraft(next);
}

/**
 * D6 第一级：现金为负就按流动性梯度自动清算。
 *
 * 与 `runner.ts` 里那一段逐字同构 —— 联机和无头跑出来的必须是同一局，
 * 否则「批量模拟调出来的数值」在课堂上不成立。
 *
 * ---------------------------------------------------------------------------
 * ⚠️ **只在季内清算**，年初 / 年末一律不动。
 *
 * `runner.ts` 里那一行是 `if (state.phase === 'quarter' && state.step >= 1) rescue()`，
 * 联机这边原来漏了这个前提，后果比它看起来严重得多：
 *
 * 清算动作（变卖存货是季度第 17 步、应收贴现是第 19 步）带的 `step` 是**当前**步号。
 * 在年末触发时那个步号根本对不上，`apply()` 于是把光标一路推到**下一年第 1 季第 17 步**
 * 去安置它 —— **整个年初阶段被跳过去了，包括那一年的订货会**。
 *
 * 现象是「第 5 年全班都没有新订单」，而日志里一条错误都没有：
 * 每一笔清算本身都是合法的，只是把流程拖快了 30 步。
 * 这一条是接 AI 席位时才发现的 —— 全托管房间打完一整局，
 * 调用统计上明晃晃地少了一年的出价（`bid:5:*` 一条都没有）。
 */
function rescue(room: Room): Room {
  // 年初、年末、订货会期间都不清算 —— 见上面那段
  if (room.state.phase !== 'quarter' || room.state.step < 1) return room;
  let state = room.state;
  const moves: Move[] = [];
  for (const seat of state.seats) {
    if (seat.bankrupt || seat.cashFen >= 0) continue;
    const plan = liquidationPlan(seat, room.rules, -seat.cashFen, state.step);
    for (const step of plan) {
      const cur = state.seats.find((s) => s.id === seat.id);
      if (cur === undefined || cur.cashFen >= 0) break;
      const r = apply(state, step.action, room.rules, room.session);
      if (r.ok) {
        state = r.state;
        moves.push({ t: 'action', action: step.action });
      }
    }
  }
  if (moves.length === 0) return room;
  return { ...room, state, moves: [...room.moves, ...moves] };
}

/** D6 第三级：年末结账后仍为负记一个「资不抵债年」，连续两年出局 */
function settleInsolvency(room: Room): Room {
  const s = room.state;
  // 年末走完之后光标已经规约到下一年年初（或 finished）
  const yearJustEnded = (s.phase === 'yearStart' && s.step === 0 && s.year > 1) || s.phase === 'finished';
  if (!yearJustEnded) return room;

  const years = new Map(room.insolventYears.map((i) => [i.seatId, i.years]));
  const seats = s.seats.map((seat) => {
    if (seat.bankrupt) return seat;
    if (seat.cashFen >= 0) {
      years.set(seat.id, 0);
      return seat;
    }
    const streak = (years.get(seat.id) ?? 0) + 1;
    years.set(seat.id, streak);
    return streak >= 2 ? { ...seat, bankrupt: true } : seat;
  });
  return {
    ...room,
    state: { ...s, seats },
    insolventYears: [...years].map(([seatId, y]) => ({ seatId, years: y })),
  };
}

function openGroupDeadline(room: Room, clock: Clock, timings: Timings): Room {
  if (timings.groupTimeoutMs <= 0) return { ...room, groupDeadline: null };
  return { ...room, groupDeadline: deadlineIn(clock, timings.groupTimeoutMs) };
}

// ============================================================================
// 机器人托管
// ============================================================================

const BOT: Advisor = createRuleBot(S.seats.bot);

/** 给 M7 接 LLM 时换实现留的口子；v1 只有 RuleBot（07 §LLM） */
export function botAdvisor(): Advisor {
  return BOT;
}

/**
 * 这一队今年的年度规划。
 *
 * **有记录就用记录，没有就现算一份规则的** —— 这一行早在 M5 就是这个形状，
 * M7 接模型时一个字都没改：模型的答案落进 `room.plans` 就是「有记录」，
 * 没落进来就是「没有」。所以「模型超时自动落回策略」不是一条异常分支，
 * 是缓存未命中，与「学生还没点提交」走的是同一条路（M7 验收第 3 条）。
 */
export function planOf(room: Room, seatId: string): YearPlan {
  return planFor(room, seatId);
}

function planFor(room: Room, seatId: string): YearPlan {
  const found = room.plans.find((p) => p.seatId === seatId);
  if (found !== undefined) return found.plan;
  return BOT.planYear(redactFor(seatId, room.state, room.rules, room.session), room.rules);
}

// ============================================================================
// M7：等模型，但不等过头
// ============================================================================
//
// 房间对模型的全部依赖就是下面这四个函数，加起来不到六十行。它们都是纯的：
// 真的网络调用在 `rooms.ts` 的 `pump()` 里发（那一层本来就有 I/O），
// 答案回来时经 `settleLlmPlan/Bid` 写回来。
//
// ⚠️ 等的判据是**「它还有没有在出东西」**，不是「等了多久」。
//    使用者的裁定：慢就慢没事，时限无上限；60 秒一个字节都没来才回退。
//    落地就是 `awaitLlm` 挂一条静默截止、`touchLlm` 每收到一块把它往后推。
//    已经放弃之后模型才回来的答案会被**丢掉**，不是补用 —— 见 `settle()`。

/**
 * 「多久没动静就不等了」的缺省值。**它是静默时限，不是总时限。**
 *
 * 使用者的裁定：**「慢就慢没事，时限无上限；60 秒内没返回（流式，包括思考）
 * 就回退。」** 所以这个数不是「最多等 60 秒」，而是「60 秒里一个字节都没来」——
 * 模型每吐一块（思考块也算），`touchLlm()` 就把它往后推 60 秒。
 * 真正的值从讲师控台的设置来，这里只是没配时的兜底。
 */
export const LLM_HOLD_MS = 60_000;

/** 现在还在等模型吗（过期的不算）。屏障合拢前问这一句 */
export function llmHolding(room: Room, clock: Clock): boolean {
  return room.llmWait.some((wUnit) => !expired(clock, wUnit.until));
}

/** 挂一个等待。同一个 (席位, tag) 只挂一次 —— 重复发起是调用方的 bug，这里挡住 */
export function awaitLlm(room: Room, seatId: string, tag: string, clock: Clock, ms = LLM_HOLD_MS): Room {
  if (room.llmWait.some((wUnit) => wUnit.seatId === seatId && wUnit.tag === tag)) return room;
  return { ...room, llmWait: [...room.llmWait, { seatId, tag, until: deadlineIn(clock, ms) }] };
}

/**
 * ★ 模型吐了一块 —— 把「还在等」的截止往后推。
 *
 * 这一个函数就是「慢不算故障、没声才算」的全部实现。
 * 没有它，一次认真思考的调用（真机上量到 20 秒，思考块每 1.5 秒一块）
 * 会在固定的等待上限到点时被判死，而它其实好好地活着。
 *
 * 摸不到那条等待（已经结算或已经过期）就什么都不做 —— 迟到的心跳不该
 * 把一条已经放弃的等待复活，那会让屏障莫名其妙地又卡住。
 */
export function touchLlm(room: Room, seatId: string, tag: string, clock: Clock, ms = LLM_HOLD_MS): Room {
  const mine = room.llmWait.find((wUnit) => wUnit.seatId === seatId && wUnit.tag === tag);
  if (mine === undefined || expired(clock, mine.until)) return room;
  return {
    ...room,
    llmWait: room.llmWait.map((wUnit) =>
      wUnit.seatId === seatId && wUnit.tag === tag ? { ...wUnit, until: deadlineIn(clock, ms) } : wUnit,
    ),
  };
}

/**
 * 摘掉一个等待，并记一笔来源。
 *
 * `inTime` 的判据是「这个等待**还在且没过期**」。过期的等待条目不会自己消失
 * （房间是纯的，没有定时器），所以这里必须自己看时钟 —— 否则一个 30 秒才回来的
 * 答案会被当成准时的用掉，而那时投放表早就按规则那份算完了。
 */
function settle(
  room: Room,
  seatId: string,
  tag: string,
  decision: SeatDecision | null,
  clock: Clock,
): { readonly room: Room; readonly inTime: boolean } {
  const mine = room.llmWait.find((wUnit) => wUnit.seatId === seatId && wUnit.tag === tag);
  const next: Room = {
    ...room,
    // 顺手把过期的都清掉 —— 没有定时器，只能搭着别的转换做垃圾回收
    llmWait: room.llmWait.filter((wUnit) => {
      if (wUnit.seatId === seatId && wUnit.tag === tag) return false;
      return !expired(clock, wUnit.until);
    }),
    llmLog: decision === null ? room.llmLog : [...room.llmLog, decision],
  };
  return { room: next, inTime: mine !== undefined && !expired(clock, mine.until) };
}

/** 放弃等待（没配 key、预算用完、调用挂了）。规则那份已经在缓存里等着 */
export function dropLlm(
  room: Room,
  seatId: string,
  tag: string,
  decision: SeatDecision | null,
  clock: Clock,
): Room {
  return settle(room, seatId, tag, decision, clock).room;
}

/**
 * 模型给出了年度规划。
 *
 * 迟到的（等待已被摘掉）**直接丢**：那一刻广告投放表多半已经按规则那份算好了，
 * 这时候换计划会得到「计划说主推 P3、投放表全押在 P1」的自相矛盾局面。
 * 一致性比新鲜度重要。
 */
export function settleLlmPlan(
  room: Room,
  seatId: string,
  plan: YearPlan,
  decision: SeatDecision,
  clock: Clock,
): Room {
  const r = settle(room, seatId, planTag(room.state.year), decision, clock);
  if (!r.inTime) return r.room;
  const plans = r.room.plans.some((p) => p.seatId === seatId)
    ? r.room.plans.map((p) => (p.seatId === seatId ? { seatId, plan } : p))
    : [...r.room.plans, { seatId, plan }];
  return { ...r.room, plans };
}

/** 模型给出了这一轮的投放表与选单偏好。同样：迟到的丢掉 */
export function settleLlmBid(
  room: Room,
  seatId: string,
  round: 'trial' | 'formal',
  bid: Bid,
  decision: SeatDecision,
  clock: Clock,
): Room {
  const r = settle(room, seatId, bidTag(room.state.year, round), decision, clock);
  // 轮次已经翻过去了也算迟到 —— 拿正式轮的答案去填试探轮的表是错位
  if (!r.inTime || r.room.draftRound !== round || r.room.draft !== null) return r.room;
  return {
    ...r.room,
    seats: r.room.seats.map((s) =>
      s.seatId === seatId
        ? round === 'trial'
          ? { ...s, trialAds: bid.ads, trialPrefs: bid.prefs, adsSubmittedRound: 'trial' as const }
          : { ...s, formalAds: bid.ads, formalPrefs: bid.prefs, adsSubmittedRound: 'formal' as const }
        : s,
    ),
  };
}

/** 托管席位在本组要提交的动作。走的是 RuleBot —— 与 golden CI 那条路径同一份 */
function botActionsFor(room: Room, group: StepGroup): readonly Staged[] {
  const out: Staged[] = [];
  // 与人类排队 id 不冲突即可；先后由 dispatchOrder 决定，不由 id 决定
  let id = room.nextId + 1_000_000;
  for (const slot of room.seats) {
    if (slot.controller !== 'bot') continue;
    const seat = room.state.seats.find((s) => s.id === slot.seatId);
    if (seat === undefined || seat.bankrupt) continue;
    const plan = planFor(room, slot.seatId);
    const obs = redactFor(slot.seatId, room.state, room.rules, room.session);

    // 现金为负就走 D6 第二级 —— 高利贷
    if (room.state.phase === 'quarter' && seat.cashFen < 0) {
      const loan = emergencyLoan(seat, room.rules);
      if (loan !== null && group.decisionSteps.some((m) => m.step === loan.step)) {
        out.push({ id: id++, seatId: slot.seatId, label: loan.type, action: loan });
      }
    }

    for (const meta of group.decisionSteps) {
      // 年初第 3 / 4 步归订货会流程，不走这里
      if (meta.phase === 'yearStart' && (meta.step === 3 || meta.step === 4)) continue;
      const module = stepModule(meta.phase, meta.step);
      if (module === null || module.meta.actions.length === 0) continue;
      for (const action of BOT.act(obs, plan, module.meta, room.rules)) {
        out.push({ id: id++, seatId: slot.seatId, label: action.type, action });
      }
    }
  }
  return out;
}

// ============================================================================
// 订货会
// ============================================================================

/**
 * 开订货会。
 *
 * ⚠️ 时点必须是**年初第 2 步之后、第 3 步之前** —— 与无头的 `runner.ts`
 *    （那边是 `pos.step === 2`）和单机热座的 App.tsx 完全同一个时点。
 *    第 3 步是广告投放（真扣款）、第 4 步是登记订单，两者都是订货会的结果落账，
 *    所以会必须开在它们前面。
 *
 *    这里要自己把光标推到第 2 步：年初组的 `lastStep` 是 8，
 *    直接跑组会**一口气冲到第 8 步**，把订货会整场跳过去 ——
 *    而现象是「第二年开始大家都没有新订单」，没人会想到是时点问题。
 *
 * 第一年没有订货会：两张赠单直接给，广告费投放表也是从第二年才有（image18）。
 */
function maybeOpenDraft(room: Room): Room {
  const s = room.state;
  if (s.phase !== 'yearStart' || room.roomPhase === 'draft') return room;
  if (room.meetingDoneYear >= s.year) return room;
  const hasMeeting = s.year >= 2 || !room.rules.orderMeeting.year1HasNoOrderMeeting;
  if (!hasMeeting) return { ...room, meetingDoneYear: s.year };

  let state = s;
  const moves: Move[] = [];
  if (s.step < 2) {
    // 跑掉年初第 1、2 两个自动步（结转上年利润、新年度规划会议），它们没有现金流动
    const warmed = advanceTo(s, positionIndex(s) + (2 - s.step), room.rules, room.session);
    if (!warmed.ok) return room;
    state = warmed.state;
    moves.push({ t: 'advance', index: positionIndex(state) });
  }

  const opened: Room = { ...room, state, moves: [...room.moves, ...moves] };
  return {
    ...opened,
    roomPhase: 'draft',
    draftRound: 'trial',
    draft: null,
    trialHeat: [],
    turnDeadline: null,
    plans: state.seats.map((seat) => ({ seatId: seat.id, plan: planFor(opened, seat.id) })),
    seats: room.seats.map((x) => ({
      ...x,
      trialAds: [],
      formalAds: [],
      trialPrefs: null,
      formalPrefs: null,
      adsSubmittedRound: 'none' as const,
    })),
  };
}

export function submitAds(
  room: Room,
  token: string,
  round: 'trial' | 'formal',
  ads: readonly AdSpend[],
  clock: Clock,
  timings: Timings,
): Room {
  if (clock.frozen()) return room;
  const seat = findSeatByToken(room, token);
  if (seat === null || room.roomPhase !== 'draft') return room;
  if (room.draftRound !== round || room.draft !== null) return room;

  const seats = room.seats.map((s) =>
    s.seatId === seat.seatId
      ? round === 'trial'
        ? { ...s, trialAds: ads, adsSubmittedRound: 'trial' as const }
        : { ...s, formalAds: ads, adsSubmittedRound: 'formal' as const }
      : s,
  );
  return maybeStartSelection({ ...room, seats }, clock, timings);
}

/** 广告全交齐了就开始挑单。这就是 D5 的**密封投放屏障** */
function maybeStartSelection(room: Room, clock: Clock, timings: Timings): Room {
  if (room.draft !== null) return room;
  // ★ 模型还在想就继续等 —— 但只在它**还在出块**的时候（见 `touchLlm`）。
  //   这一处是接模型对课堂节奏的**全部**影响：一个没有托管席位的房间永远不进这个分支。
  if (llmHolding(room, clock)) return room;
  const round = room.draftRound;
  const waiting = room.seats.some((s) => {
    const seat = room.state.seats.find((x) => x.id === s.seatId);
    if (seat?.bankrupt === true) return false;
    if (autopilot(s)) return false;
    return s.adsSubmittedRound !== round;
  });
  if (waiting) return room;

  // 托管席位的投放由 RuleBot 出（与 runner.ts 同一条路径）
  const seats = room.seats.map((s) => {
    if (s.adsSubmittedRound === round) return s;
    // 正式轮把试探轮的热度交给它 —— 与 runner.ts 的 `feedbackOf` 同一份信息
    const trial = round === 'formal' ? { heat: room.trialHeat, wouldWin: 0 } : null;
    const bid = BOT.bid(redactFor(s.seatId, room.state, room.rules, room.session), planFor(room, s.seatId), room.rules, trial);
    return round === 'trial'
      ? { ...s, trialAds: bid.ads, trialPrefs: bid.prefs, adsSubmittedRound: 'trial' as const }
      : { ...s, formalAds: bid.ads, formalPrefs: bid.prefs, adsSubmittedRound: 'formal' as const };
  });

  // ★ prefs 要跟着 ads 一起进订货会：D11-3 的「一次调用产出两样」在联机这条路上
  //   原来只用了 ads 那一半，托管席位于是拿真人兜底偏好去选单（见 driver.ts 那段注释）
  const ads = seats.map((s) => ({
    seatId: s.seatId,
    ads: round === 'trial' ? s.trialAds : s.formalAds,
    ...(round === 'trial'
      ? s.trialPrefs === null ? {} : { prefs: s.trialPrefs }
      : s.formalPrefs === null ? {} : { prefs: s.formalPrefs }),
  }));
  return openTurn({ ...room, seats, draft: startDraft(round, room.state, room.rules, room.session, ads) }, clock, timings);
}

function openTurn(room: Room, clock: Clock, timings: Timings): Room {
  if (room.draft === null) return { ...room, turnDeadline: null };
  const turn = currentTurn(room.draft);
  if (turn === null) return { ...room, turnDeadline: null };
  const slot = room.seats.find((s) => s.seatId === turn.bidder.seatId);
  // 自动驾驶的席位不需要倒计时 —— 它在下一次 tick 里立刻出牌。
  // **空席位也算自动驾驶**：给它挂 20 秒等于让全班等一个不存在的队
  if (autopilot(slot)) return { ...room, turnDeadline: null };
  return { ...room, turnDeadline: timings.turnTimeoutMs > 0 ? deadlineIn(clock, timings.turnTimeoutMs) : null };
}

export function draftPick(room: Room, token: string, orderId: number | null, clock: Clock, timings: Timings): Room {
  if (clock.frozen()) return room;
  const seat = findSeatByToken(room, token);
  if (seat === null || room.draft === null) return room;
  const turn = currentTurn(room.draft);
  if (turn === null || turn.bidder.seatId !== seat.seatId) return room;

  const next = orderId === null ? passCell(room.draft, room.rules) : pick(room.draft, orderId, room.rules);
  return afterDraftStep({ ...room, draft: next }, clock, timings);
}

/** 一轮挑完 → 试探轮整体收回、进正式轮；正式轮挑完 → 落账 */
function afterDraftStep(room: Room, clock: Clock, timings: Timings): Room {
  const d = room.draft;
  if (d === null) return room;
  if (!draftFinished(d)) return openTurn(room, clock, timings);

  if (room.draftRound === 'trial') {
    // ③ 全部收回 —— 试选走的是纯函数，真实状态从未被改动，所以这里只要丢掉它。
    //    这就是 D5「整体回滚」在不可变状态下的样子：回滚 = 丢弃一个对象。
    return {
      ...room,
      draftRound: 'formal',
      draft: null,
      turnDeadline: null,
      trialHeat: heatOf(d).map((h) => ({
        market: h.cell.market,
        product: h.cell.product,
        contenders: h.contenders,
        unsold: h.unsold,
      })),
      seats: room.seats.map((s) => ({ ...s, adsSubmittedRound: 'trial' as const })),
    };
  }
  return closeDraft(room, clock, timings);
}

/** 正式轮结束：第 3 步扣广告费、第 4 步登记订单，都走正规 `apply()` */
function closeDraft(room: Room, clock: Clock, timings: Timings): Room {
  const draft = room.draft;
  if (draft === null) return room;
  let state = room.state;
  const moves: Move[] = [];
  const rejections: WireRejection[] = [];

  const submit = (action: Action): void => {
    const r = apply(state, action, room.rules, room.session);
    if (r.ok) {
      state = r.state;
      moves.push({ t: 'action', action });
    } else {
      rejections.push({ label: action.type, seatId: action.seatId, reason: r.reason });
    }
  };

  for (const slot of room.seats) {
    if (slot.formalAds.length > 0) submit({ type: 'payAdvertising', seatId: slot.seatId, step: 3, ads: slot.formalAds });
  }
  for (const slot of room.seats) {
    const won: readonly Order[] = awardsFor(draft, slot.seatId);
    if (won.length > 0) submit({ type: 'registerOrders', seatId: slot.seatId, step: 4, orders: won });
  }

  return openGroupDeadline(
    {
      ...room,
      state,
      draft: null,
      turnDeadline: null,
      roomPhase: 'playing',
      meetingDoneYear: state.year,
      moves: [...room.moves, ...moves],
      rejections,
    },
    clock,
    timings,
  );
}

export function draftAutoFinish(room: Room, clock: Clock, timings: Timings): Room {
  if (room.draft === null) return room;
  return afterDraftStep({ ...room, draft: autoFinish(room.draft, room.rules) }, clock, timings);
}

/** 只让当前这一位出一手（RuleBot 的 pickBest），不像 autoFinish 那样一口气跑完全场 */
function pickOne(draft: DraftState, rules: Rules): DraftState {
  const turn = currentTurn(draft);
  if (turn === null) return draft;
  const committed = draft.committed.find((c) => c.seatId === turn.bidder.seatId)?.qty ?? 0;
  const choice = pickBest(draft.remaining, turn.bidder, committed);
  return choice === null ? passCell(draft, rules) : pick(draft, choice.id, rules);
}

// ============================================================================
// 时钟驱动
// ============================================================================

/**
 * 心跳。**倒计时不是定时器，是被轮询的虚拟时间断言**（见 clock.ts）——
 * 所以「时间到了会发生什么」全部集中在这一个函数里，而冻结时它整个不做事。
 *
 * 返回 `changed` 让调用方决定要不要广播：轮询很频繁，绝大多数 tick 什么都没发生。
 */
export function tick(room: Room, clock: Clock, timings: Timings): { room: Room; changed: boolean } {
  if (clock.frozen()) return { room, changed: false };
  let next = room;
  let changed = false;

  // 订货会：托管席位立刻出牌；真人超时自动 pass
  if (next.draft !== null) {
    const turn = currentTurn(next.draft);
    if (turn !== null) {
      const slot = next.seats.find((s) => s.seatId === turn.bidder.seatId);
      if (autopilot(slot)) {
        next = afterDraftStep({ ...next, draft: pickOne(next.draft, next.rules) }, clock, timings);
        changed = true;
      } else if (expired(clock, next.turnDeadline)) {
        // 07 §R4：超时**自动 pass 且本轮不再轮到该队**
        next = afterDraftStep({ ...next, draft: timeoutPass(next.draft, next.rules) }, clock, timings);
        changed = true;
      }
    }
    // ★ 一轮刚挑完就**收手**，把下面那两个分支留到下一次心跳。
    //
    //   与 `maybeOpenDraft` 之后那个 `return` 是同一条道理：轮次刚翻过去的这一瞬间，
    //   调用方（`rooms.ts` 的 pump）还没有机会为新的一轮做任何准备。
    //   原来会在同一次 tick 里接着跑 `maybeStartSelection`，于是**正式轮的投放表
    //   当场就被 RuleBot 填掉了** —— AI 席位永远等不到问模型的机会，
    //   而正式轮恰恰是真花钱、真拿单的那一轮。
    //   现象只在「全托管房间打完一整局」时才看得出来：调用量少了一半，
    //   而每一次调用本身都是成功的，统计上一点异常都没有。
    if (next.draft === null) return { room: next, changed: true };
  }

  // 广告投放阶段：托管席位自己交，交齐就开挑
  if (next.roomPhase === 'draft' && next.draft === null) {
    const before = next.seats.map((s) => s.adsSubmittedRound).join(',');
    next = maybeStartSelection(next, clock, timings);
    if (next.draft !== null || next.seats.map((s) => s.adsSubmittedRound).join(',') !== before) changed = true;
  }

  // 组屏障：全到齐、或组倒计时到点
  if (next.roomPhase === 'playing' && next.state.phase !== 'finished') {
    // 从存档恢复时房间直接是 playing，可能正停在「该开订货会」的位置上
    const opened = maybeOpenDraft(next);
    if (opened.roomPhase === 'draft') return { room: opened, changed: true };
    next = opened;

    const due = expired(clock, next.groupDeadline);
    const anyoneSeated = next.seats.some((s) => s.token !== '' && s.controller === 'human');
    // 组倒计时到点（`due`）**照推不误**：讲师定的节奏优先于模型 ——
    // 老师随时能点「别等了，推进本组」，那一条走的是 `forceGroup`，压根不看这里。
    // 只有「大家都交齐了、纯粹在等 AI」这一种情况才继续等。
    const holding = llmHolding(next, clock);
    if ((barrierMet(next) && !holding && (anyoneSeated || allBots(next))) || due) {
      next = runGroup(next, clock, timings);
      changed = true;
    }
  }

  return { room: next, changed };
}

/**
 * 整个房间都是托管的吗 —— 用来判断「没有真人时要不要自己往前推」。
 *
 * ⚠️ 这里**故意不用 `autopilot()`**：一个谁都没进来过的空房间不该自己把六年打完。
 *    `controller === 'bot'` 是讲师明确做过的选择，`token === ''` 只是「还没人来」。
 *    两者在订货会里该同样处理（都不必等），在这里则必须分开。
 */
function allBots(room: Room): boolean {
  return room.seats.every((s) => s.controller === 'bot');
}

// ============================================================================
// 讲师
// ============================================================================

/**
 * 讲师修正（上帝模式）。
 *
 * D10 R10：它是**正规引擎 action**，不是后门 —— 走同一条 `apply()`、
 * 产生 `cause:'instructor'` 的事件、进日志进快照、可回放可导出。
 * 07 §C.6：课堂权威靠透明维持，所以受影响的队伍看得见这一笔和它的理由。
 */
export function instructorAdjust(room: Room, seatId: string, amountW: number, note: string): Room {
  const action: Action = { type: 'instructorAdjust', seatId, step: 0, amount: amountW, note };
  const r = apply(room.state, action, room.rules, room.session);
  if (!r.ok) return { ...room, rejections: [{ label: action.type, seatId, reason: r.reason }] };
  return { ...room, state: r.state, moves: [...room.moves, { t: 'action', action }], rejections: [] };
}

export function startPlaying(room: Room, clock: Clock, timings: Timings): Room {
  if (room.roomPhase !== 'lobby') return room;
  return maybeOpenDraft(openGroupDeadline({ ...room, roomPhase: 'playing' }, clock, timings));
}

/** 讲师强推本组（「别等了，开始讲评」） */
export function forceGroup(room: Room, clock: Clock, timings: Timings): Room {
  if (room.roomPhase !== 'playing') return room;
  return runGroup(room, clock, timings);
}

// ============================================================================
// 出站视图
// ============================================================================

export function roomInfo(room: Room, clock: Clock): RoomInfo {
  const seats: readonly SeatSummary[] = room.seats.map((s) => {
    const seat = room.state.seats.find((x) => x.id === s.seatId);
    return {
      seatId: s.seatId,
      name: s.name,
      controller: s.controller,
      online: s.online,
      ready: s.ready,
      bankrupt: seat?.bankrupt ?? false,
    };
  });
  return {
    code: room.code,
    roomPhase: room.state.phase === 'finished' ? 'finished' : room.roomPhase,
    frozen: clock.frozen(),
    year: room.state.year,
    quarter: room.state.quarter,
    totalYears: room.rules.global.years,
    seats,
    group: groupInfoOf(room),
    groupRemainingMs: remainingMs(clock, room.groupDeadline),
    // 下发整张名单而不是个数：讲师控台要按名字找人、要知道 waitId 才放得了行。
    // 里面没有任何令牌，所以学生端顺带收到也无害
    pendingJoins: room.pendingJoins.map((p) => ({
      waitId: p.waitId,
      name: p.name,
      seatId: p.seatId,
      waitedMs: clock.now() - p.atMs,
      approved: p.approvedSeatId !== null,
    })),
  };
}

/**
 * 一个客户端的「不含流水」那一半。
 *
 * 整块替换，所以**不可能漏字段** —— 这是 protocol.ts 顶部那段话的落地：
 * 逐字段同步是「看起来对、偶尔错」的做法，M4 刚被它咬过一口。
 */
export function headFor(room: Room, seatId: string): ClientHead {
  const { log: _log, ...head } = viewFor(seatId, room.state, room.rules, room.session, null);
  return head;
}

/** 某席位从第 sinceSeq 号之后的新流水 */
export function eventsSince(room: Room, seatId: string, sinceSeq: number): readonly GameState['log'][number][] {
  return room.state.log.filter((e) => e.seatId === seatId && e.seq > sinceSeq);
}

/**
 * 订货会视图，**已遮蔽**。
 *
 * `adFen` 只有自己那一行有数字，别队一律 `null` —— 这是 D5 密封两轮投标在联机下的实现。
 * M3 单机那道幕布只挡眼睛不挡数据（R-23）；这里挡的是数据本身：
 * 别队的金额从来没有离开过服务端进程。
 */
export function draftViewFor(room: Room, seatId: string, clock: Clock): DraftView | null {
  if (room.roomPhase !== 'draft') return null;
  const d = room.draft;
  const slot = room.seats.find((s) => s.seatId === seatId);
  const heat = room.trialHeat;

  if (d === null) {
    return {
      round: room.draftRound,
      year: room.state.year,
      cellIndex: 0,
      cellCount: 0,
      cell: null,
      ranking: [],
      remaining: [],
      turnSeatId: null,
      turnRemainingMs: null,
      myAwards: [],
      heat,
      needAds: slot !== undefined && slot.adsSubmittedRound !== room.draftRound,
      finished: false,
    };
  }

  const entry = d.pool.cells[d.cellIndex];
  const turn = currentTurn(d);
  return {
    round: d.round,
    year: d.year,
    cellIndex: d.cellIndex,
    cellCount: d.pool.cells.length,
    cell:
      entry === undefined
        ? null
        : { market: entry.cell.market, product: entry.cell.product, unitPriceFen: cellUnitPriceFen(d) },
    ranking: d.queue.map((b, i) => ({
      seatId: b.seatId,
      rank: i + 1,
      // ★ 密封：只有自己那一行有数字
      adFen:
        b.seatId === seatId && entry !== undefined
          ? (b.ads.find((a) => a.market === entry.cell.market && a.product === entry.cell.product)?.amountFen ?? 0)
          : null,
    })),
    remaining: d.remaining,
    turnSeatId: turn === null ? null : turn.bidder.seatId,
    turnRemainingMs: remainingMs(clock, room.turnDeadline),
    myAwards: awardsFor(d, seatId),
    heat: d.round === 'formal' ? heat : [],
    needAds: false,
    finished: draftFinished(d),
  };
}

/** 成绩导出用的排名 */
export function standings(
  room: Room,
): readonly { readonly seatId: string; readonly name: string; readonly equityFen: number; readonly cashFen: number; readonly bankrupt: boolean }[] {
  return [...room.state.seats]
    .map((s) => ({ seatId: s.id, name: s.name, equityFen: ownersEquity(s), cashFen: s.cashFen, bankrupt: s.bankrupt }))
    .sort((a, b) => b.equityFen - a.equityFen);
}
