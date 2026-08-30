// 盘面格位表 —— M4 验收第 1 条：**94 个格位与 01 号文档逐项对得上**
//
//     财务 22 / 生产 30 / 物流 18 / 营销 11 / 费用 13 = 94
//
// 分区计数只是最外层的一道。真正容易出错的是坐标：94 个格子里有一个差半格、
// 或者两个叠在一起，**任何别的测试都看不出来，只有肉眼能看出来** ——
// 而肉眼要等到有人真的打开页面。所以这里把「不重叠、不越界、格名不重复」也钉死。

import test from 'node:test';
import assert from 'node:assert/strict';

import { EXPENSE_ACCOUNTS, ISOS, MARKETS, MATERIALS, PRODUCTS } from '../../engine/structure.ts';
import {
  BOARD_CELLS,
  EXPECTED_CELL_COUNT,
  TOTAL_CELLS,
  ZONES,
  cellById,
  cellsOfZone,
  centerOf,
  factoryOfSlot,
  type BoardCell,
} from '../board/board-layout.ts';

test('总数 94，且各分区与 01 号文档逐项相等', () => {
  assert.equal(BOARD_CELLS.length, TOTAL_CELLS);
  let sum = 0;
  for (const [zone, expected] of Object.entries(EXPECTED_CELL_COUNT)) {
    const actual = cellsOfZone(zone as BoardCell['zone']).length;
    assert.equal(actual, expected, `${zone} 应有 ${expected} 格，实为 ${actual}`);
    sum += expected;
  }
  assert.equal(sum, TOTAL_CELLS);
});

test('格位 id 唯一 —— 重复 id 会让取值和动画都指向错的格子', () => {
  const ids = BOARD_CELLS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, `有重复 id：${ids.filter((v, i) => ids.indexOf(v) !== i).join('、')}`);
});

test('每个格子都落在自己分区的框里', () => {
  for (const cell of BOARD_CELLS) {
    const box = ZONES.find((z) => z.zone === cell.zone);
    assert.ok(box !== undefined, `${cell.id} 的分区 ${cell.zone} 没有定义框`);
    assert.ok(cell.x >= box.x - 0.01, `${cell.id} 左边越出 ${cell.zone}`);
    assert.ok(cell.y >= box.y - 0.01, `${cell.id} 上边越出 ${cell.zone}`);
    assert.ok(cell.x + cell.w <= box.x + box.w + 0.01, `${cell.id} 右边越出 ${cell.zone}（到 ${cell.x + cell.w}）`);
    assert.ok(cell.y + cell.h <= box.y + box.h + 0.01, `${cell.id} 下边越出 ${cell.zone}（到 ${cell.y + cell.h}）`);
  }
});

test('分区之间不重叠', () => {
  for (let i = 0; i < ZONES.length; i++) {
    for (let j = i + 1; j < ZONES.length; j++) {
      const a = ZONES[i];
      const b = ZONES[j];
      assert.ok(a !== undefined && b !== undefined);
      const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      assert.ok(!overlap, `${a.zone} 与 ${b.zone} 的框重叠了`);
    }
  }
});

test('格子两两不重叠 —— 半格的偏移只有肉眼看得出来，所以让机器看', () => {
  const bad: string[] = [];
  for (let i = 0; i < BOARD_CELLS.length; i++) {
    for (let j = i + 1; j < BOARD_CELLS.length; j++) {
      const a = BOARD_CELLS[i];
      const b = BOARD_CELLS[j];
      if (a === undefined || b === undefined) continue;
      const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      if (overlap) bad.push(`${a.id} × ${b.id}`);
    }
  }
  assert.deepEqual(bad, [], `这些格子叠在一起了：${bad.join('、')}`);
});

test('尺寸都是正的，且整张盘在 0~100 之内', () => {
  for (const c of BOARD_CELLS) {
    assert.ok(c.w > 0 && c.h > 0, `${c.id} 的宽高不是正数`);
    assert.ok(c.x >= 0 && c.y >= 0, `${c.id} 的坐标为负`);
    assert.ok(c.x + c.w <= 100.01, `${c.id} 超出右边界`);
    assert.ok(c.y + c.h <= 100.01, `${c.id} 超出下边界`);
  }
});

test('财务中心：现金库 1 + 应收 4 + 应付 4 + 长贷 5 + 短贷 4 + 其他贷款 4', () => {
  const kinds = cellsOfZone('财务中心').map((c) => c.kind);
  const count = (k: string): number => kinds.filter((x) => x === k).length;
  assert.equal(count('cash'), 1);
  assert.equal(count('receivable'), 4);
  assert.equal(count('payable'), 4);
  assert.equal(count('loanLong'), 5, '长贷是 FY1~FY5 五格（S032）');
  assert.equal(count('loanShort'), 4);
  // 「其他贷款」盘面上有、PPT 全程未使用，D6 把它启用为破产三级台阶的第二级
  assert.equal(count('loanOther'), 4);
});

test('生产中心：10 个线位 × 3 格（生产线 / 标识 / 净值）', () => {
  const zone = cellsOfZone('生产中心');
  assert.equal(zone.length, 30);
  for (let n = 1; n <= 10; n++) {
    assert.ok(cellById(`line-${n}`) !== null, `缺线位 ${n} 的生产线格`);
    assert.ok(cellById(`tag-${n}`) !== null, `缺线位 ${n} 的标识格`);
    assert.ok(cellById(`netvalue-${n}`) !== null, `缺线位 ${n} 的净值格`);
  }
  // 大厂房 6 条（1–6）、小厂房 4 条（7–10），产线上限 10 条
  assert.equal(factoryOfSlot(1), 'large');
  assert.equal(factoryOfSlot(6), 'large');
  assert.equal(factoryOfSlot(7), 'small');
  assert.equal(factoryOfSlot(10), 'small');
});

test('一个线位的三格竖排对齐，且大小厂房之间有更宽的缝', () => {
  for (let n = 1; n <= 10; n++) {
    const line = cellById(`line-${n}`);
    const tag = cellById(`tag-${n}`);
    const nv = cellById(`netvalue-${n}`);
    assert.ok(line !== null && tag !== null && nv !== null);
    assert.equal(line.x, tag.x, `线位 ${n} 的标识格没对齐`);
    assert.equal(line.x, nv.x, `线位 ${n} 的净值格没对齐`);
    assert.ok(tag.y > line.y && nv.y > tag.y, `线位 ${n} 的三格顺序不对`);
  }
  const slot6 = cellById('line-6');
  const slot7 = cellById('line-7');
  const slot1 = cellById('line-1');
  const slot2 = cellById('line-2');
  assert.ok(slot1 !== null && slot2 !== null && slot6 !== null && slot7 !== null);
  const normalGap = slot2.x - (slot1.x + slot1.w);
  const factoryGap = slot7.x - (slot6.x + slot6.w);
  assert.ok(factoryGap > normalGap * 2, '大小厂房之间应当有一道明显更宽的缝');
});

test('物流中心：库房 8 + 在途 2 + 订单 8，且**只有 R3/R4 有在途格**', () => {
  const zone = cellsOfZone('物流中心');
  assert.equal(zone.length, 18);
  const transit = zone.filter((c) => c.kind === 'materialTransit');
  assert.deepEqual(transit.map((c) => c.key), ['R3', 'R4'], 'R1/R2 提前 1 季不需要在途格（02 §3.3）');
  for (const m of MATERIALS) {
    assert.ok(cellById(`mat-wh-${m}`) !== null);
    assert.ok(cellById(`mat-order-${m}`) !== null);
  }
  for (const p of PRODUCTS) {
    assert.ok(cellById(`prod-wh-${p}`) !== null);
    assert.ok(cellById(`prod-order-${p}`) !== null);
  }
});

test('在途格横坐标对齐各自的库房 —— 位置本身就是规则的一部分', () => {
  for (const m of ['R3', 'R4'] as const) {
    const wh = cellById(`mat-wh-${m}`);
    const tr = cellById(`mat-transit-${m}`);
    assert.ok(wh !== null && tr !== null);
    assert.equal(tr.x, wh.x, `${m} 的在途格没有对齐它的库房`);
  }
});

test('营销与规划中心：市场准入 5（由内向外）+ 生产资格 4 + ISO 2', () => {
  const zone = cellsOfZone('营销与规划中心');
  assert.equal(zone.length, 11);
  const markets = zone.filter((c) => c.kind === 'market');
  // 「由内向外」不是排版偏好 —— 它同时是订货会选单的遍历顺序（04 §2-5）
  assert.deepEqual(markets.map((c) => c.key), [...MARKETS]);
  // 由内向外 = 从上往下，y 递增
  for (let i = 1; i < markets.length; i++) {
    const prev = markets[i - 1];
    const cur = markets[i];
    assert.ok(prev !== undefined && cur !== undefined);
    assert.ok(cur.y > prev.y, '市场准入应当按由内向外从上往下排');
  }
  assert.deepEqual(zone.filter((c) => c.kind === 'license').map((c) => c.key), [...PRODUCTS]);
  assert.deepEqual(zone.filter((c) => c.kind === 'iso').map((c) => c.key), [...ISOS]);
});

test('费用区 13 格，格名用**盘面上的字**而不是报表上的字', () => {
  const zone = cellsOfZone('费用区');
  assert.equal(zone.length, 13);
  const names = zone.map((c) => c.key);
  // 盘面印「维修费」，综合费用表印「设备维护费」—— D8 举的那个漂移例子，
  // 两个词各有各的正确位置，盘面这边必须是前者
  assert.ok(names.includes('维修费'), '费用区应当用盘面用词「维修费」');
  assert.ok(!names.includes('设备维护费'), '「设备维护费」是报表用词，不该出现在盘面上');
  assert.ok(names.includes('折旧'), '12 个费用格 + 1 个折旧格 = 13');
  // 与引擎的 ExpenseAccountId 完全一致：少一个格子就有一笔费用无处可放，
  // 多一个格子就有一格永远是空的
  assert.deepEqual([...names].sort(), [...EXPENSE_ACCOUNTS].sort());
});

test('centerOf 给出格心，供动画算飞行轨迹', () => {
  const cash = cellById('cash');
  assert.ok(cash !== null);
  const c = centerOf(cash);
  assert.equal(c.x, cash.x + cash.w / 2);
  assert.equal(c.y, cash.y + cash.h / 2);
});
