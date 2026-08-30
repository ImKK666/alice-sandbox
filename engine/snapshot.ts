// engine/snapshot.ts —— 规范化序列化 / 快照 / 季内撤销栈 / 沙箱 fork
//
// D5 要求订货会能整体回滚：「全部收回、重来一次」意味着选单必须能整体回滚 ——
// 发出去的订单卡全部收回、清空各队登记表、恢复到试选之前。
// 因为状态是不可变的，**回滚 = 丢弃一个状态对象**，而不是反向操作一堆副作用。
//
// 同一份投入还顺带满足另外三项需求：
//   批量跑数百局（D3）· 断线重连/观战/回放（课堂多人）· LLM 决策前的推演（D1/D6）

import type { GameState } from './types.ts';

/**
 * 规范化序列化：递归按**码位序**排序对象键。
 *
 * 为什么必须做（07 号文档 R9）：JS 引擎会把「整数样式的键」重排到最前并升序，
 * 插入序 P2,P1,"10","2" 经 Object.keys 会变成 2,10,P2,P1。
 * 不规范化的话，两个语义相同的状态会产生不同的 JSON，快照比对出现假 diff，
 * 「同 seed 两次重放逐字节相同」这条验收标准就永远过不了。
 *
 * 排序用码位比较，**不用 localeCompare** —— 后者依赖运行时 ICU 数据，
 * 老师的 Mac 和机房 Windows 上可能给出不同结果。
 */
export function canonicalize(value: unknown): string {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'number') {
    if (!Number.isFinite(value as number)) throw new Error('状态里出现了非有限数，序列化会丢失');
    return JSON.stringify(value);
  }
  if (t === 'boolean' || t === 'string') return JSON.stringify(value);
  if (t === 'undefined') throw new Error('状态里不允许出现 undefined');
  if (t === 'function' || t === 'symbol' || t === 'bigint') {
    throw new Error(`状态里不允许出现 ${t}`);
  }
  if (value instanceof Map || value instanceof Set) {
    // R9 的禁令①：JSON.stringify(new Map(...)) === '{}'，数据静默丢失
    throw new Error('状态里禁止出现 Map / Set，请改用「数组 + id 字段」');
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const parts: string[] = [];
  for (const k of keys) {
    parts.push(`${JSON.stringify(k)}:${canonicalize(obj[k])}`);
  }
  return `{${parts.join(',')}}`;
}

/** 状态的规范化指纹。联机时每端算一次比对，可发现失步 */
export function fingerprint(state: GameState): string {
  return canonicalize(state);
}

/** 快照 = 规范化后的字符串。季度边界必须存一次（07 §持久化） */
export function snapshot(state: GameState): string {
  return canonicalize(state);
}

/** 从快照恢复。崩溃恢复 / 断线重连 / 复盘回放共用这一条路径 */
export function restore(json: string): GameState {
  return JSON.parse(json) as GameState;
}

/**
 * D6 的推演沙箱：fork 一份状态，按假设把这一年走完再丢弃。
 *
 * 因为状态是不可变的，fork **就是它自己** —— 沙箱里的每次 apply 都产生新对象，
 * 主线那一份一个字节都不会动。这是「不可变状态」这项投入最便宜的一次兑现。
 *
 * ⚠️ 锁死的设计原则（D6）：沙箱只推演成本侧，不推演收入侧。
 *    **绝不能用它推演订货会** —— 否则玩家可以反复试出对手出价，
 *    D5 的密封两轮投标当场失效。这条约束在调用方（界面/AI），不在本函数。
 */
export function fork(state: GameState): GameState {
  return state;
}

// ============================================================================
// 季内撤销栈
// ============================================================================

/**
 * D6 定的撤销粒度：**季内可撤、跨季不可逆**。
 *
 * 「跨季不可逆」由**数据结构**保证，不靠 if：栈在跨季时被整个丢弃，
 * 根本没有可以回到上一季的状态可选。这样就不存在「某个分支忘了判断」的可能。
 */
export type UndoStack = {
  /** 本季内每一步之后的状态，最早的在前 */
  readonly frames: readonly GameState[];
};

export function emptyUndoStack(): UndoStack {
  return { frames: [] };
}

export function pushUndo(stack: UndoStack, state: GameState): UndoStack {
  return { frames: [...stack.frames, state] };
}

export function popUndo(stack: UndoStack): { stack: UndoStack; state: GameState | null } {
  if (stack.frames.length === 0) return { stack, state: null };
  const frames = stack.frames.slice(0, -1);
  const state = stack.frames[stack.frames.length - 1] ?? null;
  return { stack: { frames }, state };
}

/** 跨季：整栈丢弃 */
export function clearUndo(): UndoStack {
  return emptyUndoStack();
}
