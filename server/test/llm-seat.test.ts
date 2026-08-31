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
import { RULES } from '../../engine/rules.ts';
import { redactFor } from '../../engine/redact.ts';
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
