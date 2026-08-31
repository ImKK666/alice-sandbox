// server/llm/schema.ts —— 让模型只能吐出我们要的形状，然后**再验一遍**
//
// 两层，缺一不可：
//
//   ① `responseSchema` 交给 Gemini —— 它在解码时就把格式约束住，命中率高得多
//   ② 拿回来之后**我们自己再验一遍** —— 因为 ① 不是保证
//
// 为什么 ① 不是保证，三条都真会发生：
//   · 使用者走的是**自己的代理网关**，网关可能改写、降级、甚至吞掉 responseSchema
//   · Gemini 认的是 OpenAPI 3.0 的一个**子集**，跟 OpenAI 的 json_schema strict
//     不是一回事；写了它不认的关键字，它可能整个忽略而不是报错
//   · 模型仍会给出「格式合法但数值荒唐」的东西：`longLoanW: 999999`
//
// 第 ③ 条尤其重要 —— schema 管不了语义。所以校验器同时管**范围**：
// 借钱不能是负数、产线数不能是 1000。越界不当成失败，而是**夹回合法区间**
// 并标成 `llm_repaired`（`DecisionSource` 里那一档就是为它准备的）。
//
// ---------------------------------------------------------------------------
// ⚠️ 一个刻意的选择：**枚举里不用 null，用 `'none'` 哨兵**
//
// `YearPlan.developMarket` 的类型是 `MarketId | null`。Gemini 的 schema 支持
// `nullable: true`，但「可空的枚举」在各家网关的透传里是最容易掉链子的一种写法。
// 所以给模型看的是一个多了 `'none'` 的普通枚举，回来之后由我们映射成 null ——
// **多一次映射，换掉一整类只在生产环境出现的怪问题。**

import { ISOS, LINE_TYPES, MARKETS, PRODUCTS } from '../../engine/structure.ts';
import { P } from './prompt.ts';
import { FEN_PER_W } from '../../engine/money.ts';
import type { Bid, YearPlan } from '../../engine/seats/advisor.ts';
import type { PickPreference } from '../../engine/draft/meeting.ts';
import type { AdSpend, IsoId, LineTypeId, MarketId, ProductId } from '../../engine/types.ts';

// ============================================================================
// Gemini 的 Schema 子集
// ============================================================================

/**
 * Gemini 原生 `responseSchema` 认的形状。类型名是**大写**的 —— 那是它的
 * `Schema` 而不是 JSON Schema，两者长得像但不是一个东西。
 */
export type GeminiSchema = {
  readonly type: 'STRING' | 'NUMBER' | 'INTEGER' | 'BOOLEAN' | 'ARRAY' | 'OBJECT';
  readonly description?: string;
  readonly enum?: readonly string[];
  readonly items?: GeminiSchema;
  readonly properties?: Readonly<Record<string, GeminiSchema>>;
  readonly required?: readonly string[];
  /** 键的顺序会影响生成质量：先想清楚再填数（Gemini 文档里明确建议给） */
  readonly propertyOrdering?: readonly string[];
  readonly minItems?: number;
  readonly maxItems?: number;
};

const NONE = 'none';

function int(description: string): GeminiSchema {
  return { type: 'INTEGER', description };
}

function pick(values: readonly string[], description: string): GeminiSchema {
  return { type: 'STRING', enum: values, description };
}

function object(
  properties: Readonly<Record<string, GeminiSchema>>,
  order: readonly string[],
): GeminiSchema {
  return { type: 'OBJECT', properties, required: order, propertyOrdering: order };
}

// ============================================================================
// 年度规划
// ============================================================================

/**
 * ⚠️ `reason` 排在**最后**。
 *
 * Gemini 按 `propertyOrdering` 的顺序生成，而先写理由再写数字会让模型
 * 为了自圆其说去迁就那句话。先定数、再解释，理由才是对决策的说明
 * 而不是决策的来源。这一条对 `BID_ORDER` 同样成立。
 */
const YEAR_PLAN_ORDER = [
  'longLoanW',
  'targetLineCount',
  'preferredLine',
  'focusProducts',
  'developMarket',
  'investIso',
  'adBudgetW',
  'reason',
] as const;

/** 金额一律用 **W**，不用分。让模型算 100 倍是白白送错误率 */
export const YEAR_PLAN_SCHEMA: GeminiSchema = object(
  {
    longLoanW: int(P.schema.longLoanW),
    targetLineCount: int(P.schema.targetLineCount),
    preferredLine: pick(LINE_TYPES, P.schema.preferredLine),
    focusProducts: {
      type: 'ARRAY',
      description: P.schema.focusProducts,
      items: pick(PRODUCTS, P.schema.product),
      minItems: 1,
      maxItems: PRODUCTS.length,
    },
    developMarket: pick([...MARKETS, NONE], P.schema.developMarketOf(NONE)),
    investIso: pick([...ISOS, NONE], P.schema.investIsoOf(NONE)),
    adBudgetW: int(P.schema.adBudgetW),
    reason: { type: 'STRING', description: P.schema.reason },
  },
  YEAR_PLAN_ORDER,
);

// ============================================================================
// 订货会出价
// ============================================================================

const AD_ORDER = ['market', 'product', 'amountW'] as const;
const PREF_ORDER = [
  'qtyWeight',
  'termPenalty',
  'deadlineWeight',
  'minUnitPriceW',
  'maxQty',
  'maxTotalQty',
  'acceptUnqualifiedIso',
] as const;
const BID_ORDER = ['ads', 'prefs', 'reason'] as const;

export const BID_SCHEMA: GeminiSchema = object(
  {
    ads: {
      type: 'ARRAY',
      description: P.schema.adsList,
      items: object(
        {
          market: pick(MARKETS, P.schema.market),
          product: pick(PRODUCTS, P.schema.product),
          amountW: int(P.schema.adAmountW),
        },
        AD_ORDER,
      ),
      maxItems: MARKETS.length * PRODUCTS.length,
    },
    prefs: object(
      {
        qtyWeight: int(P.schema.qtyWeight),
        termPenalty: int(P.schema.termPenalty),
        deadlineWeight: int(P.schema.deadlineWeight),
        minUnitPriceW: int(P.schema.minUnitPriceW),
        maxQty: int(P.schema.maxQty),
        maxTotalQty: int(P.schema.maxTotalQty),
        acceptUnqualifiedIso: { type: 'BOOLEAN', description: P.schema.acceptUnqualifiedIso },
      },
      PREF_ORDER,
    ),
    reason: { type: 'STRING', description: P.schema.reason },
  },
  BID_ORDER,
);

/**
 * 把那句「为什么这么定」抠出来。
 *
 * 它**不进** `YearPlan`/`Bid` —— 那是引擎的类型，引擎不该知道有模型这回事。
 * 它跟着决策一起存在服务端，进讲师控台和复盘卡：D9 说「LLM 的决策理由可以记录
 * 并展示给学生，比黑盒规则 AI 更可解释」，这就是那句话的落点。
 *
 * 拿不到就是空串。理由缺失不影响决策，不值得为它重试一次。
 */
export function readReason(raw: unknown): string {
  if (raw === null || typeof raw !== 'object') return '';
  const r = (raw as Record<string, unknown>).reason;
  return typeof r === 'string' ? r.slice(0, 120) : '';
}

// ============================================================================
// 校验 —— schema 之外的那一半
// ============================================================================

/**
 * 校验结果。
 *
 * `repaired` 是**正常路径**不是异常：模型给了合法格式但荒唐数值时，
 * 夹回区间照用，只是记一笔 `llm_repaired`。整条拒绝只发生在结构都不对的时候。
 */
export type Checked<T> = {
  readonly ok: boolean;
  readonly value: T | null;
  /** 夹过的字段，进讲师控台的统计 */
  readonly repaired: readonly string[];
  /** 结构性错误。要发回给模型做一次修复重试 */
  readonly problems: readonly string[];
};

function clampInt(
  raw: unknown,
  lo: number,
  hi: number,
  field: string,
  repaired: string[],
): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.trunc(raw) : NaN;
  if (Number.isNaN(n)) {
    repaired.push(field);
    return lo;
  }
  if (n < lo || n > hi) {
    repaired.push(field);
    return Math.min(Math.max(n, lo), hi);
  }
  return n;
}

function oneOf<T extends string>(raw: unknown, values: readonly T[], fallback: T, field: string, repaired: string[]): T {
  if (typeof raw === 'string' && (values as readonly string[]).includes(raw)) return raw as T;
  repaired.push(field);
  return fallback;
}

/** `'none'` 哨兵 → null */
function orNone<T extends string>(raw: unknown, values: readonly T[]): T | null {
  return typeof raw === 'string' && (values as readonly string[]).includes(raw) ? (raw as T) : null;
}

/** 上限用「荒唐」而不是「规则允许」来定 —— 合法性判断是引擎的事，这里只挡离谱 */
const ABSURD_W = 100_000;
const ABSURD_QTY = 1_000;

export function checkYearPlan(raw: unknown): Checked<YearPlan> {
  const problems: string[] = [];
  const repaired: string[] = [];
  if (raw === null || typeof raw !== 'object') {
    return { ok: false, value: null, repaired, problems: [P.problem.notAnObject] };
  }
  const o = raw as Record<string, unknown>;

  const products = Array.isArray(o.focusProducts)
    ? o.focusProducts.filter((p): p is ProductId => (PRODUCTS as readonly string[]).includes(p as string))
    : [];
  if (products.length === 0) {
    repaired.push('focusProducts');
    products.push('P1');
  }

  const plan: YearPlan = {
    longLoanW: clampInt(o.longLoanW, 0, ABSURD_W, 'longLoanW', repaired),
    targetLineCount: clampInt(o.targetLineCount, 0, ABSURD_QTY, 'targetLineCount', repaired),
    preferredLine: oneOf<LineTypeId>(o.preferredLine, LINE_TYPES, 'manual', 'preferredLine', repaired),
    focusProducts: products,
    developMarket: orNone<MarketId>(o.developMarket, MARKETS),
    investIso: orNone<IsoId>(o.investIso, ISOS),
    adBudgetW: clampInt(o.adBudgetW, 0, ABSURD_W, 'adBudgetW', repaired),
  };
  return { ok: true, value: plan, repaired, problems };
}

export function checkBid(raw: unknown): Checked<Bid> {
  const problems: string[] = [];
  const repaired: string[] = [];
  if (raw === null || typeof raw !== 'object') {
    return { ok: false, value: null, repaired, problems: [P.problem.notAnObject] };
  }
  const o = raw as Record<string, unknown>;

  const ads: AdSpend[] = [];
  if (Array.isArray(o.ads)) {
    for (const [i, entry] of o.ads.entries()) {
      if (entry === null || typeof entry !== 'object') {
        repaired.push(`ads[${i}]`);
        continue;
      }
      const e = entry as Record<string, unknown>;
      const market = orNone<MarketId>(e.market, MARKETS);
      const product = orNone<ProductId>(e.product, PRODUCTS);
      if (market === null || product === null) {
        repaired.push(`ads[${i}]`);
        continue;
      }
      const amountW = clampInt(e.amountW, 0, ABSURD_W, `ads[${i}].amountW`, repaired);
      if (amountW === 0) continue; // 投 0 等于没投，别往下游塞空条目
      ads.push({ market, product, amountFen: amountW * FEN_PER_W });
    }
  } else {
    repaired.push('ads');
  }

  const p = (o.prefs ?? {}) as Record<string, unknown>;
  if (o.prefs === null || typeof o.prefs !== 'object') repaired.push('prefs');
  const prefs: PickPreference = {
    qtyWeight: clampInt(p.qtyWeight, -ABSURD_QTY, ABSURD_QTY, 'prefs.qtyWeight', repaired),
    termPenalty: clampInt(p.termPenalty, -ABSURD_QTY, ABSURD_QTY, 'prefs.termPenalty', repaired),
    deadlineWeight: clampInt(p.deadlineWeight, -ABSURD_QTY, ABSURD_QTY, 'prefs.deadlineWeight', repaired),
    minUnitPriceFen: clampInt(p.minUnitPriceW, 0, ABSURD_W, 'prefs.minUnitPriceW', repaired) * FEN_PER_W,
    maxQty: clampInt(p.maxQty, 0, ABSURD_QTY, 'prefs.maxQty', repaired),
    maxTotalQty: clampInt(p.maxTotalQty, 0, ABSURD_QTY, 'prefs.maxTotalQty', repaired),
    acceptUnqualifiedIso: p.acceptUnqualifiedIso === true,
  };

  return { ok: true, value: { ads, prefs }, repaired, problems };
}

/**
 * 从模型回文里抠出 JSON。
 *
 * 正常情况下 `responseMimeType: application/json` 会让它直接给纯 JSON，
 * 但网关降级、模型加一句「好的，这是你要的：」、或者包一层 ```json 都发生过。
 * 这里不做花哨的修复，只做两件确定的事：**剥围栏、取第一个平衡的花括号块**。
 */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = fenced?.[1] ?? text;
  const start = body.indexOf('{');
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < body.length; i++) {
    const c = body[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(body.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}
