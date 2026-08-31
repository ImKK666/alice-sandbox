// LLM 地基 —— 客户端 / schema 校验 / prompt 底稿
//
// ┌────────────────────────────────────────────────────────────────────┐
// │ 本文件一个网络请求都不发。（M7 验收第 5 条）                        │
// │                                                                    │
// │ 传输是注入的，时钟是手动的。所以这些测试**不会因为网断了而红**，    │
// │ 也不会因为模型改版而红 —— 那两件事跟「我们这一层写对没有」无关。    │
// └────────────────────────────────────────────────────────────────────┘
//
// 真机那一半（网关通不通、模型叫什么名字）由讲师控台的自检按钮当场验，
// 那是**只能在真机上做**的事，做成测试只会得到一个会随机变红的测试。

import test from 'node:test';
import assert from 'node:assert/strict';

import { RULES } from '../../engine/rules.ts';
import { FEN_PER_W } from '../../engine/money.ts';
import { manualClock } from '../clock.ts';
import { createGeminiClient, type GeminiConfig } from '../llm/gemini.ts';
import { P } from '../llm/prompt.ts';
import {
  BID_SCHEMA,
  YEAR_PLAN_SCHEMA,
  checkBid,
  checkYearPlan,
  extractJson,
} from '../llm/schema.ts';
import type { LlmRequest, LlmResponse, Transport } from '../llm/transport.ts';

// ============================================================================
// 假传输
// ============================================================================

type Recorded = { readonly reqs: LlmRequest[]; readonly transport: Transport };

/** 按顺序吐出预设回应；用完就重复最后一条 */
function fake(...responses: readonly LlmResponse[]): Recorded {
  const reqs: LlmRequest[] = [];
  let i = 0;
  return {
    reqs,
    transport: async (req) => {
      reqs.push(req);
      const r = responses[Math.min(i, responses.length - 1)];
      i += 1;
      return r ?? { status: 0, text: 'no fixture' };
    },
  };
}

/** 把一段 JSON 包成 Gemini 的回文信封 */
function envelope(json: unknown): LlmResponse {
  return {
    status: 200,
    text: JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify(json) }] }, finishReason: 'STOP' }],
    }),
  };
}

const CFG: GeminiConfig = {
  baseUrl: 'https://gw.example/',
  apiKey: 'k-123',
  model: 'gemini-x',
  timeoutMs: 5000,
  keyPlacement: 'header',
  temperature: 0,
};

const GOOD_PLAN = {
  longLoanW: 60,
  targetLineCount: 3,
  preferredLine: 'automatic',
  focusProducts: ['P2', 'P1'],
  developMarket: 'regional',
  investIso: 'none',
  adBudgetW: 12,
};

function client(t: Transport) {
  return createGeminiClient(CFG, { clock: manualClock(1_000), transport: t });
}

// ============================================================================
// ① 抠 JSON
// ============================================================================

test('从回文里抠 JSON：纯 JSON / 围栏 / 前面加了一句废话', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('好的，这是你要的：\n{"a":1}\n希望有帮助'), { a: 1 });
  // 嵌套的花括号要配平，不能贪到最后一个 }
  assert.deepEqual(extractJson('{"a":{"b":2}} 后面还有 }'), { a: { b: 2 } });
  // 字符串里的花括号不算
  assert.deepEqual(extractJson('{"a":"}{"}'), { a: '}{' });
  assert.equal(extractJson('什么都没有'), null);
  assert.equal(extractJson('{ 不是合法 json'), null);
});

// ============================================================================
// ② 校验：schema 之外的那一半
// ============================================================================

test('年度规划：合法输入原样通过', () => {
  const r = checkYearPlan(GOOD_PLAN);
  assert.equal(r.ok, true);
  assert.deepEqual(r.repaired, []);
  assert.equal(r.value?.longLoanW, 60);
  assert.equal(r.value?.developMarket, 'regional');
  // 'none' 哨兵映射成 null —— 给模型看的是普通枚举，回来才变 null
  assert.equal(r.value?.investIso, null);
});

test('★ 荒唐数值被夹回来，并且记一笔 repaired —— 这是常态不是异常', () => {
  const r = checkYearPlan({ ...GOOD_PLAN, longLoanW: 999_999, targetLineCount: -5, preferredLine: '随便' });
  assert.equal(r.ok, true, '夹一下就能用的东西不该整条拒绝');
  assert.ok(r.value !== null);
  assert.equal(r.value.targetLineCount, 0);
  assert.ok(r.value.longLoanW < 999_999);
  assert.equal(r.value.preferredLine, 'manual');
  assert.deepEqual([...r.repaired].sort(), ['longLoanW', 'preferredLine', 'targetLineCount']);
});

test('结构都不对才整条拒绝 —— 那时才值得回去问模型一次', () => {
  const r = checkYearPlan('一段话');
  assert.equal(r.ok, false);
  assert.equal(r.value, null);
  assert.ok(r.problems.length > 0);
});

test('出价：W 在边界上换成分，投 0 的格子直接丢掉', () => {
  const r = checkBid({
    ads: [
      { market: 'local', product: 'P1', amountW: 3 },
      { market: 'local', product: 'P2', amountW: 0 },
      { market: '火星', product: 'P1', amountW: 5 },
    ],
    prefs: { qtyWeight: 1, termPenalty: 2, deadlineWeight: 1, minUnitPriceW: 4, maxQty: 6, maxTotalQty: 12, acceptUnqualifiedIso: false },
  });
  assert.equal(r.ok, true);
  assert.ok(r.value !== null);
  // ★ 金额给模型看的是 W，进引擎的是分 —— 换算只在这一处发生
  assert.deepEqual(r.value.ads, [{ market: 'local', product: 'P1', amountFen: 3 * FEN_PER_W }]);
  assert.equal(r.value.prefs.minUnitPriceFen, 4 * FEN_PER_W);
  assert.ok(r.repaired.some((f) => f.startsWith('ads[2]')), '认不出的市场要记一笔');
});

test('schema 里的枚举与引擎的 id 列表一致 —— 对不上模型只会一直被夹', () => {
  const plan = YEAR_PLAN_SCHEMA.properties ?? {};
  assert.deepEqual([...(plan.preferredLine?.enum ?? [])], ['manual', 'automatic', 'flexible', 'leased']);
  assert.ok((plan.developMarket?.enum ?? []).includes('none'), '不开拓要有哨兵值');
  assert.deepEqual([...(plan.focusProducts?.items?.enum ?? [])], ['P1', 'P2', 'P3', 'P4']);
  assert.deepEqual([...(YEAR_PLAN_SCHEMA.required ?? [])], [...(YEAR_PLAN_SCHEMA.propertyOrdering ?? [])]);
  assert.ok((BID_SCHEMA.properties?.ads?.maxItems ?? 0) > 0);
});

// ============================================================================
// ③ 客户端
// ============================================================================

test('一次就对：outcome=ok，只打了一次网络', async () => {
  const f = fake(envelope(GOOD_PLAN));
  const call = await client(f.transport).generate({
    system: 's', user: 'u', schema: YEAR_PLAN_SCHEMA, check: checkYearPlan,
  });
  assert.equal(call.ok, true);
  assert.equal(call.outcome, 'ok');
  assert.equal(call.requests, 1);
  assert.equal(call.value?.longLoanW, 60);
});

test('★ 结构不对 → 带着抱怨重问一次 → 记 repaired。**一次，不无限重试**', async () => {
  const f = fake({ status: 200, text: JSON.stringify({ candidates: [{ content: { parts: [{ text: '没有 JSON' }] } }] }) }, envelope(GOOD_PLAN));
  const call = await client(f.transport).generate({
    system: 's', user: 'u', schema: YEAR_PLAN_SCHEMA, check: checkYearPlan,
  });
  assert.equal(call.ok, true);
  assert.equal(call.outcome, 'repaired', '重试才对的要和一次就对分得开，否则讲师看不出 AI 在变笨');
  assert.equal(call.requests, 2);
  // 第二次的 prompt 里要带上校验器的抱怨，否则模型不知道错在哪
  assert.ok((f.reqs[1]?.body ?? '').includes(P.problem.notAnObject));
});

test('两次都不行就放弃 —— 课堂上等不起第三次', async () => {
  const bad = { status: 200, text: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'nope' }] } }] }) };
  const f = fake(bad, bad);
  const call = await client(f.transport).generate({
    system: 's', user: 'u', schema: YEAR_PLAN_SCHEMA, check: checkYearPlan,
  });
  assert.equal(call.ok, false);
  assert.equal(call.outcome, 'invalid');
  assert.equal(call.requests, 2);
});

test('四种「没拿到」要分得开，因为讲师要据此判断该改什么', async () => {
  const cases: readonly [LlmResponse, string][] = [
    [{ status: 0, text: 'timeout' }, 'offline'],
    [{ status: 429, text: 'rate limited' }, 'http'],
    [{ status: 200, text: JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }) }, 'blocked'],
    [{ status: 200, text: JSON.stringify({ candidates: [{ finishReason: 'MAX_TOKENS' }] }) }, 'empty'],
  ];
  for (const [res, want] of cases) {
    const call = await client(fake(res).transport).generate({
      system: 's', user: 'u', schema: YEAR_PLAN_SCHEMA, check: checkYearPlan,
    });
    assert.equal(call.outcome, want);
    assert.equal(call.ok, false);
    assert.ok(call.detail.length > 0, `${want} 要带上能排障的原因`);
  }
});

test('URL 从网关根接 /v1beta，key 两种放法都支持', async () => {
  const f = fake(envelope(GOOD_PLAN));
  await client(f.transport).generate({ system: 's', user: 'u', schema: YEAR_PLAN_SCHEMA, check: checkYearPlan });
  // 网关根末尾的斜杠不许变成 //
  assert.equal(f.reqs[0]?.url, 'https://gw.example/v1beta/models/gemini-x:generateContent');
  assert.equal(f.reqs[0]?.headers['x-goog-api-key'], 'k-123');

  const g = fake(envelope(GOOD_PLAN));
  await createGeminiClient({ ...CFG, keyPlacement: 'query' }, { clock: manualClock(0), transport: g.transport })
    .generate({ system: 's', user: 'u', schema: YEAR_PLAN_SCHEMA, check: checkYearPlan });
  assert.ok((g.reqs[0]?.url ?? '').includes('?key=k-123'));
  assert.equal(g.reqs[0]?.headers['x-goog-api-key'], undefined, 'query 模式下 key 不该同时进头');
});

test('请求体里带 responseSchema 和 systemInstruction', async () => {
  const f = fake(envelope(GOOD_PLAN));
  await client(f.transport).generate({ system: '我是系统提示', user: '我是问题', schema: YEAR_PLAN_SCHEMA, check: checkYearPlan });
  const body = JSON.parse(f.reqs[0]?.body ?? '{}');
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.equal(body.generationConfig.responseSchema.type, 'OBJECT');
  assert.equal(body.systemInstruction.parts[0].text, '我是系统提示');
  assert.equal(body.contents[0].parts[0].text, '我是问题');
});

test('自检：列出网关支持的模型，不能用的过滤掉', async () => {
  const f = fake({
    status: 200,
    text: JSON.stringify({
      models: [
        { name: 'models/gemini-x', displayName: 'X', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/embed-1', displayName: 'E', supportedGenerationMethods: ['embedContent'] },
      ],
    }),
  });
  const res = await client(f.transport).listModels();
  assert.equal(res.ok, true);
  assert.equal(f.reqs[0]?.url, 'https://gw.example/v1beta/models');
  assert.deepEqual(res.models.map((m) => [m.id, m.usable]), [['gemini-x', true], ['embed-1', false]]);
});

test('自检失败要说清楚是哪一段不通，不能只说「失败」', async () => {
  const res = await client(fake({ status: 0, text: 'getaddrinfo ENOTFOUND gw.example' }).transport).listModels();
  assert.equal(res.ok, false);
  assert.ok(res.detail.includes('ENOTFOUND'));
});

// ============================================================================
// ④ prompt 底稿：规则数字不许写死
// ============================================================================

test('★ prompt 里的规则数字全部来自 rules，一个都不许写死', () => {
  // 与 web 那边 `guide.detail` 同一条纪律，理由也一样：
  // 把「年息 5%」写死，讲师控台一改配置，模型就在按一套**不存在的规则**做决策 ——
  // 不会报错，只会表现为「AI 突然变笨了」。
  const real = P.rules(RULES);
  const alt = P.rules({
    ...RULES,
    loans: { ...RULES.loans, longTermRate: { num: 2, den: 7 }, shortTermRate: { num: 3, den: 11 } },
    penalties: { ...RULES.penalties, orderDefaultRate: { num: 5, den: 13 } },
    tax: { ...RULES.tax, incomeTaxRate: { num: 1, den: 3 } },
    global: { ...RULES.global, initialCashFen: 123_400 },
    receivables: { ...RULES.receivables, termSlots: 9, discountRate: { num: 4, den: 17 } },
  });
  assert.notEqual(alt, real);
  for (const marker of ['10%', '5%', '20%', '25%', '70W']) {
    assert.ok(!alt.includes(marker), `换了配置之后还出现「${marker}」，说明它是写死的`);
  }
});

test('prompt 底稿说到了这个游戏真正的坑', () => {
  const text = P.rules(RULES);
  for (const must of ['所有者权益', '提前期', '违约', '换证']) {
    assert.ok(text.includes(must), `规则底稿里没提到「${must}」，模型多半会踩这个坑`);
  }
  assert.ok(text.length < 1200, '底稿太长会挤掉观测的位置，也更容易让模型跑偏');
});

test('三种性格各有各的话，不是同一句换个词', () => {
  const all = [P.persona.cautious, P.persona.balanced, P.persona.aggressive];
  assert.equal(new Set(all).size, 3);
  for (const t of all) assert.ok(t.length >= 20);
});
