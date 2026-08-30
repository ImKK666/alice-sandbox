// money.ts 的单元测试 —— M1 验收标准第 7 条
//
// 三件事必须钉死：
//   ① Math.round(-2.5) === -2 与会计口径相反，本引擎必须给 -3
//   ② 8.7 * 100 = 869.9999999999999，所以金额一律整数分
//   ③ 全部单价 × 数量的组合零精度损失，且总价永远是整 W

import test from 'node:test';
import assert from 'node:assert/strict';

import { FEN_PER_W, fenToW, orderTotalPrice, orderUnitPriceFen, rateToWholeW, toRate, w } from '../money.ts';
import { MARKETS, MARKET_INDEX, PRODUCTS, PRODUCT_INDEX } from '../structure.ts';
import { RULES } from '../rules.ts';

test('浮点陷阱确实存在（这就是全部用整数分的理由）', () => {
  assert.notEqual(8.7 * 100, 870);
  assert.equal(Math.round(-2.5), -2, 'JS 的 Math.round 在负的半数上与会计口径相反');
});

test('rateToWholeW 四舍五入、半数远离零', () => {
  const one = { num: 1, den: 1 };
  assert.equal(rateToWholeW(w(-2) - 50, one), w(-3), '-2.5W 应舍成 -3W，而不是 Math.round 的 -2');
  assert.equal(rateToWholeW(w(2) + 50, one), w(3), '2.5W 应舍成 3W');
  assert.equal(rateToWholeW(w(2) + 49, one), w(2));
  assert.equal(rateToWholeW(w(-2) - 49, one), w(-2));
  assert.equal(rateToWholeW(0, one), 0);
});

test('rateToWholeW 复现源文件里的每一个利息数据点', () => {
  // S030 / 05 §2.2⑤：长贷 10W × 10% = 1W
  assert.equal(rateToWholeW(w(10), RULES.loans.longTermRate), w(1));
  // S151：贴 10W，1W 的贴息
  assert.equal(rateToWholeW(w(10), RULES.receivables.discountRate), w(1));
  // 短贷 20W × 5% = 1W
  assert.equal(rateToWholeW(w(20), RULES.loans.shortTermRate), w(1));
  // 04 §2-2：赠单② 16W 违约罚 20% = 3.2W → 3W
  assert.equal(rateToWholeW(w(16), RULES.penalties.orderDefaultRate), w(3));
  // S030 例题：56W 长贷的年息 5.6W → 6W
  assert.equal(rateToWholeW(w(56), RULES.loans.longTermRate), w(6));
});

test('toRate 把配置里的小数利率精确转成整数分子分母', () => {
  assert.deepEqual(toRate(0.1), { num: 1, den: 10 });
  assert.deepEqual(toRate(0.25), { num: 1, den: 4 });
  assert.deepEqual(toRate(0.05), { num: 1, den: 20 });
  assert.deepEqual(toRate(0.2), { num: 1, den: 5 });
  assert.deepEqual(toRate(0.33), { num: 33, den: 100 });
  assert.deepEqual(toRate(0.9), { num: 9, den: 10 });
});

test('单价公式复现 S027 仅有的两个市场定价数据点', () => {
  // 04 §2-4：第二年本地 P1 = 6.0W、P2 = 7.5W
  assert.equal(orderUnitPriceFen(1, 0, 2), w(6));
  assert.equal(orderUnitPriceFen(2, 0, 2), w(7) + 50);
});

test('订单总价复现 S027 订单登记表的两行（P1×2 = 12、P2×2 = 15）', () => {
  // 04 §1-6 查实 S027 那两行是「第二年的填表示例」。它们同时校验了单价公式与总价取整，
  // 而 03 号文档只核对到单价那一层 —— 这两个总价是本轮新增的独立数据点。
  assert.equal(orderTotalPrice(orderUnitPriceFen(1, 0, 2), 2), w(12));
  assert.equal(orderTotalPrice(orderUnitPriceFen(2, 0, 2), 2), w(15));
});

test('全部年份 × 市场 × 产品 × 数量的组合：总价永远是整 W，零精度损失', () => {
  let combos = 0;
  for (let year = 2; year <= RULES.global.years; year++) {
    for (const market of MARKETS) {
      for (const product of PRODUCTS) {
        const unit = orderUnitPriceFen(PRODUCT_INDEX[product], MARKET_INDEX[market], year);
        assert.ok(Number.isSafeInteger(unit), `${year}/${market}/${product} 单价不是整数分`);
        assert.equal(unit % 50, 0, '单价必须是半 W 的整数倍');
        assert.ok(unit > RULES.products[product].directCostFen, `${year}/${market}/${product} 单价跌破直接成本`);
        for (let qty = 1; qty <= 6; qty++) {
          const total = orderTotalPrice(unit, qty);
          assert.equal(total % FEN_PER_W, 0, `${year}/${market}/${product}×${qty} 总价不是整 W`);
          // 与十进制口径比对：误差不得超过半个 W（就是取整那一下）
          const decimal = (unit / FEN_PER_W) * qty;
          assert.ok(Math.abs(total / FEN_PER_W - decimal) <= 0.5);
          combos += 1;
        }
      }
    }
  }
  assert.ok(combos >= 480, `组合数 ${combos} 少于 480`);
});

test('最差情况（第六年本地 P1）仍有毛利，不会出现必亏的订单', () => {
  const unit = orderUnitPriceFen(1, 0, 6);
  assert.equal(unit, w(4));
  assert.equal(RULES.products.P1.directCostFen, w(2));
});

test('fenToW 不依赖 Intl / toLocaleString', () => {
  assert.equal(fenToW(w(6)), '6');
  assert.equal(fenToW(w(7) + 50), '7.5');
  assert.equal(fenToW(-w(17)), '-17');
  assert.equal(fenToW(0), '0');
  assert.equal(fenToW(-50), '-0.5');
});

test('w() 拒绝带小数的 W，逼迫调用方直接写分', () => {
  assert.throws(() => w(1.5));
});
