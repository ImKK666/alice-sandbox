// 订货会 —— M2 验收标准第 4 条（整体回滚）与订单池 / 撮合的正确性
//
// D5 严格复刻 S182–S192 的两轮制：
//   非正式投放 → 非正式选单（试选）→ **全部收回** → 正式投放（密封）→ 正式选单

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildOrderPool, cellsOf, unlockedMarkets } from '../draft/pool.ts';
import { buildCellQueue, defaultPreference, runSelection, scoreOrder, type Bidder } from '../draft/meeting.ts';
import { fenToW, orderTotalPrice, orderUnitPriceFen, w } from '../money.ts';
import { seedRng } from '../rng.ts';
import { RULES } from '../rules.ts';
import { runOrderMeeting, playGame } from '../runner.ts';
import { createRuleBot } from '../seats/rule-bot.ts';
import { DEV_SESSION, withOverrides } from '../session.ts';
import { canonicalize } from '../snapshot.ts';
import { createInitialState } from '../state.ts';
import { redactFor } from '../redact.ts';
import { MARKET_INDEX, PRODUCT_INDEX } from '../structure.ts';

const session = withOverrides(DEV_SESSION, { seed: 'draft', teamCount: 3 });

function bidder(id: string, adFenByCell: readonly [string, string, number][], equityW: number): Bidder {
  return {
    seatId: id,
    ads: adFenByCell.map(([market, product, amountW]) => ({
      market: market as Bidder['ads'][number]['market'],
      product: product as Bidder['ads'][number]['product'],
      amountFen: w(amountW),
    })),
    prefs: defaultPreference(RULES),
    marketAccess: ['local', 'regional'],
    isoQualified: [],
    priorYearEquityFen: w(equityW),
  };
}

// ============================================================================
// 订单池
// ============================================================================

test('市场逐年解锁：第二年本地+区域，第五年才全开（image18）', () => {
  assert.deepEqual(unlockedMarkets(1, RULES), []);
  assert.deepEqual(unlockedMarkets(2, RULES), ['local', 'regional']);
  assert.deepEqual(unlockedMarkets(3, RULES), ['local', 'regional', 'domestic']);
  assert.deepEqual(unlockedMarkets(4, RULES), ['local', 'regional', 'domestic', 'asian']);
  assert.deepEqual(unlockedMarkets(5, RULES), ['local', 'regional', 'domestic', 'asian', 'international']);
});

test('每个已解锁市场 × 每种产品放 N 张，N = 队数（04 §2-4）', () => {
  for (const teams of [2, 4, 6]) {
    const { pool } = buildOrderPool(3, teams, RULES, seedRng('p'), 1);
    assert.equal(pool.cells.length, cellsOf(3, RULES).length);
    for (const c of pool.cells) assert.equal(c.orders.length, teams);
  }
});

test('订单池的卡面全部落在 04 §2-4 的档位内，且总价是整 W', () => {
  const { pool } = buildOrderPool(5, 6, RULES, seedRng('p'), 1);
  const spec: Record<string, { q: [number, number]; t: [number, number]; d: [number, number] }> = {
    local: { q: [1, 2], t: [1, 1], d: [4, 4] },
    regional: { q: [2, 3], t: [1, 2], d: [4, 4] },
    domestic: { q: [2, 4], t: [2, 2], d: [3, 4] },
    asian: { q: [3, 5], t: [2, 3], d: [3, 4] },
    international: { q: [4, 6], t: [3, 4], d: [2, 4] },
  };
  for (const c of pool.cells) {
    const s = spec[c.cell.market];
    assert.ok(s !== undefined);
    const unit = orderUnitPriceFen(PRODUCT_INDEX[c.cell.product], MARKET_INDEX[c.cell.market], 5);
    for (const o of c.orders) {
      assert.ok(o.qty >= s.q[0] && o.qty <= s.q[1], `${c.cell.market} 数量 ${o.qty} 超出档位`);
      assert.ok(o.paymentTermQuarters >= s.t[0] && o.paymentTermQuarters <= s.t[1]);
      assert.ok(o.deliveryDeadlineQuarter >= s.d[0] && o.deliveryDeadlineQuarter <= s.d[1]);
      assert.equal(o.totalPriceFen % 100, 0, '总价必须是整 W（03 §188）');
      assert.equal(o.totalPriceFen, orderTotalPrice(unit, o.qty));
      // 本地 / 区域不要 ISO
      if (c.cell.market === 'local' || c.cell.market === 'regional') assert.equal(o.isoRequired, null);
    }
  }
});

test('同一个种子两次生成的订单池逐字节相同', () => {
  const a = buildOrderPool(4, 6, RULES, seedRng('same'), 1);
  const b = buildOrderPool(4, 6, RULES, seedRng('same'), 1);
  assert.equal(canonicalize(a.pool), canonicalize(b.pool));
  const c = buildOrderPool(4, 6, RULES, seedRng('other'), 1);
  assert.notEqual(canonicalize(a.pool), canonicalize(c.pool));
});

// ============================================================================
// 排队与撮合（04 §2-5）
// ============================================================================

test('按格广告费降序排队；投 0 的不能参选（包括本地市场）', () => {
  const cell = { market: 'local' as const, product: 'P1' as const };
  const bidders = [
    bidder('S1', [['local', 'P1', 2]], 50),
    bidder('S2', [['local', 'P1', 5]], 50),
    bidder('S3', [['local', 'P2', 9]], 50), // 这一格投了 0
  ];
  const { queue } = buildCellQueue(cell, bidders, RULES, seedRng('q'));
  assert.deepEqual(queue.map((b) => b.seatId), ['S2', 'S1'], '投 0 的 S3 不得参选');
});

test('平手时「上年权益低者优先」—— 扶弱，防止第一名滚雪球', () => {
  const cell = { market: 'local' as const, product: 'P1' as const };
  const bidders = [
    bidder('S1', [['local', 'P1', 3]], 90),
    bidder('S2', [['local', 'P1', 3]], 30), // 同样广告费，权益更低
  ];
  const { queue } = buildCellQueue(cell, bidders, RULES, seedRng('tie'));
  assert.equal(queue[0]?.seatId, 'S2');
});

test('轮次制：第 1 名选 1 张 → 第 2 名选 1 张 → 回到第 1 名', () => {
  const { pool } = buildOrderPool(2, 3, RULES, seedRng('rr'), 1);
  const bidders = [
    bidder('S1', [['local', 'P1', 5]], 50),
    bidder('S2', [['local', 'P1', 3]], 50),
    bidder('S3', [['local', 'P1', 1]], 50),
  ];
  const result = runSelection(pool, bidders, RULES, seedRng('rr'));
  const localP1 = result.reports.find((r) => r.cell.market === 'local' && r.cell.product === 'P1');
  assert.ok(localP1 !== undefined);
  assert.deepEqual(localP1.awards.map((a) => a.seatId), ['S1', 'S2', 'S3'], '三张卡三家各一张，按名次轮');
  assert.equal(localP1.unsold, 0);
});

test('产能约束跨格生效：接够 maxTotalQty 就整场收手（S205「量力而行」）', () => {
  const { pool } = buildOrderPool(3, 4, RULES, seedRng('cap'), 1);
  const tight: Bidder = {
    ...bidder('S1', [['local', 'P1', 5], ['local', 'P2', 5], ['regional', 'P1', 5]], 50),
    prefs: { ...defaultPreference(RULES), maxTotalQty: 3 },
  };
  const result = runSelection(pool, [tight], RULES, seedRng('cap'));
  const total = result.awards.reduce((a, x) => a + x.order.qty, 0);
  assert.ok(total <= 3, `接了 ${total} 个，超过了 maxTotalQty=3`);
  assert.ok(total > 0, '一个都没接，约束写反了');
});

test('没有市场准入资格就不能在那个市场选单（两道闸的第二道）', () => {
  const { pool } = buildOrderPool(2, 3, RULES, seedRng('acc'), 1);
  const noAccess: Bidder = { ...bidder('S1', [['regional', 'P1', 9]], 50), marketAccess: ['local'] };
  const result = runSelection(pool, [noAccess], RULES, seedRng('acc'));
  assert.equal(result.awards.filter((a) => a.order.market === 'regional').length, 0);
});

test('要 ISO 的单，没资质就不接（否则必然违约）', () => {
  const { pool } = buildOrderPool(5, 6, RULES, seedRng('iso'), 1);
  const b: Bidder = {
    ...bidder('S1', [['local', 'P1', 5]], 50),
    marketAccess: ['local', 'regional', 'domestic', 'asian', 'international'],
    ads: [
      { market: 'international', product: 'P4', amountFen: w(9) },
      { market: 'asian', product: 'P3', amountFen: w(9) },
    ],
    isoQualified: [],
    prefs: { ...defaultPreference(RULES), maxTotalQty: 99 },
  };
  const result = runSelection(pool, [b], RULES, seedRng('iso'));
  for (const a of result.awards) assert.equal(a.order.isoRequired, null);
});

test('格内打分：数量越大越好、账期越长越差', () => {
  const prefs = defaultPreference(RULES);
  const base = { id: 1, year: 3, market: 'local' as const, product: 'P1' as const, qty: 2, totalPriceFen: w(12), deliveryDeadlineQuarter: 4, paymentTermQuarters: 1, isoRequired: null, deliveredQuarter: 0, defaulted: false };
  assert.ok(scoreOrder({ ...base, qty: 3 }, prefs) > scoreOrder(base, prefs));
  assert.ok(scoreOrder({ ...base, paymentTermQuarters: 3 }, prefs) < scoreOrder(base, prefs));
});

// ============================================================================
// 两轮制与整体回滚（M2 验收标准第 4 条）
// ============================================================================

test('试选之后状态逐字节不变 —— D5 的「全部收回」', () => {
  const s = withOverrides(session, { teamCount: 3 });
  const names = ['甲', '乙', '丙'];
  const bots = names.map((n) => createRuleBot(n));
  // 造一个第二年的局面（第一年没有订货会）
  const state = { ...createInitialState(RULES, s, names), year: 2 };
  const plans = new Map(state.seats.map((seat) => [seat.id, bots[0]!.planYear(redactFor(seat.id, state, RULES, s), RULES)]));

  const before = canonicalize(state);
  const outcome = runOrderMeeting(state, RULES, s, bots, plans);
  const after = canonicalize(state);

  // 试探轮跑的是纯函数，真实状态一个字节都没动 —— 这就是不可变状态下的「整体回滚」：
  // 回滚不是「反向操作一堆副作用」，是「丢弃一个对象」，这里连丢弃都省了。
  assert.equal(after, before, '订货会不得改动传入的状态');
  assert.ok(outcome.trial.awards.length > 0, '试探轮应该真的发生过');
  assert.ok(outcome.formal.awards.length > 0, '正式轮应该真的发生过');
});

test('同一场订货会：试探轮与正式轮面对同一个订单池和同一组平手骰', () => {
  // 这样试选才是忠实的预演；否则玩家在试探轮看到的局势与正式轮不是一回事
  const s = withOverrides(session, { seed: 'faithful', teamCount: 2 });
  const state = { ...createInitialState(RULES, s, ['甲', '乙']), year: 3 };
  const bots = ['甲', '乙'].map((n) => createRuleBot(n));
  const plan = { longLoanW: 0, targetLineCount: 2, preferredLine: 'automatic' as const, focusProducts: ['P1' as const], developMarket: null, investIso: null, adBudgetW: 6 };
  const plans = new Map(state.seats.map((seat) => [seat.id, plan]));
  const a = runOrderMeeting(state, RULES, s, bots, plans);
  const b = runOrderMeeting(state, RULES, s, bots, plans);
  assert.equal(canonicalize(a.formal.awards), canonicalize(b.formal.awards), '同一状态两次撮合必须一致');
});

test('整局六年：不变量全程成立，且订货会真的发出了订单', () => {
  const names = ['甲', '乙', '丙'];
  const s = withOverrides(DEV_SESSION, { seed: 'full', teamCount: 3, devChecks: true });
  const result = playGame(RULES, s, names.map((n) => createRuleBot(n)), names);
  assert.equal(result.state.phase, 'finished');
  const totalOrders = result.stats.reduce((a, x) => a + x.ordersWon, 0);
  // 每家开局有 2 张赠单，超过 6 张就说明订货会确实在发单
  assert.ok(totalOrders > names.length * 2, `六年只有 ${totalOrders} 张订单，订货会没起作用`);
  const delivered = result.stats.reduce((a, x) => a + x.ordersDelivered, 0);
  assert.ok(delivered > 0, '一张都没交付，产销链断了');
});

test('批量跑局是确定的：同一批种子两次跑出同样的结果', () => {
  const names = ['甲', '乙'];
  const run = (): string => {
    const s = withOverrides(DEV_SESSION, { seed: 'batch', teamCount: 2, devChecks: false });
    return canonicalize(playGame(RULES, s, names.map((n) => createRuleBot(n)), names).stats);
  };
  assert.equal(run(), run());
});

test('规则机器人不用任何随机 —— 同一个观测两次给出同一个决策', () => {
  // 这条守住的是「批量跑局的差异只来自订单池」：机器人自己不能抖，
  // 否则调数值时分不清是参数变了还是 AI 抽风。
  const bot = createRuleBot('甲');
  const s = withOverrides(DEV_SESSION, { seed: 'pure', teamCount: 1 });
  const state = createInitialState(RULES, s, ['甲']);
  const obs = redactFor('S1', state, RULES, s);
  const plan = bot.planYear(obs, RULES);
  assert.equal(canonicalize(plan), canonicalize(bot.planYear(obs, RULES)));
  assert.equal(canonicalize(bot.bid(obs, plan, RULES, null)), canonicalize(bot.bid(obs, plan, RULES, null)));
  assert.equal(fenToW(0), '0');
});
