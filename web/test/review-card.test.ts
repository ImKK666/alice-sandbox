// 年末复盘卡 —— M8
//
// 这张卡的全部说服力来自一件事：**它没有第二份计算**。每个数字都从科目流水来，
// 所以只要两条恒等式成立，卡上就不可能出现一个「另算的」数字：
//
//   期初现金 + Σ流入 − Σ流出 = 期末现金
//   期初权益 + 年度净利       = 期末权益
//
// 而它们不是这里现推的 —— 第一条是引擎不变量②的逐年切片，第二条是「权益只由损益变动」。
// 两条各在**六年整局 × 每个席位 × 每一年**上验一遍：整整 36 组，任何一处口径漂移都会红。
//
// 另外单独钉住 golden 第一年：净利 −17W 是 05 号文档逐笔对平过的数，
// 复盘卡的利润桥最后一行必须落在同一个数上，否则就是桥自己算了一遍。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { incomeStatement, ownersEquity } from '../../engine/ledger.ts';
import { RULES } from '../../engine/rules.ts';
import { replayGolden, type GoldenFile } from '../../engine/replay.ts';
import { playGame } from '../../engine/runner.ts';
import { createRuleBot } from '../../engine/seats/rule-bot.ts';
import { DEV_SESSION, GOLDEN_SESSION, withOverrides } from '../../engine/session.ts';
import type { GameState, Seat } from '../../engine/types.ts';
import { playedYears, reviewCard } from '../reports/review-card.ts';

// ---------------------------------------------------------------- 两份真实状态

const golden = JSON.parse(
  readFileSync(new URL('../../docs/data/demo-year1.golden.json', import.meta.url), 'utf8'),
) as GoldenFile;
const goldenState = replayGolden(golden, RULES, GOLDEN_SESSION).state;
const goldenSeat = goldenState.seats[0];
if (goldenSeat === undefined) throw new Error('golden 里没有席位');

// 六年整局：多年份、破产、清算、违约都在里面 —— 只用 golden 第一年测不到跨年那条路径
const NAMES = ['甲队', '乙队', '丙队'];
const fullSession = withOverrides(DEV_SESSION, { seed: '复盘卡', teamCount: NAMES.length });
const full = playGame(RULES, fullSession, NAMES.map((n) => createRuleBot(n)), NAMES);
const fullState: GameState = full.state;

/** 遍历整局的每个席位每一年，跑一遍断言 */
function forEachSeatYear(fn: (seat: Seat, year: number) => void): number {
  let n = 0;
  for (const seat of fullState.seats) {
    for (const year of playedYears(fullState, seat.id)) {
      fn(seat, year);
      n += 1;
    }
  }
  return n;
}

// ---------------------------------------------------------------- 两条恒等式

test('现金桥对得上：期初 + 流入 − 流出 = 期末（每席位每一年）', () => {
  const checked = forEachSeatYear((seat, year) => {
    const c = reviewCard(fullState, seat, year, RULES);
    assert.equal(
      c.openingCashFen + c.cashInFen - c.cashOutFen,
      c.closingCashFen,
      `${seat.name} 第 ${year} 年现金桥不平：${c.openingCashFen} + ${c.cashInFen} − ${c.cashOutFen} ≠ ${c.closingCashFen}`,
    );
  });
  // 三队 × 六年 = 18 是上限而不是实数：出局的队从那一年起就不再有流水，
  // 所以覆盖组数会少几组。这里只要求「确实跑了一大片」，具体数字由种子决定
  assert.ok(checked >= 12, `应当覆盖到每席位每一年，实际只跑了 ${checked} 组`);
});

test('权益桥对得上：期初权益 + 年度净利 = 期末权益（每席位每一年）', () => {
  forEachSeatYear((seat, year) => {
    const c = reviewCard(fullState, seat, year, RULES);
    assert.equal(
      c.openingEquityFen + c.netProfitFen,
      c.closingEquityFen,
      `${seat.name} 第 ${year} 年权益桥不平`,
    );
  });
});

test('最后一年的期末数与引擎自己算的一致 —— 复盘卡没有另起一套账', () => {
  // 这一条是前两条的锚：恒等式只保证卡内部自洽，
  // 与引擎对上才能排除「整条链一起偏了同一个数」
  for (const seat of fullState.seats) {
    const years = playedYears(fullState, seat.id);
    const last = years[years.length - 1];
    if (last === undefined) continue;
    const c = reviewCard(fullState, seat, last, RULES);
    assert.equal(c.closingCashFen, seat.cashFen, `${seat.name} 末年现金与引擎不符`);
    assert.equal(c.closingEquityFen, ownersEquity(seat), `${seat.name} 末年权益与引擎不符`);
  }
});

// ---------------------------------------------------------------- 利润桥

test('利润桥的加减项加起来正好是年度净利', () => {
  forEachSeatYear((seat, year) => {
    const c = reviewCard(fullState, seat, year, RULES);
    let sum = 0;
    for (const line of c.profit) {
      // 小计行是中途结果，重复计入就成了双倍
      if (line.kind === 'subtotal') continue;
      if (line.kind === 'close') {
        assert.equal(sum, line.fen, `${seat.name} 第 ${year} 年利润桥合不上净利`);
        continue;
      }
      sum += line.fen;
    }
  });
});

test('利润桥最后一行 === 利润表的年度净利（不是自己算的）', () => {
  forEachSeatYear((seat, year) => {
    const c = reviewCard(fullState, seat, year, RULES);
    const net = c.profit.find((l) => l.key === 'net')?.fen;
    assert.equal(net, incomeStatement(fullState, seat.id, year, RULES).netProfitFen);
    assert.equal(net, c.netProfitFen);
  });
});

test('golden 第一年：净利 −17W，与 05 号文档逐笔对平的数一致', () => {
  const c = reviewCard(goldenState, goldenSeat, 1, RULES);
  assert.equal(c.netProfitFen, -1700);
  assert.equal(c.profit.find((l) => l.key === 'net')?.fen, -1700);
  assert.equal(c.openingCashFen, 7000);

  // ⚠️ docs/README 结论 2 说的「第一年现金流 70 → 46 已逐笔对平」是**四个季度打完**的数，
  //    不是这一年的终点：年末第 2 步还要缴设备维护费 2+2+6+1 = 11W，落到 35W 才收工。
  //    复盘卡算的是**整年**，所以它必须是 35 而不是 46 —— 第一版这里写 46，被这条测试抓住。
  assert.equal(c.closingCashFen, 3500);
  assert.equal(c.openingCashFen - c.closingCashFen, 3500, '第一年净流出 35W');
});

// ---------------------------------------------------------------- 订单承诺

test('订单承诺与兑现：张数与金额各自都能对上', () => {
  forEachSeatYear((seat, year) => {
    const o = reviewCard(fullState, seat, year, RULES).orders;
    assert.equal(o.taken, o.delivered + o.missed, `${seat.name} 第 ${year} 年订单张数对不上`);
    assert.equal(o.takenFen, o.deliveredFen + o.missedFen, `${seat.name} 第 ${year} 年订单金额对不上`);
  });
});

test('「没交出去的」在整局里真的出现过 —— 否则这条诊断永远测不到', () => {
  let missed = 0;
  forEachSeatYear((seat, year) => {
    missed += reviewCard(fullState, seat, year, RULES).orders.missed;
  });
  assert.ok(missed > 0, '这个种子下应当有违约订单，否则换一个种子再测');
});

// ---------------------------------------------------------------- 现金最低点

test('现金最低点不高于期初与期末 —— 它是走势的最低处，不是端点', () => {
  forEachSeatYear((seat, year) => {
    const c = reviewCard(fullState, seat, year, RULES);
    if (c.lowPoint === null) return;
    assert.ok(
      c.lowPoint.cashFen <= c.closingCashFen,
      `${seat.name} 第 ${year} 年最低点 ${c.lowPoint.cashFen} 高于期末 ${c.closingCashFen}`,
    );
    assert.ok(c.lowPoint.cashFen <= c.openingCashFen + c.cashInFen, '最低点不可能高于期初加上全部流入');
  });
});

test('现金转负的年份会被记下来，且笔数与最低点同时为真', () => {
  let sawNegative = false;
  forEachSeatYear((seat, year) => {
    const low = reviewCard(fullState, seat, year, RULES).lowPoint;
    if (low === null) return;
    if (low.cashFen < 0) {
      sawNegative = true;
      assert.ok(low.negativeSteps > 0, '最低点是负的，转负笔数不可能是 0');
    } else {
      assert.equal(low.negativeSteps, 0, '最低点非负，就不该有任何一笔之后账上是负的');
    }
  });
  assert.ok(sawNegative, '这个种子下应当有队伍现金转负（破产率 56%），否则这条断言等于没跑');
});

// ---------------------------------------------------------------- 诊断

test('每一年都至少给得出一句话，且每句都带符号（黑白打印要读得出轻重）', () => {
  forEachSeatYear((seat, year) => {
    const f = reviewCard(fullState, seat, year, RULES).findings;
    assert.ok(f.length > 0, `${seat.name} 第 ${year} 年一句诊断都没有`);
    for (const one of f) {
      assert.ok(one.text.length > 0, '诊断不能是空句子');
      assert.ok(['good', 'warn', 'bad'].includes(one.severity));
    }
  });
});

test('诊断按 bad → warn → good 排序 —— 最狠的那条在最上面', () => {
  const rank = { bad: 0, warn: 1, good: 2 };
  forEachSeatYear((seat, year) => {
    const f = reviewCard(fullState, seat, year, RULES).findings;
    for (let i = 1; i < f.length; i++) {
      const prev = f[i - 1];
      const cur = f[i];
      if (prev === undefined || cur === undefined) continue;
      assert.ok(rank[prev.severity] <= rank[cur.severity], '诊断顺序错了');
    }
  });
});

test('现金诊断三选一：转负 / 撑不过一个季度 / 还算宽裕', () => {
  const CASH_KEYS = ['cashNegative', 'cashThin', 'cashLow'];
  forEachSeatYear((seat, year) => {
    const c = reviewCard(fullState, seat, year, RULES);
    const hit = c.findings.filter((x) => CASH_KEYS.includes(x.key));
    if (c.lowPoint === null) {
      assert.equal(hit.length, 0, '这一年没有现金流水，就不该有现金诊断');
      return;
    }
    assert.equal(hit.length, 1, `${seat.name} 第 ${year} 年的现金诊断出现了 ${hit.length} 条`);
    const key = hit[0]?.key;
    if (c.lowPoint.cashFen < 0) assert.equal(key, 'cashNegative');
    else assert.notEqual(key, 'cashNegative', '最低点非负却报了转负');
  });
});

test('诊断只重述卡上已有的数字 —— 违约那条的张数必须与订单统计一致', () => {
  forEachSeatYear((seat, year) => {
    const c = reviewCard(fullState, seat, year, RULES);
    const missed = c.findings.find((f) => f.key === 'ordersMissed');
    if (c.orders.missed > 0) {
      assert.ok(missed !== undefined, '有违约却没有那条诊断');
      assert.ok(missed.text.includes(String(c.orders.missed)), '诊断里的张数与统计对不上');
    } else {
      assert.equal(missed, undefined, '没有违约却报了违约');
    }
  });
});

// ---------------------------------------------------------------- 年份选择器

test('只列这个席位真正打过的年份', () => {
  for (const seat of fullState.seats) {
    const years = playedYears(fullState, seat.id);
    assert.ok(years.length > 0, `${seat.name} 一年都没打过？`);
    for (let i = 1; i < years.length; i++) {
      const prev = years[i - 1];
      const cur = years[i];
      if (prev === undefined || cur === undefined) continue;
      assert.ok(cur > prev, '年份必须升序且不重复');
    }
    assert.ok((years[years.length - 1] ?? 0) <= RULES.global.years);
  }
  // golden 文件的指令流不是「打完第一年就停」——它一直走到第 2 年年初结束
  //（广告投放、付长贷利息、再借 30W），所以选择器该有两年。
  // 这条钉住的是「年份来自流水本身」而不是「来自 state.year 猜一个范围」
  assert.deepEqual(playedYears(goldenState, goldenSeat.id), [1, 2]);
});

test('未结账的年份标成「进行中」，结过账的标「已结账」', () => {
  // golden 停在第一年年末结账后
  assert.equal(reviewCard(goldenState, goldenSeat, 1, RULES).closed, goldenSeat.booksClosedYear >= 1);
  for (const seat of fullState.seats) {
    for (const year of playedYears(fullState, seat.id)) {
      assert.equal(reviewCard(fullState, seat, year, RULES).closed, seat.booksClosedYear >= year);
    }
  }
});
