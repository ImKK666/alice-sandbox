// 补齐 golden 没覆盖到的流程步 —— 07 号文档 §测试与 CI 点名的那几步
//
// 原话：「golden 覆盖了 51 条指令 / 24 种 action / 15 个季度步，但第
//  **9(紧急采购) / 14(厂房处置) / 17(出售库存) / 18(厂房贴现) / 20/21/22(对账)**
//  完全缺席 —— 而 9/17/18/19 恰好是 D10 自己点名的『最容易被利用的口子』。这几步优先补。」
//
// 每一条都顺带断言资产 = 负债 + 权益仍然成立：这些步全是「把资产换成现金」，
// 只要价格或损益记错一处，恒等式当场就不平。

import test from 'node:test';
import assert from 'node:assert/strict';

import { advanceTo, apply } from '../apply.ts';
import { positionIndex } from '../flow.ts';
import { checkBalanceSheet } from '../invariants.ts';
import { balanceSheet } from '../ledger.ts';
import { emergencyLoan, liquidationPlan } from '../liquidate.ts';
import { fenToW, w } from '../money.ts';
import { RULES } from '../rules.ts';
import { DEV_SESSION, withOverrides } from '../session.ts';
import { createInitialState } from '../state.ts';
import type { Action, GameState, Seat } from '../types.ts';

const session = withOverrides(DEV_SESSION, { seed: 'steps', teamCount: 1 });

function fresh(): GameState {
  return createInitialState(RULES, session, ['甲']);
}
function seatOf(s: GameState): Seat {
  const seat = s.seats[0];
  assert.ok(seat !== undefined);
  return seat;
}
function must(s: GameState, a: Action): GameState {
  const r = apply(s, a, RULES, session);
  assert.ok(r.ok, r.ok ? '' : `${r.reason.code} — ${r.reason.message}`);
  return r.state;
}
/** 推进到第一年 Q1 的第 n 步 */
function toQ1(step: number): GameState {
  const r = advanceTo(fresh(), positionIndex({ year: 1, phase: 'quarter', quarter: 1, step }), RULES, session);
  assert.ok(r.ok);
  return r.state;
}

// ============================================================================
// 第 9 步 紧急采购（04 §2-3）
// ============================================================================

test('第 9 步 紧急采购：单价 ×2、当季立即入库，差价进费用区「其他」', () => {
  let state = toQ1(8);
  const before = seatOf(state).cashFen;
  state = must(state, { type: 'emergencyPurchase', seatId: 'S1', step: 9, material: 'R1', qty: 3 });
  const seat = seatOf(state);

  assert.equal(seat.materials.R1, 3, '当季立即入库');
  assert.equal(before - seat.cashFen, w(6), '3 颗 × 正常价 1W × 2 倍 = 6W');
  assert.equal(seat.expenseZoneFen.其他, w(3), '加价的那一半（3W）计入「其他」');
  assert.equal(checkBalanceSheet(seat, RULES), null);
});

test('紧急采购只能买原材料，买不了产成品 —— 否则可以绕过整个生产系统直接交单', () => {
  const state = toQ1(8);
  const r = apply(state, { type: 'emergencyPurchase', seatId: 'S1', step: 9, product: 'P1', qty: 1 }, RULES, session);
  assert.equal(r.ok, false);
  assert.equal(r.state, state, '被拒时必须原样返回');
});

// ============================================================================
// 第 14 步 厂房处置 / 第 18 步 厂房贴现（04 §2-8）
// ============================================================================

test('第 14 步 出售自有厂房：售价全额转应收款分 4 期，不是立刻拿现金', () => {
  let state = toQ1(5);
  state = must(state, { type: 'buyFactory', seatId: 'S1', step: 6, factory: 'small' });
  const afterBuy = seatOf(state);
  assert.equal(afterBuy.cashFen, w(70) - w(30));
  assert.equal(balanceSheet(afterBuy, RULES).factoryFen, w(30), '买的厂房计入固定资产');

  const cashBefore = afterBuy.cashFen;
  state = must(state, { type: 'disposeFactory', seatId: 'S1', step: 14, factory: 'small' });
  const seat = seatOf(state);
  assert.equal(seat.cashFen, cashBefore, '第 14 步不给现金');
  assert.equal(seat.receivablesFen.reduce((a, b) => a + b, 0), w(30), '售价 30W 全额转应收款');
  assert.equal(seat.factories.length, 0);
  assert.equal(checkBalanceSheet(seat, RULES), null);
});

test('第 18 步 厂房贴现：九折立刻变现，10% 记「贴息」—— 买了再贴现是亏的，不能套利', () => {
  let state = toQ1(5);
  state = must(state, { type: 'buyFactory', seatId: 'S1', step: 6, factory: 'large' });
  const cashBefore = seatOf(state).cashFen;
  state = must(state, { type: 'discountFactory', seatId: 'S1', step: 18, factory: 'large' });
  const seat = seatOf(state);

  assert.equal(seat.cashFen - cashBefore, w(36), '大厂房 40W 打九折得 36W');
  assert.equal(seat.expenseZoneFen.贴息, w(4), '10% 的 4W 记贴息');
  // 花 40W 买、拿回 36W —— 净亏 4W。D10 裁定优先级第 1 条要防的就是这里能生钱
  assert.equal(seat.cashFen, w(70) - w(40) + w(36));
  assert.equal(checkBalanceSheet(seat, RULES), null);
});

test('厂房里还有产线时不能处置 —— 先拆线才能卖房', () => {
  let state = toQ1(5);
  state = must(state, { type: 'rentFactory', seatId: 'S1', step: 6, factory: 'large' });
  state = must(state, { type: 'buildLine', seatId: 'S1', step: 8, lineType: 'manual', product: 'P1' });
  const r = apply(state, { type: 'disposeFactory', seatId: 'S1', step: 14, factory: 'large' }, RULES, session);
  assert.equal(r.ok, false);
  assert.equal(r.state, state);
});

// ============================================================================
// 第 17 步 出售库存（04 §2-8）
// ============================================================================

test('第 17 步 出售原材料：成本价全额回收，没有损益', () => {
  let state = toQ1(8);
  state = must(state, { type: 'emergencyPurchase', seatId: 'S1', step: 9, material: 'R2', qty: 4 });
  const before = seatOf(state).cashFen;
  state = must(state, { type: 'sellInventory', seatId: 'S1', step: 17, material: 'R2', qty: 4 });
  const seat = seatOf(state);
  assert.equal(seat.cashFen - before, w(4), '4 颗 × 1W 成本价');
  assert.equal(seat.materials.R2, 0);
  assert.equal(checkBalanceSheet(seat, RULES), null);
});

test('第 17 步 出售产成品：**只回收料钱，加工费亏掉** —— 过量生产有真实代价', () => {
  // 构造一个手上有 2 个 P2 的席位。
  // ⚠️ 不能只把 finishedGoods 填上就完事 —— 那等于凭空造出 6W 资产，
  //    advanceTo 的不变量①会当场把这个测试夹具打回来（试过，它真的会响）。
  //    所以同时按直接成本扣掉现金，模拟「这 2 个 P2 是花钱造出来的」。
  const start = fresh();
  const madeCost = RULES.products.P2.directCostFen * 2;
  const seeded: GameState = {
    ...start,
    seats: start.seats.map((s) => ({
      ...s,
      finishedGoods: { ...s.finishedGoods, P2: 2 },
      cashFen: s.cashFen - madeCost,
      quarterOpeningCashFen: s.cashFen - madeCost,
    })),
  };
  const advanced = advanceTo(seeded, positionIndex({ year: 1, phase: 'quarter', quarter: 1, step: 16 }), RULES, session);
  assert.ok(advanced.ok);
  const before = seatOf(advanced.state).cashFen;
  const state = must(advanced.state, { type: 'sellInventory', seatId: 'S1', step: 17, product: 'P2', qty: 2 });
  const seat = seatOf(state);

  // P2 直接成本 3W（料 2W + 加工费 1W），只回收料钱 2W/个
  assert.equal(seat.cashFen - before, w(4), '2 个 × 只回收料钱 2W');
  assert.equal(seat.expenseZoneFen.其他, w(2), '亏掉的加工费 2×1W 记「其他」');
  assert.equal(checkBalanceSheet(seat, RULES), null);
});

// ============================================================================
// 第 20 / 21 / 22 步 季末对账
// ============================================================================

test('第 22 步 对账：(1) + (20) − (21) 必须等于季末现金', () => {
  // 走完一整个季度，对账步是自动跑的；跑通即代表恒等式成立
  let state = toQ1(5);
  state = must(state, { type: 'rentFactory', seatId: 'S1', step: 6, factory: 'large' });
  state = must(state, { type: 'buildLine', seatId: 'S1', step: 8, lineType: 'manual', product: 'P1' });
  state = must(state, { type: 'investRnD', seatId: 'S1', step: 13, product: 'P1' });
  const end = advanceTo(state, positionIndex({ year: 1, phase: 'quarter', quarter: 1, step: 22 }), RULES, session);
  assert.ok(end.ok, end.ok ? '' : `${end.reason.code} — ${end.reason.message}`);

  const seat = seatOf(end.state);
  // 70 − 租金 5 − 手工线 5 − 研发 1 − 管理费 1 = 58
  assert.equal(seat.cashFen, w(58), `季末现金应为 58W，实为 ${fenToW(seat.cashFen)}W`);
});

test('第 22 步 对账在引擎算错时会硬失败，而不是悄悄放过', () => {
  // 手工把现金改掉，制造一个「账实不符」，对账步必须抓住
  const start = toQ1(21);
  const tampered: GameState = {
    ...start,
    seats: start.seats.map((s) => ({ ...s, cashFen: s.cashFen + w(5) })),
  };
  const r = advanceTo(tampered, positionIndex({ year: 1, phase: 'quarter', quarter: 1, step: 22 }), RULES, session);
  assert.equal(r.ok, false, '账实不符居然过了对账');
  assert.equal(r.ok ? '' : r.reason.code, 'QUARTER_RECONCILE_FAILED');
});

// ============================================================================
// 「随时进行」的四步（D10 点名最容易被利用的口子）
// ============================================================================

test('第 9/17/18/19 步在本季任何时点都能拉开，且**不推进流程光标**', () => {
  const state = toQ1(5); // 光标停在第 5 步
  const at5 = positionIndex(state);
  const after = must(state, { type: 'emergencyPurchase', seatId: 'S1', step: 9, material: 'R1', qty: 1 });
  assert.equal(positionIndex(after), at5, '「随时进行」的步不得推进光标');
  assert.equal(after.step, 5);

  // 光标已经越过第 9 步时同样能用
  const late = advanceTo(after, positionIndex({ year: 1, phase: 'quarter', quarter: 1, step: 16 }), RULES, session);
  assert.ok(late.ok);
  const at16 = positionIndex(late.state);
  const again = must(late.state, { type: 'emergencyPurchase', seatId: 'S1', step: 9, material: 'R1', qty: 1 });
  assert.equal(positionIndex(again), at16);
});

test('卖了再买回来只会更穷 —— 应急通道不构成套利（D10 裁定优先级第 1 条）', () => {
  let state = toQ1(8);
  const start = seatOf(state).cashFen;
  // 紧急采购 2 颗（付 2 倍价），再原价卖掉
  state = must(state, { type: 'emergencyPurchase', seatId: 'S1', step: 9, material: 'R1', qty: 2 });
  state = must(state, { type: 'sellInventory', seatId: 'S1', step: 17, material: 'R1', qty: 2 });
  const seat = seatOf(state);
  assert.ok(seat.cashFen < start, '一买一卖之后现金必须变少');
  assert.equal(start - seat.cashFen, w(2), '亏掉的正好是加价那一半');
  assert.equal(checkBalanceSheet(seat, RULES), null);
});

// ============================================================================
// 年末结账
// ============================================================================

test('回归：同一年结两次账，第二次必须是空操作（属性测试抓到的 bug）', () => {
  // 结账把本年损益定格进 netProfitOfYearFen 之后就清空费用区。
  // 早期版本没有防重入，第二次结账读到空的费用区、算出净利 0、
  // 把刚定格的数字覆盖掉 —— 而钱早就花出去了，资产 = 负债 + 权益 当场不平。
  const start = fresh();
  const yearEnd = advanceTo(start, positionIndex({ year: 1, phase: 'yearEnd', quarter: 0, step: 5 }), RULES, session);
  assert.ok(yearEnd.ok, yearEnd.ok ? '' : yearEnd.reason.message);

  const after = seatOf(yearEnd.state);
  assert.equal(after.booksClosedYear, 1);
  assert.equal(checkBalanceSheet(after, RULES), null);
  // 空跑一年：管理费 4×1W，加上两张赠单双双逾期的违约罚款
  // （P1×1 总价 6W → 20% = 1.2W 舍成 1W；P2×2 总价 16W → 3.2W 舍成 3W），合计 −8W
  assert.equal(after.netProfitOfYearFen, -w(8));
  assert.equal(after.priorYearEquityFen, w(62), '结账定格的上年末权益 = 70 − 8');
  assert.equal(after.orders.filter((o) => o.defaulted).length, 2, '两张赠单都该判违约');

  // 再提交一次 closeBooks：必须不改变任何东西
  const again = apply(yearEnd.state, { type: 'closeBooks', seatId: 'S1', step: 5 }, RULES, session);
  assert.ok(again.ok, again.ok ? '' : again.reason.message);
  const twice = seatOf(again.state);
  assert.equal(twice.netProfitOfYearFen, -w(8), '第二次结账不得把净利清成 0');
  assert.equal(checkBalanceSheet(twice, RULES), null);
});

// ============================================================================
// D6 清算三级台阶
// ============================================================================

test('清算梯度按流动性排序，且**不卖已被订单占用的产成品**', () => {
  const start = fresh();
  const seat: Seat = {
    ...seatOf(start),
    cashFen: -w(5),
    finishedGoods: { P1: 3, P2: 0, P3: 0, P4: 0 },
    // 手上有一张 P1×3 的订单 —— 这 3 个成品是有主的，不能拿去清算
  };
  const withOrder: Seat = {
    ...seat,
    orders: [{ id: 1, year: 1, market: 'local', product: 'P1', qty: 3, totalPriceFen: w(18), deliveryDeadlineQuarter: 4, paymentTermQuarters: 1, isoRequired: null, deliveredQuarter: 0, defaulted: false }],
  };
  const plan = liquidationPlan(withOrder, RULES, w(5), 17);
  assert.equal(plan.length, 0, '成品全被订单占用，清算不该动它们（卖 2W 却赔掉 18W 的单）');

  // 同样的局面，但没有订单占用 → 可以卖
  const free = liquidationPlan(seat, RULES, w(5), 17);
  assert.ok(free.length > 0);
  assert.equal(free[0]?.action.type, 'sellInventory');
});

test('清算不撤残值为负的租赁线 —— 撤线倒付 6W 只会越卖越穷', () => {
  const start = fresh();
  const seat: Seat = {
    ...seatOf(start),
    cashFen: -w(10),
    lines: [
      { id: 1, type: 'leased', factoryId: 1, product: 'P1', installPaidPhases: 0, installTotalPhases: 0, built: true, builtYear: 1, costFen: 0, accumDepFen: 0, inProgress: null },
    ],
  };
  const plan = liquidationPlan(seat, RULES, w(10), 8);
  assert.equal(plan.filter((p) => p.action.type === 'sellLine').length, 0);
});

test('第二级：高利贷只在现金为负时放款，且不占权益 3 倍额度', () => {
  const start = fresh();
  const solvent = seatOf(start);
  assert.equal(emergencyLoan(solvent, RULES), null, '现金没为负就不该放款');

  const broke: Seat = { ...solvent, cashFen: -w(12) };
  const loan = emergencyLoan(broke, RULES);
  assert.ok(loan !== null);
  assert.equal(loan.type, 'applyOtherLoan');
  assert.ok((loan.amount ?? 0) >= 12);
});
