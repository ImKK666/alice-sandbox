// 界面层的金额格式化与解析
//
// 引擎那边「全项目仅 money.ts 允许舍入」，界面这边「金额只在 components/money.ts 格式化」。
// 这两条纪律的接缝就在本文件测的这几个函数上：**解析失败要返回 null，不能悄悄舍入**。

import test from 'node:test';
import assert from 'node:assert/strict';

import { formatW, parseW, wToFen, wValue } from '../components/money.ts';

test('整数 W 不显示小数点', () => {
  assert.equal(formatW(7000), '70');
  assert.equal(formatW(0), '0');
  assert.equal(formatW(100), '1');
});

test('半 W 显示一位小数 —— 单价公式（03 §188）会产出 7.5', () => {
  assert.equal(formatW(750), '7.5');
  assert.equal(formatW(450), '4.5');
});

test('负数用 U+2212 减号，不用连字符（等宽对齐更好看）', () => {
  assert.equal(formatW(-1700), '−17');
  assert.equal(formatW(-750), '−7.5');
});

test('千分位自己插，不走 Intl —— 结果不能依赖运行时 ICU 数据', () => {
  assert.equal(formatW(123456 * 100), '123,456');
  assert.equal(formatW(1000 * 100), '1,000');
  assert.equal(formatW(999 * 100), '999');
  assert.equal(formatW(123456 * 100, { grouping: false }), '123456');
});

test('sign 选项给正数加 +（事件流水里要看出方向）', () => {
  assert.equal(formatW(500, { sign: true }), '+5');
  assert.equal(formatW(-500, { sign: true }), '−5');
  assert.equal(formatW(0, { sign: true }), '0');
});

test('parseW 接受整数、小数、千分位、各种减号', () => {
  assert.equal(parseW('70'), 7000);
  assert.equal(parseW('7.5'), 750);
  assert.equal(parseW('1,234'), 123400);
  assert.equal(parseW('−17'), -1700);
  assert.equal(parseW('-17'), -1700);
  assert.equal(parseW('  70  '), 7000);
});

test('parseW 对非法输入返回 null，而不是抛错或猜一个数', () => {
  assert.equal(parseW(''), null);
  assert.equal(parseW('abc'), null);
  assert.equal(parseW('7W'), null);
  assert.equal(parseW('-'), null);
  assert.equal(parseW('1.2.3'), null);
});

test('parseW 拒绝碎到分以下的输入，而不是悄悄舍入', () => {
  // 「悄悄舍入」正是 D10 裁定优先级第 1 条要防的那类静默出错：
  // 玩家以为填了 0.005W，引擎收到 0，账面就差了一笔说不清的钱
  assert.equal(parseW('0.005'), null);
  assert.equal(parseW('7.123'), null);
  assert.equal(parseW('0.01'), 1); // 一分是合法的最小单位
});

test('wToFen / wValue 与 formatW 往返一致', () => {
  for (const w of [0, 1, 7, 70, 1234, -17]) {
    assert.equal(wValue(wToFen(w)), w);
    assert.equal(parseW(formatW(wToFen(w))), wToFen(w));
  }
});
