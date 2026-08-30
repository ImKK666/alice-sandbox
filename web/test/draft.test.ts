// 订货会的逐次挑单 —— 真人版与无头版必须是**同一个撮合**
//
// draft-driver.ts 把 runSelection() 的循环拆成了可暂停的状态机，好让真人一张一张点。
// 拆循环是最容易拆出分歧的一类改写：多转一圈、少判一个 passed、骰子消耗顺序变了，
// 结果都会「看起来差不多」。所以这里做一次**逐条对齐**：
// 同一个池、同一组出价、同一套偏好，两条路径的中奖名单必须逐字相同。
//
// 这条断言也是 D5「订货会整体回滚」的间接保证：试探轮跑的就是这个纯状态机，
// 真实 GameState 从头到尾没被碰过。

import test from 'node:test';
import assert from 'node:assert/strict';

import { runSelection, type Bidder } from '../../engine/draft/meeting.ts';
import { buildOrderPool } from '../../engine/draft/pool.ts';
import { seedRng } from '../../engine/rng.ts';
import { RULES } from '../../engine/rules.ts';
import { DEV_SESSION, withOverrides } from '../../engine/session.ts';
import { createInitialState } from '../../engine/state.ts';
import type { AdSpend, GameState } from '../../engine/types.ts';
import {
  HUMAN_FALLBACK_PREFS,
  autoFinish,
  currentTurn,
  draftFinished,
  heatOf,
  passCell,
  pick,
  startDraft,
  warningsFor,
} from '../state/draft-driver.ts';

const SESSION = withOverrides(DEV_SESSION, { seed: '订货会', teamCount: 4 });
const NAMES = ['甲队', '乙队', '丙队', '丁队'];

function stateAtYear(year: number): GameState {
  // 造一个「已经打到第 N 年、各队都开了几个市场」的局面，让撮合有东西可抢
  const base = createInitialState(RULES, SESSION, NAMES);
  return {
    ...base,
    year,
    seats: base.seats.map((s, i) => ({
      ...s,
      marketAccess: i % 2 === 0 ? (['local', 'regional'] as const) : (['local'] as const),
      priorYearEquityFen: 5000 + i * 300,
    })),
  };
}

function adsFor(game: GameState): readonly { readonly seatId: string; readonly ads: readonly AdSpend[] }[] {
  return game.seats.map((s, i) => ({
    seatId: s.id,
    ads: s.marketAccess.flatMap((m) =>
      (['P1', 'P2'] as const).map((p) => ({ market: m, product: p, amountFen: 100 * (i + 1) })),
    ),
  }));
}

test('真人逐次挑单与无头 runSelection 产出逐字相同的中奖名单', () => {
  const game = stateAtYear(3);
  const ads = adsFor(game);

  // ① 真人路径：一格一格轮，用 pickBest 代替点击
  const driven = autoFinish(startDraft('formal', game, RULES, SESSION, ads), RULES);

  // ② 无头路径：runSelection 一次跑完
  const poolRng = seedRng(`${SESSION.seed}:pool:${game.year}`);
  const { pool } = buildOrderPool(game.year, game.seats.length, RULES, poolRng, game.year * 100000);
  const bidders: Bidder[] = game.seats.map((s) => ({
    seatId: s.id,
    ads: ads.find((a) => a.seatId === s.id)?.ads ?? [],
    prefs: HUMAN_FALLBACK_PREFS,
    marketAccess: s.marketAccess,
    isoQualified: s.isoQualified,
    priorYearEquityFen: s.priorYearEquityFen,
  }));
  const headless = runSelection(pool, bidders, RULES, seedRng(`${SESSION.seed}:meeting:${game.year}`));

  assert.ok(headless.awards.length > 0, '这局应当真的发出去了一些订单');
  assert.deepEqual(
    driven.awards.map((a) => `${a.seatId}:${a.order.id}`),
    headless.awards.map((a) => `${a.seatId}:${a.order.id}`),
    '两条路径的中奖顺序与归属必须完全一致',
  );
  assert.deepEqual(
    driven.reports.map((r) => `${r.cell.market}:${r.cell.product}:${r.ranking.length}:${r.unsold}`),
    headless.reports.map((r) => `${r.cell.market}:${r.cell.product}:${r.ranking.length}:${r.unsold}`),
    '每格的排队人数与流拍数也必须一致',
  );
});

test('试探轮与正式轮拿到同一个订单池、同一组平手骰', () => {
  // 否则玩家在试探轮看到的局势与正式轮不是一回事，D5 的教学意图就没了
  const game = stateAtYear(4);
  const ads = adsFor(game);
  const trial = autoFinish(startDraft('trial', game, RULES, SESSION, ads), RULES);
  const formal = autoFinish(startDraft('formal', game, RULES, SESSION, ads), RULES);
  assert.deepEqual(
    trial.awards.map((a) => `${a.seatId}:${a.order.id}`),
    formal.awards.map((a) => `${a.seatId}:${a.order.id}`),
    '同样的出价在两轮里应当得到同样的结果',
  );
});

test('放弃本格之后，本格不再轮到他，但下一格重新排队', () => {
  const game = stateAtYear(3);
  let d = startDraft('formal', game, RULES, SESSION, adsFor(game));
  const first = currentTurn(d);
  assert.ok(first !== null);
  const cell0 = `${first.cell.market}:${first.cell.product}`;

  d = passCell(d, RULES);
  let guard = 0;
  while (!draftFinished(d)) {
    const t = currentTurn(d);
    if (t === null) break;
    if (`${t.cell.market}:${t.cell.product}` !== cell0) break; // 换格了
    assert.notEqual(t.bidder.seatId, first.bidder.seatId, '放弃本格后不该再轮到他');
    if (++guard > 200) break;
    d = passCell(d, RULES);
  }
  assert.ok(guard < 200);
});

test('挑走一张之后，这张卡从本格消失', () => {
  const game = stateAtYear(3);
  const d0 = startDraft('formal', game, RULES, SESSION, adsFor(game));
  const turn = currentTurn(d0);
  assert.ok(turn !== null);
  const target = d0.remaining[0];
  assert.ok(target !== undefined);

  const d1 = pick(d0, target.id, RULES);
  assert.equal(d1.awards.length, 1);
  assert.equal(d1.awards[0]?.order.id, target.id);
  assert.equal(d1.awards[0]?.seatId, turn.bidder.seatId);
  assert.ok(!d1.remaining.some((o) => o.id === target.id) || d1.cellIndex !== d0.cellIndex);
});

test('热度图只给「几家在抢 / 剩几张」，不含任何金额', () => {
  // 密封的是金额不是热度 —— 试探轮的教学价值正在于「看见谁在抢，但看不见抢多少」
  const game = stateAtYear(3);
  const done = autoFinish(startDraft('trial', game, RULES, SESSION, adsFor(game)), RULES);
  const heat = heatOf(done);
  assert.ok(heat.length > 0);
  const json = JSON.stringify(heat);
  assert.ok(!json.includes('adFen'), '热度图里不许出现广告费字段');
  assert.ok(!json.includes('amountFen'), '热度图里不许出现金额字段');
  for (const h of heat) {
    assert.equal(Object.keys(h).sort().join(','), 'cell,contenders,unsold');
  }
});

test('缺 ISO 的单只标警告，不拦 —— 违约罚款那一课不能替学生上掉', () => {
  const game = stateAtYear(5);
  const d = startDraft('formal', game, RULES, SESSION, adsFor(game));
  const bidder: Bidder = {
    seatId: 'S1',
    ads: [],
    prefs: HUMAN_FALLBACK_PREFS,
    marketAccess: ['local'],
    isoQualified: [],
    priorYearEquityFen: 0,
  };
  const isoOrder = d.pool.cells.flatMap((c) => c.orders).find((o) => o.isoRequired !== null);
  if (isoOrder !== undefined) {
    const warn = warningsFor(isoOrder, bidder, 0);
    assert.ok(warn.length > 0, '缺资质的单必须给出警告');
    assert.ok(warn.includes(isoOrder.isoRequired ?? ''), '警告里要说清缺哪张证');
  }
});

test('第 2 年只解锁本地与区域两个市场 —— 订单池不在没解锁的市场铺卡', () => {
  const game = stateAtYear(2);
  const d = startDraft('formal', game, RULES, SESSION, adsFor(game));
  const markets = new Set(d.pool.cells.map((c) => c.cell.market));
  assert.deepEqual([...markets].sort(), ['local', 'regional']);
});
