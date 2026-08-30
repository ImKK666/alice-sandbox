// 向导面板覆盖 —— M3 验收第 2 条的另一半
//
// 「六年 24 季 606 步全部可通过界面操作完成，**无死路**」有两种坏法：
//   ① 流程推不动 —— hotseat.test.ts 已经逐组断言过光标必须前进
//   ② 流程推得动，但某个决策步**界面上根本没有入口** —— 玩家永远做不成那件事
//
// ② 在界面上是看不见的：玩家只会觉得「这局怎么不能建线」，而不会知道是少了一个面板。
// 所以这里拿 steps/*.ts 的 meta 逐条比对面板登记表。
//
// 登记表在 registry.ts（纯 TS）而不是 panels.tsx —— 后者含 JSX，Node 跑不了。
// panels.tsx 那边用 `{ [K in PanelKey]: Panel }` 做编译期约束，多一个少一个都是类型错误，
// 所以「登记表 ≠ 实现」这条缝在编译期就焊死了。

import test from 'node:test';
import assert from 'node:assert/strict';

import { QUARTER, YEAR_END, YEAR_START } from '../../engine/steps/index.ts';
import type { StepMeta } from '../../engine/steps/kit.ts';
import { MEETING_STEPS, PANEL_KEYS } from '../wizard/registry.ts';

type Entry = { readonly phase: string; readonly meta: StepMeta };

const ALL: readonly Entry[] = [
  ...YEAR_START.map((m) => ({ phase: 'yearStart', meta: m.meta })),
  ...QUARTER.map((m) => ({ phase: 'quarter', meta: m.meta })),
  ...YEAR_END.map((m) => ({ phase: 'yearEnd', meta: m.meta })),
];

const covered = new Set<string>([...PANEL_KEYS, ...MEETING_STEPS]);

test('每个玩家决策步都有界面入口', () => {
  const missing: string[] = [];
  for (const e of ALL) {
    if (e.meta.auto) continue; // 自动步由引擎执行，界面只播报
    if (e.meta.actions.length === 0) continue; // 纯展示步
    const key = `${e.phase}:${e.meta.step}`;
    if (!covered.has(key)) missing.push(`${key}「${e.meta.name}」`);
  }
  assert.deepEqual(missing, [], `这些决策步在界面上没有入口：${missing.join('、')}`);
});

test('登记表里没有指向不存在的步', () => {
  const real = new Set(ALL.map((e) => `${e.phase}:${e.meta.step}`));
  for (const key of covered) {
    assert.ok(real.has(key), `登记表里的 ${key} 在 steps/ 里不存在`);
  }
});

test('登记表里的每一项都确实接受动作', () => {
  // 给一个不接受任何动作的步配面板 = 玩家点了没反应
  for (const key of PANEL_KEYS) {
    const [phase, step] = key.split(':');
    const e = ALL.find((x) => x.phase === phase && String(x.meta.step) === step);
    assert.ok(e !== undefined, `${key} 找不到对应的步`);
    assert.ok(e.meta.actions.length > 0, `${key}「${e.meta.name}」不接受任何动作，不该有面板`);
  }
});

test('四条「随时进行」的应急通道全部有入口（D6 的抽屉）', () => {
  // 第 9 紧急采购 / 17 出售库存 / 18 厂房贴现 / 19 应收款贴现。
  // 这四步同时也是 D10 点名「最容易被利用的口子」，界面上少一个，
  // 破产三级台阶的第一级就少一条路
  for (const step of [9, 17, 18, 19]) {
    assert.ok(covered.has(`quarter:${step}`), `第 ${step} 步「随时进行」没有界面入口`);
  }
});

test('年初第 3、4 步归订货会流程，不走普通面板', () => {
  // 广告表要在密封的幕布后面填、订单是蛇形轮次制选出来的 —— 都不是普通表单
  assert.ok(!PANEL_KEYS.includes('yearStart:3' as never));
  assert.ok(!PANEL_KEYS.includes('yearStart:4' as never));
  assert.ok(covered.has('yearStart:3'));
  assert.ok(covered.has('yearStart:4'));
});

test('年末 5 步全自动，一个面板都不该有', () => {
  for (const e of ALL) {
    if (e.phase !== 'yearEnd') continue;
    assert.ok(!PANEL_KEYS.includes(`yearEnd:${e.meta.step}` as never), `年末第 ${e.meta.step} 步不该有面板`);
  }
});
