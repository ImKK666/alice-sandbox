// 确定性 —— M1 验收标准第 5 条：同 seed 两次重放的规范化 JSON 逐字节相同
//
// 这条守住的是四项需求：D5 订货会整体回滚 · D6 沙箱 fork · D9 回放重放记录的决策 ·
// D3 批量跑数百局调数值。任何一处引入了 Math.random / Date.now / Intl，这里就会红。

import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { advanceTo, advanceToEnd, apply } from '../apply.ts';
import { positionAt, positionIndex, normalize, STEPS_PER_YEAR } from '../flow.ts';
import { chance, nextInt, rollDie, seedRng } from '../rng.ts';
import { replayGolden, type GoldenFile } from '../replay.ts';
import { RULES } from '../rules.ts';
import { GOLDEN_SESSION, withOverrides } from '../session.ts';
import { canonicalize, clearUndo, emptyUndoStack, fork, popUndo, pushUndo, restore, snapshot } from '../snapshot.ts';
import { createInitialState } from '../state.ts';

const golden = JSON.parse(
  readFileSync(new URL('../../docs/data/demo-year1.golden.json', import.meta.url), 'utf8'),
) as GoldenFile;

test('同 seed 两次重放，规范化 JSON 逐字节相同', () => {
  const a = replayGolden(golden, RULES, GOLDEN_SESSION);
  const b = replayGolden(golden, RULES, GOLDEN_SESSION);
  assert.equal(canonicalize(a.state), canonicalize(b.state));
});

test('不同 seed 只影响随机流，不影响没有随机的重放结果', () => {
  const a = replayGolden(golden, RULES, withOverrides(GOLDEN_SESSION, { seed: 'alpha' }));
  const b = replayGolden(golden, RULES, withOverrides(GOLDEN_SESSION, { seed: 'beta' }));
  // 第一年没有订货会、没有 ISO 抽取，所以整局不消耗随机数；除 rngState 外应完全一致
  assert.equal(canonicalize({ ...a.state, rngState: [0, 0, 0, 0] }), canonicalize({ ...b.state, rngState: [0, 0, 0, 0] }));
  assert.notDeepEqual(a.state.rngState, b.state.rngState);
});

test('快照往返：canonicalize(restore(snapshot(s))) === snapshot(s)', () => {
  const report = replayGolden(golden, RULES, GOLDEN_SESSION);
  const json = snapshot(report.state);
  assert.equal(canonicalize(restore(json)), json);
});

test('规范化序列化按码位序排键，不受插入顺序影响', () => {
  assert.equal(canonicalize({ b: 1, a: 2 }), canonicalize({ a: 2, b: 1 }));
  assert.equal(canonicalize({ b: 1, a: 2 }), '{"a":2,"b":1}');
});

test('状态里出现 Map / Set 会当场抛错，而不是静默丢数据', () => {
  // R9：JSON.stringify(new Map([['P1',1]])) === '{}'，数据静默消失
  assert.equal(JSON.stringify({ m: new Map([['P1', 1]]) }), '{"m":{}}');
  assert.throws(() => canonicalize({ m: new Map([['P1', 1]]) }), /禁止出现 Map/);
  assert.throws(() => canonicalize({ s: new Set([1]) }), /禁止出现 Map/);
});

test('沙箱 fork 与主线互不影响（不可变状态的免费红利）', () => {
  const base = createInitialState(RULES, GOLDEN_SESSION, ['甲']);
  const sandbox = fork(base);
  const played = advanceToEnd(sandbox, RULES, GOLDEN_SESSION);
  assert.ok(played.ok);
  // 推演过的沙箱走到了终局，而主线状态一个字节都没动
  assert.equal(base.phase, 'yearStart');
  assert.equal(base.log.length, 0);
  assert.equal(played.state.phase, 'finished');
});

test('季内可撤：撤销后与撤销前逐字节相同（M2 验收第 5 条）', () => {
  const session = withOverrides(GOLDEN_SESSION, { seed: 'undo', teamCount: 1 });
  const start = createInitialState(RULES, session, ['甲']);

  // 走到 Q1 第 5 步，存一帧，再做两个决策
  const atStep5 = advanceTo(start, positionIndex({ year: 1, phase: 'quarter', quarter: 1, step: 5 }), RULES, session);
  assert.ok(atStep5.ok);
  const before = canonicalize(atStep5.state);

  let stack = pushUndo(emptyUndoStack(), atStep5.state);
  const rented = apply(atStep5.state, { type: 'rentFactory', seatId: 'S1', step: 6, factory: 'large' }, RULES, session);
  assert.ok(rented.ok);
  stack = pushUndo(stack, rented.state);
  const built = apply(rented.state, { type: 'buildLine', seatId: 'S1', step: 8, lineType: 'manual', product: 'P1' }, RULES, session);
  assert.ok(built.ok);
  assert.notEqual(canonicalize(built.state), before);

  // 撤两步回到起点 —— 因为状态不可变，撤销就是丢弃对象，不是反向操作一堆副作用
  const one = popUndo(stack);
  const two = popUndo(one.stack);
  assert.ok(two.state !== null);
  assert.equal(canonicalize(two.state), before, '撤销后必须与撤销前逐字节相同');
});

test('跨季不可逆：撤销栈在季度边界整个丢弃，靠数据结构而不是 if', () => {
  const session = withOverrides(GOLDEN_SESSION, { seed: 'undo2', teamCount: 1 });
  const start = createInitialState(RULES, session, ['甲']);
  let stack = pushUndo(pushUndo(emptyUndoStack(), start), start);
  assert.equal(stack.frames.length, 2);

  // 跨季 → 整栈丢弃。此后没有任何一帧可以回，所以「跨季不可逆」不存在被漏判的分支
  stack = clearUndo();
  assert.equal(stack.frames.length, 0);
  assert.equal(popUndo(stack).state, null, '空栈撤销必须返回 null，而不是抛错或给出脏数据');
});

test('positionIndex 与 positionAt 在 606 步上互为反函数', () => {
  for (let i = 1; i <= STEPS_PER_YEAR * RULES.global.years; i++) {
    assert.equal(positionIndex(positionAt(i)), i, `第 ${i} 步的往返不一致`);
  }
});

test('规约不改变序号，只统一表示', () => {
  for (let i = 0; i <= STEPS_PER_YEAR * RULES.global.years; i++) {
    const p = positionAt(i);
    const n = normalize(p, RULES.global.years);
    if (n.phase === 'finished') continue;
    assert.equal(positionIndex(n), i, `第 ${i} 步规约后序号变了`);
  }
});

test('六年 = 606 步（07 号文档反复引用的那个数）', () => {
  assert.equal(STEPS_PER_YEAR, 101);
  assert.equal(STEPS_PER_YEAR * 6, 606);
});

test('RNG：同 seed 同序列；预热让小种子的第一次掷骰不再必出 1', () => {
  const a = seedRng('demo');
  const b = seedRng('demo');
  assert.deepEqual(a, b);

  let s = a;
  const rolls: number[] = [];
  for (let i = 0; i < 12; i++) {
    const [v, next] = rollDie(s);
    rolls.push(v);
    s = next;
  }
  assert.equal(rolls.length, 12);
  assert.ok(rolls.every((r) => r >= 1 && r <= 6));
  assert.ok(new Set(rolls).size > 1, '掷骰结果全都一样，说明预热或状态推进坏了');

  // 分布抽查：6000 次掷骰，每一面都该出现上千次
  let t = seedRng('balance');
  const counts = [0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 6000; i++) {
    const [v, next] = rollDie(t);
    counts[v] = (counts[v] ?? 0) + 1;
    t = next;
  }
  for (let face = 1; face <= 6; face++) {
    assert.ok((counts[face] ?? 0) > 800, `第 ${face} 面只出现了 ${counts[face]} 次，分布可疑`);
  }
});

test('chance 用整数分子分母表达概率，不让小数进引擎', () => {
  let s = seedRng('iso');
  let hits = 0;
  for (let i = 0; i < 4000; i++) {
    const [hit, next] = chance(s, { num: 1, den: 4 });
    if (hit) hits += 1;
    s = next;
  }
  assert.ok(hits > 800 && hits < 1200, `1/4 的概率命中 ${hits}/4000，偏得太多`);
});

test('nextInt 的区间是闭区间且拒绝空区间', () => {
  let s = seedRng('range');
  for (let i = 0; i < 200; i++) {
    const [v, next] = nextInt(s, 3, 5);
    assert.ok(v >= 3 && v <= 5);
    s = next;
  }
  assert.throws(() => nextInt(s, 5, 3));
});
