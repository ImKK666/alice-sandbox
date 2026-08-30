// ★ steps/ 目录与 rules.config.json 的 processFlow 必须逐字一致
//
// 07 号文档：「断言 steps/**/*.ts 文件名与 processFlow 逐字相等，且 meta.step/name 与之一致
//             —— 少一个 / 改错名，CI 当场红」。
//
// 这条测试是「目录即索引」这个设计的执行者：文件名不是随便起的，它是流程表的索引。

import { readdirSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { stepFileName } from '../flow.ts';
import { RULES } from '../rules.ts';
import { QUARTER, YEAR_END, YEAR_START, ALL_STEPS } from '../steps/index.ts';
import { QUARTER_STEPS, YEAR_END_STEPS, YEAR_START_STEPS } from '../structure.ts';

const dirOf = (name: string): string[] =>
  readdirSync(new URL(`../steps/${name}/`, import.meta.url))
    .filter((f) => f.endsWith('.ts'))
    .sort();

const cases = [
  { dir: 'year-start', phase: 'yearStart' as const, flow: RULES.processFlow.yearStart, modules: YEAR_START, count: YEAR_START_STEPS },
  { dir: 'quarter', phase: 'quarter' as const, flow: RULES.processFlow.quarterly, modules: QUARTER, count: QUARTER_STEPS },
  { dir: 'year-end', phase: 'yearEnd' as const, flow: RULES.processFlow.yearEnd, modules: YEAR_END, count: YEAR_END_STEPS },
];

for (const c of cases) {
  test(`${c.dir}/ 的文件名与 processFlow 逐字对应`, () => {
    const expected = c.flow.map((name, i) => stepFileName(c.phase, i + 1, name)).sort();
    const actual = dirOf(c.dir);
    assert.deepEqual(actual, expected);
  });

  test(`${c.dir}/ 每个模块的 meta.step / meta.name 与 processFlow 一致`, () => {
    assert.equal(c.modules.length, c.count, `${c.dir} 应有 ${c.count} 个步`);
    assert.equal(c.flow.length, c.count, `processFlow.${c.dir} 应有 ${c.count} 条`);
    for (let i = 0; i < c.count; i++) {
      const m = c.modules[i];
      assert.ok(m !== undefined);
      assert.equal(m.meta.step, i + 1, `${c.dir} 第 ${i + 1} 个模块的 meta.step 不对`);
      assert.equal(m.meta.name, c.flow[i], `${c.dir} 第 ${i + 1} 步的 meta.name 与 processFlow 不逐字相等`);
      assert.equal(m.meta.phase, c.phase);
    }
  });
}

test('全部 35 步齐备（年初 8 + 每季 22 + 年末 5）', () => {
  assert.equal(ALL_STEPS.length, YEAR_START_STEPS + QUARTER_STEPS + YEAR_END_STEPS);
  assert.equal(ALL_STEPS.length, 35);
});

test('每个 action 类型只归属一个步，不会撞名', () => {
  const seen = new Map<string, string>();
  for (const m of ALL_STEPS) {
    for (const a of m.meta.actions) {
      const key = `${m.meta.phase}:${a}`;
      const prev = seen.get(key);
      assert.equal(prev, undefined, `动作 ${a} 在 ${m.meta.phase} 阶段被第 ${prev} 步和第 ${m.meta.step} 步同时声明`);
      seen.set(key, String(m.meta.step));
    }
  }
});

test('D4 的六个分组：每个季度步都归属到 1~6 之一', () => {
  for (const m of QUARTER) {
    assert.ok(m.meta.group >= 1 && m.meta.group <= 6, `第 ${m.meta.step} 步的 group=${m.meta.group} 不在 1~6`);
  }
  // 分组必须单调不减 —— 否则「组间强制顺序」就不是流程表的顺序了
  let last = 0;
  for (const m of QUARTER) {
    assert.ok(m.meta.group >= last, `第 ${m.meta.step} 步的分组 ${m.meta.group} 比前一步的 ${last} 小`);
    last = m.meta.group;
  }
});

test('D4 点名的三个顺序陷阱，前半段都必须是自动步', () => {
  // 02 号文档的四个顺序陷阱里有三个两端落在同一组内，
  // D4 的解法是把前半段全部认定为自动步 —— 进组时立即执行，玩家没有插手的机会。
  const byStep = new Map(QUARTER.map((m) => [m.meta.step, m]));
  assert.equal(byStep.get(4)?.meta.auto, true, '「原材料入库付款」必须是自动步，否则可以先下料单再看付款');
  assert.equal(byStep.get(11)?.meta.auto, true, '「更新应收款」必须是自动步，否则先交货就能平白多收一季的钱');
  const yearStartByStep = new Map(YEAR_START.map((m) => [m.meta.step, m]));
  assert.equal(yearStartByStep.get(6)?.meta.auto, true, '「支付长贷利息」必须是自动步');
  assert.equal(yearStartByStep.get(7)?.meta.auto, true, '「更新长期贷款/还款」必须是自动步，否则可以先借新再还旧');
  assert.equal(yearStartByStep.get(8)?.meta.auto, false, '「申请长期贷款」是玩家决策步');
});

test('第 15 步「新市场开拓/ISO」只在 Q4 —— 与配置里的 quarterlyQ4OnlySteps 一致', () => {
  assert.deepEqual(RULES.processFlow.quarterlyQ4OnlySteps, [15]);
  assert.equal(RULES.marketDevelopment.onlyInQuarter, 4);
  assert.equal(RULES.iso.onlyInQuarter, 4);
});

test('「随时进行」的四步与配置一致（D10 点名最容易被利用的口子）', () => {
  assert.deepEqual(RULES.processFlow.quarterlyAnytimeSteps, [9, 17, 18, 19]);
});
