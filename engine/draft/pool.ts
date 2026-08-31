// engine/draft/pool.ts —— 订单池生成（04 号文档 §2-4）
//
// 每个**已解锁**市场、每种产品放 N 张订单，N = 参赛队数。
// 这样保证平均每队能拿到一张，但抢手的格子必然有人空手 —— 这正是广告费竞价存在的意义。
//
// 「已解锁」看的是广告费投放表（image18）的年份闸：
//   第二年 本地+区域 · 第三年 +国内 · 第四年 +亚洲 · 第五~六年 全部五个
// 注意这是**两道闸**：市场要该年份已解锁（本文件管这一道），
// 而某支队伍能不能在这个格子选单，还要看它买没买到准入资格（meeting.ts 管那一道）。
//
// 单价由公式算（money.orderUnitPriceFen），总价取整（money.orderTotalPrice）。
// 数量 / 账期 / 交货期 / ISO 要求按市场档位抽取，**全部走注入的 rngState**，
// 同一个种子两次生成逐字节相同。

import { orderTotalPrice, orderUnitPriceFen } from '../money.ts';
import { chance, nextInt, type RngState } from '../rng.ts';
import type { Rules } from '../rules.ts';
import { MARKETS, MARKET_INDEX, PRODUCTS, PRODUCT_INDEX } from '../structure.ts';
import type { IsoId, MarketId, Order, ProductId } from '../types.ts';

/** 一格 = 一个「市场 × 产品」，也是广告费投放表（image18）的一格 */
export type Cell = { readonly market: MarketId; readonly product: ProductId };

/** 某一年的订单池：按格分组，格内是这一格可选的订单卡 */
export type OrderPool = {
  readonly year: number;
  readonly cells: readonly { readonly cell: Cell; readonly orders: readonly Order[] }[];
};

/** 该年份广告表允许投放的市场 —— 订单池只在这些市场铺卡 */
export function unlockedMarkets(year: number, rules: Rules): readonly MarketId[] {
  return MARKETS.filter((m) => year >= rules.markets[m].adUnlockYear);
}

/** 按格遍历的顺序：市场由内向外 × 产品 P1→P4。这个顺序同时是选单的遍历顺序（04 §2-5） */
export function cellsOf(year: number, rules: Rules): readonly Cell[] {
  const out: Cell[] = [];
  for (const market of unlockedMarkets(year, rules)) {
    for (const product of PRODUCTS) out.push({ market, product });
  }
  return out;
}

/**
 * 生成某一年的订单池。
 *
 * @param nextId 实体 id 的起点；返回值里给出用掉之后的下一个 id
 */
export function buildOrderPool(
  year: number,
  teamCount: number,
  rules: Rules,
  rngState: RngState,
  nextId: number,
): { pool: OrderPool; rngState: RngState; nextEntityId: number } {
  let rng = rngState;
  let id = nextId;
  const cells: { cell: Cell; orders: Order[] }[] = [];

  for (const cell of cellsOf(year, rules)) {
    const spec = cardSpec(cell.market);
    const unitPriceFen = orderUnitPriceFen(PRODUCT_INDEX[cell.product], MARKET_INDEX[cell.market], year);
    const orders: Order[] = [];

    for (let n = 0; n < teamCount; n++) {
      // 抽取顺序固定：数量 → 账期 → 交货期 → ISO。改动顺序会改变整条随机流。
      const [qty, r1] = nextInt(rng, spec.qtyMin, spec.qtyMax);
      const [term, r2] = nextInt(r1, spec.termMin, spec.termMax);
      const [deadline, r3] = nextInt(r2, spec.deadlineMin, spec.deadlineMax);
      const [needsIso, r4] = spec.isoOptions.length === 0 ? [false, r3] : chance(r3, spec.isoRate);
      let iso: IsoId | null = null;
      let r5 = r4;
      if (needsIso && spec.isoOptions.length > 0) {
        const [pick, r6] = nextInt(r5, 0, spec.isoOptions.length - 1);
        iso = spec.isoOptions[pick] ?? null;
        r5 = r6;
      }
      rng = r5;

      orders.push({
        id,
        year,
        market: cell.market,
        product: cell.product,
        qty,
        totalPriceFen: orderTotalPrice(unitPriceFen, qty),
        deliveryDeadlineQuarter: deadline,
        paymentTermQuarters: term,
        isoRequired: iso,
        deliveredQuarter: 0,
        defaulted: false,
      });
      id += 1;
    }
    cells.push({ cell, orders });
  }

  return { pool: { year, cells }, rngState: rng, nextEntityId: id };
}

// ============================================================================
// 各市场的卡面档位（04 §2-4 的订单卡构成表）
// ============================================================================
//
// | 市场 | 单张数量 | 账期  | 最晚交货期 | ISO 要求              |
// | 本地 | 1–2 个   | 1Q   | 4Q        | 无                    |
// | 区域 | 2–3 个   | 1–2Q | 4Q        | 无                    |
// | 国内 | 2–4 个   | 2Q   | 3–4Q      | 1/4 要 ISO9000        |
// | 亚洲 | 3–5 个   | 2–3Q | 3–4Q      | 1/4 要 9000 或 14000  |
// | 国际 | 4–6 个   | 3–4Q | 2–4Q      | 1/3 要 ISO14000       |
//
// 设计逻辑：越外圈的市场 → 量更大、价更高，但账期更长、交货期更紧、可能要 ISO。
// 高收益对应高现金占用和高违约风险，这样「要不要开拓国际市场」才是个真决策。
//
// ⚖️ 裁定：亚洲市场的「9000 **或** 14000」在卡面上落成**其中一张具体的证**（随机二选一），
//    而不是「有任意一张即可」。理由：订单卡是实体卡片，上面印的是一个具体要求；
//    而且「二选一即可」会让 ISO14000 在亚洲市场完全失去意义（谁都先考便宜的 9000）。
//    ISO 期数本来就是 04 §2-6 的补设，这条一并按补设处理，可改。

export type CardSpec = {
  qtyMin: number;
  qtyMax: number;
  termMin: number;
  termMax: number;
  deadlineMin: number;
  deadlineMax: number;
  isoOptions: readonly IsoId[];
  isoRate: { num: number; den: number };
};

/**
 * 一个市场的卡面档位。
 *
 * ⚠️ 导出是给**说给模型听的话**用的（`server/llm/prompt.ts`）：那边要把这张表
 *    原样讲给 AI 席位听，而 D8 的纪律是「规则数字一律从引擎里取，不许抄第二遍」。
 *    抄一遍的后果不是写错，是**过期** —— 改了这里而 prompt 里还是旧的，
 *    模型会按一套不存在的规则做决策，且没有任何报错。
 */
export function cardSpec(market: MarketId): CardSpec {
  if (market === 'local') {
    return { qtyMin: 1, qtyMax: 2, termMin: 1, termMax: 1, deadlineMin: 4, deadlineMax: 4, isoOptions: [], isoRate: { num: 0, den: 1 } };
  }
  if (market === 'regional') {
    return { qtyMin: 2, qtyMax: 3, termMin: 1, termMax: 2, deadlineMin: 4, deadlineMax: 4, isoOptions: [], isoRate: { num: 0, den: 1 } };
  }
  if (market === 'domestic') {
    return { qtyMin: 2, qtyMax: 4, termMin: 2, termMax: 2, deadlineMin: 3, deadlineMax: 4, isoOptions: ['ISO9000'], isoRate: { num: 1, den: 4 } };
  }
  if (market === 'asian') {
    return { qtyMin: 3, qtyMax: 5, termMin: 2, termMax: 3, deadlineMin: 3, deadlineMax: 4, isoOptions: ['ISO9000', 'ISO14000'], isoRate: { num: 1, den: 4 } };
  }
  return { qtyMin: 4, qtyMax: 6, termMin: 3, termMax: 4, deadlineMin: 2, deadlineMax: 4, isoOptions: ['ISO14000'], isoRate: { num: 1, den: 3 } };
}
