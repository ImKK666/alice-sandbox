// server/llm/seat.ts —— AI 席位：把观测变成问题，把回答变成决策
//
// D9 定的职责边界，这里一个字不改：
//
//   planYear  年度规划   6 次/局   ← 接模型
//   bid       订货会出价 10 次/局  ← 接模型（一次调用同时产出选单偏好权重）
//   act       战术执行            ← **永远走规则**
//
// 合计 16 次/局。D11-3 已经论证过为什么选单不能交给模型：
// 蛇形轮次制一格轮 3~5 次、20 个格，单次订货会就是几十次调用、每次等 3~10 秒。
//
// ---------------------------------------------------------------------------
// ★ 这个文件的第一职责是**脱敏**（M7 验收第 7 条）
//
// 「prompt 里不含任何学生姓名/学号」。队名是学生自己在加入页填的，
// 「三班李伟组」这种写法很常见 —— 而它会跟着观测一路进 prompt。
//
// 所以观测在离开这个文件之前必须过两道：
//
//   ① `anonymize()` 把队名换成席位代号（自己是 SELF，别家是 S2/S3…）
//   ② `brief()` **不是**把观测原样序列化，而是逐字段投影成一份只有数字的速报
//
// 第 ② 道才是真正的防线：白名单式投影意味着**新加的字段默认不会出去**。
// 黑名单式（「删掉 name 字段」）反过来，加一个字段就漏一个，而且没有现象。
// `test/llm-seat.test.ts` 里那条「速报里的每一个字符串都必须是引擎的 id」
// 就是钉这一条的 —— 它不认识「队名」，它只认识「这不是一个合法 id」。
//
// ---------------------------------------------------------------------------
// 同步接口、异步模型：预取 + 兜底
//
// `Advisor` 是同步的（`engine/seats/advisor.ts`），模型是异步的。不改接口 ——
// 改成 async 要动 `runner.ts`、热座、订货会驱动三处，而且课堂上会真的干等。
//
// 做法是把「问」和「用」拆开：
//
//   问（异步）  `askPlan()` / `askBid()`   —— 本文件，在 I/O 层被 await
//   用（同步）  房间里已经有的那两个缓存   —— `room.plans` 与 `slot.trialAds`
//
// 换句话说**缓存不是新造的**：`planFor()` 早就写成「有记录就用记录、没有就用规则」，
// 广告投放表也早就是「交过就用交的、没交就 RuleBot 现出」。
// 接模型要做的只是在屏障合拢之前把答案填进去，以及给屏障一个**短得多的等待上限**。
// 落回规则因此不是异常分支，是缓存未命中 —— 与「学生没点提交」走的是同一条路。

import { FEN_PER_W, orderUnitPriceFen } from '../../engine/money.ts';
import type { Observation } from '../../engine/redact.ts';
import type { Rules } from '../../engine/rules.ts';
import type { Bid, TrialFeedback, YearPlan } from '../../engine/seats/advisor.ts';
import { MARKETS, MARKET_INDEX, PRODUCTS, PRODUCT_INDEX } from '../../engine/structure.ts';
import type { MarketId, ProductId } from '../../engine/types.ts';
import type { Call, GeminiClient } from './gemini.ts';
import { P, type Persona } from './prompt.ts';
import {
  BID_SCHEMA,
  YEAR_PLAN_SCHEMA,
  checkBid,
  checkYearPlan,
  readReason,
  type Checked,
} from './schema.ts';

/** 自己的代号。别家用引擎给的席位号（S2/S3…），它不是学生填的 */
export const SELF_CODE = 'SELF';

// ============================================================================
// ① 脱敏
// ============================================================================

/**
 * 把队名换掉。**队名是这份观测里唯一的自由文本**，换掉它就没有别的了。
 *
 * 席位号（`S1`…）是引擎在 `createInitialState` 里生成的，与学生输入无关，
 * 所以可以直接当代号用 —— 不必再造一层映射，少一层就少一处对不上的可能。
 */
export function anonymize(obs: Observation): Observation {
  return {
    ...obs,
    self: { ...obs.self, name: SELF_CODE },
    rivals: obs.rivals.map((r) => ({ ...r, name: r.seatId })),
  };
}

// ============================================================================
// ② 局势速报 —— 白名单投影
// ============================================================================

const toW = (fen: number): number => fen / FEN_PER_W;

// ----------------------------------------------------------------- 替它算好的几个数
//
// ★ 这一小节是「AI 不够强大」那次反馈的一半答案（另一半在 prompt.ts）。
//
// 模型完全有能力自己从 lines / orders / loans 推出这几个数，问题是它**每次都要重推
// 一遍**，而推错一次的表现就是「接了做不出来的单」—— 04 号文档里那条头号死法。
// 把这几个数算好一起送过去，等于把「开会前先在纸上算一遍」这件事变成默认动作。
//
// ⚠️ 全部是**数字**，不是新的自由文本 —— 「速报里的每个字符串都必须是引擎的 id」
//    那条测试因此仍然成立，而且仍然守得住。

/** 一条线满负荷一年出几个 */
function perYear(type: string, rules: Rules): number {
  const line = rules.lines[type as keyof Rules['lines']];
  if (line === undefined || line.productionQuarters <= 0) return 0;
  return (rules.global.quartersPerYear / line.productionQuarters) * rules.lineRules.batchSizePerLine;
}

/**
 * 从现在到年底还能造出几个。
 *
 * 判据是**剩余季数**：已建成的线按整段剩余季算，还在装的线要先扣掉装完所需的季数。
 * 这里有意**不看原料**（那要按品种逐个推，且模型手上就有 materials/incoming）——
 * 给一个「产线上限」比给一个揉了太多假设的数更有用，也更不容易误导。
 */
function capacityLeft(obs: Observation, rules: Rules): number {
  const q = rules.global.quartersPerYear;
  // 年初（phase 不是 quarter）时整年都还在；季中则从当前季算起
  const quartersLeft = obs.phase === 'quarter' ? q - obs.quarter + 1 : q;
  let total = 0;
  for (const line of obs.self.lines) {
    const rate = perYear(line.type, rules) / q; // 个/季
    const installLeft = Math.max(0, line.installTotalPhases - line.installPaidPhases);
    total += Math.max(0, quartersLeft - installLeft) * rate;
  }
  return Math.floor(total);
}

/** 已经接下、还没交货也没作废的总量（按产品分） */
function owedByProduct(obs: Observation): { readonly [K in ProductId]: number } {
  const out: Record<string, number> = {};
  for (const p of PRODUCTS) out[p] = 0;
  for (const o of obs.self.orders) {
    if (o.deliveredQuarter !== 0 || o.defaulted) continue;
    out[o.product] = (out[o.product] ?? 0) + o.qty;
  }
  return out as { readonly [K in ProductId]: number };
}

/** 还能借多少：上年年末权益 × 倍数 − 已借。与 `engine/steps` 里那道闸同一个口径 */
function creditLeftFen(obs: Observation, rules: Rules): number {
  const borrowed = obs.self.loans.reduce((sum, l) => sum + l.principalFen, 0);
  return Math.max(0, obs.self.priorYearEquityFen * rules.loans.creditLimitMultiplier - borrowed);
}

/** 今年剩下的固定开销：管理费 + 产线年维护 + 租来的厂房的租金 */
function fixedCostFen(obs: Observation, rules: Rules): number {
  const q = rules.global.quartersPerYear;
  const quartersLeft = obs.phase === 'quarter' ? q - obs.quarter + 1 : q;
  const admin = rules.global.adminFeePerQuarterFen * quartersLeft;
  const upkeep = obs.self.lines.reduce(
    (sum, l) => sum + (rules.lines[l.type as keyof Rules['lines']]?.maintenancePerYearFen ?? 0),
    0,
  );
  const rent = obs.self.factories
    .filter((f) => !f.owned)
    .reduce((sum, f) => sum + rules.factories[f.type].rentPerYearFen, 0);
  return admin + upkeep + rent;
}

/**
 * 发给模型的那一份。**金额一律 W** —— 让模型自己去除 100 是白送错误率。
 *
 * 这是一份**投影**不是一次序列化：每个字段都在下面被手写抄一次。
 * 抄写很啰嗦，但它决定了「新加的字段默认不出去」，而这正是脱敏要的方向。
 * 字段的中文说明在 `prompt.ts` 的 `P.obs.legend` 里，与这里一一对应。
 */
export type Brief = ReturnType<typeof brief>;

export function brief(raw: Observation, rules: Rules) {
  const obs = anonymize(raw);
  const s = obs.self;
  const owed = owedByProduct(obs);
  const owedQty = PRODUCTS.reduce((sum, p) => sum + owed[p], 0);
  const capacity = capacityLeft(obs, rules);
  const slots = s.factories.reduce((sum, f) => sum + rules.factories[f.type].lineCapacity, 0);
  return {
    you: s.name,
    year: obs.year,
    quarter: obs.quarter,
    totalYears: obs.totalYears,

    cashW: toW(s.cashFen),
    equityW: toW(s.equityFen),
    priorYearEquityW: toW(s.priorYearEquityFen),
    assetsW: toW(s.totalAssetsFen),
    liabilitiesW: toW(s.liabilitiesFen),
    receivablesW: s.receivablesFen.map(toW),
    loans: s.loans.map((l) => ({ kind: l.kind, principalW: toW(l.principalFen), remaining: l.remaining })),

    factories: s.factories.map((f) => ({
      type: f.type,
      owned: f.owned,
      slots: rules.factories[f.type].lineCapacity,
    })),
    lines: s.lines.map((l) => ({
      type: l.type,
      product: l.product,
      built: l.built,
      busy: l.inProgress !== null,
      installLeft: Math.max(0, l.installTotalPhases - l.installPaidPhases),
    })),

    materials: { ...s.materials },
    incoming: s.materialOrders.map((o) => ({
      material: o.material,
      qty: o.qty,
      arrivesY: o.arrivesYear,
      arrivesQ: o.arrivesQuarter,
    })),
    stock: { ...s.finishedGoods },

    rnd: { ...s.rndPhases },
    licenses: [...s.licenses],
    marketPhases: { ...s.marketPhases },
    marketAccess: [...s.marketAccess],
    isoPhases: { ...s.isoPhases },
    isoQualified: [...s.isoQualified],

    // 只给**还没交、还没作废**的单 —— 已经了结的单对下一个决定没有信息量，
    // 而 token 是有限的：第五年手上可能有十几张。
    openOrders: s.orders
      .filter((o) => o.deliveredQuarter === 0 && !o.defaulted)
      .map((o) => ({
        market: o.market,
        product: o.product,
        qty: o.qty,
        priceW: toW(o.totalPriceFen),
        deadlineQ: o.deliveryDeadlineQuarter,
        termQ: o.paymentTermQuarters,
        iso: o.isoRequired,
      })),
    adSpendW: s.adSpend.map((a) => ({ market: a.market, product: a.product, amountW: toW(a.amountFen) })),

    unlockedMarkets: [...obs.unlockedMarkets],
    // 别家：只有代号和破没破产。这两样全班都知道（04 §退出机制是公开事件）
    rivals: obs.rivals.map((r) => ({ code: r.name, bankrupt: r.bankrupt })),

    // ★ 替它算好的那几个数。说明在 `prompt.ts` 的 `P.obs.legend` 里，与这里一一对应
    capacityLeft: capacity,
    owedQty,
    owedByProduct: owed,
    freeCapacity: capacity - owedQty,
    creditLeftW: toW(creditLeftFen(obs, rules)),
    fixedCostW: toW(fixedCostFen(obs, rules)),
    lineSlots: Math.min(slots, rules.maxLineSlots),
    lineSlotsFree: Math.max(0, Math.min(slots, rules.maxLineSlots) - s.lines.length),
  };
}

/** 订货会那一次额外给的价目表。只列已经拿到准入的市场 —— 投不进去的格子不必占 token */
function priceTable(obs: Observation, markets: readonly MarketId[]): string {
  const rows: string[] = [];
  for (const m of markets) {
    const cells = PRODUCTS.map(
      (p) => `${p}=${toW(orderUnitPriceFen(PRODUCT_INDEX[p], MARKET_INDEX[m], obs.year))}`,
    );
    rows.push(`${m}: ${cells.join(' ')}`);
  }
  return rows.join('\n');
}

function heatTable(trial: TrialFeedback): string {
  return trial.heat
    .map((h) => `${h.market}/${h.product}: contenders=${h.contenders} unsold=${h.unsold}`)
    .join('\n');
}

// ============================================================================
// ③ 两个调用点
// ============================================================================

export type AskDeps = {
  readonly client: GeminiClient;
  readonly rules: Rules;
  readonly persona: Persona;
  /** 模型每吐一块就叫一次。房间拿它把「还在等」往后推 —— 慢不算故障，没声才算 */
  readonly onAlive?: () => void;
};

/** 一次战略决策的结果。`value` 永远有值 —— 模型不行就是 `fallback` 给的那一份 */
export type Asked<T> = {
  readonly value: T;
  readonly source: 'llm' | 'llm_repaired' | 'llm_fallback';
  readonly reason: string;
  /** 原样转给 `service.record()`，讲师控台按它统计 */
  readonly call: Call<T>;
};

/**
 * 系统提示。
 *
 * ⚠️ **只放两次调用都用得上的东西。**订货会的机制（`P.meeting`）和订单卡档位表
 *    （`P.cards`）只在出价那一次有意义，放进这里等于在每次年度规划时也发一遍 ——
 *    既费 token，又会把模型的注意力从「今年建几条线」拽到广告费上去。
 */
function systemFor(rules: Rules, persona: Persona): string {
  return [P.role, P.persona[persona], P.anonymityNote, P.rules(rules), P.traps(rules)].join('\n\n');
}

/** 说给模型听的一整条话。`system` 是身份与规则，`user` 是这一次要它做的决定 */
export type Prompt = { readonly system: string; readonly user: string };

/**
 * ★ 拼 prompt 的**唯一**一处，而且是导出的。
 *
 * 导出不是为了复用，是为了**看得见**：使用者要调 prompt，就得先能读到模型
 * 实际收到的是什么。`tools/show-prompt.mjs` 直接打印这两个函数的返回值，
 * 于是「改一句话 → 看它长什么样」是一次命令，而不是加一行 console.log 再删掉。
 *
 * 与之配套的纪律：`askPlan`/`askBid` **只准从这里取 prompt**。
 * 各自现拼一份的话，工具打印的就不是真正发出去的那一份 —— 那种工具比没有更坏。
 */
export function planPrompt(rules: Rules, persona: Persona, obs: Observation): Prompt {
  return {
    system: systemFor(rules, persona),
    user: [
      P.task.planYear(obs.year, obs.totalYears, rules),
      // 各市场的档位表也给规划用：「今年开拓哪个市场」这个决定，
      // 光看单价会一致地得出「越外圈越好」，而那是错的 —— 外圈账期更长、交货更紧
      P.cards(rules, obs.year),
      P.obs.legend,
      JSON.stringify(brief(obs, rules)),
    ].join('\n'),
  };
}

export function bidPrompt(
  rules: Rules,
  persona: Persona,
  obs: Observation,
  plan: YearPlan,
  trial: TrialFeedback | null,
): Prompt {
  // 能投的格 = 本年度广告表已解锁 ∩ 自己已拿到准入。与 rule-bot.ts 同一条口径
  const markets = obs.unlockedMarkets.filter((m) => obs.self.marketAccess.includes(m));
  const parts: string[] = [
    trial === null ? P.task.bidTrial : P.task.bidReal,
    // ★ 订货会的机制**只在这一次调用里发**。不知道「广告费只买挑单顺序」，
    //   投放表就只能靠猜 —— 那是这套 AI 打得弱的头号原因
    P.meeting(rules, obs.rivals.length + 1),
    P.cards(rules, obs.year),
  ];
  if (markets.length === 0) {
    parts.push(P.obs.noCells);
  } else {
    parts.push(P.obs.prices, priceTable(obs, markets));
  }
  if (trial !== null) parts.push(P.obs.heat, heatTable(trial));
  parts.push(P.obs.legend, JSON.stringify({ ...brief(obs, rules), plan }));
  return { system: systemFor(rules, persona), user: parts.join('\n') };
}

/**
 * 把一次调用的结果收成 `Asked`。
 *
 * `outcome` 到 `DecisionSource` 的映射只在这一处发生：
 * `ok` → llm，`repaired` → llm_repaired，**其余全部** → llm_fallback。
 * 「其余全部」是有意写成兜底的：将来 gemini.ts 多一种失败分类，
 * 这里不改也仍然是安全的那一侧（落回规则），不会变成「悄悄用了个坏值」。
 */
function settle<T>(call: Call<T>, fallback: T, reason: string): Asked<T> {
  if (call.ok && call.value !== null) {
    return {
      value: call.value,
      source: call.outcome === 'repaired' ? 'llm_repaired' : 'llm',
      reason,
      call,
    };
  }
  return { value: fallback, source: 'llm_fallback', reason: '', call };
}

export async function askPlan(
  deps: AskDeps,
  obs: Observation,
  fallback: YearPlan,
): Promise<Asked<YearPlan>> {
  let reason = '';
  const call = await deps.client.generate<YearPlan>({
    ...planPrompt(deps.rules, deps.persona, obs),
    schema: YEAR_PLAN_SCHEMA,
    ...(deps.onAlive === undefined ? {} : { onAlive: deps.onAlive }),
    // 理由不进 `YearPlan`（那是引擎的类型），所以在校验的同时顺手抠出来。
    // 抠不到就是空串 —— 缺一句解释不值得为它重试一次网络。
    check: (input: unknown): Checked<YearPlan> => {
      reason = readReason(input);
      return checkYearPlan(input);
    },
  });
  return settle(call, fallback, reason);
}

export async function askBid(
  deps: AskDeps,
  obs: Observation,
  plan: YearPlan,
  trial: TrialFeedback | null,
  fallback: Bid,
): Promise<Asked<Bid>> {
  let reason = '';
  const call = await deps.client.generate<Bid>({
    ...bidPrompt(deps.rules, deps.persona, obs, plan, trial),
    schema: BID_SCHEMA,
    ...(deps.onAlive === undefined ? {} : { onAlive: deps.onAlive }),
    check: (input: unknown): Checked<Bid> => {
      reason = readReason(input);
      return checkBid(input);
    },
  });
  return settle(call, fallback, reason);
}

// ============================================================================
// ④ 决策记录 —— 讲师看的那一份
// ============================================================================

/**
 * 一次战略决策的记录。
 *
 * D9：「LLM 的决策理由可以记录并展示给学生，比黑盒规则 AI 更可解释 ——
 * 老师能说清『这家 AI 为什么在第三年押国内市场』。」这个类型就是那句话的载体。
 *
 * ⚠️ 它**不是**回放的依据。回放依据是 `Move[]`（记录的是动作，不是意图），
 *    早在 M5 就落好了，所以「回放不重调模型」是结构上成立的，不靠这张表。
 *    这张表只影响讲师看到什么。
 */
export type SeatDecision = {
  readonly seatId: string;
  /** `plan:3` / `bid:3:trial` / `bid:3:formal` */
  readonly tag: string;
  readonly source: 'llm' | 'llm_repaired' | 'llm_fallback';
  readonly reason: string;
  readonly latencyMs: number;
};

export const planTag = (year: number): string => `plan:${year}`;
export const bidTag = (year: number, round: 'trial' | 'formal'): string => `bid:${year}:${round}`;

/** 命中率。M7 验收第 4 条要求 `llm + llm_repaired` ≥ 70% */
export function hitRate(log: readonly SeatDecision[]): number {
  if (log.length === 0) return 0;
  const good = log.filter((d) => d.source !== 'llm_fallback').length;
  return Math.round((good * 100) / log.length);
}

/** 速报里允许出现的字符串。测试用 —— 见文件头「白名单式投影」那一段 */
export const BRIEF_VOCABULARY: readonly string[] = [
  SELF_CODE,
  ...PRODUCTS,
  ...MARKETS,
  ...Object.keys(MARKET_INDEX),
];

export type { Persona };
export type { ProductId, MarketId };
