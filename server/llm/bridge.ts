// server/llm/bridge.ts —— 把 AI 席位接进联机房间
//
// 房间（`room.ts`）是纯的：不碰网络、不读时钟。模型调用必须发生在别处，
// 而「别处」就是这个文件 —— 它是**唯一**一处「房间 × 网络」的交汇点。
//
// ---------------------------------------------------------------------------
// 每一次 pump 做三件事，都很小
//
//   ① `llmTasks(room)`   现在该问什么（纯函数，只看房间的形状）
//   ② `awaitLlm(...)`    同步挂上等待 —— **在 tick 之前**，否则屏障已经合拢了
//   ③ 把请求发出去，不 await；答案回来时经 `settleLlmPlan/Bid` 写回房间
//
// 第 ② 步是整件事成立的关键。`pump()` 的顺序是「先 schedule 再 tick」，
// 所以屏障看到的是「有人还在想」，而不是「都齐了，开始吧」。
//
// ---------------------------------------------------------------------------
// 三条不肯让步的
//
//   · **冻结时一个请求都不发。** 冻结是停表（R-37），老师在讲课；
//     这时候后台还在烧 token 是没道理的，而且解冻后那些答案全是过期的。
//   · **一个 tag 只问一次。** 问过就进 `llmLog`，失败也进 —— 失败重试在课堂上
//     表现为「这一队又卡了一次」，而落回规则是 0 毫秒。
//   · **每个席位一次独立调用**（M7 验收第 2 条）。下面那个 for 循环里，
//     每一轮只拿得到 `redactFor(那一个席位)` 的结果 —— 想合并也没有东西可合并。
//
// ---------------------------------------------------------------------------
// 「代码上不可能合并」是什么意思
//
// 不是「我们小心地没有合并」，是**合并所需的东西不存在**：
// `askPlan()` 的签名只吃一个 `Observation`，没有复数形式；
// 而 `Observation` 是 `redactFor(seatId, …)` 的产物，一个席位一份。
// 要把三家并成一次调用，得先造出一个「三家合一」的观测类型 ——
// 那件事会当场撞上差分不变性测试。

import { redactFor } from '../../engine/redact.ts';
import type { Rules } from '../../engine/rules.ts';
import type { TrialFeedback } from '../../engine/seats/advisor.ts';
import {
  awaitLlm,
  botAdvisor,
  dropLlm,
  planOf,
  settleLlmBid,
  settleLlmPlan,
  touchLlm,
  type Room,
} from '../room.ts';
import type { Clock } from '../clock.ts';
import { askBid, askPlan, bidTag, planTag, type SeatDecision } from './seat.ts';
import type { LlmService } from './service.ts';

/** 一件该问模型的事 */
export type LlmTask = {
  readonly seatId: string;
  readonly tag: string;
  readonly kind: 'plan' | 'bid';
  /** kind === 'bid' 时才有意义 */
  readonly round: 'trial' | 'formal' | null;
};

/** 这个 (席位, tag) 问过了吗。成功失败都算问过 —— 见文件头「一个 tag 只问一次」 */
function asked(room: Room, seatId: string, tag: string): boolean {
  return (
    room.llmLog.some((d) => d.seatId === seatId && d.tag === tag) ||
    room.llmWait.some((wUnit) => wUnit.seatId === seatId && wUnit.tag === tag)
  );
}

/**
 * 现在该问模型什么。**纯函数** —— 只看房间的形状，方便单测把每一种时点都摆出来。
 *
 * 只问托管席位（`controller === 'bot'`）。空席位（`token === ''` 但控制者仍是 human）
 * 不问：那是「还没人来」，讲师随时可能放个学生进去，替它花钱没道理。
 * 讲师把某一队转成托管，才是「这一队由 AI 打」的明确表态。
 */
export function llmTasks(room: Room): readonly LlmTask[] {
  if (room.roomPhase === 'lobby' || room.state.phase === 'finished') return [];
  const year = room.state.year;
  const out: LlmTask[] = [];

  for (const slot of room.seats) {
    if (slot.controller !== 'bot') continue;
    const seat = room.state.seats.find((s) => s.id === slot.seatId);
    if (seat === undefined || seat.bankrupt) continue;

    // 年度规划：一年一次。第一年也问 —— 建设年的决定（建几条线、研发什么、
    // 借多少）是整局里最要紧的一批，D9 的预算本来就是 6 次
    const pt = planTag(year);
    if (!asked(room, slot.seatId, pt)) {
      out.push({ seatId: slot.seatId, tag: pt, kind: 'plan', round: null });
    }

    // 出价：只在订货会的投放阶段问，且这一轮还没交
    if (room.roomPhase === 'draft' && room.draft === null && slot.adsSubmittedRound !== room.draftRound) {
      const bt = bidTag(year, room.draftRound);
      if (!asked(room, slot.seatId, bt)) {
        out.push({ seatId: slot.seatId, tag: bt, kind: 'bid', round: room.draftRound });
      }
    }
  }
  return out;
}

// ============================================================================

/** 把一次异步答复写回房间。由 `rooms.ts` 提供 —— 它才知道怎么落盘和广播 */
export type RoomUpdate = (mutate: (room: Room) => Room, opts?: { readonly quiet?: boolean }) => void;

export type LlmBridge = {
  /**
   * 同步挂等待 + 异步发请求。返回**挂好等待的房间**，调用方必须用返回值。
   * 没配 key / 环节关着 / 冻结中 / 没有托管席位时原样返回 —— 与没有 AI 时逐字节相同。
   */
  schedule(room: Room, clock: Clock, update: RoomUpdate): Room;
  /** 测试用：还有几个请求在飞 */
  inFlight(): number;
};

export function createLlmBridge(deps: { readonly service: LlmService }): LlmBridge {
  /** `房间码:席位:tag`。同一件事只飞一次 —— pump 每 250 毫秒一次，不挡住会发一串 */
  const flying = new Set<string>();

  const runOne = async (task: LlmTask, snapshot: Room, clock: Clock, update: RoomUpdate): Promise<void> => {
    const { seatId, tag } = task;
    const record = (decision: SeatDecision | null): void => {
      update((r) => dropLlm(r, seatId, tag, decision, clock));
    };

    const client = deps.service.client();
    if (client === null) {
      record(null);
      return;
    }

    /**
     * ★ 「它还活着」的心跳。
     *
     * 模型每吐一块（**思考块也算**）就把房间那边的等待往后推一个静默时限。
     * 这就是使用者定的那条规矩的落地：慢不算故障，没声才算。
     *
     * 两点讲究：
     *   · **静音更新**：这只改一个内部截止，学生屏幕上什么都没变。
     *     跟着广播一遍等于一次思考推 30 个客户端一堆空帧
     *   · **节流到 2 秒**：一次长思考可能几十上百块，而截止推到哪一秒都一样
     */
    const stallMs = deps.service.view().stallMs;
    let lastBeat = -Infinity;
    const onAlive = (): void => {
      const now = clock.now();
      if (now - lastBeat < 2_000) return;
      lastBeat = now;
      update((r) => touchLlm(r, seatId, tag, clock, stallMs), { quiet: true });
    };

    // ★ 一个席位一份观测。这一行就是「三次独立调用」的全部实现
    const obs = redactFor(seatId, snapshot.state, snapshot.rules, snapshot.session);
    const rules: Rules = snapshot.rules;
    // 席位上定了性格就用席位的（单人对战局给每个 AI 各定一个，见 room.ts 的 setPersona），
    // 没定就用讲师控台里那个全局默认
    const persona = snapshot.seats.find((s) => s.seatId === seatId)?.persona ?? deps.service.view().persona;
    const askDeps = { client, rules, persona, onAlive };
    const bot = botAdvisor();

    if (task.kind === 'plan') {
      const got = await askPlan(askDeps, obs, bot.planYear(obs, rules));
      deps.service.record(got.call.outcome, got.call.requests, got.call.latencyMs, got.call.detail);
      const decision: SeatDecision = {
        seatId, tag, source: got.source, reason: got.reason, latencyMs: got.call.latencyMs,
      };
      if (got.source === 'llm_fallback') record(decision);
      else update((r) => settleLlmPlan(r, seatId, got.value, decision, clock));
      return;
    }

    const round = task.round ?? 'trial';
    const plan = planOf(snapshot, seatId);
    // 正式轮把试探轮的热度交给它。**热度里没有金额** —— 密封的是金额不是热度
    const trial: TrialFeedback | null =
      round === 'formal' ? { heat: snapshot.trialHeat, wouldWin: 0 } : null;
    const got = await askBid(askDeps, obs, plan, trial, bot.bid(obs, plan, rules, trial));
    deps.service.record(got.call.outcome, got.call.requests, got.call.latencyMs, got.call.detail);
    const decision: SeatDecision = {
      seatId, tag, source: got.source, reason: got.reason, latencyMs: got.call.latencyMs,
    };
    if (got.source === 'llm_fallback') record(decision);
    else update((r) => settleLlmBid(r, seatId, round, got.value, decision, clock));
  };

  return {
    schedule(room, clock, update) {
      // 冻结 = 老师在讲课，停表。这时候不该有任何请求在飞
      if (clock.frozen() || !deps.service.enabled('seat')) return room;

      let next = room;
      for (const task of llmTasks(next)) {
        const key = `${room.code}:${task.seatId}:${task.tag}`;
        if (flying.has(key)) continue;
        flying.add(key);
        // 挂的是**静默**截止：60 秒没动静才放弃，中间每收到一块就往后推
        next = awaitLlm(next, task.seatId, task.tag, clock, deps.service.view().stallMs);
        // 快照按「挂好等待之后」的房间取：观测就是模型看到的那一刻
        const snapshot = next;
        void runOne(task, snapshot, clock, update)
          .catch(() => update((r) => dropLlm(r, task.seatId, task.tag, null, clock)))
          .finally(() => flying.delete(key));
      }
      return next;
    },
    inFlight: () => flying.size,
  };
}
