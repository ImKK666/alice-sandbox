// 事件 → 筹码飞行 —— M4 验收第 2、3、6 条
//
//   ② 播放第一年完整事件日志，筹码动画与 `demo-year1.golden.json` 的现金链一一对应
//   ③ 动画只演差不改状态
//   ⑥ 一季 22 步全演一遍 ≤ 20 秒
//
// 第 ② 条这里做成一条**恒等式**，而不是肉眼比对：
//
//     Σ(飞进现金库的筹码) − Σ(飞出现金库的筹码) === 该期间现金的实际变动
//
// 只要有一枚筹码飞错了方向、或者某一笔现金流动没被演出来，这条就会红。
// 它比「看起来对」强一个量级 —— 和引擎那条现金守恒不变量是同一种写法。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { eventsOf } from '../../engine/ledger.ts';
import { RULES } from '../../engine/rules.ts';
import { replayGolden, type GoldenFile } from '../../engine/replay.ts';
import { GOLDEN_SESSION } from '../../engine/session.ts';
import type { LedgerEvent, Seat } from '../../engine/types.ts';
import { DEFAULT_ANIMATION, durationOf } from '../board/animate.ts';
import { cellById } from '../board/board-layout.ts';
import { lineAtSlot } from '../board/board-values.ts';
import { cellIdFor, flightOf, flightsOf, litCellsOf } from '../board/routes.ts';

const golden = JSON.parse(
  readFileSync(new URL('../../docs/data/demo-year1.golden.json', import.meta.url), 'utf8'),
) as GoldenFile;

const state = replayGolden(golden, RULES, GOLDEN_SESSION).state;
const seat = state.seats[0];
if (seat === undefined) throw new Error('golden 里没有席位');

/** 线 id → 盘面线位号，与 Board.tsx 里那一份同源 */
function resolverFor(s: Seat): (lineId: number) => number | null {
  return (lineId) => {
    for (let slot = 1; slot <= 10; slot++) {
      if (lineAtSlot(s, slot)?.id === lineId) return slot;
    }
    return null;
  };
}
const resolveSlot = resolverFor(seat);

const YEAR1 = eventsOf(state, seat.id, 1);

test('第一年每一笔现金事件都定位得到格子 —— 没有一枚筹码不知道该往哪飞', () => {
  const cashEvents = YEAR1.filter((e) => e.cashDeltaFen !== 0);
  assert.ok(cashEvents.length > 30, `第一年应当有几十笔现金事件，实为 ${cashEvents.length}`);

  const lost: string[] = [];
  for (const e of cashEvents) {
    const f = flightOf(e, resolveSlot);
    if (f === null) {
      lost.push(`${e.seq} ${e.account} ${e.note}`);
      continue;
    }
    // 现金事件必有一端是现金库，另一端必须是真实存在的格子
    const hasCash = f.from?.id === 'cash' || f.to?.id === 'cash';
    assert.ok(hasCash, `第 ${e.seq} 号事件是现金事件，却没有一端连着现金库：${e.note}`);
    const other = f.from?.id === 'cash' ? f.to : f.from;
    if (other === null) lost.push(`${e.seq} ${e.account} ${e.note}`);
  }
  assert.deepEqual(lost, [], `这些现金事件飞不到具体格子：\n  ${lost.join('\n  ')}`);
});

test('★ 筹码流与现金链逐笔对平（M4 验收第 2 条）', () => {
  // Σ(飞进现金库) − Σ(飞出现金库) 必须等于第一年现金的实际变动。
  let intoCash = 0;
  let outOfCash = 0;
  for (const f of flightsOf(YEAR1, resolveSlot)) {
    if (f.to?.id === 'cash') intoCash += f.amountFen;
    if (f.from?.id === 'cash') outOfCash += f.amountFen;
  }
  const byFlights = intoCash - outOfCash;
  const byEvents = YEAR1.reduce((a, e) => a + e.cashDeltaFen, 0);

  assert.equal(byFlights, byEvents, '筹码演出来的现金变动与事件日志算出来的不一致');

  // 期初 70W → **第一年末 35W**，净变动 −35W。
  //
  // ⚠️ 别拿 golden 现金链的最后一个数（56）当第一年末：
  //    那条链是 70→80→62→61→47→46→35→56，**第 7 个数 35 才是第一年末**，
  //    56 已经是第二年年初的读数（广告 −8、长贷利息 −1、新借长贷 30W ⇒ 35−8−1+30 = 56）。
  //    这个坑值得留一句 —— 第一次写这条断言时我就按 56 算了，而恒等式那半边是对的，
  //    错的只有这个常数。
  assert.equal(byEvents, -3500, '示范局第一年现金净变动应为 −35W（70 → 35）');
  assert.equal(7000 + byEvents, 3500);
});

test('账面结转（不动现金）的方向：减少的一端是起点', () => {
  // 「原材料 −1W」→ 从原料库飞走；「产成品 +2W」→ 飞进产品库
  const transfers = YEAR1.filter((e) => e.cashDeltaFen === 0 && e.amountFen !== 0);
  assert.ok(transfers.length > 10, '第一年应当有不少账面结转');
  for (const e of transfers) {
    const f = flightOf(e, resolveSlot);
    if (f === null) continue;
    const own = cellById(cellIdForResolved(e) ?? '');
    if (own === null) continue;
    if (e.amountFen < 0) assert.equal(f.from?.id, own.id, `${e.note}：科目在减少，应当是起点`);
    else assert.equal(f.to?.id, own.id, `${e.note}：科目在增加，应当是终点`);
  }
});

/** 把 routes 内部的占位（line#3）解成真格位，测试里要用同一套规则 */
function cellIdForResolved(e: LedgerEvent): string | null {
  const raw = cellIdFor(e);
  if (raw === null) return null;
  const hash = raw.indexOf('#');
  if (hash < 0) return raw;
  const slot = resolveSlot(Number(raw.slice(hash + 1)));
  return slot === null ? null : `${raw.slice(0, hash)}-${slot}`;
}

test('零额事件不飞筹码 —— 资格换证是翻牌不是移钱', () => {
  const zero = YEAR1.filter((e) => e.cashDeltaFen === 0 && e.amountFen === 0);
  assert.ok(zero.length > 0, '第一年应当有资格到手 / 换证这类零额事件');
  for (const e of zero) {
    assert.equal(flightOf(e, resolveSlot), null, `${e.note} 不该飞筹码`);
  }
});

test('零额事件仍然会点亮它那一格 —— 翻牌要看得见', () => {
  const flip = YEAR1.filter((e) => e.amountFen === 0 && e.cashDeltaFen === 0 && e.account === '产品研发费');
  assert.ok(flip.length > 0);
  const lit = litCellsOf(flip, resolveSlot);
  assert.ok(lit.length > 0, '资格到手应当点亮费用区的产品研发费格');
});

test('借款画在最远的一格，还款画在最近的一格（S032 的盘面用法）', () => {
  const borrow: LedgerEvent = {
    seq: 1, year: 1, quarter: 0, phase: 'yearStart', step: 8, seatId: 'S1',
    account: '长期负债', amountFen: 1000, cashDeltaFen: 1000, cause: 'player', note: '借长贷 10W',
  };
  const repay: LedgerEvent = { ...borrow, cashDeltaFen: -1000, amountFen: -1000, note: '长贷到期还本' };
  assert.equal(flightOf(borrow, resolveSlot)?.from?.id, 'loan-long-5', '借入放最远格 FY5');
  assert.equal(flightOf(borrow, resolveSlot)?.to?.id, 'cash');
  assert.equal(flightOf(repay, resolveSlot)?.to?.id, 'loan-long-1', '还本从最近格 FY1 出');
  assert.equal(flightOf(repay, resolveSlot)?.from?.id, 'cash');
});

test('flightsOf 是事件列表的纯函数 —— 两次调用逐条相同，且不碰状态', () => {
  // M4 验收第 3 条「动画只演差不改状态」的可测部分：
  // 路由层是纯的，那么无论播到一半被 kill 多少次，状态都不可能被它改到
  const before = JSON.stringify(state);
  const a = flightsOf(YEAR1, resolveSlot).map((f) => `${f.seq}:${f.from?.id ?? '-'}→${f.to?.id ?? '-'}:${f.amountFen}`);
  const b = flightsOf(YEAR1, resolveSlot).map((f) => `${f.seq}:${f.from?.id ?? '-'}→${f.to?.id ?? '-'}:${f.amountFen}`);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(state), before, '算飞行不该动到状态的任何一个字节');
});

test('一季 22 步全演一遍 ≤ 20 秒，4× 速下 ≤ 5 秒（M4 验收第 6 条）', () => {
  // 取第一年里事件最多的那一季，按它算最坏情况
  let worst: readonly LedgerEvent[] = [];
  for (const q of [1, 2, 3, 4]) {
    const inQ = YEAR1.filter((e) => e.quarter === q);
    if (inQ.length > worst.length) worst = inQ;
  }
  assert.ok(worst.length > 0);
  const flights = flightsOf(worst, resolveSlot);
  const ms1x = durationOf(flights, DEFAULT_ANIMATION);
  const ms4x = durationOf(flights, { enabled: true, speed: 4 });

  assert.ok(ms1x <= 20000, `最忙的一季 1× 速要 ${ms1x}ms，超过 20 秒`);
  assert.ok(ms4x <= 5000, `4× 速要 ${ms4x}ms`);
  assert.equal(durationOf(flights, { enabled: false, speed: 1 }), 0, '关掉动画后时长应为 0');
});

test('关掉动画后一切照常，只是不演（动画是纯增强，M4 验收第 4 条）', () => {
  // 关掉动画不改变「哪些格子该被点亮」—— 高亮是信息，动画才是装饰
  const off = litCellsOf(YEAR1, resolveSlot);
  assert.ok(off.length > 0);
  assert.equal(durationOf(flightsOf(YEAR1, resolveSlot), { enabled: false, speed: 1 }), 0);
});

test('讲师修正的筹码带得出 cause，界面据此换颜色（C.6：权威靠透明维持）', () => {
  const adj: LedgerEvent = {
    seq: 99, year: 1, quarter: 1, phase: 'quarter', step: 5, seatId: 'S1',
    account: '其他', amountFen: -500, cashDeltaFen: 500, cause: 'instructor', note: '讲师修正：现金 +5W —— 判错了',
  };
  const f = flightOf(adj, resolveSlot);
  assert.ok(f !== null);
  assert.equal(f.cause, 'instructor');
  assert.equal(f.to?.id, 'cash', '给钱应当飞进现金库');
});
