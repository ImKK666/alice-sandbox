// 属性测试 —— 用 fast-check 往引擎里灌随机动作序列
//
// 守住 07 号文档六条不变量里的三条：
//   ① 任何合法动作序列之后，**资产 = 负债 + 权益**
//      这是 D10 裁定优先级第 1 条「不能凭空生钱」唯一的自动化防线。
//   ② 现金守恒：每一步的事件现金合计 === 该步的实际现金变动
//   ⑥ 非法动作零副作用：result.state === 输入 state（**引用相等**，不是深比较）
//
// 随机序列里绝大多数动作是非法的（钱不够、没资格、季节不对……），这正是想要的 ——
// 引擎在被乱按时不能悄悄改坏状态。

import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';

import { apply } from '../apply.ts';
import { checkBalanceSheet, checkCashConservation } from '../invariants.ts';
import { RULES } from '../rules.ts';
import { DEV_SESSION, withOverrides } from '../session.ts';
import { canonicalize } from '../snapshot.ts';
import { createInitialState } from '../state.ts';
import { ISOS, LINE_TYPES, MARKETS, MATERIALS, PRODUCTS } from '../structure.ts';
import type { Action, ActionType, GameState } from '../types.ts';

const ACTION_TYPES: ActionType[] = [
  'payAdvertising', 'payIncomeTax', 'payLongTermInterest', 'rollLongTermLoan', 'applyLongTermLoan',
  'applyShortTermLoan', 'receiveMaterial', 'orderMaterial', 'rentFactory', 'buyFactory',
  'buildLine', 'changeoverLine', 'sellLine', 'emergencyPurchase', 'startProduction',
  'collectReceivable', 'deliverOrder', 'investRnD', 'disposeFactory', 'developMarket',
  'investISO', 'payAdminFee', 'sellInventory', 'discountFactory', 'discountReceivable',
  'payOrderDefaultPenalty', 'payMaintenance', 'depreciate', 'renewMarketAndIso', 'closeBooks',
];

const arbAction = fc.record({
  type: fc.constantFrom(...ACTION_TYPES),
  amount: fc.integer({ min: -5, max: 60 }),
  qty: fc.integer({ min: 0, max: 8 }),
  units: fc.integer({ min: 0, max: 5 }),
  orderId: fc.integer({ min: 0, max: 4 }),
  faceValue: fc.integer({ min: 0, max: 30 }),
  material: fc.constantFrom(...MATERIALS),
  product: fc.constantFrom(...PRODUCTS),
  market: fc.constantFrom(...MARKETS),
  iso: fc.constantFrom(...ISOS),
  factory: fc.constantFrom('large' as const, 'small' as const),
  lineType: fc.constantFrom(...LINE_TYPES),
  to: fc.constantFrom(...PRODUCTS),
});

function runSequence(raw: readonly Record<string, unknown>[]): {
  state: GameState;
  rejected: number;
  applied: number;
} {
  const session = withOverrides(DEV_SESSION, { seed: 'property', devChecks: true });
  let state = createInitialState(RULES, session, ['甲']);
  let rejected = 0;
  let applied = 0;

  for (const r of raw) {
    const action = { ...r, seatId: 'S1', step: 0 } as unknown as Action;
    const before = state;
    const beforeJson = canonicalize(before);
    const result = apply(before, action, RULES, session);

    if (!result.ok) {
      // ⑥ 非法动作零副作用：必须是**同一个对象**
      assert.equal(result.state, before, `动作 ${action.type} 被拒后返回了不同的 state 对象`);
      assert.equal(canonicalize(result.state), beforeJson);
      assert.notEqual(result.reason.code, 'INVARIANT_BROKEN', `动作 ${action.type} 打破了不变量：${result.reason.message}`);
      assert.notEqual(result.reason.code, 'CASH_NOT_CONSERVED', `动作 ${action.type} 破坏了现金守恒：${result.reason.message}`);
      rejected += 1;
      continue;
    }

    // ② 现金守恒（跨这一次调用产生的全部事件，含沿途自动步）
    const seatBefore = before.seats[0];
    const seatAfter = result.state.seats[0];
    assert.ok(seatBefore !== undefined && seatAfter !== undefined);
    const drift = checkCashConservation(seatBefore.cashFen, seatAfter.cashFen, result.events);
    assert.equal(drift, null, drift ?? '');

    // ① 资产 = 负债 + 权益
    const broken = checkBalanceSheet(seatAfter, RULES);
    assert.equal(broken, null, broken ?? '');

    state = result.state;
    applied += 1;
  }
  return { state, rejected, applied };
}

// ⚠️ 种子必须钉死。fast-check 默认每次跑用新的随机种子，那样 CI 会时红时绿 ——
//    对一个把「同 seed 逐字节可复现」当作核心资产的项目，这是自相矛盾的。
//    钉死之后失败可以原样复现；想扩大搜索面就改这个数或临时调大 numRuns。
const FC = { seed: 20260830, numRuns: 150 } as const;

test('随机动作序列：资产=负债+权益 恒成立，非法动作零副作用', () => {
  fc.assert(
    fc.property(fc.array(arbAction, { minLength: 1, maxLength: 60 }), (actions) => {
      runSequence(actions as unknown as Record<string, unknown>[]);
    }),
    FC,
  );
});

test('随机序列确实既有被接受的也有被拒绝的（否则测试没打到东西）', () => {
  // 不在 fc.property 里累加 —— 失败时的 shrink 会把同一段序列重跑几百次，计数没有意义。
  // 直接用固定种子生成若干条序列自己跑。
  let totalApplied = 0;
  let totalRejected = 0;
  const samples = fc.sample(fc.array(arbAction, { minLength: 20, maxLength: 40 }), { seed: FC.seed, numRuns: 40 });
  for (const actions of samples) {
    const r = runSequence(actions as unknown as Record<string, unknown>[]);
    totalApplied += r.applied;
    totalRejected += r.rejected;
  }
  assert.ok(totalApplied > 0, '一个动作都没被接受，随机生成器打不到合法路径');
  assert.ok(totalRejected > 0, '一个动作都没被拒绝，校验可能整体失效了');
});

test('回归：变卖未完工的产线，在建工程必须全额转为处置损失（属性测试抓到的 bug）', () => {
  // 自动线付了第 1 期 5W（挂在建工程），随即变卖收回残值 2W。
  // 若不把那 5W 记成损失，就会有 5W 资产凭空蒸发 —— D10 裁定优先级第 1 条要防的正是这个。
  const session = withOverrides(DEV_SESSION, { seed: 'sell-wip' });
  let state = createInitialState(RULES, session, ['甲']);

  const rent = apply(state, { type: 'rentFactory', seatId: 'S1', step: 6, factory: 'large' }, RULES, session);
  assert.ok(rent.ok);
  state = rent.state;

  const build = apply(state, { type: 'buildLine', seatId: 'S1', step: 8, lineType: 'automatic' }, RULES, session);
  assert.ok(build.ok);
  state = build.state;
  const afterBuild = state.seats[0];
  assert.ok(afterBuild !== undefined);
  assert.equal(afterBuild.lines.length, 1);
  assert.equal(afterBuild.lines[0]?.built, false, '自动线要装 2 期，第 1 期之后还没完工');

  const cashBefore = afterBuild.cashFen;
  const sell = apply(state, { type: 'sellLine', seatId: 'S1', step: 8, lineType: 'automatic' }, RULES, session);
  assert.ok(sell.ok, sell.ok ? '' : sell.reason.message);
  const afterSell = sell.state.seats[0];
  assert.ok(afterSell !== undefined);

  assert.equal(afterSell.cashFen - cashBefore, 200, '按残值收回 2W');
  assert.equal(checkBalanceSheet(afterSell, RULES), null, '资产 = 负债 + 权益 必须仍然成立');
  // 净效果：付出去 5W、收回 2W，账上认 3W 处置损失
  assert.equal(afterSell.expenseZoneFen.其他, 300, '在建 5W − 残值 2W = 3W 处置损失');
  assert.equal(afterSell.lines.length, 0);
});

test('讲师修正（上帝模式）走正规 apply，留痕且不破坏恒等式', () => {
  const session = withOverrides(DEV_SESSION, { seed: 'instructor' });
  const start = createInitialState(RULES, session, ['甲']);

  const noReason = apply(start, { type: 'instructorAdjust', seatId: 'S1', step: 0, amount: 5 }, RULES, session);
  assert.equal(noReason.ok, false, '不填理由必须被拒 —— 理由要展示给受影响的队伍');
  assert.equal(noReason.state, start);

  const ok = apply(
    start,
    { type: 'instructorAdjust', seatId: 'S1', step: 0, amount: 5, note: '引擎判错了一步，手工补回' },
    RULES,
    session,
  );
  assert.ok(ok.ok);
  const seat = ok.state.seats[0];
  assert.ok(seat !== undefined);
  assert.equal(seat.cashFen - (start.seats[0]?.cashFen ?? 0), 500);
  assert.equal(checkBalanceSheet(seat, RULES), null, '讲师修正之后恒等式必须仍然成立');

  const evt = ok.events[0];
  assert.ok(evt !== undefined);
  assert.equal(evt.cause, 'instructor', '必须标 cause:instructor，学生端才看得见');
  assert.match(evt.note, /引擎判错了一步/);
});

test('局已结束后不再接受任何动作', () => {
  const session = withOverrides(DEV_SESSION, { seed: 'over' });
  const start = createInitialState(RULES, session, ['甲']);
  const finished: GameState = { ...start, phase: 'finished' };
  const result = apply(finished, { type: 'applyLongTermLoan', seatId: 'S1', step: 8, amount: 10 }, RULES, session);
  assert.equal(result.ok, false);
  assert.equal(result.state, finished);
});
