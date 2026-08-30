// engine/money.ts —— 金额与精度
//
// ┌─────────────────────────────────────────────────────────────────────┐
// │ 全项目**仅此一处**允许舍入。别处出现舍入就是 bug。                   │
// └─────────────────────────────────────────────────────────────────────┘
//
// 为什么全部用整数、单位取「分」（1W = 100 分）：
//
// ① D10 的裁定优先级第 1 条是「不能凭空生钱」。浮点在六年 24 季的累加下会漂移到
//    1W 量级，而 1W 就是盘面上的一枚筹码 —— 报表当场对不平。
//    本机实测过两个经典陷阱：8.7 * 100 = 869.9999999999999（不是 870）。
//
// ② JS 的 Math.round 在负数半数上与会计口径相反：Math.round(-2.5) === -2，
//    而 S030 明写「利息取整 = 四舍五入」。贴息冲回、清算这些负数场景必然出现。
//    所以本文件自己实现「四舍五入、半数远离零」，不用 Math.round。
//
// ③ 以分计的 MAX_SAFE_INTEGER = 9×10^13 W，本游戏永不溢出。
//
// 命名约定：所有以分为单位的量，变量名以 Fen 结尾（由 ci.sh 抽查）。

/** 1W = 100 分。盘面上的最小筹码是 1W，取百分之一是为了给「半 W 单价」留余量 */
export const FEN_PER_W = 100;

/** 半个 W。单价公式会产出带半 W 的值（如 7.5W），总价必须是整 W */
const HALF_W_FEN = 50;

let strictChecks = true;

/** 批量跑局（cli --batch）时可关掉逐笔整数断言换速度；默认开 */
export function setStrictMoneyChecks(on: boolean): void {
  strictChecks = on;
}

export function assertIntFen(value: number, what: string): void {
  if (!strictChecks) return;
  if (!Number.isSafeInteger(value)) {
    throw new Error(`金额必须是安全整数（分）：${what} = ${value}`);
  }
}

/** W → 分。只在读配置、写字面数值时用 */
export function w(amountW: number): number {
  if (!Number.isSafeInteger(amountW)) {
    throw new Error(`w() 只接受整数 W，收到 ${amountW}；带半 W 的值请直接写分`);
  }
  return amountW * FEN_PER_W;
}

// ============================================================================
// 利率 —— 写成整数分子 / 分母，不用小数
// ============================================================================

/** 10% → {num:1, den:10}；25% → {num:1, den:4}；33% → {num:33, den:100} */
export type Rate = { readonly num: number; readonly den: number };

/** 约分用的最大公约数（欧几里得，纯整数） */
function gcd(a: number, b: number): number {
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
 */
export function toRate(decimalRate: number): Rate {
  const SCALE = 10000;
  const scaled = Math.round(decimalRate * SCALE);
  const g = gcd(scaled, SCALE);
  return { num: scaled / g, den: SCALE / g };
}

// ============================================================================
// 舍入 —— 本文件的核心，只有下面这一个函数真的做舍入
// ============================================================================

/**
 * 四舍五入到整数，**半数远离零**（会计口径）。
 * 与 Math.round 的区别只在负的半数上：本函数 (-5,2) → -3，Math.round(-2.5) → -2。
 *
 * @param numerator  被除数（整数）
 * @param denominator 除数（正整数）
 */
function divRoundHalfAwayFromZero(numerator: number, denominator: number): number {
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
 */
export function rateToWholeW(baseFen: number, rate: Rate): number {
  assertIntFen(baseFen, 'rateToWholeW.baseFen');
  return divRoundHalfAwayFromZero(baseFen * rate.num, rate.den * FEN_PER_W) * FEN_PER_W;
}

/**
 * 订单单价（分）。见 04 号文档 §2-4：
 *
 *     单价(产品 i, 市场 m, 年份 y) = 4.5 + 1.5·i + 0.5·m − 0.5·(y−2)     [W]
 *
 * 这个公式精确复现了源文件仅有的两个市场定价数据点（S027，第二年本地）：
 * P1 = 6.0W、P2 = 7.5W。以分为单位写成纯整数即下面三个系数。
 *
 * @param productIndex 1~4（P1~P4）
 * @param marketIndex  0~4（本地 → 国际）
 */
export function orderUnitPriceFen(productIndex: number, marketIndex: number, year: number): number {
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
 * 奇数量 × 半 W 单价时四舍五入到整 W —— 这是 07 号文档 T8① 的方案 (a)，
 * 与 rules.config.json 的 totalPriceMustBeInteger 一致。
 *
 * 交叉验证：S027 的订单登记表填的是「第二年 / 本地 / P1×2 → 12」「P2×2 → 15」，
 * 本函数给出 600×2=1200 分 = 12W、750×2=1500 分 = 15W，两个数据点都对上。
 */
export function orderTotalPrice(unitPriceFen: number, qty: number): number {
  assertIntFen(unitPriceFen, 'orderTotalPrice.unitPriceFen');
  if (!Number.isSafeInteger(qty) || qty <= 0) {
    throw new Error(`订单数量必须是正整数，收到 ${qty}`);
  }
  return divRoundHalfAwayFromZero(unitPriceFen * qty, FEN_PER_W) * FEN_PER_W;
}

// ============================================================================
// 显示 —— 只给 CLI 和测试用；界面层的格式化走 web/components/MoneyInput
// ============================================================================

/**
 * 分 → 「W」的字符串。纯整数运算，**不碰 toLocaleString / Intl**
 * （那两个的结果依赖运行时 ICU 数据，会破坏跨机器可复现）。
 */
export function fenToW(amountFen: number): string {
  const negative = amountFen < 0;
  const a = negative ? -amountFen : amountFen;
  const whole = Math.floor(a / FEN_PER_W);
  const remainder = a - whole * FEN_PER_W;
  const sign = negative ? '-' : '';
  if (remainder === 0) return `${sign}${whole}`;
  if (remainder === HALF_W_FEN) return `${sign}${whole}.5`;
  const padded = remainder < 10 ? `0${remainder}` : `${remainder}`;
  return `${sign}${whole}.${padded}`;
}
