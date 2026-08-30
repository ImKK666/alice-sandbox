// server/preseed.ts —— 预置存档开局：直接从第 N 年开打
//
// ┌────────────────────────────────────────────────────────────────────────┐
// │ 07 §R4 的原话：                                                        │
// │                                                                        │
// │   「跳过前 N 年」用**预置存档**而不是缩短年限 —— D10 已论证              │
// │   **六年是结构不是参数**：单价公式 −0.5(y−2)、国际市场第 5 年才解锁、    │
// │   折旧 4 年折完，全部围绕六年咬合，砍到四年国际市场永远开不出来。        │
// └────────────────────────────────────────────────────────────────────────┘
//
// 所以「这学期只有两次课，打不完六年」的正确解法不是把六年改成三年，
// 而是**让机器人替学生把前两年真打一遍**，学生从第 3 年接手。
//
// 那两年是真打的：真的借了钱、真的建了线、真的接了单、真的折了旧 ——
// 于是第 3 年的资产负债表是一份**有来历**的表，学生能从科目流水里读出前任干了什么。
//
// ⚠️ 顺带一个不太显然的性质：**造假的状态根本装不进这个引擎**。
//    「资产 = 负债 + 权益」每一步都在自检，凭空捏一个好看的开局余额表会当场不平。
//    历史不可伪造，因为状态是历史算出来的 —— 这是不可变 + 事件溯源的一个副产品。

import { STEPS_PER_YEAR, positionIndex } from '../engine/flow.ts';
import { playGame } from '../engine/runner.ts';
import type { Rules } from '../engine/rules.ts';
import { createRuleBot } from '../engine/seats/rule-bot.ts';
import type { Room } from './room.ts';

/** 第 `year` 年年初第 0 步的位置序号 */
export function yearStartIndex(year: number): number {
  return (year - 1) * STEPS_PER_YEAR;
}

/**
 * 把房间快进到第 `startYear` 年年初。
 *
 * 返回 null = 快进不动（参数不合法，或引擎在中途拒绝了）。
 * 调用方应当当作**建房失败**，而不是拿一个半截状态开课。
 *
 * 前面那些年由 RuleBot 打，走的是 `playGame()` —— 与批量跑 200 局做数值平衡
 * **同一条路径、同一份代码**。这里只是让它跑到第 N 年年初就停手。
 */
export function preseed(room: Room, startYear: number, rules: Rules): Room | null {
  if (!Number.isSafeInteger(startYear) || startYear < 2 || startYear > rules.global.years) return null;

  const names = room.state.seats.map((s) => s.name);
  const advisors = names.map((name) => createRuleBot(name));
  const target = yearStartIndex(startYear);

  const played = playGame(rules, { ...room.session, devChecks: false }, advisors, names, target);
  if (positionIndex(played.state) !== target) return null;

  return {
    ...room,
    state: played.state,
    roomPhase: 'playing',
    // 第 startYear 年的订货会**还没开** —— 学生接手的第一件事就是它
    meetingDoneYear: startYear - 1,
    // 前面那些年的移动不进这个房间的日志：它们属于「预置」不属于「这节课」。
    // 学生要看前两年发生了什么，看的是**科目流水**（它跟着 state 走），不是移动日志
    moves: [],
    rejections: [],
  };
}
