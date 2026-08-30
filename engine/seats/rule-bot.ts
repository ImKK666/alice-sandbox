// engine/seats/rule-bot.ts —— 规则机器人
//
// D11-3：v1 只有它。理由是 D9 给 LLM 的三条价值在 v1 都站不住 ——
//   ① 单人测全功能：RuleBot 严格更优（确定、免费、瞬时，而且它就是 golden CI 那条路径）
//   ② 填空席位：实体沙盘的做法本来就是队少就少开公司
//   ③ 对抗深度：课堂上有 6 支真人队伍，真人就是对手
// 而且它同时是 M7 里 LLM 超时/校验失败时的 fallback 路径 ——
// **先把兜底写完再写主路径**，永远不会出现「LLM 挂了就没得玩」的中间状态。
//
// 策略不追求最优，只求「像个认真但不老练的学生」：
//   · 第一年是建设年 —— 租大厂房、把线建起来、把 P1/P2 研发出来、Q4 开始砸市场开拓费
//   · 之后每年按未交付订单倒推产能与备料，能交就交，现金紧了先贴现再借短贷
//   · 广告费按「能做的产品 × 已准入的市场」摊，不冒进
//
// **不用任何随机** —— 决策完全是观测的纯函数。这样批量跑局的差异只来自订单池，
// 数值平衡的信号不会被机器人自己的抖动淹没。

import type { Advisor, Bid, TrialFeedback, YearPlan } from './advisor.ts';
import type { PickPreference } from '../draft/meeting.ts';
import { fenToW, orderUnitPriceFen, w } from '../money.ts';
import type { Observation, SelfView } from '../redact.ts';
import type { Rules } from '../rules.ts';
import type { StepMeta } from '../steps/kit.ts';
import { ISOS, MARKETS, MARKET_INDEX, MATERIALS, PRODUCTS, PRODUCT_INDEX } from '../structure.ts';
import type { Action, AdSpend, IsoId, MarketId, ProductId } from '../types.ts';

// ============================================================================
// 局势读数
// ============================================================================

/** 还欠客户多少个（按产品）：未交货、未作废的订单数量合计 */
function unmetDemand(self: SelfView): { readonly [K in ProductId]: number } {
  const need: Record<string, number> = { P1: 0, P2: 0, P3: 0, P4: 0 };
  for (const o of self.orders) {
    if (o.deliveredQuarter !== 0 || o.defaulted) continue;
    need[o.product] = (need[o.product] ?? 0) + o.qty;
  }
  return need as { readonly [K in ProductId]: number };
}

/** 手上已经有多少个（产成品 + 在制品） */
function onHand(self: SelfView): { readonly [K in ProductId]: number } {
  const have: Record<string, number> = { ...self.finishedGoods };
  for (const line of self.lines) {
    if (line.inProgress !== null) have[line.inProgress.product] = (have[line.inProgress.product] ?? 0) + 1;
  }
  return have as { readonly [K in ProductId]: number };
}

/** 还差多少个没着落 */
function shortfall(self: SelfView): { readonly [K in ProductId]: number } {
  const need = unmetDemand(self);
  const have = onHand(self);
  const out: Record<string, number> = {};
  for (const p of PRODUCTS) out[p] = Math.max(0, need[p] - have[p]);
  return out as { readonly [K in ProductId]: number };
}

/** 缺口最大、且已经有生产资格的产品 */
function neediestProduct(self: SelfView, exclude: readonly ProductId[] = []): ProductId | null {
  const gap = shortfall(self);
  let best: ProductId | null = null;
  for (const p of PRODUCTS) {
    if (!self.licenses.includes(p)) continue;
    if (exclude.includes(p)) continue;
    if (gap[p] <= 0) continue;
    if (best === null || gap[p] > gap[best]) best = p;
  }
  return best;
}

function idleLines(self: SelfView): SelfView['lines'] {
  return self.lines.filter((l) => l.built && l.inProgress === null);
}

function factoryCapacity(self: SelfView, rules: Rules): number {
  let cap = 0;
  for (const f of self.factories) cap += rules.factories[f.type].lineCapacity;
  return Math.min(cap, rules.maxLineSlots);
}

/** 已有 + 在建的原料（颗） */
function materialPipeline(self: SelfView, material: string): number {
  let total = (self.materials as Record<string, number>)[material] ?? 0;
  for (const o of self.materialOrders) if (o.material === material) total += o.qty;
  return total;
}

// ============================================================================
// 年度规划
// ============================================================================

function planYear(obs: Observation, rules: Rules): YearPlan {
  const self = obs.self;
  const year = obs.year;

  // 下一个还没开拓完的市场（由内向外）
  let nextMarket: MarketId | null = null;
  for (const m of MARKETS) {
    if (rules.markets[m].phasesRequired === 0) continue;
    if (self.marketPhases[m] < rules.markets[m].phasesRequired) {
      nextMarket = m;
      break;
    }
  }
  // 下一张还没考完的 ISO
  let nextIso: IsoId | null = null;
  for (const i of ISOS) {
    if (self.isoPhases[i] < rules.iso.phasesRequired[i]) {
      nextIso = i;
      break;
    }
  }

  if (year === 1) {
    // 建设年：借一笔长贷把线建起来，把 P1/P2 的资格拿到手
    return {
      longLoanW: 20,
      targetLineCount: 3,
      preferredLine: 'automatic',
      focusProducts: ['P1', 'P2'],
      developMarket: nextMarket,
      investIso: nextIso,
      adBudgetW: 0,
    };
  }

  // 一年的硬扣（D6：这游戏的信息结构是「成本确定、收入不确定」，成本侧可以精确预知）
  let fixedCost = 0;
  for (const line of self.lines) fixedCost += rules.lines[line.type].maintenancePerYearFen;
  for (const f of self.factories) if (!f.owned) fixedCost += rules.factories[f.type].rentPerYearFen;
  fixedCost += rules.global.adminFeePerQuarterFen * rules.global.quartersPerYear;

  // 主推哪些产品 —— **最多两个，而且要周转得过来**。
  //
  // 高端产品看起来更赚（P4 单价 11W vs P1 6W），但 02 §七 的产品阶梯是拿**时间和资金**换的：
  // P4 要 4 颗 R4、而 R3/R4 的提前期是 2 季，单位占用资金是 P1 的 2.5 倍。
  // 调试时踩过一次：把广告全押在单价最高的格子上，机器人第三年抢到 5 个 P4，
  // 料钱付不出、货造不完，四张单全违约，从此再也没缓过来。
  // 所以按「一年产能的直接成本能不能压在现金的一半以内」筛。
  const licensed = PRODUCTS.filter((p) => self.licenses.includes(p));
  const workingCapital = Math.max(self.cashFen, w(20));
  const affordable = licensed.filter(
    (p) => rules.products[p].directCostFen * rules.global.quartersPerYear <= workingCapital,
  );
  const focus = (affordable.length > 0 ? affordable : licensed.length > 0 ? licensed : ['P1' as ProductId]).slice(0, 2);

  // 产能目标 —— **跟着卖得掉的量走，不是跟着厂房容量走**。
  //
  // 一条自动线一年吃 2W 维护 + 2W 折旧，只有真的排上产、交得出货才回本。
  // 调试时把目标顶到厂房容量（6 条），结果是 11W 维护 + 11W 折旧 + 举债利息压上来，
  // 现金转负 → 自动清算把产成品卖掉 → 交不出货 → 违约罚款 → 更负，四年就死透。
  // 所以按「手上未交付的订单量 + 一点余量」倒推，宁可产能略紧也不空养产线。
  let pendingUnits = 0;
  for (const o of self.orders) if (o.deliveredQuarter === 0 && !o.defaulted) pendingUnits += o.qty;
  const wantLines = Math.ceil(pendingUnits / 2) + 1;
  const targetLineCount = Math.max(2, Math.min(wantLines, factoryCapacity(self, rules), 4));

  // 广告预算：不投广告就一格都选不到单（04 §2-5 的参选门槛是该格广告费 ≥ 1W），
  // 没订单就没收入，没收入现金更少 —— 这是最典型的死亡螺旋。所以广告是必须支出。
  // 至少要能在两三个格子里各排上号，否则一年只抢得到一张单，撑不起固定成本
  const adBudgetW = Math.max(6, Math.min(12, Math.floor(self.priorYearEquityFen / w(8))));

  // 借钱：既要填坑也要买产能，但**杠杆要留余地**。
  // 规则允许借到上年权益的 3 倍（S030），可利息是每年年初硬扣的，
  // 借满 3 倍等于把 30% 的权益变成年度固定成本 —— 一年不顺就翻不了身。
  // 这里只用到 1.5 倍，把另一半额度留作应急空间。
  const linesToAdd = Math.max(0, targetLineCount - self.lines.length);
  const buildCost = linesToAdd * rules.lines[('automatic' as const)].purchaseCostFen;
  const wantCash = buildCost + fixedCost + w(adBudgetW);
  const gap = wantCash - self.cashFen;
  const prudentCeiling = Math.floor((self.priorYearEquityFen * 3) / 2);
  const headroom = Math.max(0, prudentCeiling - self.liabilitiesFen);
  const canBorrow = Math.max(0, Math.min(gap, headroom));
  const borrowW = canBorrow < rules.loans.minAmountFen ? 0 : Math.floor(canBorrow / w(10)) * 10;

  return {
    longLoanW: borrowW,
    targetLineCount,
    // 自动线的资本效率最好：10W 买 1Q 周期，柔性线要 15W 才多买一个「免费转产」，
    // 而机器人本来就很少转产。
    preferredLine: 'automatic',
    focusProducts: focus,
    developMarket: nextMarket,
    investIso: nextIso,
    adBudgetW,
  };
}

// ============================================================================
// 订货会出价
// ============================================================================

function bid(obs: Observation, plan: YearPlan, rules: Rules, trial: TrialFeedback | null): Bid {
  const self = obs.self;
  // 能投的格 = 本年度广告表已解锁 ∩ 自己已拿到准入资格
  const markets = obs.unlockedMarkets.filter((m) => self.marketAccess.includes(m));
  const products = plan.focusProducts.length > 0 ? plan.focusProducts : ['P1' as ProductId];

  const cells: { market: MarketId; product: ProductId }[] = [];
  for (const m of markets) for (const p of products) cells.push({ market: m, product: p });

  // 单价高的格子优先 —— 越外圈、越高端越贵（04 §2-4 的三个方向）
  cells.sort(
    (a, b) =>
      orderUnitPriceFen(PRODUCT_INDEX[b.product], MARKET_INDEX[b.market], obs.year) -
      orderUnitPriceFen(PRODUCT_INDEX[a.product], MARKET_INDEX[a.market], obs.year),
  );

  const budgetFen = w(plan.adBudgetW);
  const ads: AdSpend[] = [];
  if (cells.length > 0 && budgetFen >= rules.orderMeeting.minAdSpendToParticipateFen) {
    // **集中投放，不要摊薄**。选单顺序是按格的广告费降序排的（04 §2-5），
    // 把 8W 摊到 8 个格子每格 1W，八个格子都排在别人后面；
    // 集中在 2~3 个格子上反而每格都能排到前面。少而准胜过多而薄。
    const focusCount = Math.max(1, Math.min(cells.length, Math.floor(plan.adBudgetW / 3)));
    const chosen = cells.slice(0, focusCount);
    const per = Math.floor(budgetFen / chosen.length / w(1)) * w(1);
    let left = budgetFen;
    for (let i = 0; i < chosen.length; i++) {
      const cell = chosen[i];
      if (cell === undefined) continue;
      const isLast = i === chosen.length - 1;
      const amount = isLast ? Math.floor(left / w(1)) * w(1) : Math.min(per, left);
      if (amount >= rules.orderMeeting.minAdSpendToParticipateFen) {
        ads.push({ market: cell.market, product: cell.product, amountFen: amount });
        left -= amount;
      }
    }
  }

  // 产能上限 —— S205/S206 的原话是「卖的单子多，产能高，但是费用也高……**量力而行**」。
  //
  // ⚠️ 关键是要按「**今年交得出来的**」算，不是按「一年能生产多少」算。
  //    02 §十 那条价值链决定了流水线的节拍：
  //      年初接单 → Q1 下料单 → Q2 到货付款 → Q2 投产 → Q3 季初下线 → Q3 交货
  //    所以第 q 季投产、生产周期 c 的批次要在 q+c 季初才下线，q+c ≤ 4 才赶得上年内交货。
  //    最早能投产的是 Q2（料要一季才到），于是：
  //      1Q 线（自动/柔性/租赁）：Q2、Q3 两批赶得上 → 2 个
  //      2Q 线（超级手工线）    ：只有 Q2 那批赶得上 → 1 个
  //
  //    早期版本按「4 季 ÷ 生产周期」算，得数正好是这里的两倍 ——
  //    机器人于是每年都接下多一倍的单，年末成批违约。
  //    调试时看得很清楚：货是造出来了，但都卡在下一年 Q1 才下线。
  //    但**开局那一年之后就不止两批了** —— 上一年 Q4 投产的批次会在本年 Q1 季初下线，
  //    变成本年的期初存货。所以稳态下每条 1Q 线一年能交付 3 批（Q1 结转 + Q2 + Q3），
  //    手工线 1 批。再把手上现成的产成品加进来。
  let deliverable = 0;
  for (const line of self.lines) {
    if (!line.built) continue; // 还在安装的线今年指望不上
    const cycle = rules.lines[line.type].productionQuarters;
    deliverable += Math.max(0, Math.floor(rules.global.quartersPerYear / cycle) - 1);
  }
  for (const p of PRODUCTS) deliverable += self.finishedGoods[p];
  let pending = 0;
  for (const o of self.orders) if (o.deliveredQuarter === 0 && !o.defaulted) pending += o.qty;

  // 产能只是上限之一，**资金是另一个**：每个成品要先垫料钱和加工费（直接成本），
  // 而入库就要付款（S095）。接得下但垫不起，一样是违约。
  // 这条正是这个沙盘要教的东西 —— 订单不是越多越好，是「量力而行」（S205/S206）。
  const unitCost = Math.max(
    rules.products.P1.directCostFen,
    ...plan.focusProducts.map((p) => rules.products[p].directCostFen),
  );
  const fundable = Math.floor(Math.max(0, self.cashFen) / unitCost);
  const capacity = Math.max(1, Math.min(deliverable - pending, fundable));

  // 试探轮看到有格子没卖完，说明不抢手 —— 保底价放低一点、单张也敢接大的。
  // 这就是两轮制对规则机器人的价值：不需要博弈推理也能用上试探轮的信息。
  const relaxed = trial !== null && trial.heat.some((h) => h.unsold > 0);

  const prefs: PickPreference = {
    qtyWeight: 10,
    termPenalty: 8,
    deadlineWeight: 4,
    minUnitPriceFen: relaxed ? rules.products.P1.directCostFen : rules.products.P1.directCostFen + w(1),
    maxQty: Math.max(1, Math.min(3, capacity)),
    maxTotalQty: Math.max(1, capacity),
    acceptUnqualifiedIso: false,
  };

  return { ads, prefs };
}

// ============================================================================
// 战术执行
// ============================================================================

function act(obs: Observation, plan: YearPlan, meta: StepMeta, rules: Rules): readonly Action[] {
  const self = obs.self;
  const seatId = self.seatId;
  const at = (type: Action['type'], extra: Partial<Action> = {}): Action =>
    ({ type, seatId, step: meta.step, ...extra }) as Action;

  // ---------------- 年初
  if (meta.phase === 'yearStart') {
    if (meta.step === 8 && plan.longLoanW > 0) {
      return [at('applyLongTermLoan', { amount: plan.longLoanW, termYears: rules.loans.longTermMaxTermYears })];
    }
    return [];
  }

  if (meta.phase === 'yearEnd') return [];

  // ---------------- 季度
  switch (meta.step) {
    case 3: {
      // 申请短期贷款：现金见底才借，且要借得起
      const need = rules.global.adminFeePerQuarterFen * 4;
      if (self.cashFen >= need) return [];
      const headroom = self.priorYearEquityFen * rules.loans.creditLimitMultiplier - self.liabilitiesFen;
      if (headroom < rules.loans.minAmountFen) return [];
      const amountW = Math.min(20, Math.floor(headroom / w(10)) * 10);
      return amountW > 0 ? [at('applyShortTermLoan', { amount: amountW })] : [];
    }

    case 5: {
      // 下原料订单：按缺口备料，扣掉已经在库和在途的。
      //
      // 备料要**提前**：R1/R2 的提前期是 1 季、R3/R4 是 2 季，加上生产周期和账期，
      // 从下单到收现最短也要 3 个季度（02 §十）。所以只要这个产品在主推名单里，
      // 哪怕资格还没到手也照备 —— 早期版本要求「已有资格或研发已投满」才备料，
      // 结果第一年 Q1 什么都不订，等资格到手时料还在路上，赠单直接违约。
      const gap = shortfall(self);
      const wanted: Record<string, number> = {};
      for (const p of PRODUCTS) {
        if (gap[p] <= 0) continue;
        const reachable = self.licenses.includes(p) || plan.focusProducts.includes(p);
        if (!reachable) continue;
        for (const item of rules.products[p].bom) {
          wanted[item.material] = (wanted[item.material] ?? 0) + item.qty * gap[p];
        }
      }
      // 只订**付得起**的：下单不付钱，但入库要给钱（S095 三个感叹号）。
      // 订多了到货那一季付不出来，现金直接为负，接着就是清算 → 卖产成品 → 更交不出货的死循环。
      let budget = self.cashFen - rules.global.adminFeePerQuarterFen * 2;
      const out: Action[] = [];
      for (const material of MATERIALS) {
        const short = (wanted[material] ?? 0) - materialPipeline(self, material);
        if (short <= 0) continue;
        const unit = rules.materials[material].unitPriceFen;
        const affordableQty = Math.min(short, Math.max(0, Math.floor(budget / unit)));
        if (affordableQty <= 0) continue;
        budget -= affordableQty * unit;
        out.push(at('orderMaterial', { material, qty: affordableQty }));
      }
      return out;
    }

    case 6: {
      // 没有厂房就先租一个大的：租 5W/年比买 40W 省现金，第一年现金优先（示范局也是这么选的）
      if (self.factories.length > 0) return [];
      return [at('rentFactory', { factory: 'large' })];
    }

    case 8: {
      const out: Action[] = [];
      // ① 先把在建的续上 —— 停在半截既占线位又不能生产，是纯亏
      for (const line of self.lines) {
        if (line.built) continue;
        if (line.installPaidPhases >= line.installTotalPhases) continue;
        out.push(at('buildLine', { lineType: line.type, lineId: line.id }));
      }
      // ② 柔性线转产是免费的，跟着缺口走
      for (const line of self.lines) {
        if (!line.built || line.inProgress !== null) continue;
        if (rules.lines[line.type].changeoverCostFen !== 0) continue;
        const want = neediestProduct(self);
        if (want !== null && line.product !== want) {
          out.push(at('changeoverLine', { lineType: line.type, lineId: line.id, to: want }));
        }
      }
      // ③ 产能不够就补线，可以**同时开几条** ——
      //    早期版本要求「没有在建的线才开新线」，而自动线要装 2 季、柔性线 3 季，
      //    一年下来只能建成 2 条，赠单的 P2×2 根本凑不齐。示范局第一年同时开了四条线。
      const reserve = rules.global.adminFeePerQuarterFen * 4;
      let budget = self.cashFen - reserve;
      let count = self.lines.length;
      const capacity = factoryCapacity(self, rules);
      const tags = plan.focusProducts.length > 0 ? plan.focusProducts : (['P1'] as readonly ProductId[]);

      while (count < plan.targetLineCount && count < capacity) {
        // 手上一条建成的线都没有时，优先选无安装期的（付清即用），先把产能开起来
        const hasUsable = self.lines.some((l) => l.built) || out.some((a) => a.type === 'buildLine' && a.lineId === undefined);
        const type = hasUsable ? plan.preferredLine : 'manual';
        const cost = rules.lines[type].installmentPerQuarterFen;
        if (budget < cost) break;
        budget -= cost;
        const tag = neediestProduct(self) ?? tags[count % tags.length] ?? 'P1';
        out.push(at('buildLine', { lineType: type, product: tag }));
        count += 1;
      }
      return out;
    }

    case 10: {
      // 投产：每条空闲线出一个，只做还有缺口的产品
      const out: Action[] = [];
      const planned: Record<string, number> = { P1: 0, P2: 0, P3: 0, P4: 0 };
      const gap = shortfall(self);
      const stock: Record<string, number> = { ...(self.materials as Record<string, number>) };

      for (const line of idleLines(self)) {
        const tag = line.product;
        if (tag === null || !self.licenses.includes(tag)) continue;
        if ((planned[tag] ?? 0) >= gap[tag]) continue;
        // 料够不够
        let enough = true;
        for (const item of rules.products[tag].bom) {
          if ((stock[item.material] ?? 0) < item.qty) enough = false;
        }
        if (!enough) continue;
        for (const item of rules.products[tag].bom) {
          stock[item.material] = (stock[item.material] ?? 0) - item.qty;
        }
        planned[tag] = (planned[tag] ?? 0) + 1;
        out.push(at('startProduction', { lineId: line.id, product: tag, units: 1 }));
      }
      return out;
    }

    case 12: {
      // 交货：能交就交，先交最晚交货期最近的
      const deliverable = self.orders
        .filter((o) => o.deliveredQuarter === 0 && !o.defaulted)
        .filter((o) => o.isoRequired === null || self.isoQualified.includes(o.isoRequired))
        .slice()
        .sort((a, b) => a.deliveryDeadlineQuarter - b.deliveryDeadlineQuarter || a.id - b.id);

      const stock: Record<string, number> = { ...(self.finishedGoods as Record<string, number>) };
      const out: Action[] = [];
      for (const o of deliverable) {
        if ((stock[o.product] ?? 0) < o.qty) continue;
        stock[o.product] = (stock[o.product] ?? 0) - o.qty;
        out.push(at('deliverOrder', { orderId: o.id }));
      }
      return out;
    }

    case 13: {
      // 研发：**只投主推的产品**。早期版本把 PRODUCTS 整个跟在后面兜底，
      // 结果机器人把 P3(3W) + P4(4W) 也研发完了，拿到资格却永远周转不动那些料，
      // 白花 7W 还把广告预算引到接不下来的格子上。
      // 主推的都做完了、且现金宽裕，才顺次往上开一个。
      const out: Action[] = [];
      let budget = self.cashFen - rules.global.adminFeePerQuarterFen * 2;
      const queue: ProductId[] = [...plan.focusProducts];
      const allDone = plan.focusProducts.every((p) => self.rndPhases[p] >= rules.products[p].devQuarters);
      if (allDone && self.cashFen > w(30)) {
        for (const p of PRODUCTS) {
          if (self.rndPhases[p] < rules.products[p].devQuarters) {
            queue.push(p);
            break;
          }
        }
      }
      for (const p of queue) {
        if (out.length >= 2) break;
        if (out.some((a) => a.product === p)) continue;
        if (self.rndPhases[p] >= rules.products[p].devQuarters) continue;
        const cost = rules.products[p].devCostPerQuarterFen;
        if (budget < cost) break;
        budget -= cost;
        out.push(at('investRnD', { product: p }));
      }
      return out;
    }

    case 15: {
      // 仅第四季：市场开拓 + ISO
      if (obs.quarter !== rules.marketDevelopment.onlyInQuarter) return [];
      const out: Action[] = [];
      let budget = self.cashFen - rules.global.adminFeePerQuarterFen;
      if (plan.developMarket !== null && budget >= rules.marketDevelopment.costPerPhaseFen) {
        budget -= rules.marketDevelopment.costPerPhaseFen;
        out.push(at('developMarket', { market: plan.developMarket }));
      }
      if (plan.investIso !== null && budget >= rules.iso.costPerPhaseFen) {
        out.push(at('investISO', { iso: plan.investIso }));
      }
      return out;
    }

    case 19: {
      // 应收款贴现：只在现金不够付本季硬扣时用。贴一笔就亏 10%，不到万不得已不碰。
      const need = rules.global.adminFeePerQuarterFen;
      if (self.cashFen >= need) return [];
      const total = self.receivablesFen.reduce((a, b) => a + b, 0);
      if (total <= 0) return [];
      const wantFen = Math.min(total, Math.max(w(10), need - self.cashFen));
      const faceW = Math.floor(wantFen / w(1));
      return faceW > 0 ? [at('discountReceivable', { faceValue: faceW })] : [];
    }

    default:
      return [];
  }
}

// ============================================================================

export function createRuleBot(name: string): Advisor {
  return { kind: 'rulebot', name, planYear, bid, act };
}

/** 调试用：把一份年度规划打印成一行 */
export function describePlan(plan: YearPlan): string {
  return (
    `贷${plan.longLoanW}W · 线→${plan.targetLineCount}(${plan.preferredLine}) · ` +
    `主推${plan.focusProducts.join('/')} · 开拓${plan.developMarket ?? '无'} · ` +
    `${plan.investIso ?? '无ISO'} · 广告${fenToW(w(plan.adBudgetW))}W`
  );
}
