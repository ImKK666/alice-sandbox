// 热座驱动 —— M3 验收第 2 条：**六年 24 季 606 步全部可通过界面操作完成，无死路**
//
// 这条验收标准只能靠机器验。人工点六年、六队、606 步是不可能每次回归都做一遍的，
// 而「某一组推不动」在界面上的表现是一个按钮点了没反应 —— 最难发现的那种坏法。
//
// 所以本文件把界面用的**同一条管线**（enqueue → dispatchOrder → submitGroup）
// 在 Node 里跑完整局，逐组断言光标真的前进了。
// 组件（App/Wizard/Meeting）没有被测到，但它们唯一的职责就是往这条管线里塞动作。

import test from 'node:test';
import assert from 'node:assert/strict';

import { positionIndex, STEPS_PER_YEAR } from '../../engine/flow.ts';
import { ownersEquity, balanceSheet } from '../../engine/ledger.ts';
import { RULES } from '../../engine/rules.ts';
import { DEV_SESSION, withOverrides } from '../../engine/session.ts';
import type { Action, Order } from '../../engine/types.ts';
import { autoFinish, startDraft } from '../state/draft-driver.ts';
import {
  createHotSeat,
  dispatchOrder,
  enqueue,
  focusOf,
  submitGroup,
  submitNow,
  totalSteps,
  undoLast,
  canUndo,
  type HotSeat,
} from '../state/hotseat.ts';

const SESSION = withOverrides(DEV_SESSION, { seed: 'm3', teamCount: 6, devChecks: true });
const NAMES = ['甲队', '乙队', '丙队', '丁队', '戊队', '己队'];

/** 当前该操作的组。终局时抛错 —— 测试里走到那儿就是逻辑错了 */
function groupNow(hs: HotSeat) {
  const f = focusOf(hs.game);
  if (f.kind === 'finished') throw new Error('已经终局，没有可操作的组');
  return f.group;
}

/** 把订货会跑完并把两步动作落地 —— 与 App.tsx 的 onDone 逐字对应 */
function runMeeting(hs: HotSeat): HotSeat {
  // 先推到年初第 2 步（与无头 runner.ts 同一个时点）
  let next = hs;
  const ads = next.game.seats.map((s) => ({
    seatId: s.id,
    // 每队在自己已准入的市场上均匀投一点，保证订货会真的有人参选
    ads: s.marketAccess.map((m) => ({ market: m, product: 'P1' as const, amountFen: 200 })),
  }));

  const trial = autoFinish(startDraft('trial', next.game, next.rules, next.session, ads), next.rules);
  assert.ok(trial.reports.length > 0, '试探轮应当产出每格的撮合报告');

  const formal = autoFinish(startDraft('formal', next.game, next.rules, next.session, ads), next.rules);

  for (const entry of ads) {
    if (entry.ads.length === 0) continue;
    next = submitNow(next, { type: 'payAdvertising', seatId: entry.seatId, step: 3, ads: entry.ads }, '广告投放');
  }
  for (const s of next.game.seats) {
    const won: readonly Order[] = formal.awards.filter((a) => a.seatId === s.id).map((a) => a.order);
    if (won.length === 0) continue;
    next = submitNow(next, { type: 'registerOrders', seatId: s.id, step: 4, orders: won }, '登记订单');
  }
  return next;
}

/** 一整局：每组都提交（空排队 = 直接推进），年初开订货会 */
function playThrough(hs: HotSeat, enqueueFor?: (hs: HotSeat) => HotSeat): HotSeat {
  let next = hs;
  let meetingDoneYear = 0;
  let guard = 0;

  while (next.game.phase !== 'finished') {
    if (++guard > 2000) throw new Error('热座推进陷入死循环');

    if (next.game.phase === 'yearStart' && meetingDoneYear < next.game.year && next.game.year >= 2) {
      next = runMeeting(next);
      meetingDoneYear = next.game.year;
    }

    const focus = focusOf(next.game);
    if (focus.kind === 'finished') break;

    const before = positionIndex(next.game);
    if (enqueueFor !== undefined) next = enqueueFor(next);
    next = submitGroup(next, focus.group);
    const after = positionIndex(next.game);

    // 「无死路」的机器定义：每提交一组，光标必须前进。
    // 停在原地就意味着界面上那个按钮点了没反应。
    assert.ok(after > before, `第 ${before} 步之后光标没有前进（${focus.group.title}）—— 死路`);

    // 不变量①每步都在引擎里查过了，这里再抽查一次报表口径的恒等式
    for (const seat of next.game.seats) {
      const b = balanceSheet(seat, next.rules);
      assert.equal(
        b.totalAssetsFen,
        b.totalLiabilitiesAndEquityFen,
        `${seat.name} 在第 ${after} 步资产 ≠ 负债 + 权益`,
      );
    }
  }
  return next;
}

test('六年 606 步能一路推到终局，每一组都真的前进（无死路）', () => {
  const end = playThrough(createHotSeat(RULES, SESSION, NAMES));
  assert.equal(end.game.phase, 'finished');
  assert.equal(positionIndex(end.game), totalSteps(RULES));
  assert.equal(totalSteps(RULES), STEPS_PER_YEAR * 6);
  assert.equal(end.game.seats.length, 6);
});

test('排队按流程表步号下发 —— 「组内自由」不会破坏顺序', () => {
  let hs = createHotSeat(RULES, SESSION, NAMES);
  hs = submitGroup(hs, groupNow(hs)); // 走完年初，进 Q1
  const seatA = hs.game.seats[0]?.id ?? '';
  const seatB = hs.game.seats[1]?.id ?? '';

  // 故意乱序加入：第 8 步在前、第 5 步在后、第 17 步（随时进行）夹在中间
  hs = enqueue(hs, { type: 'buildLine', seatId: seatA, step: 8, lineType: 'manual', product: 'P1' }, '建线');
  hs = enqueue(hs, { type: 'sellInventory', seatId: seatA, step: 17, material: 'R1', qty: 1 }, '卖料');
  hs = enqueue(hs, { type: 'orderMaterial', seatId: seatB, step: 5, material: 'R1', qty: 2 }, '下料单 B');
  hs = enqueue(hs, { type: 'orderMaterial', seatId: seatA, step: 5, material: 'R1', qty: 1 }, '下料单 A');

  const order = dispatchOrder(hs).map((q) => `${q.action.step}:${q.seatId}`);
  // 随时进行的第 17 步排最前（D6 的应急抽屉：先把钱凑出来再去花），
  // 其余按步号升序；同一步内按席位在 state.seats 里的顺序
  assert.deepEqual(order, [`17:${seatA}`, `5:${seatA}`, `5:${seatB}`, `8:${seatA}`]);
});

test('跨组的排队会被挡下并说明理由，而不是悄悄落到下一季', () => {
  // 引擎的 locate() 只向前扫：光标在第 8 步时提交第 5 步，会匹配到**下一季**的第 5 步。
  // 不报错，只是悄悄做错 —— M2 时六个席位就是这么各自错开了一年。
  let hs = createHotSeat(RULES, SESSION, NAMES);
  hs = submitGroup(hs, groupNow(hs)); // 年初 → Q1
  const seatA = hs.game.seats[0]?.id ?? '';

  // 当前在第 1 组（1~3 步），却排了一个第 5 步（第 2 组）的动作
  hs = enqueue(hs, { type: 'orderMaterial', seatId: seatA, step: 5, material: 'R1', qty: 2 }, '越组下料单');
  hs = submitGroup(hs, groupNow(hs));

  assert.equal(hs.rejections.length, 1);
  assert.equal(hs.rejections[0]?.reason.code, 'OUT_OF_GROUP');
  assert.equal(hs.game.seats.find((s) => s.id === seatA)?.materialOrders.length, 0);
});

test('同一步多个席位各提交一次，不会把彼此推到下一季', () => {
  // M2 时踩过的坑：甲队在阶段最后一步提交后光标规约进下一阶段，
  // 乙队再提交同一步就找不到了，于是被推到**下一年**，六个席位依次错开六年。
  let hs = createHotSeat(RULES, SESSION, NAMES);
  assert.equal(focusOf(hs.game).kind, 'yearStart');
  hs = submitGroup(hs, groupNow(hs)); // 走完年初
  hs = submitGroup(hs, groupNow(hs)); // 走完第 1 组，进第 2 组（含第 5 步下料单）

  assert.equal(focusOf(hs.game).kind, 'quarter');
  for (const s of hs.game.seats) {
    hs = enqueue(hs, { type: 'orderMaterial', seatId: s.id, step: 5, material: 'R1', qty: 1 }, `下料单 ${s.name}`);
  }
  const before = hs.game.year;
  hs = submitGroup(hs, groupNow(hs));

  assert.equal(hs.game.year, before, '有席位被推到了下一年');
  for (const s of hs.game.seats) {
    assert.equal(s.materialOrders.length, 1, `${s.name} 的料单没下成，或下了两次`);
  }
});

test('非法动作被拒时，其余动作照常提交（引擎保证失败零副作用）', () => {
  let hs = createHotSeat(RULES, SESSION, NAMES);
  hs = submitGroup(hs, groupNow(hs)); // 年初
  hs = submitGroup(hs, groupNow(hs)); // 第 1 组 → 第 2 组
  const seatA = hs.game.seats[0]?.id ?? '';
  const seatB = hs.game.seats[1]?.id ?? '';

  // 一个必然失败（数量为 0），一个必然成功
  hs = enqueue(hs, { type: 'orderMaterial', seatId: seatA, step: 5, material: 'R1', qty: 0 }, '非法料单');
  hs = enqueue(hs, { type: 'orderMaterial', seatId: seatB, step: 5, material: 'R1', qty: 2 }, '合法料单');
  hs = submitGroup(hs, groupNow(hs));

  assert.equal(hs.rejections.length, 1, '应当恰好拒掉一条');
  assert.equal(hs.rejections[0]?.label, '非法料单');
  assert.equal(hs.game.seats.find((s) => s.id === seatB)?.materialOrders.length, 1, '合法的那条应当照样生效');
  assert.equal(hs.game.seats.find((s) => s.id === seatA)?.materialOrders.length, 0);
});

test('季内可撤：撤销后回到本组提交之前', () => {
  let hs = createHotSeat(RULES, SESSION, NAMES);
  hs = submitGroup(hs, groupNow(hs)); // 年初 → 撤销栈被清（跨季）
  hs = submitGroup(hs, groupNow(hs)); // 第 1 组 → 第 2 组（同一季内，栈开始累积）
  const seatA = hs.game.seats[0]?.id ?? '';

  const before = positionIndex(hs.game);
  hs = enqueue(hs, { type: 'orderMaterial', seatId: seatA, step: 5, material: 'R1', qty: 2 }, '下料单');
  hs = submitGroup(hs, groupNow(hs));
  assert.ok(positionIndex(hs.game) > before);
  assert.equal(hs.game.seats.find((s) => s.id === seatA)?.materialOrders.length, 1);

  assert.ok(canUndo(hs));
  hs = undoLast(hs);
  assert.equal(positionIndex(hs.game), before, '撤销后光标应当回到本组提交之前');
  assert.equal(hs.game.seats.find((s) => s.id === seatA)?.materialOrders.length, 0);
});

test('跨季不可逆：跨过季度边界后撤销栈是空的（靠数据结构，不靠 if）', () => {
  let hs = createHotSeat(RULES, SESSION, NAMES);
  hs = submitGroup(hs, groupNow(hs)); // 年初 → Q1
  const q = hs.game.quarter;
  let guard = 0;
  while (hs.game.quarter === q && hs.game.phase === 'quarter') {
    if (++guard > 10) break;
    hs = submitGroup(hs, groupNow(hs));
  }
  assert.notEqual(hs.game.quarter, q, '应当已经跨季');
  assert.equal(canUndo(hs), false, '跨季之后不能还有可撤销的帧');
});

test('真的建线、投产、交货：一整局打下来账面仍然配平', () => {
  // 不是「空推六年」—— 这一局每季都真的花钱、真的生产。
  // 目的：让 606 步里那些「只有在有资产时才会走到」的分支（折旧、维护费、
  // 转产、在制品结转）真的被执行到。
  const built = new Set<string>();
  const end = playThrough(createHotSeat(RULES, SESSION, NAMES), (hs) => {
    const focus = focusOf(hs.game);
    if (focus.kind !== 'quarter') return hs;
    let next = hs;
    for (const seat of hs.game.seats) {
      if (seat.bankrupt) continue;
      const acts: Action[] = [];
      // 第 1 年 Q1：租厂房 + 建一条手工线
      if (hs.game.year === 1 && hs.game.quarter === 1 && !built.has(seat.id) && focus.group.group === 2) {
        acts.push({ type: 'rentFactory', seatId: seat.id, step: 6, factory: 'small' });
        acts.push({ type: 'buildLine', seatId: seat.id, step: 8, lineType: 'manual', product: 'P1' });
        built.add(seat.id);
      }
      // 没有生产资格就不能投产（第 13 步产品研发投资，在第 5 组）——
      // 开局 licenses 是空的，这一步不做的话后面 startProduction 会被 NO_LICENSE 拒掉，
      // 整局就一个产成品都不会有
      if (focus.group.group === 5 && !seat.licenses.includes('P1')) {
        acts.push({ type: 'investRnD', seatId: seat.id, step: 13, product: 'P1' });
      }
      // 每季：备料 + 投产
      if (focus.group.group === 2) {
        acts.push({ type: 'orderMaterial', seatId: seat.id, step: 5, material: 'R1', qty: 2 });
      }
      if (focus.group.group === 3 && seat.materials.R1 > 0 && seat.licenses.includes('P1')) {
        acts.push({ type: 'startProduction', seatId: seat.id, step: 10, units: 1, product: 'P1' });
      }
      // 有货就交
      if (focus.group.group === 4) {
        for (const o of seat.orders) {
          if (o.deliveredQuarter !== 0 || o.defaulted) continue;
          if (seat.finishedGoods[o.product] < o.qty) continue;
          if (o.isoRequired !== null && !seat.isoQualified.includes(o.isoRequired)) continue;
          acts.push({ type: 'deliverOrder', seatId: seat.id, step: 12, orderId: o.id });
        }
      }
      for (const a of acts) next = enqueue(next, a, `${a.type} ${seat.name}`);
    }
    return next;
  });

  assert.equal(end.game.phase, 'finished');
  // 真的生产过：日志里必须出现产成品入库与交货
  assert.ok(end.game.log.some((e) => e.account === '产成品'), '整局没有任何产成品事件，说明投产分支没被走到');
  assert.ok(end.game.log.some((e) => e.account === '销售收入'), '整局没有确认过收入');
  assert.ok(end.game.log.some((e) => e.account === '折旧'), '整局没有计提过折旧');
  for (const seat of end.game.seats) {
    const b = balanceSheet(seat, end.rules);
    assert.equal(b.totalAssetsFen, b.totalLiabilitiesAndEquityFen, `${seat.name} 终局不配平`);
    assert.equal(b.ownersEquityTotalFen, ownersEquity(seat));
  }
});

test('同一个 seed 两次热座推进结果完全相同', () => {
  const a = playThrough(createHotSeat(RULES, SESSION, NAMES));
  const b = playThrough(createHotSeat(RULES, SESSION, NAMES));
  assert.equal(a.game.log.length, b.game.log.length);
  assert.deepEqual(
    a.game.seats.map((s) => ownersEquity(s)),
    b.game.seats.map((s) => ownersEquity(s)),
  );
});
