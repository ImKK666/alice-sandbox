// engine/flow.ts —— 流程表的位置代数
//
// 一个会计年度 = 年初 8 步 + 4×22 季度步 + 年末 5 步 = **101 步**，
// 六年正好 606 步（07 号文档反复引用的那个数）。
//
// 把 (年, 阶段, 季, 步) 压成一个单调递增的整数，好处有三：
//   ① 「推进到第 N 步」变成一个减法，不用写一堆 if 处理跨阶段
//   ② 一个位置只有一种表示，快照比对不会出假 diff
//   ③ D4 的「进组时自动步立即按序执行」= 从当前位置走到目标位置前一格
//
// 位置的语义是「**已完成**多少步」。所以 (yearStart, 步8) 与 (quarter1, 步0) 是同一个位置，
// normalize() 统一把它规约成后者 —— 阶段推进是急切的。

import { QUARTER_STEPS, YEAR_END_STEPS, YEAR_START_STEPS } from './structure.ts';
import type { PhaseId } from './types.ts';

export const STEPS_PER_YEAR = YEAR_START_STEPS + 4 * QUARTER_STEPS + YEAR_END_STEPS;

export type Position = {
  readonly year: number;
  readonly phase: PhaseId;
  /** 1~4；非季度阶段为 0 */
  readonly quarter: number;
  /** 本阶段已完成到第几步；0 = 本阶段尚未开始 */
  readonly step: number;
};

/** 该阶段共有几步 */
export function stepsInPhase(phase: PhaseId): number {
  if (phase === 'yearStart') return YEAR_START_STEPS;
  if (phase === 'quarter') return QUARTER_STEPS;
  if (phase === 'yearEnd') return YEAR_END_STEPS;
  return 0;
}

/** 年内序号：0 = 年初尚未开始，101 = 年末已走完 */
function withinYear(p: Position): number {
  if (p.phase === 'yearStart') return p.step;
  if (p.phase === 'quarter') return YEAR_START_STEPS + (p.quarter - 1) * QUARTER_STEPS + p.step;
  if (p.phase === 'yearEnd') return YEAR_START_STEPS + 4 * QUARTER_STEPS + p.step;
  return STEPS_PER_YEAR;
}

/** 全局序号。第一年年初尚未开始 = 0 */
export function positionIndex(p: Position): number {
  return (p.year - 1) * STEPS_PER_YEAR + withinYear(p);
}

/**
 * positionIndex 的逆：返回**第 index 步是哪一步**（未规约的那一种表示）。
 *
 * ⚠️ 年份用 (index−1) 除，不是 index 除。因为 index 数的是「已完成的步数」，
 * 第 101 步是**第一年**年末的第 5 步，而不是第二年的开头 —— 两者序号相同、
 * 规约后也确实是同一个位置，但要执行的是前者。用 index 直接除会把它算成第二年，
 * 于是「年末结账」这一步永远找不到自己的模块。
 */
export function positionAt(index: number): Position {
  if (index <= 0) return { year: 1, phase: 'yearStart', quarter: 0, step: 0 };
  const year = Math.floor((index - 1) / STEPS_PER_YEAR) + 1;
  const within = index - (year - 1) * STEPS_PER_YEAR;

  if (within <= YEAR_START_STEPS) return { year, phase: 'yearStart', quarter: 0, step: within };

  const afterYearStart = within - YEAR_START_STEPS;
  if (afterYearStart <= 4 * QUARTER_STEPS) {
    const quarter = Math.floor((afterYearStart - 1) / QUARTER_STEPS) + 1;
    const step = afterYearStart - (quarter - 1) * QUARTER_STEPS;
    return { year, phase: 'quarter', quarter, step };
  }

  return { year, phase: 'yearEnd', quarter: 0, step: afterYearStart - 4 * QUARTER_STEPS };
}

/**
 * 规约：阶段最后一步做完后立刻跨到下一阶段的第 0 步。
 * 保证同一个位置只有一种表示。
 */
export function normalize(p: Position, totalYears: number): Position {
  if (p.phase === 'yearStart' && p.step >= YEAR_START_STEPS) {
    return { year: p.year, phase: 'quarter', quarter: 1, step: 0 };
  }
  if (p.phase === 'quarter' && p.step >= QUARTER_STEPS) {
    if (p.quarter < 4) return { year: p.year, phase: 'quarter', quarter: p.quarter + 1, step: 0 };
    return { year: p.year, phase: 'yearEnd', quarter: 0, step: 0 };
  }
  if (p.phase === 'yearEnd' && p.step >= YEAR_END_STEPS) {
    if (p.year < totalYears) return { year: p.year + 1, phase: 'yearStart', quarter: 0, step: 0 };
    return { year: p.year, phase: 'finished', quarter: 0, step: 0 };
  }
  return p;
}

/** 下一格位置（已规约） */
export function nextPosition(p: Position, totalYears: number): Position {
  if (p.phase === 'finished') return p;
  return normalize({ ...p, step: p.step + 1 }, totalYears);
}

// ============================================================================
// 文件名 —— steps/ 目录即索引
// ============================================================================

const PHASE_PREFIX: { readonly [K in 'yearStart' | 'quarter' | 'yearEnd']: string } = {
  yearStart: 'y',
  quarter: 'q',
  yearEnd: 'e',
};

/**
 * 由「阶段 + 步号 + 流程表原名」推出 steps/ 下的文件名。
 *
 * 规则只有一条：**斜杠换成短横**（文件名里不能有 `/`），其余逐字保留。
 * flow-consistency 测试用同一个函数扫目录，所以少一个文件、改错一个字，CI 当场红。
 */
export function stepFileName(phase: 'yearStart' | 'quarter' | 'yearEnd', step: number, name: string): string {
  const prefix = PHASE_PREFIX[phase];
  const padded = phase === 'quarter' && step < 10 ? `0${step}` : `${step}`;
  return `${prefix}${padded}-${name.split('/').join('-')}.ts`;
}
