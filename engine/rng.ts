// engine/rng.ts —— 确定性随机数（sfc32 + cyrb128 种子散列 + 预热 15 轮）
//
// 为什么不用 Math.random：V8 没有 seed 接口，而本项目有四项需求全部依赖可复现：
//   D5 订货会整体回滚 · D6 沙箱 fork · D9 回放重放记录的决策 · D3 批量跑数百局调数值。
//
// 两条纪律：
//   ① **RNG 状态住在 GameState 里**，不是模块级变量。
//      否则 D6 fork 出的沙箱会与主线共用同一条随机流，一推演就把主线的骰子用掉了。
//      所以下面所有函数都是 (state, …) → [值, 新 state] 的纯函数。
//   ② **必须预热**。sfc32 直接吃小种子 (1,2,3,4) 时前两个输出都是 0.0000，
//      不预热的话第一次掷骰几乎必出 1。
//
// 引擎里用到随机的只有三处：订货会平手掷骰（04 §2-5 第三顺位）、订单池生成、ISO 门槛抽取。

import type { Rate } from './money.ts';

export type RngState = readonly [number, number, number, number];

/** 2^32，用于把 uint32 折算成区间 */
const UINT32_RANGE = 4294967296;

/** 预热轮数。少于这个数，小种子的前几个输出有明显规律 */
const WARMUP_ROUNDS = 15;

/** cyrb128：把任意字符串种子散成 4 个 uint32 */
function cyrb128(seed: string): [number, number, number, number] {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < seed.length; i++) {
    const k = seed.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [(h1 ^ h2 ^ h3 ^ h4) >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
}

/** sfc32 的一步。纯函数：不改入参，返回 [uint32 输出, 新状态] */
function step(state: RngState): [number, RngState] {
  const a = state[0] | 0;
  const b = state[1] | 0;
  const c = state[2] | 0;
  const d = state[3] | 0;

  const t = (((a + b) | 0) + d) | 0;
  const nd = (d + 1) | 0;
  const na = b ^ (b >>> 9);
  const nb = (c + (c << 3)) | 0;
  const rotated = (c << 21) | (c >>> 11);
  const nc = (rotated + t) | 0;

  return [t >>> 0, [na >>> 0, nb >>> 0, nc >>> 0, nd >>> 0]];
}

/** 由字符串种子建立 RNG 状态（已预热） */
export function seedRng(seed: string): RngState {
  let state: RngState = cyrb128(seed);
  for (let i = 0; i < WARMUP_ROUNDS; i++) {
    state = step(state)[1];
  }
  return state;
}

/**
 * 闭区间 [minInclusive, maxInclusive] 上的均匀整数。
 *
 * 用**拒绝采样**而不是直接取模：取模会带来微小偏斜，虽然对 1~6 的骰子只有 1e-9 量级，
 * 但订货会的平手掷骰是要在课堂上当众裁决的，不给「这骰子公不公平」留任何话柄。
 * 拒绝采样让抽取次数随数据变化，但同一 seed 下序列仍完全确定。
 */
export function nextInt(state: RngState, minInclusive: number, maxInclusive: number): [number, RngState] {
  if (!Number.isSafeInteger(minInclusive) || !Number.isSafeInteger(maxInclusive)) {
    throw new Error('nextInt 的区间端点必须是整数');
  }
  if (maxInclusive < minInclusive) {
    throw new Error(`nextInt 区间为空：[${minInclusive}, ${maxInclusive}]`);
  }
  const range = maxInclusive - minInclusive + 1;
  const limit = UINT32_RANGE - (UINT32_RANGE % range);
  let current = state;
  for (;;) {
    const [value, next] = step(current);
    current = next;
    if (value < limit) {
      return [minInclusive + (value % range), current];
    }
  }
}

/**
 * 以 rate 的概率返回 true。概率同样写成整数分子 / 分母（如 1/4、1/3），
 * 不让小数进引擎 —— 与 money.ts 的 Rate 是同一个类型。
 */
export function chance(state: RngState, rate: Rate): [boolean, RngState] {
  if (rate.num <= 0) return [false, state];
  if (rate.num >= rate.den) return [true, state];
  const [roll, next] = nextInt(state, 1, rate.den);
  return [roll <= rate.num, next];
}

/** 掷一颗六面骰。订货会平手裁决的第三顺位（04 §2-5） */
export function rollDie(state: RngState): [number, RngState] {
  return nextInt(state, 1, 6);
}

/**
 * 用**码位序**（不是 localeCompare）稳定排序。
 * 引擎里任何需要排序的地方都走这里 —— localeCompare 的结果依赖运行时 ICU 数据，
 * 在老师的 Mac 和机房 Windows 上可能不同，那就是一个只在课堂上复现的 bug。
 */
export function compareCodePoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
