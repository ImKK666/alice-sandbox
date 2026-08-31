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
import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';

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
import { DEFAULT_SETTINGS, LLM_FEATURES, createLlmService, selfCheck } from '../llm/service.ts';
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

/**
 * 把一段 JSON 包成 Gemini 的回文信封。
 *
 * ★ 默认包成 **SSE**（`data: {...}`），因为 `generate()` 走的是
 * `:streamGenerateContent?alt=sse` —— 判「模型还活没活着」只能靠字节在流。
 * `plain()` 是一次性那条路的信封，给「网关不转发流式接口」那种情况用。
 */
function envelope(json: unknown, thought = ''): LlmResponse {
  const frames: string[] = [];
  if (thought !== '') {
    frames.push(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: thought, thought: true }] } }] })}`);
  }
  frames.push(
    `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(json) }] }, finishReason: 'STOP' }] })}`,
  );
  return { status: 200, text: `${frames.join('\n\n')}\n\n` };
}

/** 把任意一个 Gemini 回文对象包成一帧 SSE */
function sse(obj: unknown): LlmResponse {
  return { status: 200, text: `data: ${JSON.stringify(obj)}\n\n` };
}

/** 一次性接口的信封（非流式） */
function plain(json: unknown): LlmResponse {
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
  thinkingBudget: 0,
  stallMs: 60_000,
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
  const f = fake(sse({ candidates: [{ content: { parts: [{ text: '没有 JSON' }] } }] }), envelope(GOOD_PLAN));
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
  const bad = sse({ candidates: [{ content: { parts: [{ text: 'nope' }] } }] });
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
    [sse({ promptFeedback: { blockReason: 'SAFETY' } }), 'blocked'],
    [sse({ candidates: [{ finishReason: 'MAX_TOKENS' }] }), 'empty'],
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
  // 网关根末尾的斜杠不许变成 //；走的是流式接口（判「活没活着」只能靠字节在流）
  assert.equal(f.reqs[0]?.url, 'https://gw.example/v1beta/models/gemini-x:streamGenerateContent?alt=sse');
  assert.equal(f.reqs[0]?.headers['x-goog-api-key'], 'k-123');

  const g = fake(envelope(GOOD_PLAN));
  await createGeminiClient({ ...CFG, keyPlacement: 'query' }, { clock: manualClock(0), transport: g.transport })
    .generate({ system: 's', user: 'u', schema: YEAR_PLAN_SCHEMA, check: checkYearPlan });
  // 路径里已经有 `?alt=sse` 了，所以 key 接在 `&` 后面 —— 拼接器要认得这一点
  assert.ok((g.reqs[0]?.url ?? '').includes('alt=sse'), 'alt=sse 不能被覆盖掉');
  assert.ok((g.reqs[0]?.url ?? '').includes('&key=k-123'), 'query 模式下 key 要接在已有查询串后面');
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
// ③.5 流式：慢不算故障，没声才算
// ============================================================================

test('★ 走的是流式接口 —— 判「模型还活没活着」只能靠字节在流', async () => {
  const f = fake(envelope(GOOD_PLAN));
  await client(f.transport).generate({ system: 's', user: 'u', schema: YEAR_PLAN_SCHEMA, check: checkYearPlan });
  assert.ok((f.reqs[0]?.url ?? '').includes(':streamGenerateContent'));
  assert.ok((f.reqs[0]?.url ?? '').includes('alt=sse'));
  // 静默时限要跟着请求走 —— 掐断在传输那一层做，客户端只负责说清楚等多久
  assert.equal(f.reqs[0]?.stallMs, CFG.stallMs);
});

test('★ 思考块不能混进答案里 —— 它是模型的内心戏，不是给我们的 JSON', async () => {
  // 开着思考时模型先吐几百个 token 的英文内心戏。混进去的话
  // `extractJson` 会从那段散文里抠出第一个花括号块，而那多半是它自言自语时举的例子。
  const f = fake(envelope(GOOD_PLAN, '**Analyzing** I should probably answer { "longLoanW": 999 } but wait…'));
  const call = await client(f.transport).generate({
    system: 's', user: 'u', schema: YEAR_PLAN_SCHEMA, check: checkYearPlan,
  });
  assert.equal(call.ok, true);
  assert.equal(call.value?.longLoanW, 60, '抠到了内心戏里那个 999 就说明思考块没被丢掉');
});

test('★ 每收到一块就叫一次「还活着」—— 房间拿它把等待往后推', async () => {
  const beats: number[] = [];
  const transport: Transport = async (_req, onData) => {
    const res = envelope(GOOD_PLAN, '想一想');
    // 真传输是一段一段来的，这里照着分两块喂
    if (onData !== undefined) for (const part of res.text.split('\n\n')) onData(part);
    return res;
  };
  const call = await client(transport).generate({
    system: 's', user: 'u', schema: YEAR_PLAN_SCHEMA, check: checkYearPlan,
    onAlive: () => beats.push(1),
  });
  assert.equal(call.ok, true);
  assert.ok(beats.length >= 2, `只叫了 ${beats.length} 次 —— 长思考期间房间会以为它死了`);
});

test('网关不转发流式接口（404）→ 整场改走一次性的，不是每次白试一遍', async () => {
  const urls: string[] = [];
  const transport: Transport = async (req) => {
    urls.push(req.url);
    if (req.url.includes(':streamGenerateContent')) return { status: 404, text: 'not found' };
    return plain(GOOD_PLAN);
  };
  const call = await client(transport).generate({
    system: 's', user: 'u', schema: YEAR_PLAN_SCHEMA, check: checkYearPlan,
  });
  assert.equal(call.ok, true, '一次性那条路要能兜住');
  assert.equal(urls.length, 2, '先试流式、再走一次性');
  assert.ok(urls[1]?.includes(':generateContent') && !urls[1]?.includes('stream'));
});

test('★ 总时限默认 0（不封顶）—— 慢就慢没事，判死靠静默那条', () => {
  assert.equal(DEFAULT_SETTINGS.timeoutMs, 0);
  assert.equal(DEFAULT_SETTINGS.stallMs, 60_000);
  assert.equal(DEFAULT_SETTINGS.thinkingBudget, -1, '默认让它自己想 —— 使用者的裁定是「慢就慢没事」');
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
    loans: {
      ...RULES.loans,
      longTermRate: { num: 2, den: 7 },
      shortTermRate: { num: 3, den: 11 },
      // ⚠️ 高利贷利率也要一起换掉，否则下面那条「不许出现 20%」会误报：
      //    它的真实值恰好也是 20%，与违约罚率撞了。这不是它写死了，
      //    是**这份扰动没覆盖到它** —— 判据是「换掉所有来源之后旧值必须消失」，
      //    漏掉一个来源，测的就变成了「另一个字段的值」。
      otherLoans: { ...RULES.loans.otherLoans, rate: { num: 7, den: 19 } },
    },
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

  // ---------------------------------------------------------------------------
  // ⚖️ 这个上限从 1200 提到 2600，是一次**有意的反悔**，记在这里：
  //
  // 原来那条的理由是「底稿太长会挤掉观测的位置，也更容易让模型跑偏」。
  // 前半句在真机上不成立 —— 整条 prompt 现在约 5000 字符，而上下文是百万级的。
  // 后半句成立，但使用者的反馈把代价摆到了另一边：**「感觉现在不够强大」**。
  //
  // 诊断下来，弱的原因不是话太多，是**话里没有算术**：
  // 原来的底稿只有一串参数（利率多少、几季安装），而打得好的玩家脑子里装的是
  // 由参数导出的三个数 —— 一年能造几个、一年雷打不动烧多少、现在还能借多少。
  // 加进去的每一段都对应一个具体的决策，不是背景介绍。
  //
  // 上限仍然留着，只是抬高了：它挡的是「后来的人顺手往里加两句」这类无边界增长。
  // 想再抬之前，先回答「新加的这段直接影响哪一个输出字段」。
  assert.ok(text.length < 2600, `规则底稿 ${text.length} 字，超了 —— 每一段都要能说出它影响哪个输出字段`);
});

test('★ 说给模型听的话里，订货会的机制不能缺 —— 缺了它投放表只能靠猜', () => {
  // 这一条守的是「不够强大」那次反馈里最要紧的一半。
  // 模型真正要决定的是**每一格投多少**，而不知道「广告费只买挑单顺序」这件事，
  // 那个决定就没有依据：要么均匀撒到二十个格子（每格都排最后），
  // 要么全压一格（别的格子一张都拿不到）。两种都是真机上见过的打法。
  const text = P.meeting(RULES, 6);
  for (const must of ['挑单', '参选', '由内向外', 'maxTotalQty']) {
    assert.ok(text.includes(must), `订货会那一段没说到「${must}」`);
  }
});

test('三种性格各有各的话，不是同一句换个词', () => {
  const all = [P.persona.cautious, P.persona.balanced, P.persona.aggressive];
  assert.equal(new Set(all).size, 3);
  for (const t of all) assert.ok(t.length >= 20);
});

// ============================================================================
// ⑤ 设置：讲师控台的那一处
// ============================================================================

test('没配 key 时所有环节自动关着 —— 不报错，就是没有 AI', () => {
  const svc = createLlmService({ clock: manualClock(0), dataDir: null });
  assert.equal(svc.view().ready, false);
  assert.equal(svc.view().hasKey, false);
  for (const f of LLM_FEATURES) assert.equal(svc.enabled(f), false, `${f} 不该在没配 key 时可用`);
  assert.equal(svc.client(), null, '没配齐就该拿不到客户端，调用方据此走规则路径');
});

test('★ 配齐三样就全部就绪，四个环节默认全开 —— 不该让讲师再一个个打开', () => {
  const svc = createLlmService({ clock: manualClock(0), dataDir: null });
  svc.update({ baseUrl: 'https://gw.example', model: 'm', apiKey: 'k-abcd1234' });
  assert.equal(svc.view().ready, true);
  for (const f of LLM_FEATURES) assert.equal(svc.enabled(f), true, `${f} 应当默认开着`);
});

test('★ key 只进不出：view 里没有它，只有末四位', () => {
  const svc = createLlmService({ clock: manualClock(0), dataDir: null });
  svc.update({ baseUrl: 'https://gw.example', model: 'm', apiKey: 'super-secret-9876' });
  const v = svc.view() as unknown as Record<string, unknown>;
  assert.equal(v.apiKey, undefined, '控台那一份里绝不能有 apiKey');
  assert.equal(JSON.stringify(v).includes('super-secret'), false);
  assert.equal(svc.view().keyTail, '9876');
});

test('★ 改别的设置不会把 key 清掉 —— 空字符串 = 不动', () => {
  const svc = createLlmService({ clock: manualClock(0), dataDir: null });
  svc.update({ baseUrl: 'https://gw.example', model: 'm', apiKey: 'k-1111' });
  svc.update({ temperatureTenths: 3 });          // 完全没提 apiKey
  assert.equal(svc.view().hasKey, true);
  svc.update({ apiKey: '' });                    // 显式传空
  assert.equal(svc.view().hasKey, true, '空字符串是「不动」，不是「清空」');
  assert.equal(svc.view().temperatureTenths, 3);
});

test('单个环节关掉之后只影响那一个', () => {
  const svc = createLlmService({ clock: manualClock(0), dataDir: null });
  svc.update({ baseUrl: 'b', model: 'm', apiKey: 'k' });
  svc.update({ features: { ...svc.view().features, advisor: false } });
  assert.equal(svc.enabled('advisor'), false);
  assert.equal(svc.enabled('seat'), true);
});

test('★ 预算用完之后所有环节自动落回规则 —— 账单是月底才知道的', () => {
  const svc = createLlmService({ clock: manualClock(0), dataDir: null });
  svc.update({ baseUrl: 'b', model: 'm', apiKey: 'k', maxCallsPerGame: 3 });
  svc.record('ok', 2, 100, '');
  assert.equal(svc.enabled('seat'), true);
  svc.record('repaired', 2, 100, ''); // 预算按 requests 扣，不是按调用次数
  assert.equal(svc.enabled('seat'), false);
  assert.equal(svc.stats().calls, 4);
  svc.resetBudget();
  assert.equal(svc.enabled('seat'), true);
});

test('统计把「一次就对」「修一下才对」「落回规则」分开 —— AI 变笨是隐形的', () => {
  const svc = createLlmService({ clock: manualClock(0), dataDir: null });
  svc.record('ok', 1, 10, '');
  svc.record('repaired', 2, 20, '');
  svc.record('offline', 1, 30, 'timeout');
  const s = svc.stats();
  assert.deepEqual([s.ok, s.repaired, s.fallback], [1, 1, 1]);
  assert.equal(s.lastOutcome, 'offline');
  assert.equal(s.lastDetail, 'timeout');
});

test('顾问限流：每分钟到上限就拒，过了一分钟又能问', () => {
  const clock = manualClock(0);
  const svc = createLlmService({ clock, dataDir: null });
  svc.update({ baseUrl: 'b', model: 'm', apiKey: 'k', advisorPerMinute: 2 });
  assert.equal(svc.takeAdvisorSlot('S1'), true);
  assert.equal(svc.takeAdvisorSlot('S1'), true);
  assert.equal(svc.takeAdvisorSlot('S1'), false, '第三次要拦下来');
  assert.equal(svc.takeAdvisorSlot('S2'), true, '限的是每个席位，不是全班');
  clock.advance(61_000);
  assert.equal(svc.takeAdvisorSlot('S1'), true);
});

test('设置落盘并且能读回来，key 也在里面', () => {
  const dir = mkdtempSync(pathJoin(tmpdir(), 'llm-'));
  const a = createLlmService({ clock: manualClock(0), dataDir: dir });
  a.update({ baseUrl: 'https://gw.example', model: 'm', apiKey: 'k-7777', persona: 'aggressive' });

  const b = createLlmService({ clock: manualClock(0), dataDir: dir });
  assert.equal(b.view().ready, true);
  assert.equal(b.view().keyTail, '7777');
  assert.equal(b.view().persona, 'aggressive');

  // ⚠️ 落盘文件权限：key 是明文，至少不能让同机别的用户读到
  assert.equal(statSync(pathJoin(dir, 'llm.json')).mode & 0o077, 0);
});

test('★ 老存档里的 timeoutMs 不许直接沿用 —— 它换过意思了', () => {
  // 加 stallMs 之前，timeoutMs 是「等模型的上限」，默认 20 秒；
  // 现在它是「总时限」，默认 0（不封顶）。直接沿用的后果是：讲师什么都没改，
  // AI 却在 20 秒被砍掉 —— 而一次带思考的调用真机上就要 21 秒。
  // **升级完反而全线落回规则，且无人知晓。**
  const dir = mkdtempSync(pathJoin(tmpdir(), 'llm-migrate-'));
  const old = { settings: { baseUrl: 'https://gw', model: 'm', timeoutMs: 20_000 }, apiKey: 'k' };
  writeFileSync(pathJoin(dir, 'llm.json'), JSON.stringify(old), 'utf8');

  const svc = createLlmService({ clock: manualClock(0), dataDir: dir });
  const v = svc.view();
  assert.equal(v.baseUrl, 'https://gw', '别的设置要照常读回来');
  assert.equal(v.timeoutMs, DEFAULT_SETTINGS.timeoutMs, '换过意思的那个要退回新默认值');
  assert.equal(v.stallMs, DEFAULT_SETTINGS.stallMs);
});

test('控台存过就以控台为准，环境变量只在没存过时兜底', () => {
  const dir = mkdtempSync(pathJoin(tmpdir(), 'llm-'));
  const a = createLlmService({ clock: manualClock(0), dataDir: dir, envKey: 'env-0000' });
  assert.equal(a.view().keyTail, '0000', '没存过时用环境变量');
  a.update({ apiKey: 'console-1234' });

  const b = createLlmService({ clock: manualClock(0), dataDir: dir, envKey: 'env-0000' });
  assert.equal(b.view().keyTail, '1234', '存过之后就该以控台为准，不存在「听谁的」');
});

// ============================================================================
// ⑥ 自检
// ============================================================================

test('★ 自检把两种 key 放法都试一遍，通了的那种自动记下来', async () => {
  // 网关只认查询串的情况：讲师默认选的是请求头，自检要替他找出来并改掉，
  // 而不是丢一个 401 让他自己猜
  const seen: string[] = [];
  const transport: Transport = async (req) => {
    seen.push(req.url.includes('key=') ? 'query' : 'header');
    if (!req.url.includes('key=')) return { status: 401, text: 'missing key' };
    return { status: 200, text: JSON.stringify({ models: [{ name: 'models/g1', supportedGenerationMethods: ['generateContent'] }] }) };
  };
  const svc = createLlmService({ clock: manualClock(0), dataDir: null, transport });
  svc.update({ baseUrl: 'https://gw.example', model: 'm', apiKey: 'k' });

  const res = await selfCheck(svc);
  assert.equal(res.ok, true);
  assert.equal(res.worked, 'query');
  assert.deepEqual(seen, ['header', 'query'], '先试讲师选的那种，不通再试下一种');
  assert.equal(res.verified, 'models', '列模型这条路通了，模型可以做成下拉');
  assert.equal(svc.view().keyPlacement, 'query', '通了的那种要留下来，别让他自己去猜单选框');
  assert.deepEqual(res.models.map((m) => m.id), ['g1']);
});

test('两种都不通时，两条错误分开报 —— 只说「失败」排查不动', async () => {
  const svc = createLlmService({
    clock: manualClock(0),
    dataDir: null,
    transport: async () => ({ status: 0, text: 'ENOTFOUND gw.example' }),
  });
  svc.update({ baseUrl: 'https://gw.example', model: 'm', apiKey: 'k' });
  const res = await selfCheck(svc);
  assert.equal(res.ok, false);
  assert.ok(res.detail.includes('models/header:'));
  assert.ok(res.detail.includes('models/query:'));
  assert.ok(res.detail.includes('generate/header:'), '列模型不通之后还要试真正的生成接口');
});

test('★ 网关只转发 generateContent（列模型 404）→ 仍然算通，模型名手填', async () => {
  // 真机上撞出来的：**很多代理网关只转发生成接口**。
  // 自检如果只看列模型，就会把一个完全能用的网关判成「不通」——
  // 而讲师照着排查一晚上也查不出问题在哪，因为问题不在他那边。
  const hits: string[] = [];
  const transport: Transport = async (req) => {
    const isList = !req.url.includes(':generateContent');
    hits.push(isList ? 'list' : 'generate');
    if (isList) return { status: 404, text: 'not found' };
    return {
      status: 200,
      text: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'pong' }] }, finishReason: 'STOP' }] }),
    };
  };
  const svc = createLlmService({ clock: manualClock(0), dataDir: null, transport });
  svc.update({ baseUrl: 'https://gw.example', model: 'gemini-x', apiKey: 'k' });

  const res = await selfCheck(svc);
  assert.equal(res.ok, true, '生成接口通了就该算通 —— 那才是我们真正要用的那个');
  assert.equal(res.verified, 'generate');
  assert.deepEqual(res.models, [], '列不出来就没有下拉，界面退回手填');
  assert.ok(hits.includes('generate'), '列模型不通之后必须去打生成接口');
});

test('★ 200 但回文里没有 models 数组 → 算这条路不通，去试生成接口', async () => {
  // 有些网关对任何路径都回 200（一个空对象、一段占位 JSON、甚至一份别的东西）。
  // 当成「列出来了，只是一个都没有」的话，自检会说「通了」、下拉是空的，
  // 而**真正要用的生成接口从来没被试过** —— 讲师要等到上课才发现不能用。
  const hits: string[] = [];
  const transport: Transport = async (req) => {
    const isList = !req.url.includes(':generateContent');
    hits.push(isList ? 'list' : 'generate');
    if (isList) return { status: 200, text: JSON.stringify({ ok: true, message: 'hello' }) };
    return {
      status: 200,
      text: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'pong' }] }, finishReason: 'STOP' }] }),
    };
  };
  const svc = createLlmService({ clock: manualClock(0), dataDir: null, transport });
  svc.update({ baseUrl: 'https://gw.example', model: 'gemini-x', apiKey: 'k' });

  const res = await selfCheck(svc);
  assert.equal(res.ok, true);
  assert.equal(res.verified, 'generate', '答不出模型就不算「列模型这条路通了」');
  assert.ok(hits.includes('generate'));
});

test('★ 第三种 key 放法：Authorization: Bearer（自建代理网关很常见）', async () => {
  const transport: Transport = async (req) => {
    const auth = req.headers.authorization ?? '';
    if (!auth.startsWith('Bearer ')) return { status: 401, text: 'unauthorized' };
    return { status: 200, text: JSON.stringify({ models: [{ name: 'models/g1', supportedGenerationMethods: ['generateContent'] }] }) };
  };
  const svc = createLlmService({ clock: manualClock(0), dataDir: null, transport });
  svc.update({ baseUrl: 'https://gw.example', model: 'm', apiKey: 'k' });

  const res = await selfCheck(svc);
  assert.equal(res.ok, true);
  assert.equal(res.worked, 'bearer');
  assert.equal(svc.view().keyPlacement, 'bearer', '通了的那种要留下来');
});

test('列模型不通、又还没填模型名 → 不去白打生成接口，直接说「先填模型名」', async () => {
  const hits: string[] = [];
  const transport: Transport = async (req) => {
    hits.push(req.url);
    return { status: 404, text: 'nope' };
  };
  const svc = createLlmService({ clock: manualClock(0), dataDir: null, transport });
  svc.update({ baseUrl: 'https://gw.example', apiKey: 'k' }); // 没有 model

  const res = await selfCheck(svc);
  assert.equal(res.ok, false);
  assert.ok(hits.every((u) => u.endsWith('/models') || u.includes('/models?')), '不该拿空模型名去打生成接口');
});

test('没配 key 就点自检：给一个明确的原因，不去打网络', async () => {
  let hits = 0;
  const svc = createLlmService({
    clock: manualClock(0),
    dataDir: null,
    transport: async () => { hits += 1; return { status: 200, text: '{}' }; },
  });
  const res = await selfCheck(svc);
  assert.equal(res.ok, false);
  assert.equal(res.detail, 'NO_KEY_OR_BASEURL');
  assert.equal(hits, 0);
});
