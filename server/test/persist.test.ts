// 持久化与崩溃恢复（M5 验收第 4 条的可单测部分）
//
// `kill -9` 那一半在 e2e.test.ts 里，那边是真的杀一个进程再起一个。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { advanceTo, apply } from '../../engine/apply.ts';
import { RULES } from '../../engine/rules.ts';
import { DEV_SESSION, withOverrides } from '../../engine/session.ts';
import { canonicalize } from '../../engine/snapshot.ts';
import { createInitialState } from '../../engine/state.ts';
import type { Action } from '../../engine/types.ts';
import { openLog, recover, type LogHeader } from '../persist.ts';
import type { Move } from '../room.ts';

const SESSION = withOverrides(DEV_SESSION, { seed: 'persist', teamCount: 2, devChecks: false });
const NAMES = ['甲', '乙'] as const;

function header(code: string): LogHeader {
  return { kind: 'header', schema: 1, code, session: SESSION, seatNames: [...NAMES], createdAtWall: 0 };
}

/** 跑一小段真实对局，返回状态与移动日志 */
function play(): { state: ReturnType<typeof createInitialState>; moves: Move[] } {
  let state = createInitialState(RULES, SESSION, [...NAMES]);
  const moves: Move[] = [];
  const submit = (action: Action): void => {
    const r = apply(state, action, RULES, SESSION);
    if (r.ok) {
      state = r.state;
      moves.push({ t: 'action', action });
    }
  };
  submit({ type: 'applyLongTermLoan', seatId: 'S1', step: 8, amount: 30, termYears: 5 });
  submit({ type: 'applyLongTermLoan', seatId: 'S2', step: 8, amount: 20, termYears: 3 });
  const adv = advanceTo(state, 30, RULES, SESSION);
  if (adv.ok) {
    state = adv.state;
    moves.push({ t: 'advance', index: 30 });
  }
  return { state, moves };
}

test('★ 写 → 恢复：重放出来的状态与原状态逐字节相同', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sandbox-persist-'));
  const { state, moves } = play();

  const w = openLog(dir, header('AAA111'));
  w.append(moves);
  w.flush();

  const back = recover(join(dir, 'AAA111.jsonl'), RULES);
  assert.notEqual(back, null);
  assert.equal(canonicalize(back!.state), canonicalize(state), '恢复 = 重放，而重放这条路径每次 ci.sh 都在跑');
  assert.equal(back!.skipped, 0, '没有快照就从头重放');
  assert.equal(back!.truncated, 0);
});

test('有快照时从快照起跳，结果仍然一致', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sandbox-persist-'));
  const { state, moves } = play();

  const w = openLog(dir, header('BBB222'));
  w.append(moves.slice(0, 2));
  w.flush();
  // 假装这里是季度边界：存一个快照
  let mid = createInitialState(RULES, SESSION, [...NAMES]);
  for (const m of moves.slice(0, 2)) {
    if (m.t === 'action') {
      const r = apply(mid, m.action, RULES, SESSION);
      if (r.ok) mid = r.state;
    }
  }
  w.checkpoint(mid, 2);
  w.append(moves.slice(2));
  w.flush();

  const back = recover(join(dir, 'BBB222.jsonl'), RULES);
  assert.notEqual(back, null);
  assert.equal(back!.skipped, 2, '快照之前的两条不用重放');
  assert.equal(canonicalize(back!.state), canonicalize(state));
});

test('★ kill -9 切在半行 JSON 上：丢掉那一行，其余照常恢复', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sandbox-persist-'));
  const { moves } = play();
  const file = join(dir, 'CCC333.jsonl');

  const w = openLog(dir, header('CCC333'));
  w.append(moves);
  w.flush();

  // 追加式日志的尾巴本来就没有原子性保证 —— 这是正常工况，不是异常
  const text = readFileSync(file, 'utf8');
  writeFileSync(file, `${text}{"kind":"move","move":{"t":"acti`);

  const back = recover(file, RULES);
  assert.notEqual(back, null);
  assert.equal(back!.truncated, 1, '半行被丢掉并计数');
  assert.equal(back!.moves.length, moves.length, '完整的那些一条不少');
});

test('没有 header 的文件不认 —— 宁可从头开局，不要恢复出一个说不清来历的状态', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sandbox-persist-'));
  const file = join(dir, 'DDD444.jsonl');
  writeFileSync(file, '{"kind":"move","move":{"t":"advance","index":3}}\n');
  assert.equal(recover(file, RULES), null);
});

test('文件不存在就返回 null（第一次开课）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sandbox-persist-'));
  assert.equal(recover(join(dir, 'nope.jsonl'), RULES), null);
});

test('存档一行是一个移动，体积在几十字节量级 —— 六年整局几十 KB', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sandbox-persist-'));
  const { moves } = play();
  const w = openLog(dir, header('EEE555'));
  w.append(moves);
  w.flush();
  const text = readFileSync(join(dir, 'EEE555.jsonl'), 'utf8');
  const lines = text.split('\n').filter((l) => l.length > 0);
  const moveLines = lines.filter((l) => l.includes('"kind":"move"'));
  const avg = moveLines.reduce((a, l) => a + l.length, 0) / moveLines.length;
  assert.ok(avg < 300, `一条移动平均 ${Math.round(avg)} 字节，超出预期`);
});
