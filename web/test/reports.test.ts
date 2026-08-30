// 报表的三档遮罩与判错 —— M3 验收第 3 条
//
// 「三张报表在『全手填判错』档下能逐格判错并指出差额，**判错标记同时有颜色和符号**（✗ 差 3W）」。
// 颜色进不了单元测试，但**差额和方向**可以，而它们恰恰是打印到黑白纸上还能读出来的那一半。

import test from 'node:test';
import assert from 'node:assert/strict';

import { balanceSheet, incomeStatement } from '../../engine/ledger.ts';
import { RULES } from '../../engine/rules.ts';
import { GOLDEN_SESSION } from '../../engine/session.ts';
import { replayGolden, type GoldenFile } from '../../engine/replay.ts';
import { readFileSync } from 'node:fs';
import {
  balanceSheetReport,
  incomeStatementReport,
  isEditable,
  judge,
  overheadReport,
  wrongCount,
} from '../reports/model.ts';

const golden = JSON.parse(
  readFileSync(new URL('../../docs/data/demo-year1.golden.json', import.meta.url), 'utf8'),
) as GoldenFile;

const report = replayGolden(golden, RULES, GOLDEN_SESSION);
const state = report.state;
const seat = state.seats[0];
if (seat === undefined) throw new Error('golden 里没有席位');

test('资产负债表的行与引擎算出来的完全一致', () => {
  const r = balanceSheetReport(seat, RULES);
  const b = balanceSheet(seat, RULES);
  const find = (key: string): number => r.rows.find((x) => x.key === key)?.fen ?? Number.NaN;
  assert.equal(find('cash'), b.cashFen);
  assert.equal(find('assets'), b.totalAssetsFen);
  assert.equal(find('liab_total'), b.liabilitiesTotalFen);
  assert.equal(find('eq_total'), b.ownersEquityTotalFen);
  // 恒等式：两侧合计必须相等，这是 D7 手填档要保住的第 6 个认知点
  assert.equal(find('assets'), find('le_total'));
});

test('利润表的十行与引擎算出来的完全一致', () => {
  const r = incomeStatementReport(state, seat.id, 1, RULES);
  const p = incomeStatement(state, seat.id, 1, RULES);
  const find = (key: string): number => r.rows.find((x) => x.key === key)?.fen ?? Number.NaN;
  assert.equal(find('revenue'), p.salesRevenueFen);
  assert.equal(find('gross'), p.grossProfitFen);
  assert.equal(find('dep'), p.depreciationFen);
  assert.equal(find('financial'), p.financialExpenseFen);
  assert.equal(find('net'), p.netProfitFen);
  // 示范局第一年：收入 22 − 直接成本 8 − 费用区 31 = −17W
  assert.equal(find('net'), -1700);
});

test('三档遮罩：auto 一个都不填，keyFields 只填关键行，manual 除小标题外全填', () => {
  const r = balanceSheetReport(seat, RULES);
  const countEditable = (mode: 'auto' | 'keyFields' | 'manual'): number =>
    r.rows.filter((row) => isEditable(row, mode)).length;

  assert.equal(countEditable('auto'), 0);
  assert.ok(countEditable('keyFields') > 0);
  assert.ok(countEditable('manual') > countEditable('keyFields'), 'manual 档要填的格必须比 keyFields 多');

  // 小标题行任何档都不填
  const sections = r.rows.filter((row) => row.kind === 'section');
  assert.ok(sections.length > 0);
  for (const s of sections) {
    assert.equal(isEditable(s, 'manual'), false, `小标题「${s.label}」不该要求填数`);
  }
});

test('判错给出方向与差额，而不是只说「不对」', () => {
  // 打印到黑白纸上时，能读出来的只有符号和这个数字（R6）
  assert.deepEqual(judge(null, 5300), { kind: 'empty' });
  assert.deepEqual(judge(5300, 5300), { kind: 'ok' });
  assert.deepEqual(judge(5600, 5300), { kind: 'wrong', diffFen: 300 }, '多填 3W 要给 +300 分');
  assert.deepEqual(judge(5000, 5300), { kind: 'wrong', diffFen: -300 }, '少填 3W 要给 −300 分');
});

test('空着交卷不算全对 —— 没填的格计入错数', () => {
  const r = incomeStatementReport(state, seat.id, 1, RULES);
  const editableCount = r.rows.filter((row) => isEditable(row, 'manual')).length;
  assert.equal(wrongCount(r, 'manual', {}), editableCount, '一格没填就应当全部算错');
});

test('全部填对时错数为 0', () => {
  const r = incomeStatementReport(state, seat.id, 1, RULES);
  const answers: Record<string, number> = {};
  for (const row of r.rows) if (isEditable(row, 'manual')) answers[row.key] = row.fen;
  assert.equal(wrongCount(r, 'manual', answers), 0);
});

test('综合费用表不含折旧 / 利息 / 贴息 / 税金（D7 认知点 1~3）', () => {
  const r = overheadReport(state, seat.id, 1, RULES);
  const labels = r.rows.map((x) => x.label);
  assert.ok(!labels.includes('折旧'), '折旧在利润表单独一行，不算综合费用');
  assert.ok(!labels.includes('财务费用'), '利息和贴息走财务费用，不进综合费用表');
  assert.ok(!labels.includes('所得税'));
  // 盘面印「维修费」，报表印「设备维护费」—— 这条用词漂移由 rules 的 mapping 统一
  assert.ok(labels.includes('设备维护费'), `综合费用表应当用报表口径的行名，实为 ${labels.join('、')}`);
});

test('可展开的行都带科目，展开时才有流水可看', () => {
  const r = balanceSheetReport(seat, RULES);
  const drillable = r.rows.filter((x) => x.account !== undefined);
  assert.ok(drillable.length > 5, '至少要有几行能点开看流水（D7「点开某一行」）');
  for (const row of drillable) {
    assert.notEqual(row.kind, 'section', '小标题不该可展开');
  }
});
