// D4 六阶段分组 —— 这份表是**算出来的**，本测试守住「算得对」
//
// 07 号文档的目录里写着「从 meta.group 生成，不手维护第二份表」。
// 一份表不会自相矛盾，但会算错，所以这里逐条对：
//   ① 22 个季度步每个恰好落在一个组里，不重不漏
//   ② 组内步号连续（组是流程表上的一段，不是散点）
//   ③ D4 点名的三个顺序陷阱，前半段全部是自动步 —— 这是「组内自由」能成立的全部前提

import test from 'node:test';
import assert from 'node:assert/strict';

import { QUARTER_GROUPS, QUARTER_GROUP_COUNT, YEAR_END_GROUP, YEAR_START_GROUP, groupOf, nextQuarterGroup } from '../groups.ts';
import { QUARTER, YEAR_END, YEAR_START } from '../steps/index.ts';

test('六个组覆盖全部 22 个季度步，不重不漏', () => {
  assert.equal(QUARTER_GROUP_COUNT, 6);
  const seen: number[] = [];
  for (const g of QUARTER_GROUPS) {
    for (const m of [...g.autoSteps, ...g.decisionSteps]) seen.push(m.step);
  }
  seen.sort((a, b) => a - b);
  assert.deepEqual(
    seen,
    QUARTER.map((m) => m.meta.step).sort((a, b) => a - b),
  );
  assert.equal(new Set(seen).size, 22, '有步号落在了两个组里');
});

test('每组的步号连续 —— 组是流程表上的一段，不是散点', () => {
  for (const g of QUARTER_GROUPS) {
    const steps = [...g.autoSteps, ...g.decisionSteps].map((m) => m.step).sort((a, b) => a - b);
    const first = steps[0];
    assert.ok(first !== undefined);
    for (let i = 0; i < steps.length; i++) {
      assert.equal(steps[i], first + i, `第 ${g.group} 组「${g.title}」的步号不连续：${steps.join(',')}`);
    }
    assert.equal(g.lastStep, steps[steps.length - 1]);
  }
});

test('D4 的三个顺序陷阱：前半段必须是自动步', () => {
  // 02 号文档点名的四个顺序陷阱里，有三个的两端落在同一组内。
  // 如果字面理解「组内自由」，玩家就能先下料单再看到付款、先交货再更新应收
  // （平白多收一季的钱）。D4 的解法是把前半段全部认定为自动步 ——
  // image13 本来就是这么标的，它们不是「要不要做」的选择，是必须发生的事。
  const traps: readonly { phase: 'quarter' | 'yearStart'; first: number; second: number; what: string }[] = [
    { phase: 'quarter', first: 4, second: 5, what: '入库付款 → 下料单' },
    { phase: 'quarter', first: 11, second: 12, what: '更新应收 → 按订单交货' },
    { phase: 'yearStart', first: 6, second: 8, what: '付息还本 → 申请长贷' },
    { phase: 'yearStart', first: 7, second: 8, what: '更新长贷 → 申请长贷' },
  ];
  const table = (phase: string) => (phase === 'quarter' ? QUARTER : YEAR_START);
  for (const trap of traps) {
    const first = table(trap.phase).find((m) => m.meta.step === trap.first);
    const second = table(trap.phase).find((m) => m.meta.step === trap.second);
    assert.ok(first !== undefined && second !== undefined);
    assert.equal(first.meta.auto, true, `${trap.what}：第 ${trap.first} 步必须是自动步，否则顺序陷阱被打开`);
    assert.equal(second.meta.auto, false, `${trap.what}：第 ${trap.second} 步应当是玩家决策步`);
    // 两端在同一组内，正是 D4 那张表标 ❌ 的地方 —— 靠自动步而不是靠顺序约束来堵
    const ga = groupOf(trap.phase, trap.first);
    const gb = groupOf(trap.phase, trap.second);
    assert.ok(ga !== null && gb !== null);
    assert.equal(ga.group, gb.group, `${trap.what}：两端不在同一组，这条陷阱的前提变了，请复核 D4`);
  }
});

test('groupOf 对每个季度步都能找到组', () => {
  for (const m of QUARTER) {
    const g = groupOf('quarter', m.meta.step);
    assert.ok(g !== null, `第 ${m.meta.step} 步找不到组`);
    assert.equal(g.phase, 'quarter');
  }
  assert.equal(groupOf('quarter', 99), null);
});

test('nextQuarterGroup 按光标位置给出下一组，做完最后一组返回 null', () => {
  // 位置的语义是「已完成多少步」，所以做完第 3 步时第 1 组已经结束
  assert.equal(nextQuarterGroup(0)?.group, 1);
  assert.equal(nextQuarterGroup(2)?.group, 1);
  assert.equal(nextQuarterGroup(3)?.group, 2);
  assert.equal(nextQuarterGroup(21)?.group, 6);
  assert.equal(nextQuarterGroup(22), null);
});

test('年末 5 步全是自动步 —— 年末没有任何玩家决策', () => {
  assert.equal(YEAR_END_GROUP.decisionSteps.length, 0);
  assert.equal(YEAR_END_GROUP.autoSteps.length, YEAR_END.length);
  assert.equal(YEAR_END_GROUP.lastStep, 5);
});

test('年初 8 步里只有两步要玩家决策：广告投放与申请长贷', () => {
  assert.deepEqual(
    YEAR_START_GROUP.decisionSteps.map((m) => m.step),
    [3, 8],
  );
  assert.equal(YEAR_START_GROUP.lastStep, 8);
});
