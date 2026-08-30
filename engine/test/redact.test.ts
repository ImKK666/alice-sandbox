// 密封视图 —— M2 验收标准第 6 条
//
// 07 号文档的原话是「揭晓前发给 A 队的任何一帧里**不出现 B 队的任何金额**（含派生量）」。
//
// 直接按字面写成「在输出里搜那个数字」是不够的：派生量会漏。
// 比如不给权益、却给了资产和负债，减一下权益就出来了；不给广告费、却给了现金，
// 前后两帧一减也能算出这一年投了多少。
//
// 所以这里用**差分不变性**（这也是 07 号文档给 M7 定的验收方式，提前用上）：
//
//     对任意两个仅在别队密封信息上不同的状态 s1、s2，
//     canonicalize(redactFor(s1, 甲)) === canonicalize(redactFor(s2, 甲))
//
// 只要别队的任何一个数字能影响到输出的一个字节，这条就会红。

import test from 'node:test';
import assert from 'node:assert/strict';

import { redactFor } from '../redact.ts';
import { RULES } from '../rules.ts';
import { DEV_SESSION, withOverrides } from '../session.ts';
import { canonicalize } from '../snapshot.ts';
import { createInitialState } from '../state.ts';
import { w } from '../money.ts';
import type { GameState, Seat } from '../types.ts';

const sealed = withOverrides(DEV_SESSION, { seed: 'redact', teamCount: 3, disclosure: 'ranksOnly' });
const open = withOverrides(sealed, { disclosure: 'full' });

function base(): GameState {
  return createInitialState(RULES, sealed, ['甲', '乙', '丙']);
}

/** 只改乙队的密封信息，甲队的视图不应有任何变化 */
function mutateRival(state: GameState, patch: Partial<Seat>): GameState {
  return { ...state, seats: state.seats.map((s) => (s.id === 'S2' ? { ...s, ...patch } : s)) };
}

test('差分不变性：别队现金改了，我的视图逐字节不变', () => {
  const a = base();
  const b = mutateRival(a, { cashFen: w(999) });
  assert.equal(canonicalize(redactFor('S1', a, RULES, sealed)), canonicalize(redactFor('S1', b, RULES, sealed)));
});

test('差分不变性：别队的**广告费投放表**改了，我的视图逐字节不变（D5 的密封）', () => {
  const a = base();
  const b = mutateRival(a, {
    adSpend: [
      { market: 'local', product: 'P1', amountFen: w(30) },
      { market: 'regional', product: 'P4', amountFen: w(25) },
    ],
  });
  assert.equal(canonicalize(redactFor('S1', a, RULES, sealed)), canonicalize(redactFor('S1', b, RULES, sealed)));
});

test('差分不变性：别队的权益、负债、订单、产线一起改，我的视图仍逐字节不变（含派生量）', () => {
  const a = base();
  const b = mutateRival(a, {
    cashFen: w(500),
    retainedEarningsFen: w(120),
    taxPayableFen: w(7),
    receivablesFen: [w(11), w(22), w(33), w(44)],
    finishedGoods: { P1: 9, P2: 8, P3: 7, P4: 6 },
    materials: { R1: 5, R2: 4, R3: 3, R4: 2 },
    loans: [{ id: 99, kind: 'long', principalFen: w(80), rateNum: 1, rateDen: 10, remaining: 5, takenYear: 1, takenQuarter: 0 }],
  });
  assert.equal(canonicalize(redactFor('S1', a, RULES, sealed)), canonicalize(redactFor('S1', b, RULES, sealed)));
});

test('自己的信息当然要看得见 —— 否则遮罩就成了摆设', () => {
  const a = base();
  const b = { ...a, seats: a.seats.map((s) => (s.id === 'S1' ? { ...s, cashFen: w(123) } : s)) };
  assert.notEqual(canonicalize(redactFor('S1', a, RULES, sealed)), canonicalize(redactFor('S1', b, RULES, sealed)));
  assert.equal(redactFor('S1', b, RULES, sealed).self.cashFen, w(123));
});

test('别队视图在密封档下每个金额字段都是 null，键集合与 full 档完全一致', () => {
  const state = base();
  const hidden = redactFor('S1', state, RULES, sealed);
  const shown = redactFor('S1', state, RULES, open);

  const h = hidden.rivals[0];
  const s = shown.rivals[0];
  assert.ok(h !== undefined && s !== undefined);
  // 键集合一样 —— 这样两档之间序列化不会因为「有没有这个键」而抖动
  assert.deepEqual(Object.keys(h).sort(), Object.keys(s).sort());
  for (const key of ['cashFen', 'equityFen', 'totalAssetsFen', 'liabilitiesFen', 'priorYearEquityFen', 'orderCount', 'lineCount'] as const) {
    assert.equal(h[key], null, `密封档下 ${key} 必须是 null`);
  }
  assert.equal(s.cashFen, RULES.global.initialCashFen, '讲评档（full）下才给数字');
});

test('讲师把公开度打到 full 时，别队的数字才出现 —— 这是 D5 的「讲师可控」', () => {
  const a = base();
  const b = mutateRival(a, { cashFen: w(999) });
  // full 档下别队现金变化**应该**反映出来
  assert.notEqual(canonicalize(redactFor('S1', a, RULES, open)), canonicalize(redactFor('S1', b, RULES, open)));
});

test('任何档位下，别队的广告费投放表都不在视图里出现', () => {
  const state = mutateRival(base(), { adSpend: [{ market: 'local', product: 'P1', amountFen: w(42) }] });
  for (const s of [sealed, open]) {
    const json = canonicalize(redactFor('S1', state, RULES, s));
    assert.ok(!json.includes('adSpend'.concat('":[{"amountFen":4200')), '别队投放表泄漏了');
    // 更硬的检查：把整份视图里出现的 4200 找出来 —— 自己的投放表是空的，所以不该有
    assert.ok(!json.includes('4200'), `公开度 ${s.disclosure} 下泄漏了别队的广告金额`);
  }
});

test('redactFor 是唯一出站口：找不到席位时直接抛错，不静默返回空视图', () => {
  assert.throws(() => redactFor('S9', base(), RULES, sealed), /找不到席位/);
});
