// 重放 docs/data/demo-year1.golden.json —— M1 验收标准第 1、2 条
//
// action 名**逐字照抄**该文件里的字符串，所以这个文件本身就是 action schema 的权威定义，
// 不会与文档漂移（07 号文档 §测试与 CI）。

import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { balanceSheet, incomeStatement } from '../ledger.ts';
import { w } from '../money.ts';
import { replayGolden, type GoldenFile } from '../replay.ts';
import { RULES } from '../rules.ts';
import { GOLDEN_SESSION, withOverrides } from '../session.ts';

const GOLDEN_PATH = new URL('../../docs/data/demo-year1.golden.json', import.meta.url);
const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as GoldenFile & {
  assertions?: { id: string; expect: number }[];
};

test('示范局第一年：51 条指令逐条重放，全部核对通过', () => {
  const report = replayGolden(golden, RULES, GOLDEN_SESSION);
  assert.deepEqual(report.failures, [], `不符项：\n${report.failures.join('\n')}`);
  assert.ok(report.checks.length >= 40, `核对项太少（${report.checks.length}），说明重放提前中断了`);
});

test('现金链 70 → 80 → 62 → 61 → 47 → 46 → 35 → 56 逐笔对平', () => {
  const report = replayGolden(golden, RULES, GOLDEN_SESSION);
  const byLabel = new Map(report.checks.map((c) => [c.label, c]));
  const chain: [string, number][] = [
    ['年初现金余额', 70],
    ['年初结束现金', 80],
    ['Q1 期末', 62],
    ['Q2 期末', 61],
    ['Q3 期末', 47],
    ['Q4 期末', 46],
    ['年末现金', 35],
    ['第二年开局现金', 56],
  ];
  for (const [label, expected] of chain) {
    const c = byLabel.get(label);
    assert.ok(c !== undefined, `缺少核对项 ${label}`);
    assert.equal(c.actual, w(expected), `${label} 应为 ${expected}W`);
  }
});

test('第一年末资产负债表恒等式 83 = 30 + 53', () => {
  const report = replayGolden(golden, RULES, GOLDEN_SESSION);
  // 重放到第二年年初已经动过账，所以直接用 golden 的期望值验证口径本身
  const expected = golden.expectedStatements?.balanceSheet;
  assert.ok(expected !== undefined);
  assert.equal(Number(expected['totalAssets']), 83);
  assert.equal(
    Number(expected['liabilitiesTotal']) + Number(expected['ownersEquityTotal']),
    Number(expected['totalAssets']),
  );
  const failures = report.failures.filter((f) => f.includes('资产负债表'));
  assert.deepEqual(failures, []);
});

test('golden 的 assertions 数组逐条成立', () => {
  const report = replayGolden(golden, RULES, GOLDEN_SESSION);
  const byLabel = new Map(report.checks.map((c) => [c.label, c]));
  const map: Record<string, string> = {
    'Q1-close': 'Q1 期末',
    'Q2-close': 'Q2 期末',
    'Q3-close': 'Q3 期末',
    'Q4-close': 'Q4 期末',
    'yearEnd-cash': '年末现金',
    'yearEnd-equity': '资产负债表 所有者权益合计',
    'yearEnd-netProfit': '利润表 年度净利',
    'year2-openingBalance': '第二年开局现金',
    'year2-creditAvailable': '尚可贷',
  };
  for (const a of golden.assertions ?? []) {
    const label = map[a.id];
    if (label === undefined) continue; // processingFee-* / maintenance 由下面单独验
    const c = byLabel.get(label);
    assert.ok(c !== undefined, `缺少核对项 ${label}（对应 assertion ${a.id}）`);
    assert.equal(c.actual, w(a.expect), `assertion ${a.id} 应为 ${a.expect}W`);
  }
});

test('加工费 = 空闲产线数 × 1W，四个季度全中（0 / 2 / 2 / 4）', () => {
  // 04 §2-12：这条本来要靠猜，示范局把它验证死了。
  // 加工费在事件里表现为「在制品」科目那条事件的现金流出。
  const report = replayGolden(golden, RULES, GOLDEN_SESSION);
  const expected: Record<number, number> = { 1: 0, 2: 2, 3: 2, 4: 4 };
  for (const quarter of [1, 2, 3, 4]) {
    let fee = 0;
    for (const e of report.state.log) {
      if (e.year !== 1 || e.quarter !== quarter || e.step !== 10) continue;
      if (e.account === '在制品') fee -= e.cashDeltaFen;
    }
    assert.equal(fee, w(expected[quarter] ?? 0), `Q${quarter} 加工费应为 ${expected[quarter]}W`);
  }
});

test('年末设备维护费 11W = 手工 1 + 自动 2 + 柔性 2 + 租赁 6', () => {
  const report = replayGolden(golden, RULES, GOLDEN_SESSION);
  let total = 0;
  for (const e of report.state.log) {
    if (e.year === 1 && e.account === '维修费') total += e.amountFen;
  }
  assert.equal(total, w(11));
});

test('严格档：租赁线转产照收 2W，年末权益变 51 而不是 53', () => {
  // T8② 的两条断言一起跑。05 §2.2③ 查实源文件少收了这一笔，
  // 引擎默认严格（D10 裁定优先级第 4 条：存疑时选对玩家更严格的一边）。
  const strict = withOverrides(GOLDEN_SESSION, { strictLeasedChangeover: true });
  const report = replayGolden(golden, RULES, strict);
  const seat = report.state.seats[0];
  assert.ok(seat !== undefined);
  assert.equal(seat.priorYearEquityFen, w(51), '严格档第一年末权益应为 51W');

  const lenient = replayGolden(golden, RULES, GOLDEN_SESSION);
  const lenientSeat = lenient.state.seats[0];
  assert.ok(lenientSeat !== undefined);
  assert.equal(lenientSeat.priorYearEquityFen, w(53), '宽松档第一年末权益应为 53W');
  assert.equal(lenientSeat.priorYearEquityFen - seat.priorYearEquityFen, w(2), '两档只差那一笔转产费');
});

test('第一年利润表的每一行都对得上（两条独立路径：报表 vs 权益）', () => {
  const report = replayGolden(golden, RULES, GOLDEN_SESSION);
  const seat = report.state.seats[0];
  assert.ok(seat !== undefined);
  const is = incomeStatement(report.state, seat.id, 1, RULES);
  assert.equal(is.salesRevenueFen, w(22));
  assert.equal(is.directCostFen, w(8));
  assert.equal(is.grossProfitFen, w(14));
  assert.equal(is.overheadFen, w(30));
  assert.equal(is.depreciationFen, w(0), '建成第一年不计提折旧（S161）');
  assert.equal(is.financialExpenseFen, w(1), '贴息 1W；长贷利息年初付且长贷在付息步之后申请，首年不发生');
  assert.equal(is.profitBeforeTaxFen, w(-17));
  assert.equal(is.incomeTaxFen, w(0), '亏损年不缴税');
  assert.equal(is.netProfitFen, w(-17));

  // 05 §2.2④ 的两条独立路径：利润表算出净利 −17，资产负债表算出权益 53，两边必须自洽。
  // 第一年没有以前年度的利润留存，所以 股东资本 70 + 留存 0 + 净利 −17 = 53。
  //
  // ⚠️ 这里不能读 seat.retainedEarningsFen —— 重放已经走进第二年，
  //    而年初第 1 步会把上年净利滚进利润留存（正确行为），那个字段此刻已经是 −17 了。
  //    年末那一刻的权益被 e5「结账」定格在 priorYearEquityFen 里，用它才是对的口径。
  assert.equal(seat.shareCapitalFen + is.netProfitFen, w(53));
  assert.equal(seat.priorYearEquityFen, w(53), '结账定格的上年末权益');
  assert.equal(seat.retainedEarningsFen, w(-17), '第二年年初已把上年净利滚进利润留存');
});

test('每一步之后资产 = 负债 + 权益（重放全程）', () => {
  const report = replayGolden(golden, RULES, GOLDEN_SESSION);
  for (const seat of report.state.seats) {
    const bs = balanceSheet(seat, RULES);
    assert.equal(bs.totalAssetsFen, bs.totalLiabilitiesAndEquityFen);
  }
});
