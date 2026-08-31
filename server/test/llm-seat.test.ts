// AI 席位 —— 脱敏 / 三次独立调用 / 兜底 / 接线 / 回放
//
// ┌────────────────────────────────────────────────────────────────────┐
// │ 本文件一个网络请求都不发。（M7 验收第 5 条）                        │
// │ 传输是注入的，时钟是手动的 —— 「等 6 秒」是一次函数调用。           │
// └────────────────────────────────────────────────────────────────────┘
//
// 对着 M7 那七条验收标准逐条来。第 1 条（差分不变性）在
// `engine/test/redact.property.test.ts`，不在这里。

import test from 'node:test';
import assert from 'node:assert/strict';

import { apply, advanceTo } from '../../engine/apply.ts';
import { cardSpec } from '../../engine/draft/pool.ts';
import { RULES } from '../../engine/rules.ts';
import type { Observation } from '../../engine/redact.ts';
import { redactFor } from '../../engine/redact.ts';
import { MARKETS, PRODUCTS } from '../../engine/structure.ts';
import { P } from '../llm/prompt.ts';
import { createRuleBot } from '../../engine/seats/rule-bot.ts';
import { DEV_SESSION, withOverrides } from '../../engine/session.ts';
import { canonicalize } from '../../engine/snapshot.ts';
import { createInitialState } from '../../engine/state.ts';
import { manualClock } from '../clock.ts';
import { createGeminiClient } from '../llm/gemini.ts';
import { createLlmBridge, llmTasks } from '../llm/bridge.ts';
import {
  BRIEF_VOCABULARY,
  SELF_CODE,
  anonymize,
  askBid,
  askPlan,
  bidTag,
  brief,
  hitRate,
  planTag,
  type SeatDecision,
} from '../llm/seat.ts';
import { createLlmService, type LlmService } from '../llm/service.ts';
import type { LlmRequest, LlmResponse, Transport } from '../llm/transport.ts';
import {
  LLM_HOLD_MS,
  awaitLlm,
  createRoom,
  llmHolding,
  touchLlm,
  planOf,
  setController,
  startPlaying,
  tick,
  type Room,
  type Timings,
} from '../room.ts';

// ============================================================================
// 装置
// ============================================================================

/** ★ 队名故意写成学生真会填的样子 —— 脱敏这一条要拦的就是它 */
const NAMES = ['三班李伟组', '二班王小明队', '一班张三丰'] as const;

const SESSION = withOverrides(DEV_SESSION, {
  seed: 'llm-seat',
  teamCount: NAMES.length,
  devChecks: false,
  disclosure: 'ranksOnly',
});

const PLAN_JSON = {
  longLoanW: 30,
  targetLineCount: 3,
  preferredLine: 'automatic',
  focusProducts: ['P1', 'P2'],
  developMarket: 'regional',
  investIso: 'none',
  adBudgetW: 8,
  reason: '第一年先把产能建起来',
};

const BID_JSON = {
  ads: [{ market: 'local', product: 'P1', amountW: 4 }],
  prefs: {
    qtyWeight: 10, termPenalty: 6, deadlineWeight: 3,
    minUnitPriceW: 4, maxQty: 2, maxTotalQty: 4, acceptUnqualifiedIso: false,
  },
  reason: '本地市场竞争最少',
};

type Recorded = { readonly reqs: LlmRequest[]; readonly transport: Transport };

/** 回什么由 `pick` 决定；`pick` 返回 null 表示这一次让它挂掉 */
function fake(pick: (req: LlmRequest, n: number) => unknown): Recorded {
  const reqs: LlmRequest[] = [];
  return {
    reqs,
    transport: async (req, onData): Promise<LlmResponse> => {
      reqs.push(req);
      const body = pick(req, reqs.length);
      if (body === null) return { status: 0, text: 'network down' };
      // ★ 走的是流式接口，所以回文是 SSE。分两块喂，顺便验「还活着」的心跳
      const think = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: '想…', thought: true }] } }] })}\n\n`;
      const answer = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(body) }] }, finishReason: 'STOP' }] })}\n\n`;
      if (onData !== undefined) { onData(think); onData(answer); }
      return { status: 200, text: think + answer };
    },
  };
}

/** 猜这一次问的是规划还是出价：出价的 schema 里有 `ads` */
const isBidRequest = (req: LlmRequest): boolean => (req.body ?? '').includes('"ads"');
const answerBoth = (req: LlmRequest): unknown => (isBidRequest(req) ? BID_JSON : PLAN_JSON);

function service(transport: Transport): LlmService {
  const svc = createLlmService({ clock: manualClock(0), dataDir: null, transport });
  svc.update({ baseUrl: 'https://gw.example', apiKey: 'k-1', model: 'm' });
  return svc;
}

function observation(seatId = 'S1') {
  const state = createInitialState(RULES, SESSION, [...NAMES]);
  return redactFor(seatId, state, RULES, SESSION);
}

function askDeps(transport: Transport) {
  return {
    client: createGeminiClient(
      { baseUrl: 'https://gw.example', apiKey: 'k', model: 'm', timeoutMs: 1000, keyPlacement: 'header' as const, temperature: 0, thinkingBudget: 0, stallMs: 60_000 },
      { clock: manualClock(0), transport },
    ),
    rules: RULES,
    persona: 'balanced' as const,
  };
}

const RULE_BOT = createRuleBot('规则');

// ============================================================================
// ① 脱敏（M7 验收第 7 条）
// ============================================================================

test('★ 队名换成席位代号：自己是 SELF，别家用引擎给的席位号', () => {
  const a = anonymize(observation('S1'));
  assert.equal(a.self.name, SELF_CODE);
  assert.deepEqual(a.rivals.map((r) => r.name), ['S2', 'S3']);
  // 除了名字，别的一个字段都不许动 —— 脱敏不是删数据
  const raw = observation('S1');
  assert.equal(a.self.cashFen, raw.self.cashFen);
  assert.equal(canonicalize({ ...a, self: { ...a.self, name: '' }, rivals: [] }),
    canonicalize({ ...raw, self: { ...raw.self, name: '' }, rivals: [] }));
});

test('★ 局势速报里的每一个字符串都必须是引擎的 id —— 自由文本一个字都不许留', () => {
  // 这一条不认识「队名」，它只认识「这不是一个合法 id」。
  // 所以将来谁往速报里加一个带自由文本的字段，它会当场红 —— 而不是等到
  // 某一天学生把真名填进队名、跟着 prompt 发出去。
  const b = brief(observation('S1'), RULES);
  const allowed = new Set<string>([...BRIEF_VOCABULARY, 'R1', 'R2', 'R3', 'R4',
    'ISO9000', 'ISO14000', 'manual', 'automatic', 'flexible', 'leased',
    'large', 'small', 'long', 'short', 'emergency', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6']);
  const strings: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === 'string') strings.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(b);
  assert.ok(strings.length > 0, '速报里一个字符串都没有？那这条测试等于没跑');
  for (const s of strings) assert.ok(allowed.has(s), `速报里出现了不认识的字符串「${s}」`);
});

test('★ 整条 prompt 里不出现任何队名（system + user 一起搜）', async () => {
  const f = fake(answerBoth);
  await askPlan(askDeps(f.transport), observation('S1'), RULE_BOT.planYear(observation('S1'), RULES));
  const obs = observation('S1');
  await askBid(askDeps(f.transport), obs, PLAN_JSON as never, null, RULE_BOT.bid(obs, PLAN_JSON as never, RULES, null));

  assert.equal(f.reqs.length, 2);
  for (const req of f.reqs) {
    const sent = req.body ?? '';
    for (const name of NAMES) {
      assert.ok(!sent.includes(name), `prompt 里出现了队名「${name}」`);
    }
    assert.ok(sent.includes(SELF_CODE), '代号应当在，否则模型不知道哪家是自己');
  }
});

// ============================================================================
// ② 三次独立调用（M7 验收第 2 条）
// ============================================================================

test('★ 三个 AI 席位 = 三次独立调用，而且每一次只带自己那一份观测', async () => {
  const f = fake(answerBoth);
  const svc = service(f.transport);
  const { room, timings } = setup();
  let r = allBots(room);
  const clock = manualClock(0);
  const bridge = createLlmBridge({ service: svc });

  r = startPlaying(r, clock, timings);
  r = bridge.schedule(r, clock, () => undefined);
  await flush(bridge);

  const plans = f.reqs.filter((q) => !isBidRequest(q));
  assert.equal(plans.length, 3, '三家就是三次，不许合并');

  // 三次的内容必须互不相同 —— 合并成一次的话它们会一模一样
  const bodies = new Set(plans.map((q) => q.body ?? ''));
  assert.equal(bodies.size, 3, '三次调用的 prompt 完全一样，说明观测没按席位分开');

  // 速报是**投影**不是序列化：引擎的原始字段名一个都不该出现
  for (const q of plans) {
    const sent = q.body ?? '';
    for (const key of ['adSpend', 'receivablesFen', 'equityFen', 'expenseZoneFen', 'rndPhases']) {
      assert.ok(!sent.includes(`\\"${key}\\"`), `prompt 里出现了引擎的原始字段名 ${key}，说明观测是原样序列化的`);
    }
    // 别家只给代号和破产与否 —— 一个金额字段都没有
    const rivals = brief(observation('S1'), RULES).rivals;
    assert.deepEqual(rivals.map((r) => Object.keys(r).sort()), [['bankrupt', 'code'], ['bankrupt', 'code']]);
  }
});

test('askPlan 的签名只吃一个 Observation —— 想合并也没有复数形式可用', () => {
  // 这条看起来平凡，但它是上一条的**结构性**保证：
  // 「三次独立调用」不是靠调用方自觉，是靠这一层压根造不出「三家合一」的观测。
  assert.equal(askPlan.length, 3, 'askPlan(deps, obs, fallback)');
  assert.equal(askBid.length, 5, 'askBid(deps, obs, plan, trial, fallback)');
});

// ============================================================================
// ③ 兜底（M7 验收第 3 条）
// ============================================================================

test('模型挂了就用规则那份，标 llm_fallback，值逐字节等于 RuleBot 的', async () => {
  const f = fake(() => null);
  const obs = observation('S1');
  const fallback = RULE_BOT.planYear(obs, RULES);
  const got = await askPlan(askDeps(f.transport), obs, fallback);
  assert.equal(got.source, 'llm_fallback');
  assert.equal(canonicalize(got.value), canonicalize(fallback));
  assert.equal(got.reason, '');
});

test('模型给了荒唐数值 → 夹回来照用，标 llm_repaired（不是失败）', async () => {
  const f = fake(() => ({ ...PLAN_JSON, longLoanW: 999_999 }));
  const obs = observation('S1');
  const got = await askPlan(askDeps(f.transport), obs, RULE_BOT.planYear(obs, RULES));
  assert.equal(got.source, 'llm_repaired');
  assert.ok(got.value.longLoanW < 999_999);
});

test('一次就对 → llm，并且把那句「为什么」带回来（D9：AI 要能被讲评）', async () => {
  const f = fake(answerBoth);
  const obs = observation('S1');
  const got = await askPlan(askDeps(f.transport), obs, RULE_BOT.planYear(obs, RULES));
  assert.equal(got.source, 'llm');
  assert.equal(got.value.longLoanW, 30);
  assert.equal(got.reason, PLAN_JSON.reason);
});

// ============================================================================
// ④ 接线：什么时候问、问不问
// ============================================================================

test('llmTasks：大厅里不问；开课之后先问年度规划', () => {
  const { room, timings } = setup();
  const clock = manualClock(0);
  const lobby = allBots(room);
  assert.deepEqual(llmTasks(lobby), [], '大厅里就开始烧 token 没道理');

  const playing = startPlaying(lobby, clock, timings);
  const tasks = llmTasks(playing);
  assert.equal(tasks.length, 3);
  assert.ok(tasks.every((t) => t.kind === 'plan' && t.tag === planTag(1)));
});

test('llmTasks：只问讲师明确转成托管的席位，不问「还没人来」的空席位', () => {
  const { room, timings } = setup();
  const clock = manualClock(0);
  let r = setController(room, 'S1', 'bot');
  r = startPlaying(r, clock, timings);
  assert.deepEqual(llmTasks(r).map((t) => t.seatId), ['S1']);
});

test('llmTasks：问过的不再问 —— 失败也算问过（重试在课堂上表现为「又卡了一次」）', async () => {
  const f = fake(() => null);
  const svc = service(f.transport);
  const clock = manualClock(0);
  const bridge = createLlmBridge({ service: svc });
  const { room, timings } = setup();
  let r = startPlaying(allBots(room), clock, timings);

  r = bridge.schedule(r, clock, (mut) => { r = mut(r); });
  await flush(bridge);
  assert.equal(r.llmLog.length, 3);
  assert.ok(r.llmLog.every((d) => d.source === 'llm_fallback'));

  const before = f.reqs.length;
  r = bridge.schedule(r, clock, (mut) => { r = mut(r); });
  await flush(bridge);
  assert.equal(f.reqs.length, before, '同一个 tag 又问了一次');
});

test('冻结时一个请求都不发 —— 老师在讲课，停表就该真的停', async () => {
  const f = fake(answerBoth);
  const svc = service(f.transport);
  const clock = manualClock(0);
  const bridge = createLlmBridge({ service: svc });
  const { room, timings } = setup();
  let r = startPlaying(allBots(room), clock, timings);

  clock.freeze();
  r = bridge.schedule(r, clock, () => undefined);
  await flush(bridge);
  assert.equal(f.reqs.length, 0);
  assert.deepEqual(r.llmWait, []);

  clock.thaw();
  r = bridge.schedule(r, clock, () => undefined);
  await flush(bridge);
  assert.equal(f.reqs.length, 3, '解冻之后才该开始问');
});

test('没配 key / 环节关掉 → 一个请求都不发，房间与没有 AI 时逐字节相同', async () => {
  for (const svc of [
    createLlmService({ clock: manualClock(0), dataDir: null }),
    (() => { const s = service(fake(answerBoth).transport); s.update({ features: { seat: false, review: true, advisor: true, debrief: true } }); return s; })(),
  ]) {
    const clock = manualClock(0);
    const bridge = createLlmBridge({ service: svc });
    const { room, timings } = setup();
    const r = startPlaying(allBots(room), clock, timings);
    const after = bridge.schedule(r, clock, () => undefined);
    await flush(bridge);
    assert.equal(after, r, '没有 AI 的时候连房间对象都不该换一个');
  }
});

test('★ 预算用完之后自动停 —— 账单是月底才知道的', async () => {
  const f = fake(answerBoth);
  const svc = service(f.transport);
  svc.update({ maxCallsPerGame: 2 });
  const clock = manualClock(0);
  const bridge = createLlmBridge({ service: svc });
  const { room, timings } = setup();
  let r = startPlaying(allBots(room), clock, timings);

  r = bridge.schedule(r, clock, (mut) => { r = mut(r); });
  await flush(bridge);
  const spent = f.reqs.length;
  assert.ok(spent >= 2 && spent <= 3);

  // 下一年的规划不该再问了
  r = bridge.schedule(r, clock, (mut) => { r = mut(r); });
  await flush(bridge);
  assert.equal(f.reqs.length, spent);
});

// ============================================================================
// ⑤ 等待有上限：课堂绝不等模型
// ============================================================================

test('★ 模型不回来时屏障最多等 LLM_HOLD_MS，之后照常推进', () => {
  const clock = manualClock(0);
  const { room, timings } = setup();
  let r = startPlaying(allBots(room), clock, timings);
  // 手工挂三个永远不会被 settle 的等待，模拟「网关吞了请求」
  const hung = r.seats.map((s) => ({ seatId: s.seatId, tag: planTag(1), until: { atVirtualMs: LLM_HOLD_MS } }));
  r = { ...r, llmWait: hung };

  const held = tick(r, clock, timings);
  assert.equal(held.changed, false, '还在等的时候不该推进');

  clock.advance(LLM_HOLD_MS + 1);
  const moved = tick(held.room, clock, timings);
  assert.equal(moved.changed, true, '到点了就该照常往下走');
});

test('★ 想得慢但一直在出块 → 一直等着；彻底没声了才回退', async () => {
  // 使用者的裁定：**「慢就慢没事，时限无上限；60 秒内没返回（包括思考）就回退。」**
  //
  // 这一条是它的全部落地。没有它，一次认真思考的调用（真机上量到 20 秒、
  // 思考块每 1.5 秒一块）会在固定的等待上限到点时被判死，而它其实好好地活着 ——
  // 现象是「AI 每次都落回规则」，而统计上每一次调用都是成功的。
  const clock = manualClock(0);
  const svc = service(fake(answerBoth).transport);
  const stall = svc.view().stallMs;

  // 手工模拟：挂一条等待，然后每隔「静默时限的一半」心跳一次，共走过三倍的静默时限
  const { room, timings } = setup();
  let r = startPlaying(allBots(room), clock, timings);
  r = awaitLlm(r, 'S1', planTag(1), clock, stall);

  for (let i = 0; i < 6; i++) {
    clock.advance(stall / 2);
    assert.equal(llmHolding(r, clock), true, `第 ${i + 1} 次心跳前就不等了 —— 慢被当成了故障`);
    r = touchLlm(r, 'S1', planTag(1), clock, stall);
  }
  assert.ok(clock.now() > stall * 2, '这一局已经等了两倍于静默时限，而它一直是活的');

  // 停止心跳 → 一个静默时限之后就不等了
  clock.advance(stall + 1);
  assert.equal(llmHolding(r, clock), false, '彻底没声了还在等，那课堂就被吊死了');
});

test('心跳摸不到已经放弃的那条等待 —— 迟到的心跳不许把屏障复活', () => {
  const clock = manualClock(0);
  const { room, timings } = setup();
  let r = startPlaying(allBots(room), clock, timings);
  r = awaitLlm(r, 'S1', planTag(1), clock, 1000);
  clock.advance(1001);
  assert.equal(llmHolding(r, clock), false);
  r = touchLlm(r, 'S1', planTag(1), clock, 1000);
  assert.equal(llmHolding(r, clock), false, '过期的等待被心跳救活了，屏障会莫名其妙又卡住');
});

test('★ 迟到的答案要丢掉，不能补用 —— 否则计划和投放表会自相矛盾', async () => {
  const f = fake(answerBoth);
  const svc = service(f.transport);
  const clock = manualClock(0);
  const bridge = createLlmBridge({ service: svc });
  const { room, timings } = setup();
  let r = startPlaying(allBots(room), clock, timings);

  r = bridge.schedule(r, clock, (mut) => { r = mut(r); });
  // 等待挂上了，但在答案回来之前时间过去了
  assert.equal(r.llmWait.length, 3);
  clock.advance(LLM_HOLD_MS + 1);
  await flush(bridge);

  assert.deepEqual(r.plans, [], '过期之后模型的计划不该再落进来');
  assert.equal(r.llmLog.length, 3, '但仍要记一笔 —— 讲师要看得到「这一局模型都迟到了」');
});

test('答案准时回来 → 进 room.plans，planOf 拿到的就是模型那份', async () => {
  const f = fake(answerBoth);
  const svc = service(f.transport);
  const clock = manualClock(0);
  const bridge = createLlmBridge({ service: svc });
  const { room, timings } = setup();
  let r = startPlaying(allBots(room), clock, timings);

  r = bridge.schedule(r, clock, (mut) => { r = mut(r); });
  await flush(bridge);

  assert.equal(r.plans.length, 3);
  assert.equal(planOf(r, 'S1').longLoanW, PLAN_JSON.longLoanW);
  assert.equal(planOf(r, 'S1').adBudgetW, PLAN_JSON.adBudgetW);
  assert.deepEqual(r.llmWait, [], 'settle 之后等待要摘干净');
  assert.equal(hitRate(r.llmLog), 100);
  assert.equal(r.llmLog[0]?.reason, PLAN_JSON.reason);
});

// ============================================================================
// ⑥ 回放不重调模型（M7 验收第 6 条）
// ============================================================================

test('★ 从 moves 回放一整段，不需要模型也不需要网络，结果逐字节相同', async () => {
  const f = fake(answerBoth);
  const svc = service(f.transport);
  const clock = manualClock(0);
  const bridge = createLlmBridge({ service: svc });
  const { room, timings } = setup();
  let r = startPlaying(allBots(room), clock, timings);

  // 打几组，让 AI 席位真的做出动作
  for (let i = 0; i < 12; i++) {
    r = bridge.schedule(r, clock, (mut) => { r = mut(r); });
    await flush(bridge);
    clock.advance(LLM_HOLD_MS + 1);
    r = tick(r, clock, timings).room;
  }
  assert.ok(r.moves.length > 0, '这一局什么都没发生，后面的断言就没意义了');

  // ★ 回放：日志里记的是**动作**不是意图，所以这里连一个 service 都不需要。
  //   「回放不重调模型」不是靠自觉，是结构上就没有可调的地方 —— 这是 M5 的
  //   持久化格式带来的，M7 一个字都没改。
  let replayed = createInitialState(RULES, SESSION, [...NAMES]);
  for (const m of r.moves) {
    if (m.t === 'action') {
      const out = apply(replayed, m.action, RULES, SESSION);
      if (out.ok) replayed = out.state;
    } else {
      const out = advanceTo(replayed, m.index, RULES, SESSION);
      if (out.ok) replayed = out.state;
    }
  }
  assert.equal(canonicalize(replayed), canonicalize(r.state), '回放出来的不是同一局');
});

// ============================================================================
// ⑥.5 ★ 整局的调用量 —— D9 的预算就是回归判据
// ============================================================================

test('★ 全托管打完一整局：每席位 16 次调用（6 次规划 + 10 次出价），与 D9 的预算逐条对上', async () => {
  // 这一条是本轮最值钱的回归测试，因为它抓到过**两个**真 bug，而两个都没有任何报错：
  //
  //   · 正式轮的投放表在同一次 tick 里就被 RuleBot 填掉了 → 每席位少 5 次 → 30
  //   · 年末清算把光标拖进下一年 Q1，整年的订货会被跳过 → 少 2 次 → 42
  //
  // 「少调了几次模型」是这两件事**唯一**的外部现象。统计上每一次调用都成功，
  // 日志里一条错误都没有 —— 只有把调用量和 D9 的预算摆在一起才看得出来。
  const f = fake(answerBoth);
  const svc = service(f.transport);
  svc.update({ maxCallsPerGame: 10_000 });
  const clock = manualClock(0);
  const bridge = createLlmBridge({ service: svc });
  const { room, timings } = setup();
  let r = startPlaying(allBots(room), clock, timings);

  for (let i = 0; i < 3000 && r.state.phase !== 'finished'; i++) {
    r = bridge.schedule(r, clock, (mut) => { r = mut(r); });
    await flush(bridge);
    r = tick(r, clock, timings).room;
  }
  assert.equal(r.state.phase, 'finished', '一整局没打完，下面的计数就不作数');

  const want: string[] = [];
  for (const seatId of ['S1', 'S2', 'S3']) {
    for (let y = 1; y <= RULES.global.years; y++) {
      want.push(`${seatId} ${planTag(y)}`);
      // 第一年没有订货会（两张赠单直接给，广告表从第二年才有）
      if (y >= 2) want.push(`${seatId} ${bidTag(y, 'trial')}`, `${seatId} ${bidTag(y, 'formal')}`);
    }
  }
  const got = r.llmLog.map((d) => `${d.seatId} ${d.tag}`);
  assert.deepEqual([...got].sort(), want.sort());
  assert.equal(got.length, 3 * 16, 'D9 算的就是 16 次/席位/局');
  assert.equal(hitRate(r.llmLog), 100);
});

// ============================================================================
// ⑦ 统计
// ============================================================================

test('命中率把 llm 与 llm_repaired 都算命中，只有落回规则算不命中', () => {
  const mk = (source: SeatDecision['source']): SeatDecision => ({ seatId: 'S1', tag: 't', source, reason: '', latencyMs: 1 });
  assert.equal(hitRate([]), 0);
  assert.equal(hitRate([mk('llm'), mk('llm_repaired'), mk('llm_fallback'), mk('llm')]), 75);
});

test('出价那一次的 tag 分得开试探轮和正式轮 —— 拿正式轮的答案填试探轮是错位', () => {
  assert.notEqual(bidTag(3, 'trial'), bidTag(3, 'formal'));
  assert.notEqual(bidTag(3, 'trial'), bidTag(4, 'trial'));
  assert.notEqual(planTag(3), bidTag(3, 'trial'));
});

// ============================================================================
// 小工具
// ============================================================================

function setup(): { room: Room; timings: Timings } {
  return createRoom({
    code: 'AI0001',
    hostToken: 'host',
    rules: RULES,
    session: SESSION,
    seatNames: [...NAMES],
    requireJoinApproval: false,
  });
}

/** 三个席位全部转成讲师明确指定的托管 */
function allBots(room: Room): Room {
  let r = room;
  for (const s of room.seats) r = setController(r, s.seatId, 'bot');
  return r;
}

/** 把在飞的请求跑完。假传输是立刻 resolve 的，所以几个宏任务就够 */
async function flush(bridge: { inFlight(): number }): Promise<void> {
  for (let i = 0; i < 200 && bridge.inFlight() > 0; i++) {
    await new Promise((r) => setImmediate(r));
  }
  assert.equal(bridge.inFlight(), 0, '还有请求没跑完，测试的断言会看到半截状态');
}

// ============================================================================
// ⑧ 说给模型听的话：数字必须跟着规则走，替它算的数必须算对
// ============================================================================
//
// ┌────────────────────────────────────────────────────────────────────┐
// │ 使用者的反馈是**「感觉现在不够强大」**，改法有两半：                 │
// │   ① prompt 里补上真正决定胜负的那几段算术（订货会机制、产能、地平线）│
// │   ② 速报里替它把三个数算好（还能造几个 / 已经欠几个 / 还能借多少）   │
// │                                                                    │
// │ 两半各有一个失效方式，而且都**不会报错**：                          │
// │   ① 有人把数字写死在 prompt 里 → 讲师改配置，模型按不存在的规则打   │
// │   ② 替它算的数算错了 → 它照着一个错的上限接单，年末整批违约         │
// │ 下面两组测试分别钉这两件事。                                        │
// └────────────────────────────────────────────────────────────────────┘

/** 把一个规则参数改掉，看说给模型的话跟不跟着变 */
function twist(patch: (r: typeof RULES) => typeof RULES): typeof RULES {
  return patch(RULES);
}

test('★ prompt 里的规则数字一个都不许写死 —— 改配置，说给模型的话必须跟着变', () => {
  // 与 `tools/check-handbook.mjs` 是同一条纪律的两种形态：
  // 学生手册是静态文本，只能靠一个检查器把它钉在配置上；
  // prompt 是**函数**，所以可以直接反过来验 —— 换一份规则，输出必须不同。
  const say = (r: typeof RULES): string =>
    [P.rules(r), P.traps(r), P.meeting(r, 3), P.cards(r, 3), P.task.planYear(3, 6, r)].join('\n');
  const base = say(RULES);

  const cases: readonly (readonly [string, typeof RULES])[] = [
    ['长贷利率', twist((r) => ({ ...r, loans: { ...r.loans, longTermRate: { num: 37, den: 100 } } }))],
    ['贷款额度倍数', twist((r) => ({ ...r, loans: { ...r.loans, creditLimitMultiplier: 7 } }))],
    ['起借额', twist((r) => ({ ...r, loans: { ...r.loans, minAmountFen: 4300 } }))],
    ['违约罚率', twist((r) => ({ ...r, penalties: { ...r.penalties, orderDefaultRate: { num: 41, den: 100 } } }))],
    ['贴现率', twist((r) => ({ ...r, receivables: { ...r.receivables, discountRate: { num: 13, den: 100 } } }))],
    ['所得税', twist((r) => ({ ...r, tax: { ...r.tax, incomeTaxRate: { num: 29, den: 100 } } }))],
    ['管理费', twist((r) => ({ ...r, global: { ...r.global, adminFeePerQuarterFen: 700 } }))],
    ['开局现金', twist((r) => ({ ...r, global: { ...r.global, initialCashFen: 12_300 } }))],
    ['紧急采购倍数', twist((r) => ({ ...r, emergencyPurchase: { ...r.emergencyPurchase, priceMultiplier: 5 } }))],
    ['参选门槛', twist((r) => ({ ...r, orderMeeting: { ...r.orderMeeting, minAdSpendToParticipateFen: 4700 } }))],
    ['一次产几个', twist((r) => ({ ...r, lineRules: { ...r.lineRules, batchSizePerLine: 3 } }))],
    ['线位上限', twist((r) => ({ ...r, maxLineSlots: 17 }))],
    ['国际市场要几期', twist((r) => ({
      ...r,
      markets: { ...r.markets, international: { ...r.markets.international, phasesRequired: 9 } },
    }))],
    ['市场开拓在第几季', twist((r) => ({
      ...r,
      marketDevelopment: { ...r.marketDevelopment, onlyInQuarter: 2 },
    }))],
  ];

  for (const [what, rules] of cases) {
    assert.notEqual(say(rules), base, `改了「${what}」而说给模型的话一个字没变 —— 那个数是写死在 prompt 里的`);
  }

  // 再挑几个验**变对了没有**（只验「变了」的话，写死成另一个常量也能骗过去）
  const twisted = twist((r) => ({
    ...r,
    loans: { ...r.loans, longTermRate: { num: 37, den: 100 }, creditLimitMultiplier: 7 },
    penalties: { ...r.penalties, orderDefaultRate: { num: 41, den: 100 } },
    orderMeeting: { ...r.orderMeeting, minAdSpendToParticipateFen: 4700 },
    maxLineSlots: 17,
  }));
  const text = say(twisted);
  for (const snippet of ['长贷年息 37%', '× 7 − 已借', '罚 41%', '≥ 47W', '最多 17 个线位']) {
    assert.ok(text.includes(snippet), `说给模型的话里找不到「${snippet}」`);
  }
  // 旧值必须**消失**，不是新旧并存
  for (const stale of ['长贷年息 10%', '× 3 − 已借', '罚 20%']) {
    assert.ok(!text.includes(stale), `改完配置之后，旧值「${stale}」还留在 prompt 里`);
  }
});

test('订单卡档位表与引擎的 cardSpec 逐条对上 —— 这张表不在 rules 里，只能这么钉', () => {
  const table = P.cards(RULES, RULES.global.years);
  for (const market of MARKETS) {
    const s = cardSpec(market);
    const want = s.qtyMin === s.qtyMax ? `单张 ${s.qtyMin} 个` : `单张 ${s.qtyMin}~${s.qtyMax} 个`;
    assert.ok(table.includes(want), `${market} 的数量档位对不上：应当是「${want}」`);
  }
});

test('订货会那一段必须说清「广告费买的是挑单顺序」—— 不说这句，投放表只能靠猜', () => {
  // 这是这套 AI 原来打得弱的头号原因：不知道广告费只决定先后顺序，
  // 模型要么均匀撒到二十个格子（每格都排最后），要么全压一格（别的格子一张不拿）。
  const text = P.meeting(RULES, 6);
  assert.ok(text.includes('挑单'), '没说广告费和挑单顺序的关系');
  assert.ok(text.includes('6 张卡'), '没说每格几张卡 —— 队数变了这句要跟着变');
  assert.notEqual(P.meeting(RULES, 6), P.meeting(RULES, 3), '队数没进这段话');
});

test('最后一年的规划任务要明说「长线投入来不及了」', () => {
  const last = P.task.planYear(RULES.global.years, RULES.global.years, RULES);
  const early = P.task.planYear(1, RULES.global.years, RULES);
  assert.ok(last.includes('最后一年'));
  assert.notEqual(last, early, '第 1 年和最后一年给的是同一句话 —— 那这句话等于没说');
});

// ---------------------------------------------------------------- 替它算的数

/** 手工拼一份观测：只动产线，别的照抄真实开局 */
function withLines(lines: readonly { type: string; installLeft: number }[], quarter = 0) {
  const base = observation('S1');
  const built: Observation['self']['lines'] = lines.map((l, i) => ({
    id: 100 + i,
    type: l.type as never,
    factoryId: 1,
    product: 'P1' as const,
    installPaidPhases: 0,
    installTotalPhases: l.installLeft,
    built: l.installLeft === 0,
    builtYear: 1,
    costFen: 0,
    accumDepFen: 0,
    inProgress: null,
  }));
  return quarter === 0
    ? { ...base, self: { ...base.self, lines: built } }
    : { ...base, phase: 'quarter' as const, quarter, self: { ...base.self, lines: built } };
}

test('★ capacityLeft 算的是「到年底还能造几个」—— 手算一遍对上', () => {
  // 自动线每 1 季出 1 个 → 满负荷 4 个/年；柔性线同样 4 个/年，但这一条还要装 2 季。
  // 年初（还剩 4 季）：4 + 4 + (4−2)×1 = 10
  const obs = withLines([
    { type: 'automatic', installLeft: 0 },
    { type: 'automatic', installLeft: 0 },
    { type: 'flexible', installLeft: 2 },
  ]);
  assert.equal(brief(obs, RULES).capacityLeft, 10);

  // 手工线每 2 季出 1 个 → 满负荷 2 个/年
  assert.equal(brief(withLines([{ type: 'manual', installLeft: 0 }]), RULES).capacityLeft, 2);
  // 一条线都没有 → 0。开局就是这个状态，而它恰恰是最容易乱接单的时候
  assert.equal(brief(withLines([]), RULES).capacityLeft, 0);
});

test('★ 季度越靠后，capacityLeft 越小 —— 第 4 季才想起来接单是来不及的', () => {
  const lines = [{ type: 'automatic', installLeft: 0 }, { type: 'automatic', installLeft: 0 }];
  const at = (q: number): number => brief(withLines(lines, q), RULES).capacityLeft;
  assert.equal(at(1), 8, '第 1 季还剩 4 季 → 2 条线 × 4');
  assert.equal(at(4), 2, '第 4 季只剩 1 季 → 2 条线 × 1');
  assert.ok(at(1) > at(2) && at(2) > at(3) && at(3) > at(4));
});

test('★ freeCapacity = 还能造的 − 已经欠的，为负就是已经超接了', () => {
  const obs = withLines([{ type: 'automatic', installLeft: 0 }]);
  const b = brief(obs, RULES);
  assert.equal(b.freeCapacity, b.capacityLeft - b.owedQty, 'maxTotalQty 的直接依据，这条恒等式不能破');
  // 开局那两张赠单就是「已经欠着的」—— 一条线都没有的时候它必然是负的
  const naked = brief(withLines([]), RULES);
  assert.ok(naked.owedQty > 0, '开局的赠单没算进 owedQty');
  assert.ok(naked.freeCapacity < 0, '一条线都没有却显示还能接单');
  assert.equal(PRODUCTS.reduce((s, p) => s + naked.owedByProduct[p], 0), naked.owedQty);
});

test('creditLeftW / fixedCostW 跟着规则走，不写死', () => {
  const obs = withLines([{ type: 'automatic', installLeft: 0 }]);
  const b = brief(obs, RULES);
  // 开局没有上年权益，也就借不了钱 —— 第一年的长贷额度是 0，这一条常被误会
  assert.equal(b.creditLeftW, (obs.self.priorYearEquityFen / 100) * RULES.loans.creditLimitMultiplier);
  const doubled = { ...RULES, loans: { ...RULES.loans, creditLimitMultiplier: RULES.loans.creditLimitMultiplier * 2 } };
  assert.equal(brief(obs, doubled).creditLeftW, b.creditLeftW * 2);

  // 固定开销：管理费 × 4 季 + 这条自动线的年维护（开局的厂房是租的，租金也算）
  const rent = obs.self.factories.filter((f) => !f.owned).reduce((s, f) => s + RULES.factories[f.type].rentPerYearFen, 0);
  const want =
    RULES.global.adminFeePerQuarterFen * RULES.global.quartersPerYear + RULES.lines.automatic.maintenancePerYearFen + rent;
  assert.equal(b.fixedCostW, want / 100);
});

test('★ 替它算的那几个数一个字符串都不引入 —— 脱敏那条防线不能被绕过', () => {
  // 第 ① 节那条「速报里每个字符串都必须是引擎的 id」是白名单式的。
  // 加派生字段时最容易犯的错是顺手塞一句人话进去（「产能紧张」之类），
  // 而那句话会跟着 prompt 一路发出去。这里再钉一次，只针对新加的那几个字段。
  const b = brief(withLines([{ type: 'automatic', installLeft: 0 }]), RULES);
  for (const key of ['capacityLeft', 'owedQty', 'freeCapacity', 'creditLeftW', 'fixedCostW', 'lineSlots', 'lineSlotsFree'] as const) {
    assert.equal(typeof b[key], 'number', `${key} 不是数字`);
  }
  for (const p of PRODUCTS) assert.equal(typeof b.owedByProduct[p], 'number');
});
