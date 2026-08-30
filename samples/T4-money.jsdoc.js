// @ts-check
// samples/T4-money.jsdoc.js —— 07 号文档 T4 的语言选型样本
//
// ┌───────────────────────────────────────────────────────────────────────────┐
// │ 怎么用这份样本                                                             │
// │                                                                           │
// │ 07 号文档 T4 的建议是：「把 money.ts 用 TS 和 JSDoc 各写一遍，             │
// │ 你自己读五分钟，选读着不难受的那个。这比任何论证都可靠。」                  │
// │                                                                           │
// │ TS 版就是正在跑的那份：engine/money.ts                                     │
// │ 本文件是同一批函数的 JSDoc-JS 版，逻辑一行不差。                            │
// │                                                                           │
// │ 并排读五分钟，然后告诉我选哪个。默认继续用 TS（引擎已经按 TS 写完了，       │
// │ 换成 JSDoc 是机械转换，不是重写）。                                        │
// │                                                                           │
// │ 校验这份 JS 的类型（与 tsc --noEmit 等效的检查）：                          │
// │   ./node_modules/.bin/tsc --noEmit --allowJs --checkJs --strict \          │
// │       --target es2023 --module nodenext samples/T4-money.jsdoc.js          │
// └───────────────────────────────────────────────────────────────────────────┘
//
// 两版的实质差别只有三处：
//   ① 类型标注从 `x: number` 挪进 /** @param {number} x */ 注释
//   ② 类型别名从 `export type Rate = {...}` 变成 /** @typedef {{...}} Rate */
//   ③ **JSDoc 版的类型诚实地就是注释** —— 不会让人误以为运行时有保护。
//      而事实上 TS 也没有：`as any` 一路畅通，Node 的 type-stripping 运行时不做任何检查。
//
// 代价是泛型写起来啰嗦 —— 但这个引擎几乎没有泛型（全仓库只有 deepFreeze 一个）。

/** 1W = 100 分。盘面上的最小筹码是 1W，取百分之一是为了给「半 W 单价」留余量 */
export const FEN_PER_W = 100;

/** 半个 W。单价公式会产出带半 W 的值（如 7.5W），总价必须是整 W */
const HALF_W_FEN = 50;

/**
 * 利率写成整数分子 / 分母，不用小数。
 * 10% → {num:1, den:10}；25% → {num:1, den:4}；33% → {num:33, den:100}
 * @typedef {{ num: number, den: number }} Rate
 */

/**
 * 约分用的最大公约数（欧几里得，纯整数）
 * @param {number} a
 * @param {number} b
 * @returns {number}
 */
function gcd(a, b) {
  let x = a < 0 ? -a : a;
  let y = b < 0 ? -b : b;
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0 ? 1 : x;
}

/**
 * 把配置文件里的小数利率（0.10 / 0.25 / 0.33）转成整数分子分母。
 *
 * 这是**唯一**允许小数进入引擎的入口，且立刻被消灭：
 * 先放大 10000 倍取整（0.10*10000 在浮点下是 1000.0000000000001，取整后精确），
 * 再用最大公约数约分。之后引擎内部再也见不到小数。
 *
 * @param {number} decimalRate
 * @returns {Rate}
 */
export function toRate(decimalRate) {
  const SCALE = 10000;
  const scaled = Math.round(decimalRate * SCALE);
  const g = gcd(scaled, SCALE);
  return { num: scaled / g, den: SCALE / g };
}

/**
 * 四舍五入到整数，**半数远离零**（会计口径）。
 * 与 Math.round 的区别只在负的半数上：本函数 (-5,2) → -3，Math.round(-2.5) → -2。
 *
 * @param {number} numerator 被除数（整数）
 * @param {number} denominator 除数（正整数）
 * @returns {number}
 */
function divRoundHalfAwayFromZero(numerator, denominator) {
  const negative = numerator < 0;
  const a = negative ? -numerator : numerator;
  const q = Math.floor(a / denominator);
  const remainder = a - q * denominator;
  const rounded = remainder * 2 >= denominator ? q + 1 : q;
  return negative ? -rounded : rounded;
}

/**
 * 按利率计算并**舍到整 W** —— 利息 / 贴息 / 所得税 / 违约罚金全走这里。
 * 依据 S030「利息计算四舍五入」，且盘面最小筹码是 1W，结果必须是整 W。
 *
 * 例：长贷 10W × 10% → 1W；违约罚款 16W × 20% = 3.2W → 3W。
 *
 * @param {number} baseFen 基数（分）
 * @param {Rate} rate
 * @returns {number} 分
 */
export function rateToWholeW(baseFen, rate) {
  return divRoundHalfAwayFromZero(baseFen * rate.num, rate.den * FEN_PER_W) * FEN_PER_W;
}

/**
 * 订单单价（分）。见 04 号文档 §2-4：
 *
 *     单价(产品 i, 市场 m, 年份 y) = 4.5 + 1.5·i + 0.5·m − 0.5·(y−2)     [W]
 *
 * @param {number} productIndex 1~4（P1~P4）
 * @param {number} marketIndex 0~4（本地 → 国际）
 * @param {number} year
 * @returns {number} 分
 */
export function orderUnitPriceFen(productIndex, marketIndex, year) {
  const BASE_FEN = 450;
  const PER_PRODUCT_FEN = 150;
  const PER_MARKET_FEN = HALF_W_FEN;
  const PER_YEAR_DECAY_FEN = HALF_W_FEN;
  return (
    BASE_FEN +
    PER_PRODUCT_FEN * productIndex +
    PER_MARKET_FEN * marketIndex -
    PER_YEAR_DECAY_FEN * (year - 2)
  );
}

/**
 * 订单总价（分）。**单价可带半 W，总价必须是整 W**（03 号文档 §188）。
 *
 * 交叉验证：S027 的订单登记表填的是「第二年 / 本地 / P1×2 → 12」「P2×2 → 15」，
 * 本函数给出 600×2=1200 分 = 12W、750×2=1500 分 = 15W，两个数据点都对上。
 *
 * @param {number} unitPriceFen
 * @param {number} qty
 * @returns {number} 分
 */
export function orderTotalPrice(unitPriceFen, qty) {
  if (!Number.isSafeInteger(qty) || qty <= 0) {
    throw new Error(`订单数量必须是正整数，收到 ${qty}`);
  }
  return divRoundHalfAwayFromZero(unitPriceFen * qty, FEN_PER_W) * FEN_PER_W;
}
