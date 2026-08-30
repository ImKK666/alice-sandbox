// 冻结 = 暂停时钟 —— M5 验收第 5 条的核心
//
// 「解冻后倒计时从冻结点续算，**无人超时**」这句话，在「每个倒计时各判一次 if (frozen)」
// 的实现里是一堆需要逐处检查的承诺；在「时钟本身停了」的实现里是一条恒等式。
// 这个文件测的就是那条恒等式。

import test from 'node:test';
import assert from 'node:assert/strict';

import { deadlineIn, expired, manualClock, remainingMs, systemClock } from '../clock.ts';

test('冻结期间虚拟时间不走 —— 冻多久都一样', () => {
  const c = manualClock();
  c.advance(1000);
  assert.equal(c.now(), 1000);

  c.freeze();
  c.advance(999_999); // 讲师讲了十六分钟
  assert.equal(c.now(), 1000, '冻结期间虚拟时间必须一动不动');

  c.thaw();
  assert.equal(c.now(), 1000);
  c.advance(500);
  assert.equal(c.now(), 1500, '解冻后接着走，冻结那段完全不计');
});

test('★ 倒计时在冻结中不流逝，解冻后从冻结点续算，无人超时', () => {
  const c = manualClock();
  const d = deadlineIn(c, 20_000); // 订货会挑单 20 秒（07 §R4）

  c.advance(15_000);
  assert.equal(remainingMs(c, d), 5000);
  assert.equal(expired(c, d), false);

  // 讲师在还剩 5 秒时点了冻结，讲解了十分钟
  c.freeze();
  c.advance(600_000);
  assert.equal(remainingMs(c, d), 5000, '冻结期间倒计时一毫秒都不该走');
  assert.equal(expired(c, d), false, '⚠️ 冻结期间被判超时 = 学生「我明明没超时」，课堂上没法现场诊断');

  c.thaw();
  assert.equal(remainingMs(c, d), 5000, '解冻的那一刻，还剩的仍然是 5 秒');
  c.advance(4999);
  assert.equal(expired(c, d), false);
  c.advance(1);
  assert.equal(expired(c, d), true, '真的走满 20 秒才算超时');
});

test('重复冻结 / 重复解冻是幂等的 —— 讲师连点两下不该出事', () => {
  const c = manualClock();
  c.advance(100);
  c.freeze();
  c.freeze();
  c.advance(100);
  assert.equal(c.now(), 100);
  c.thaw();
  c.thaw();
  c.advance(50);
  assert.equal(c.now(), 150);
});

test('remainingMs 不返回负数 —— 界面上不该出现「还剩 −3 秒」', () => {
  const c = manualClock();
  const d = deadlineIn(c, 1000);
  c.advance(5000);
  assert.equal(remainingMs(c, d), 0);
});

test('没有截止时不限时', () => {
  const c = manualClock();
  assert.equal(remainingMs(c, null), null);
  assert.equal(expired(c, null), false);
});

test('系统时钟也遵守同一条契约（只是推不动它）', () => {
  const c = systemClock();
  const a = c.now();
  c.freeze();
  assert.equal(c.frozen(), true);
  const b = c.now();
  assert.ok(b >= a);
  assert.equal(c.now(), b, '冻结后两次读数必须相同');
  c.thaw();
  assert.equal(c.frozen(), false);
});
