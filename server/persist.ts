// server/persist.ts —— 追加式 JSONL + 快照 + 崩溃恢复
//
// 07 §持久化：内存房间对象 + 追加式 JSONL 事件日志（按 100ms 批量刷，季度/年度边界强制落盘）
// + 季度快照；崩溃恢复 = 最新快照 + 重放日志尾巴。**崩溃恢复 / 断线重连 / 复盘回放是同一份代码。**
//
// ---------------------------------------------------------------------------
// ⚖️ 存的是「移动」，不是状态、也不是事件
//
// 日志里一行是一个 `Move`：要么「提交了这个动作」，要么「把光标推到第 N 步」。
// 这与 `docs/data/demo-year1.golden.json` 是**同一种东西** ——
// 那个文件本来就是「当指令流重放」的（07 §测试与 CI），M1 那条 golden 回归就是这么跑的。
//
// 三个好处，都是别的存法拿不到的：
//   ① 恢复 = 重放，而重放这条路径每次 `ci.sh` 都在跑，不会烂掉；
//   ② 一行 200 字节左右，六年整局几十 KB，`kill -9` 最多丢最后 100ms 的一两行；
//   ③ 存档天然可读、可 diff、可以拿去当新的 golden 用例 ——
//      课堂上出了争议，把那一行贴出来就能复现。
//
// 存状态的做法（每步 dump 一个 51.5 KB 的 JSON）反而更脆：状态的字段会变，
// 加一个字段旧存档就读不回来了；而移动日志只依赖 `Action` 的形状，
// 而 `Action` 的形状由 golden 文件钉着。
//
// ⚠️ 快照是**加速用的，不是权威**。恢复时先找最后一个快照当起点，再重放它之后的移动；
//    快照坏了（或字段变了）就从头重放 —— 慢几十毫秒，但一定对。

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { advanceTo, apply } from '../engine/apply.ts';
import type { Rules } from '../engine/rules.ts';
import type { Session } from '../engine/session.ts';
import { createInitialState } from '../engine/state.ts';
import type { GameState } from '../engine/types.ts';
import type { Move } from './room.ts';

export const LOG_SCHEMA = 1;

export type LogHeader = {
  readonly kind: 'header';
  readonly schema: number;
  readonly code: string;
  readonly session: Session;
  readonly seatNames: readonly string[];
  /** 墙上时间，**只为人看** —— 不参与任何判定 */
  readonly createdAtWall: number;
};

export type LogSnapshot = {
  readonly kind: 'snapshot';
  /** 这个快照对应重放到第几条移动之后 */
  readonly afterMove: number;
  readonly state: GameState;
};

export type LogMove = { readonly kind: 'move'; readonly move: Move };

export type LogLine = LogHeader | LogSnapshot | LogMove;

// ============================================================================
// 写
// ============================================================================

export type Writer = {
  /** 记一批移动。默认攒着，`flush()` 或到达边界时才真写盘 */
  append(moves: readonly Move[]): void;
  /** 季度 / 年度边界强制落盘，并顺手存一个快照 */
  checkpoint(state: GameState, movesSoFar: number): void;
  flush(): void;
  path(): string;
};

export function openLog(dir: string, header: LogHeader): Writer {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${header.code}.jsonl`);
  let pending: string[] = [];
  let written = 0;

  const flush = (): void => {
    if (pending.length === 0) return;
    appendFileSync(file, pending.join(''));
    pending = [];
  };

  if (!existsSync(file)) {
    appendFileSync(file, `${JSON.stringify(header)}\n`);
  }

  return {
    append(moves: readonly Move[]): void {
      for (const move of moves) {
        pending.push(`${JSON.stringify({ kind: 'move', move } satisfies LogMove)}\n`);
        written += 1;
      }
    },
    checkpoint(state: GameState, movesSoFar: number): void {
      pending.push(`${JSON.stringify({ kind: 'snapshot', afterMove: movesSoFar, state } satisfies LogSnapshot)}\n`);
      flush();
    },
    flush,
    path(): string {
      void written;
      return file;
    },
  };
}

// ============================================================================
// 读 / 恢复
// ============================================================================

export type Recovered = {
  readonly header: LogHeader;
  readonly state: GameState;
  readonly moves: readonly Move[];
  /** 从快照起跳过了多少条移动（0 = 从头重放） */
  readonly skipped: number;
  /** 尾行损坏被丢弃的行数。`kill -9` 时最后一行常常只写了一半 */
  readonly truncated: number;
};

/**
 * 从日志恢复。
 *
 * `kill -9` 会在任意字节处切断，所以**最后一行可能是半行 JSON**。
 * 这里的处理是丢掉解析不了的行并计数 —— 不是「容错」，是这条路径的正常工况：
 * 追加式日志的尾巴本来就没有原子性保证。丢掉的最多是最后一个动作，
 * 学生重做一次即可；而如果因为半行 JSON 就整份存档读不回来，那才是灾难。
 */
export function recover(file: string, rules: Rules): Recovered | null {
  if (!existsSync(file)) return null;
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n').filter((l) => l.length > 0);

  let header: LogHeader | null = null;
  let snapshot: LogSnapshot | null = null;
  const moves: Move[] = [];
  let truncated = 0;

  for (const line of lines) {
    let parsed: LogLine;
    try {
      parsed = JSON.parse(line) as LogLine;
    } catch {
      truncated += 1;
      continue;
    }
    if (parsed.kind === 'header') header = parsed;
    else if (parsed.kind === 'snapshot') snapshot = parsed;
    else moves.push(parsed.move);
  }
  if (header === null) return null;

  const skipped = snapshot === null ? 0 : snapshot.afterMove;
  let state = snapshot === null ? createInitialState(rules, header.session, header.seatNames) : snapshot.state;

  // 重放快照之后的尾巴。**这条路径与 golden 回归、与断线重连是同一条**
  for (const move of moves.slice(skipped)) {
    if (move.t === 'action') {
      const r = apply(state, move.action, rules, header.session);
      if (r.ok) state = r.state;
    } else {
      const r = advanceTo(state, move.index, rules, header.session);
      if (r.ok) state = r.state;
    }
  }

  return { header, state, moves, skipped, truncated };
}

/**
 * 把恢复出来的状态另存一份「干净存档」。
 *
 * 跨课时复活（M6）用它：一节课结束后写一个只有 header + 一个快照的文件，
 * 下次课直接从那儿起跳，不用重放上一节课的几百条移动。
 */
export function compact(file: string, rules: Rules): boolean {
  const r = recover(file, rules);
  if (r === null) return false;
  const tmp = `${file}.tmp`;
  writeFileSync(
    tmp,
    `${JSON.stringify(r.header)}\n${JSON.stringify({ kind: 'snapshot', afterMove: 0, state: r.state } satisfies LogSnapshot)}\n`,
  );
  renameSync(tmp, file);
  return true;
}

// ============================================================================
// 课时存档（M6）
// ============================================================================
//
// ⚠️ 这与上面的「快照」是**两回事**，长得像但用途完全不同：
//
//   · 快照（`checkpoint`）—— 季度边界写一次，是给 `kill -9` 用的加速点，随时可写
//   · **课时存档**（本节）—— 只在**年末结账后**写，是给「下节课接着打」用的
//
// 07 §R4：「存档点钉死在『年末结账后』，**绝不停在季度中途，否则学生下节课回不到状态**」。
// 停在 Q3 第 12 步的后果很具体：下节课六个学生打开屏幕，有人手上半批在制品、
// 有人订单交了一半、报表全是中间态 —— 没人接得回去。
//
// 文件是**另一个**（`<code>.save.jsonl`），不覆盖运行日志：
// 运行日志是这节课的完整流水（复盘、追责、导出成绩都要它），
// 存档只是下节课的起跳点。混在一个文件里，压缩存档就会顺手把流水抹掉。

export function logPathOf(dir: string, code: string): string {
  return join(dir, `${code}.jsonl`);
}

export function archivePath(dir: string, code: string): string {
  return join(dir, `${code}.save.jsonl`);
}

/** 写一份课时存档：header + 一个快照，没有移动。下节课从这里起跳 */
export function writeArchive(dir: string, header: LogHeader, state: GameState): string {
  mkdirSync(dir, { recursive: true });
  const file = archivePath(dir, header.code);
  const tmp = `${file}.tmp`;
  // 先写临时文件再改名 —— 改名在同一文件系统上是原子的。
  // 直接覆写的话，写到一半断电就会毁掉上一节课的存档，而那是唯一一份
  writeFileSync(
    tmp,
    `${JSON.stringify(header)}\n${JSON.stringify({ kind: 'snapshot', afterMove: 0, state } satisfies LogSnapshot)}\n`,
  );
  renameSync(tmp, file);
  return file;
}

/**
 * 房间码复活：优先读课时存档，没有就退回运行日志。
 *
 * 优先级是有意的 —— 存档是「上节课有意停在这里」，运行日志是「上次跑到哪算哪」。
 * 前者一定在年末边界上，后者可能停在季度中途。
 */
export function readArchive(dir: string, code: string, rules: Rules): Recovered | null {
  return recover(archivePath(dir, code), rules) ?? recover(logPathOf(dir, code), rules);
}
