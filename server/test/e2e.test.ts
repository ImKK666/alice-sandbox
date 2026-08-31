// ★ M5 七条验收标准的端到端检验
//
// 这里起的是**真的 HTTP 服务**，客户端走**真的 fetch + 真的 SSE 流**，
// 第 4 条还真的 `kill -9` 一个子进程再把它拉起来。
// 不 mock 传输层的理由很直接：M5 要防的故障全都长在传输层上 ——
// 掉线、缺口、代理缓冲、半行 JSON。mock 掉它们，测的就只剩下自己写的 mock 对不对。
//
// 时钟是手动的（`manualClock`），所以「断 30 秒」「冻 10 分钟」都是一次函数调用。
// 唯一真花时间的是第 4 条那个子进程。

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';

import { canonicalize } from '../../engine/snapshot.ts';
import type { LedgerEvent } from '../../engine/types.ts';
import { manualClock, type ManualClock } from '../clock.ts';
import { serve, type Hub } from '../hub.ts';
import type { Frame, HostCommand, JoinResponse, SoloInfo, SoloResponse } from '../protocol.ts';
import { SOLO_MIN_TEAMS } from '../protocol.ts';
import { currentGroup, roomInfo } from '../room.ts';

// ============================================================================
// 一个最小的 SSE 客户端
// ============================================================================

type Client = {
  readonly seatId: string;
  readonly token: string;
  /** 收到的帧，按序 */
  readonly frames: Frame[];
  /** 这条连接上收到的**原始字节数** —— 验收第 2 条量的就是它 */
  bytes: number;
  lastId: number;
  /**
   * 最后一次拿到的 `head`。
   *
   * ⚠️ 帧的 `head` 可以是 null（「只有房间信息变了」）—— 客户端必须**留着上一份**，
   *    而不是跟着置空。真客户端 `web/net/store.ts` 也是这么做的；
   *    这里的测试替身和它保持同一条语义，否则测的就不是真实行为。
   */
  head: Frame['head'];
  /** 自己那份流水，靠增量攒起来 */
  readonly log: LedgerEvent[];
  stop(): void;
  /** 等到至少收到 n 帧 */
  wait(n: number, timeoutMs?: number): Promise<void>;
};

async function connect(url: string, seatId: string, token: string, fromId = 0): Promise<Client> {
  const ac = new AbortController();
  const frames: Frame[] = [];
  const log: LedgerEvent[] = [];
  const client: Client = {
    seatId,
    token,
    frames,
    bytes: 0,
    lastId: fromId,
    head: null,
    log,
    stop: () => ac.abort(),
    async wait(n: number, timeoutMs = 2000): Promise<void> {
      const until = Date.now() + timeoutMs;
      while (frames.length < n) {
        if (Date.now() > until) throw new Error(`${seatId} 等第 ${n} 帧超时，只收到 ${frames.length} 帧`);
        await new Promise((r) => setTimeout(r, 5));
      }
    },
  };

  const headers: Record<string, string> = {};
  if (fromId > 0) headers['last-event-id'] = String(fromId);
  const res = await fetch(`${url}/api/stream?token=${token}`, { headers, signal: ac.signal });
  assert.equal(res.status, 200, 'SSE 应当开得起来');

  void (async () => {
    const reader = res.body?.getReader();
    if (reader === undefined) return;
    const decoder = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        client.bytes += value.byteLength;
        buf += decoder.decode(value, { stream: true });
        let cut = buf.indexOf('\n\n');
        while (cut >= 0) {
          const block = buf.slice(0, cut);
          buf = buf.slice(cut + 2);
          const data = block.split('\n').find((l) => l.startsWith('data: '));
          if (data !== undefined) {
            const frame = JSON.parse(data.slice(6)) as Frame;
            frames.push(frame);
            client.lastId = frame.id;
            // 这就是客户端侧「不含流水的全量 + 流水的增量」的全部逻辑
            if (frame.head !== null) client.head = frame.head;
            if (frame.resetLog) log.length = 0;
            log.push(...frame.newEvents);
          }
          cut = buf.indexOf('\n\n');
        }
      }
    } catch {
      // 连接被 abort —— 正是我们要测的那件事
    }
  })();

  await client.wait(1);
  return client;
}

async function post(url: string, path: string, body: unknown): Promise<Response> {
  return fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function host(hub: Hub, command: HostCommand): Promise<Response> {
  return post(hub.url(), '/api/host', { hostToken: hub.hostToken(), command });
}

async function joinAll(hub: Hub, seatIds: readonly string[]): Promise<Map<string, string>> {
  const tokens = new Map<string, string>();
  for (const seatId of seatIds) {
    const res = await post(hub.url(), '/api/join', {
      protocol: 1,
      roomCode: hub.code(),
      name: seatId,
      seatId,
    });
    const body = (await res.json()) as JoinResponse;
    assert.ok(body.ok, `${seatId} 进场失败：${JSON.stringify(body)}`);
    tokens.set(seatId, body.seatToken);
  }
  return tokens;
}

type Rig = { hub: Hub; clock: ManualClock; clients: Client[]; tokens: Map<string, string> };

/**
 * 等到每个客户端都收到了服务端当前的光标。
 *
 * SSE 是异步的：submit 的 HTTP 响应回来时，广播的那几个字节可能还在回环网卡上。
 * 直接断言会随机变红 —— 而随机变红的测试等于没有测试。
 */
async function settle(r: Rig, timeoutMs = 3000): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const s = r.hub.room().state;
    const behind = r.clients.filter((c) => {
      const h = c.head;
      return h === null || h.year !== s.year || h.quarter !== s.quarter || h.step !== s.step || h.phase !== s.phase;
    });
    if (behind.length === 0) return;
    if (Date.now() > until) throw new Error(`还有 ${behind.map((c) => c.seatId).join(',')} 没跟上服务端光标`);
    await new Promise((res) => setTimeout(res, 5));
  }
}

async function rig(seats = 3, over: Parameters<typeof serve>[0] = {}): Promise<Rig> {
  const clock = manualClock();
  const seatNames = Array.from({ length: seats }, (_, i) => `T${i + 1}`);
  const hub = await serve({
    port: 0,
    staticRoot: null,
    dataDir: null,
    tickMs: 0,
    clock,
    seatNames,
    session: { seed: 'e2e', teamCount: seats, devChecks: false },
    requireJoinApproval: false,
    turnTimeoutMs: 20_000,
    ...over,
  });
  const tokens = await joinAll(hub, hub.room().seats.map((s) => s.seatId));
  const clients: Client[] = [];
  for (const [seatId, token] of tokens) clients.push(await connect(hub.url(), seatId, token));
  return { hub, clock, clients, tokens };
}

/**
 * 各队提交一次本组的排队，屏障凑齐 → 推进一组。
 *
 * `queueFor` 让调用方按组塞真动作进去 —— 一局全空转是测不出「增量推没漏」的：
 * 没有事件的话那条恒等式两边都是空数组，永远成立。
 */
async function advanceOneGroup(r: Rig, queueFor?: (seatId: string, key: string) => readonly unknown[]): Promise<void> {
  const g = currentGroup(r.hub.room());
  if (g === null) return;
  for (const [seatId, token] of r.tokens) {
    await post(r.hub.url(), '/api/submit', {
      seatToken: token,
      groupKey: g.key,
      queue: queueFor === undefined ? [] : queueFor(seatId, g.key),
    });
  }
}

/** 一份「会真的花钱」的排队：年初借长贷、季度里付管理费 */
function realQueue(seatId: string, key: string): readonly unknown[] {
  if (key.includes('yearStart')) {
    return [{ id: 1, label: 'loan', action: { type: 'applyLongTermLoan', seatId, step: 8, amount: 20, termYears: 5 } }];
  }
  if (key.endsWith(':5')) {
    return [{ id: 1, label: 'admin', action: { type: 'payAdminFee', seatId, step: 16, amount: 1 } }];
  }
  return [];
}

/** 订货会阶段：各队交一份广告，然后一路自动挑完 */
async function passDraft(r: Rig): Promise<void> {
  let guard = 0;
  while (r.hub.room().roomPhase === 'draft' && guard++ < 200) {
    const room = r.hub.room();
    if (room.draft === null) {
      for (const [seatId, token] of r.tokens) {
        void seatId;
        await post(r.hub.url(), '/api/draft/ads', {
          seatToken: token,
          round: room.draftRound,
          ads: [{ market: 'local', product: 'P1', amountFen: 100 + guard }],
        });
      }
    } else {
      await host(r.hub, { kind: 'draftAutoFinish' });
    }
  }
}

/** 打完一整年 */
async function playOneYear(r: Rig, queueFor?: (seatId: string, key: string) => readonly unknown[]): Promise<void> {
  const startYear = r.hub.room().state.year;
  let guard = 0;
  while (r.hub.room().state.year === startYear && r.hub.room().state.phase !== 'finished' && guard++ < 400) {
    if (r.hub.room().roomPhase === 'draft') await passDraft(r);
    else await advanceOneGroup(r, queueFor);
  }
}

// ============================================================================
// 验收第 1 条：无失步
// ============================================================================

test('① 多客户端接入打完一整年，每端看到的自己与服务端权威状态逐字节相同', async () => {
  const r = await rig(3);
  try {
    await playOneYear(r);
    await settle(r);
    const room = r.hub.room();
    assert.ok(room.state.year >= 2, `应当打完第一年，实际停在第 ${room.state.year} 年`);

    for (const c of r.clients) {
      assert.ok(c.head !== null);
      const authoritative = room.state.seats.find((s) => s.id === c.seatId);
      assert.ok(authoritative !== undefined);
      assert.equal(
        canonicalize(c.head.self),
        canonicalize(authoritative),
        `${c.seatId} 看到的自己与服务端权威状态不一致 —— 这就是失步`,
      );
      assert.equal(c.head.year, room.state.year, '光标必须一致');
      assert.equal(c.head.step, room.state.step);
    }

    // 失步在这套架构里是**结构上不可能**的：客户端不算状态，只渲染服务端算好的视图。
    // ci.sh 的纪律检查禁止 web/net/ import apply —— 拿不到能改状态的函数，就改不出第二个状态。
    // 这条断言是那句话的现场确认：三端的自己合起来正好还原出服务端的席位表。
    const rebuilt = r.clients.map((c) => canonicalize(c.head!.self)).join('|');
    const authoritativeAll = room.state.seats.map((s) => canonicalize(s)).join('|');
    assert.equal(rebuilt, authoritativeAll);
  } finally {
    for (const c of r.clients) c.stop();
    await r.hub.close();
  }
});

test('① 每端攒出来的流水与服务端那一份逐条相同（增量推没漏也没重）', async () => {
  const r = await rig(3);
  try {
    await playOneYear(r, realQueue);
    await settle(r);
    const room = r.hub.room();
    for (const c of r.clients) {
      const mine = room.state.log.filter((e) => e.seatId === c.seatId);
      assert.ok(mine.length > 5, `${c.seatId} 第一年应当有若干条流水，实为 ${mine.length}`);
      assert.equal(canonicalize(c.log), canonicalize(mine), `${c.seatId} 攒出来的流水与服务端不一致`);
    }
  } finally {
    for (const c of r.clients) c.stop();
    await r.hub.close();
  }
});

// ============================================================================
// 验收第 2 条：广播的是增量，一次阶段推进的总下行 < 50 KB
// ============================================================================

test('② 一次阶段推进的总下行远小于 50 KB（对照全量广播）', async () => {
  const r = await rig(6);
  try {
    // 先跑到有内容的地方（第一年 Q2），免得量的是一局空状态
    let guard = 0;
    while (r.hub.room().state.quarter < 2 && guard++ < 50) {
      if (r.hub.room().roomPhase === 'draft') await passDraft(r);
      else await advanceOneGroup(r, realQueue);
    }

    await settle(r);
    const before = r.clients.map((c) => c.bytes);
    await advanceOneGroup(r, realQueue);
    await settle(r);
    const delta = r.clients.reduce((sum, c, i) => sum + (c.bytes - (before[i] ?? 0)), 0);

    // 对照：全量广播 = 整局状态 × 客户端数
    const full = Buffer.byteLength(canonicalize(r.hub.room().state), 'utf8') * r.clients.length;
    assert.ok(delta > 0, '推进一组总该推点什么');
    assert.ok(
      delta < 50_000,
      `一次阶段推进对 ${r.clients.length} 个客户端的总下行 ${delta} 字节，超过 50 KB 预算`,
    );
    assert.ok(delta < full, `增量 ${delta} 应当明显小于全量 ${full}`);
    // 留个数字在输出里，将来状态变胖了一眼能看见
    console.log(`   下行实测：${r.clients.length} 客户端 × 一次阶段推进 = ${delta} 字节（全量对照 ${full} 字节）`);
  } finally {
    for (const c of r.clients) c.stop();
    await r.hub.close();
  }
});

// ============================================================================
// 验收第 3 条：断线重连靠 Last-Event-ID 补齐
// ============================================================================

test('③ 断线 30 秒再接回：靠 Last-Event-ID 只补错过的那几帧，状态自动补齐', async () => {
  const r = await rig(3);
  try {
    await advanceOneGroup(r);
    await settle(r);

    const victim = r.clients[0];
    assert.ok(victim !== undefined);
    const atDisconnect = victim.lastId;
    const logAtDisconnect = victim.log.length;
    victim.stop();
    await new Promise((res) => setTimeout(res, 20));

    // 拔了 30 秒，期间全班照常推进两组
    r.clock.advance(30_000);
    for (let i = 0; i < 2; i++) {
      await advanceOneGroup(r);
      await new Promise((res) => setTimeout(res, 30));
    }

    // 插回去：EventSource 自动带上 Last-Event-ID，这里手工模拟同一件事
    const back = await connect(r.hub.url(), victim.seatId, victim.token, atDisconnect);
    await new Promise((res) => setTimeout(res, 30));

    assert.ok(back.frames.length > 0, '重连后应当立刻收到补齐的帧');
    assert.equal(back.frames[0]?.resetLog, false, '缺口在缓冲区内就该走增量补齐，而不是重发全量');
    assert.ok(back.frames[0] !== undefined && back.frames[0].id > atDisconnect, '补的必须是断线之后的帧');

    const room = r.hub.room();
    const mine = room.state.log.filter((e) => e.seatId === victim.seatId);
    const rebuilt = [...victim.log.slice(0, logAtDisconnect), ...back.log];
    assert.equal(canonicalize(rebuilt), canonicalize(mine), '补齐之后流水必须完整，无需刷新页面');
    assert.equal(
      canonicalize(back.head?.self),
      canonicalize(room.state.seats.find((s) => s.id === victim.seatId)),
      '补齐之后状态与服务端一致',
    );
    back.stop();
  } finally {
    for (const c of r.clients) c.stop();
    await r.hub.close();
  }
});

test('③ 断得太久（缺口滚出缓冲区）退回全量，而不是「补齐失败」', async () => {
  const r = await rig(2);
  try {
    const victim = r.clients[0];
    assert.ok(victim !== undefined);
    victim.stop();
    await new Promise((res) => setTimeout(res, 20));

    // 谎报一个远古的 id：缓冲区里根本没有这一段
    const back = await connect(r.hub.url(), victim.seatId, victim.token, 1);
    await new Promise((res) => setTimeout(res, 30));
    assert.ok(back.frames.length > 0);
    // 这里补得动就走增量；补不动就发全量。两条路的结果一样，只是后者多几 KB
    assert.equal(
      canonicalize(back.head?.self),
      canonicalize(r.hub.room().state.seats.find((s) => s.id === victim.seatId)),
    );
    back.stop();
  } finally {
    for (const c of r.clients) c.stop();
    await r.hub.close();
  }
});

test('③ 轮询降级 `?poll=1` 走的是同一个增量端点', async () => {
  const r = await rig(2);
  try {
    await advanceOneGroup(r);
    const token = [...r.tokens.values()][0];
    const res = await fetch(`${r.hub.url()}/api/stream?token=${token}&poll=1&lastId=0`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { frames: Frame[] };
    assert.ok(body.frames.length > 0, '轮询也该拿到帧');
    assert.equal(body.frames[0]?.resetLog, true, 'lastId=0 是首次拉取，给全量');
  } finally {
    for (const c of r.clients) c.stop();
    await r.hub.close();
  }
});

// ============================================================================
// 验收第 5 条：全局冻结
// ============================================================================

test('⑤ 全局冻结：提交被拒、全班看得见；解冻后倒计时从冻结点续算，无人超时', async () => {
  const r = await rig(3, { turnTimeoutMs: 20_000, groupTimeoutMs: 60_000 });
  try {
    await advanceOneGroup(r);
    await settle(r);
    r.clock.advance(50_000); // 本组还剩 10 秒

    await host(r.hub, { kind: 'freeze' });
    await new Promise((res) => setTimeout(res, 20));

    for (const c of r.clients) {
      assert.equal(c.frames.at(-1)?.room.frozen, true, `${c.seatId} 没在一帧之内看到冻结`);
      assert.equal(c.frames.at(-1)?.room.groupRemainingMs, 10_000, '冻结时下发的剩余时间就该停在 10 秒');
    }

    const g = currentGroup(r.hub.room());
    assert.ok(g !== null);
    const token = [...r.tokens.values()][0];
    const res = await post(r.hub.url(), '/api/submit', { seatToken: token, groupKey: g.key, queue: [] });
    assert.equal(res.status, 423, '冻结期间提交必须被拒');

    // 讲了十分钟
    const stepBefore = r.hub.room().state.step;
    r.clock.advance(600_000);
    r.hub.pump();
    assert.equal(r.hub.room().state.step, stepBefore, '⚠️ 冻结期间流程绝不能自己往前走');

    await host(r.hub, { kind: 'thaw' });
    await new Promise((res) => setTimeout(res, 20));
    for (const c of r.clients) {
      assert.equal(c.frames.at(-1)?.room.frozen, false);
      assert.equal(c.frames.at(-1)?.room.groupRemainingMs, 10_000, '解冻后仍然是 10 秒 —— 没有人因为讲解而超时');
    }

    const ok = await post(r.hub.url(), '/api/submit', { seatToken: token, groupKey: g.key, queue: [] });
    assert.equal(ok.status, 200, '解冻后提交恢复');
  } finally {
    for (const c of r.clients) c.stop();
    await r.hub.close();
  }
});

// ============================================================================
// 验收第 6 条：讲师上帝模式
// ============================================================================

test('⑥ 讲师改一支队伍现金 +5W 并填理由：事件带 cause:instructor，且可回放复现', async () => {
  const r = await rig(3);
  try {
    const before = r.hub.room().state.seats[0]?.cashFen ?? 0;
    await host(r.hub, { kind: 'adjust', seatId: 'S1', amountW: 5, note: '判错了，还你 5W' });
    await new Promise((res) => setTimeout(res, 20));

    assert.equal(r.hub.room().state.seats[0]?.cashFen, before + 500);

    const victim = r.clients.find((c) => c.seatId === 'S1');
    assert.ok(victim !== undefined);
    const marked = victim.log.filter((e) => e.cause === 'instructor');
    assert.equal(marked.length, 1, '受影响的队伍必须看得见这一笔（07 §C.6：权威靠透明维持）');
    assert.ok(marked[0]?.note.includes('判错了'), '理由要跟着走');

    // 别队看不到别人的修正流水 —— 流水是按席位遮蔽的
    const other = r.clients.find((c) => c.seatId === 'S2');
    assert.equal(other?.log.filter((e) => e.seatId === 'S1').length, 0);

    // 可回放：移动日志里就是一条正规 action
    const move = r.hub.room().moves.at(-1);
    assert.equal(move?.t, 'action');
    assert.equal(move?.t === 'action' ? move.action.type : '', 'instructorAdjust');
  } finally {
    for (const c of r.clients) c.stop();
    await r.hub.close();
  }
});

// ============================================================================
// 验收第 7 条：学生端拿不到别队密封金额
// ============================================================================

test('★ ⑦ 打完一整年，发给某一队的每一个字节里都不含别队的广告金额', async () => {
  const clock = manualClock();
  const seatNames = ['T1', 'T2', 'T3'];
  const hub = await serve({
    port: 0,
    staticRoot: null,
    dataDir: null,
    tickMs: 0,
    clock,
    seatNames,
    session: { seed: 'sealed', teamCount: 3, devChecks: false },
    requireJoinApproval: false,
  });
  const clients: Client[] = [];
  // 把发给 T1 的每一个字节原样抄一份下来
  const seen: string[] = [];
  try {
    const tokens = await joinAll(hub, ['S1', 'S2', 'S3']);
    for (const [seatId, token] of tokens) clients.push(await connect(hub.url(), seatId, token));

    const r: Rig = { hub, clock, clients, tokens };

    // 各队投一个**互不相同、好认**的金额
    const marks = new Map([
      ['S1', 111100],
      ['S2', 222200],
      ['S3', 333300],
    ]);

    let guard = 0;
    while (hub.room().state.year < 2 && guard++ < 400) {
      if (hub.room().roomPhase === 'draft') break;
      await advanceOneGroup(r);
    }
    // 第二年年初：订货会
    guard = 0;
    while (hub.room().roomPhase === 'draft' && guard++ < 200) {
      const room = hub.room();
      if (room.draft === null) {
        for (const [seatId, token] of tokens) {
          await post(hub.url(), '/api/draft/ads', {
            seatToken: token,
            round: room.draftRound,
            ads: [{ market: 'local', product: 'P1', amountFen: marks.get(seatId) ?? 0 }],
          });
        }
      } else {
        await host(hub, { kind: 'draftAutoFinish' });
      }
    }
    await new Promise((res) => setTimeout(res, 50));

    // 把 T1 收到的所有帧原样序列化 —— 这就是「发给它的每一个字节」
    const t1 = clients.find((c) => c.seatId === 'S1');
    assert.ok(t1 !== undefined);
    for (const f of t1.frames) seen.push(JSON.stringify(f));
    const wire = seen.join('');

    assert.ok(wire.includes('111100'), '自己的广告金额应当看得见（否则这条测试什么也没证明）');
    assert.ok(!wire.includes('222200'), 'S2 的密封广告金额泄漏进了 S1 的下行字节');
    assert.ok(!wire.includes('333300'), 'S3 的密封广告金额泄漏进了 S1 的下行字节');

    // 别队的流水也一条都不该在里面 —— 那里面有金额，等于绕过遮蔽
    for (const f of t1.frames) {
      for (const e of f.newEvents) {
        assert.equal(e.seatId, 'S1', `S1 收到了 ${e.seatId} 的流水，密封破了`);
      }
    }
  } finally {
    for (const c of clients) c.stop();
    await hub.close();
  }
});

test('⑦ 默认档位下别队的现金 / 权益 / 资产一律 null，连派生量都减不出来', async () => {
  const r = await rig(3, { session: { seed: 'e2e', teamCount: 3, devChecks: false, disclosure: 'ranksOnly' } });
  try {
    await advanceOneGroup(r);
    await settle(r);
    const head = r.clients[0]?.head;
    assert.ok(head !== undefined && head !== null);
    for (const rival of head.rivals) {
      assert.equal(rival.cashFen, null);
      assert.equal(rival.equityFen, null);
      assert.equal(rival.totalAssetsFen, null, '不给资产也不给负债，所以减不出权益来');
      assert.equal(rival.liabilitiesFen, null);
    }
  } finally {
    for (const c of r.clients) c.stop();
    await r.hub.close();
  }
});

// ============================================================================
// 认证：三个真实威胁
// ============================================================================

test('乱猜的令牌进不来；HOST 令牌不对改不了全班的账', async () => {
  const r = await rig(2);
  try {
    const bad = await fetch(`${r.hub.url()}/api/stream?token=deadbeef`);
    assert.equal(bad.status, 401);

    const forged = await post(r.hub.url(), '/api/host', {
      hostToken: '0'.repeat(32),
      command: { kind: 'adjust', seatId: 'S1', amountW: 999, note: '偷偷加钱' },
    });
    assert.equal(forged.status, 403);
    assert.equal(r.hub.room().state.log.filter((e) => e.cause === 'instructor').length, 0);
  } finally {
    for (const c of r.clients) c.stop();
    await r.hub.close();
  }
});

/**
 * 审批入队的**整条路**：申请 → 等 → 讲师放行 → 学生自己取到令牌 → 真的连得上。
 *
 * ⚠️ M6 这条测试问的是「放行之后**讲师**那次响应里有没有令牌」，答案是有，测试全绿。
 *    但它从来没问过要紧的那一句：**学生怎么拿到这个令牌？** 答案是拿不到 ——
 *    讲师的 HTTP 响应到不了学生的浏览器，而学生那时候还没有 seatToken，
 *    也就没有 SSE 连接可以收推送。`requireJoinApproval` 默认开着，
 *    于是默认配置下每个学生都停在「等讲师放行」那行字上。
 *
 *    这是一条**测了实现没测需求**的测试。现在它测的是需求：学生进不进得去。
 */
test('审批入队：讲师放行后，学生自己复查拿到令牌并连得上', async () => {
  const clock = manualClock();
  const hub = await serve({
    port: 0,
    staticRoot: null,
    dataDir: null,
    tickMs: 0,
    clock,
    seatNames: ['T1', 'T2'],
    session: { seed: 'approve', teamCount: 2, devChecks: false },
    // 默认就是 true，这里写出来是为了让这条测试自解释
    requireJoinApproval: true,
  });
  const ask = async (body: Record<string, unknown>): Promise<{ status: number; body: JoinResponse }> => {
    const res = await post(hub.url(), '/api/join', { protocol: 1, roomCode: hub.code(), ...body });
    return { status: res.status, body: (await res.json()) as JoinResponse };
  };
  try {
    // ① 申请
    const first = await ask({ name: '小张', seatId: 'S1' });
    assert.equal(first.status, 202);
    assert.equal(first.body.ok === false ? first.body.code : '', 'AWAITING_APPROVAL');
    const waitId = first.body.ok === false ? first.body.waitId : undefined;
    assert.ok(waitId !== undefined);
    assert.equal(hub.room().pendingJoins.length, 1);
    // 讲师控台要按名字找人，所以名字必须下发到 RoomInfo 上（M6 只下发了个数）
    assert.equal(roomInfo(hub.room(), clock).pendingJoins[0]?.name, '小张');

    // ② 还没批的时候复查：仍然是等，**而且不能在名单上多排一次队**
    const again = await ask({ name: '小张', waitId });
    assert.equal(again.body.ok === false ? again.body.code : '', 'AWAITING_APPROVAL');
    assert.equal(again.body.ok === false ? again.body.waitId : '', waitId);
    assert.equal(hub.room().pendingJoins.length, 1, '复查排成了第二次申请 —— 每两秒一条，一节课下来讲师面前会是几百行');

    // ③ 讲师放行。**这条响应里不该有令牌** —— 它到不了学生那台机器
    const approved = await host(hub, { kind: 'approveJoin', waitId, seatId: 'S1' });
    const out = (await approved.json()) as Record<string, unknown>;
    assert.equal(out['ok'], true);
    assert.equal(out['seatToken'], undefined, '令牌发给了讲师 —— 学生永远收不到，这正是 M6 那个洞');

    // ④ 学生自己来取
    const got = await ask({ name: '小张', waitId });
    assert.equal(got.status, 200);
    assert.ok(got.body.ok);
    const token = got.body.ok ? got.body.seatToken : '';
    assert.equal(token.length, 32);
    assert.equal(got.body.ok ? got.body.seatId : '', 'S1');
    assert.equal(hub.room().pendingJoins.length, 0, '取到令牌之后申请就该从名单上划掉');

    // ⑤ 令牌真的能用 —— 走 ?poll=1 降级通道拉一帧回来
    const stream = await fetch(`${hub.url()}/api/stream?poll=1&token=${token}`);
    assert.equal(stream.status, 200, '拿到的令牌连不上，等于没进去');
    const text = await stream.text();
    assert.ok(text.includes('S1'), `第一帧里应当有自己的席位，实际是 ${text.slice(0, 120)}`);
  } finally {
    await hub.close();
  }
});

test('审批入队：讲师拒绝之后，学生那一页会知道自己被拒了', async () => {
  const clock = manualClock();
  const hub = await serve({
    port: 0,
    staticRoot: null,
    dataDir: null,
    tickMs: 0,
    clock,
    seatNames: ['T1'],
    session: { seed: 'reject', teamCount: 1, devChecks: false },
    requireJoinApproval: true,
  });
  try {
    const res = await post(hub.url(), '/api/join', { protocol: 1, roomCode: hub.code(), name: '小王' });
    const body = (await res.json()) as JoinResponse;
    const waitId = body.ok === false ? body.waitId : undefined;
    assert.ok(waitId !== undefined);

    await host(hub, { kind: 'rejectJoin', waitId });
    assert.equal(hub.room().pendingJoins.length, 0);

    // 复查时名单上已经没有他了。**不能让他继续转圈** —— 那是「一直在等」和
    // 「已经被拒了」两种状态长得一模一样，而学生只会一直等下去
    const after = await post(hub.url(), '/api/join', {
      protocol: 1,
      roomCode: hub.code(),
      name: '小王',
      waitId,
    });
    const body2 = (await after.json()) as JoinResponse;
    assert.equal(body2.ok, false);
    assert.equal(body2.ok === false ? body2.code : '', 'REJECTED');
  } finally {
    await hub.close();
  }
});

test('房间码大小写不敏感，且 O/0、I/1 认错也能进 —— 投影上一定会发生一次', async () => {
  const clock = manualClock();
  const hub = await serve({
    port: 0,
    staticRoot: null,
    dataDir: null,
    tickMs: 0,
    clock,
    code: 'K0NE1S',
    seatNames: ['T1'],
    session: { seed: 'code', teamCount: 1, devChecks: false },
    requireJoinApproval: false,
  });
  try {
    const res = await post(hub.url(), '/api/join', { protocol: 1, roomCode: 'kOneIs', name: '小李' });
    const body = (await res.json()) as JoinResponse;
    assert.equal(body.ok, true, '老师念「哦」学生敲 O，而码里是 0 —— 这必须能进');
  } finally {
    await hub.close();
  }
});

test('协议版本不一致直接拒绝，不让它半坏着跑', async () => {
  const r = await rig(1);
  try {
    const res = await post(r.hub.url(), '/api/join', { protocol: 99, roomCode: r.hub.code(), name: 'x' });
    const body = (await res.json()) as JoinResponse;
    assert.equal(body.ok, false);
    assert.equal(body.ok === false ? body.code : '', 'BAD_PROTOCOL');
  } finally {
    for (const c of r.clients) c.stop();
    await r.hub.close();
  }
});

// ============================================================================
// 成绩导出
// ============================================================================

test('成绩导出：首三字节是 EF BB BF（R13：无 BOM 时 WPS 正常、真 Excel 全乱码）', async () => {
  const r = await rig(2);
  try {
    const res = await fetch(`${r.hub.url()}/api/standings.csv?hostToken=${r.hub.hostToken()}`);
    assert.equal(res.status, 200);
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual([bytes[0], bytes[1], bytes[2]], [0xef, 0xbb, 0xbf]);

    const forbidden = await fetch(`${r.hub.url()}/api/standings.csv?hostToken=nope`);
    assert.equal(forbidden.status, 403, '成绩不该谁都能导');
  } finally {
    for (const c of r.clients) c.stop();
    await r.hub.close();
  }
});

// ============================================================================
// 验收第 4 条：kill -9 之后恢复
// ============================================================================

test('④ kill -9 服务端再重启：从快照 + 日志尾巴恢复到最近一步', async () => {
  const dir = mkdtempSync(pathJoin(tmpdir(), 'sandbox-e2e-'));
  const code = 'KILL01';

  // 子进程里跑一个真服务端，让它把一段对局写进存档
  const script = `
    import { serve } from '${pathJoin(process.cwd(), 'server/hub.ts')}';
    import { currentGroup } from '${pathJoin(process.cwd(), 'server/room.ts')}';
    const hub = await serve({
      port: 0, staticRoot: null, dataDir: ${JSON.stringify(dir)}, tickMs: 0,
      code: ${JSON.stringify(code)}, seatNames: ['T1','T2'],
      session: { seed: 'kill', teamCount: 2, devChecks: false },
      requireJoinApproval: false, hostToken: 'hosttoken',
    });
    const url = hub.url();
    const tokens = [];
    for (const s of hub.room().seats) {
      const res = await fetch(url + '/api/join', { method: 'POST', body: JSON.stringify({ protocol: 1, roomCode: ${JSON.stringify(code)}, name: s.seatId, seatId: s.seatId }) });
      tokens.push((await res.json()).seatToken);
    }
    for (let i = 0; i < 8; i++) {
      const g = currentGroup(hub.room());
      if (g === null) break;
      for (const t of tokens) {
        await fetch(url + '/api/submit', { method: 'POST', body: JSON.stringify({ seatToken: t, groupKey: g.key, queue: [] }) });
      }
    }
    process.stdout.write(JSON.stringify({
      year: hub.room().state.year, quarter: hub.room().state.quarter,
      step: hub.room().state.step, phase: hub.room().state.phase,
      moves: hub.room().moves.length, cash: hub.room().state.seats.map((s) => s.cashFen),
    }) + '\\n');
    // 不 close，等着被 kill -9 —— 模拟的就是「拔电源」
    setInterval(() => {}, 1000);
  `;

  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: process.cwd() });
  const snapshot = await new Promise<string>((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`子进程没在 30 秒内跑完：${out}`)), 30_000);
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString();
      if (out.includes('\n')) {
        clearTimeout(timer);
        resolve(out.split('\n')[0] ?? '');
      }
    });
    child.stderr.on('data', (d: Buffer) => {
      out += d.toString();
    });
    child.on('exit', () => {
      clearTimeout(timer);
      reject(new Error(`子进程提前退出：${out}`));
    });
  });
  const expected = JSON.parse(snapshot) as { year: number; quarter: number; step: number; phase: string; moves: number; cash: number[] };

  child.kill('SIGKILL');
  await new Promise((res) => setTimeout(res, 100));

  // 重启，从存档恢复
  const clock = manualClock();
  const hub = await serve({
    port: 0,
    staticRoot: null,
    dataDir: dir,
    resume: true,
    tickMs: 0,
    clock,
    code,
    seatNames: ['T1', 'T2'],
    session: { seed: 'kill', teamCount: 2, devChecks: false },
    requireJoinApproval: false,
  });
  try {
    const s = hub.room().state;
    assert.equal(s.year, expected.year, '恢复出来的年份对不上');
    assert.equal(s.quarter, expected.quarter);
    assert.equal(s.phase, expected.phase);
    assert.equal(s.step, expected.step, '恢复到的必须是最近一步，不是最近一个季度');
    assert.deepEqual(
      s.seats.map((x) => x.cashFen),
      expected.cash,
      '现金对不上 —— 恢复丢了动作',
    );

    // 学生刷新即继续：重新进场就能拿到完整视图
    const res = await post(hub.url(), '/api/join', { protocol: 1, roomCode: code, name: 'T1', seatId: 'S1' });
    const body = (await res.json()) as JoinResponse;
    assert.ok(body.ok);
    const c = await connect(hub.url(), 'S1', body.seatToken);
    assert.equal(c.frames[0]?.resetLog, true, '新连接拿一帧全量');
    assert.equal(
      canonicalize(c.head?.self),
      canonicalize(hub.room().state.seats[0]),
      '刷新之后看到的就是恢复出来的那份状态',
    );
    c.stop();
  } finally {
    await hub.close();
  }
});

// ============================================================================
// M7：讲师控台的自检，走的是真 HTTP
// ============================================================================
//
// 这两条守的是同一类事故：**不报错，只是空的**。
// 真机上它们叠在一起，把一个死结藏了整整一轮 ——
// 讲师点自检，界面显示「通了」，下拉里一个模型都没有，错误原因一个字都不给。

test('★ 自检失败必须以 ok:false 出现在 HTTP 回文里 —— 不能被「这次请求成功了」盖掉', async () => {
  // `llmState()` 里有一个恒为 true 的 `ok`（那是「这次请求成没成功」），
  // 而 `result.ok` 是「自检通没通」。摊开的顺序反了，失败就变成了成功。
  const hub = await serve({
    port: 0, staticRoot: null, dataDir: null, tickMs: 0,
    hostToken: 'HOST', seatNames: ['T1'],
    session: { seed: 'llm-http', teamCount: 1, devChecks: false },
    llmTransport: async () => ({ status: 401, text: 'unauthorized' }),
  });
  try {
    await post(hub.url(), '/api/host/llm', {
      hostToken: 'HOST',
      patch: { baseUrl: 'https://gw.example', apiKey: 'k', model: 'm' },
    });
    const res = await post(hub.url(), '/api/host/llm/check', { hostToken: 'HOST' });
    const body = (await res.json()) as { ok: boolean; models: unknown[]; detail: string };
    assert.equal(body.ok, false, '自检明明失败了，回文却说成功 —— 讲师会对着一个空下拉排查一晚上');
    assert.ok(body.detail.length > 0, '失败必须带上原因，否则没法排查');
    // 设置和统计仍然要跟着回来（界面靠它们刷新）
    assert.ok('settings' in body && 'stats' in body);
  } finally {
    await hub.close();
  }
});

test('★ 还没填模型名也要能列模型 —— 否则「要填模型得先列模型」是个死结', async () => {
  const hub = await serve({
    port: 0, staticRoot: null, dataDir: null, tickMs: 0,
    hostToken: 'HOST', seatNames: ['T1'],
    session: { seed: 'llm-http2', teamCount: 1, devChecks: false },
    llmTransport: async () => ({
      status: 200,
      text: JSON.stringify({ models: [{ name: 'models/gemini-x', supportedGenerationMethods: ['generateContent'] }] }),
    }),
  });
  try {
    // ★ 只填网关和 key，**不填模型名** —— 讲师第一次配置时就是这个状态
    await post(hub.url(), '/api/host/llm', {
      hostToken: 'HOST',
      patch: { baseUrl: 'https://gw.example', apiKey: 'k' },
    });
    const res = await post(hub.url(), '/api/host/llm/check', { hostToken: 'HOST' });
    const body = (await res.json()) as { ok: boolean; models: { id: string }[] };
    assert.equal(body.ok, true);
    assert.deepEqual(body.models.map((m) => m.id), ['gemini-x'], '列模型压根不需要模型名');
  } finally {
    await hub.close();
  }
});

// ============================================================================
// 单人对战 AI（第十三轮）
// ============================================================================
//
// 这个模式的整条链路都在**一次 POST** 里：建房 → 落座 → 其余席位转托管并各定
// 一个性格 → 开局。所以它只能这么测 —— 拆开测每一步都通过，而合起来是断的，
// 恰恰是 M6「学生永远卡在等讲师放行」那次事故的形状。

async function soloHub(over: Parameters<typeof serve>[0] = {}): Promise<Hub> {
  return serve({
    port: 0,
    staticRoot: null,
    dataDir: null,
    tickMs: 0,
    session: { devChecks: false },
    ...over,
  });
}

test('★ 单人对战：一次 POST 就能开打 —— 拿到令牌能直接连上，无需讲师放行', async () => {
  const hub = await soloHub();
  try {
    const res = await post(hub.url(), '/api/solo', { protocol: 1, teams: 3, name: '我' });
    assert.equal(res.status, 200);
    const body = (await res.json()) as SoloResponse;
    assert.ok(body.ok, `开局失败：${JSON.stringify(body)}`);

    // ① 拿到的令牌**直接就能用** —— 默认配置下审批入队是开着的，
    //    这个模式必须把它关掉，否则没有讲师来点那一下，学生永远进不去
    const client = await connect(hub.url(), body.seatId, body.seatToken);
    try {
      assert.equal(client.frames[0]?.room.code, body.code);
      // ② 已经在打了，不是停在大厅等谁来开课
      assert.notEqual(client.frames[0]?.room.roomPhase, 'lobby');
    } finally {
      client.stop();
    }

    // ③ 除自己以外全是托管，而且是**明确转成 bot**（llmTasks 只问这一种，
    //    「空着没人来」它一律不问 —— 见 bridge.ts）
    const seats = hub.registry().byCode(body.code)?.room().seats ?? [];
    assert.equal(seats.length, 3);
    assert.equal(seats[0]?.controller, 'human');
    assert.deepEqual(seats.slice(1).map((s) => s.controller), ['bot', 'bot']);

    // ④ ★ 一人一个性格。全用同一种的话，几个 AI 会给出几乎一样的规划和投放表 ——
    //    「三个对手」实际上只有一个对手，重复了三遍
    const personas = seats.slice(1).map((s) => s.persona);
    assert.equal(new Set(personas).size, personas.length, `AI 的性格重复了：${personas.join(',')}`);
    assert.ok(personas.every((p) => p !== null), '托管席位没定性格，会落回全局默认');
  } finally {
    await hub.close();
  }
});

test('单人对战：至少两支队伍 —— 只有自己一个人没有「对战」可言', async () => {
  const hub = await soloHub();
  try {
    for (const teams of [-3, 0, 1]) {
      const res = await post(hub.url(), '/api/solo', { protocol: 1, teams });
      const body = (await res.json()) as SoloResponse;
      assert.ok(body.ok);
      const seats = hub.registry().byCode(body.code)?.room().seats ?? [];
      assert.equal(seats.length, SOLO_MIN_TEAMS, `teams=${teams} 应当被夹到 ${SOLO_MIN_TEAMS}`);
    }
    // 上限同样夹住 —— 席位默认名只有六个
    const big = (await (await post(hub.url(), '/api/solo', { protocol: 1, teams: 99 })).json()) as SoloResponse;
    assert.ok(big.ok);
    assert.equal(hub.registry().byCode(big.code)?.room().seats.length, 6);
  } finally {
    await hub.close();
  }
});

test('★ 单人对战：没配 key 时如实说「对手是规则机器人」，不含糊', async () => {
  // 含糊的代价很具体：学生以为自己在跟大模型过招，复盘时得出的结论全是错的。
  const hub = await soloHub();
  try {
    const body = (await (await post(hub.url(), '/api/solo', { protocol: 1, teams: 2 })).json()) as SoloResponse;
    assert.ok(body.ok);
    assert.equal(body.ai, 'rule');
  } finally {
    await hub.close();
  }
});

test('★ 单人对战：种子由服务端生成 —— 客户端塞 seed 进来也不认', async () => {
  // 订单池按种子派生。能自己指定种子就能把课堂那一局的池子在线下预演二十遍
  //（`hub.ts` 头部把这一条列为「建房是讲师专属」的两个理由之一）。
  const hub = await soloHub();
  try {
    const codes: string[] = [];
    for (let i = 0; i < 3; i++) {
      const body = (await (
        await post(hub.url(), '/api/solo', { protocol: 1, teams: 2, seed: 'fixed', session: { seed: 'fixed' } })
      ).json()) as SoloResponse;
      assert.ok(body.ok);
      codes.push(hub.registry().byCode(body.code)?.room().session.seed ?? '');
    }
    assert.equal(new Set(codes).size, 3, `三局用了同一个种子：${codes.join(' / ')}`);
  } finally {
    await hub.close();
  }
});

test('单人对战：同时开的局数有上限，到顶就明说；上限为 0 = 这台服务器不开放', async () => {
  const hub = await soloHub({ soloMax: 2 });
  try {
    for (let i = 0; i < 2; i++) {
      const body = (await (await post(hub.url(), '/api/solo', { protocol: 1, teams: 2 })).json()) as SoloResponse;
      assert.ok(body.ok, `第 ${i + 1} 局应当开得起来`);
    }
    const res = await post(hub.url(), '/api/solo', { protocol: 1, teams: 2 });
    assert.equal(res.status, 429);
    const denied = (await res.json()) as SoloResponse;
    assert.equal(denied.ok, false);
    assert.equal(denied.ok === false ? denied.code : '', 'TOO_MANY');
  } finally {
    await hub.close();
  }

  const off = await soloHub({ soloMax: 0 });
  try {
    const res = await post(off.url(), '/api/solo', { protocol: 1, teams: 2 });
    assert.equal(res.status, 403);
    const body = (await res.json()) as SoloResponse;
    assert.equal(body.ok === false ? body.code : '', 'DISABLED');
  } finally {
    await off.close();
  }
});

test('单人对战：协议版本不一致直接拒绝', async () => {
  const hub = await soloHub();
  try {
    const res = await post(hub.url(), '/api/solo', { protocol: 999, teams: 2 });
    assert.equal(res.status, 400);
    const body = (await res.json()) as SoloResponse;
    assert.equal(body.ok === false ? body.code : '', 'BAD_PROTOCOL');
  } finally {
    await hub.close();
  }
});

test('★ 单人对战：挑单不挂倒计时 —— 课堂上那 20 秒是为了别让一支队卡住三十个人', async () => {
  const hub = await soloHub();
  try {
    const body = (await (await post(hub.url(), '/api/solo', { protocol: 1, teams: 2 })).json()) as SoloResponse;
    assert.ok(body.ok);
    assert.equal(hub.registry().byCode(body.code)?.timings.turnTimeoutMs, 0);
  } finally {
    await hub.close();
  }
});

test('★ 单人对战：「对手是谁在下」必须在开局**之前**问得到', async () => {
  // 这一条守的是一个真 bug：那句提示原来只写在开局的响应里，
  // 而拿到响应的下一行界面就跳进游戏了 —— 它在屏幕上一帧都没出现过。
  // 诚实告知写了等于没写，所以判据是「开局之前这一趟问得出来」。
  const hub = await soloHub({ soloMax: 3 });
  try {
    const info = (await (await fetch(`${hub.url()}/api/solo`)).json()) as SoloInfo;
    assert.equal(info.enabled, true);
    assert.equal(info.ai, 'rule', '没配 key 就该说是规则机器人');
    assert.equal(info.slotsLeft, 3);
    assert.equal(info.minTeams, SOLO_MIN_TEAMS);

    // 开一局，名额要少一个 —— 否则「还能开几局」是个装饰
    await post(hub.url(), '/api/solo', { protocol: 1, teams: 2 });
    const after = (await (await fetch(`${hub.url()}/api/solo`)).json()) as SoloInfo;
    assert.equal(after.slotsLeft, 2);
  } finally {
    await hub.close();
  }

  const off = await soloHub({ soloMax: 0 });
  try {
    const info = (await (await fetch(`${off.url()}/api/solo`)).json()) as SoloInfo;
    assert.equal(info.enabled, false, '关掉了就该在按按钮之前说，而不是点了才报错');
  } finally {
    await off.close();
  }
});

test('单人对战的探测端点里不含任何密钥线索', async () => {
  // 它是公开的（学生打开页面就会请求），所以必须验一次「里面没有秘密」。
  const hub = await soloHub({
    llmTransport: async () => ({ status: 200, text: '{}' }),
  });
  try {
    await post(hub.url(), '/api/host/llm', {
      hostToken: hub.hostToken(),
      patch: { baseUrl: 'https://secret-gw.example', apiKey: 'sk-super-secret', model: 'm' },
    });
    const raw = await (await fetch(`${hub.url()}/api/solo`)).text();
    for (const leak of ['sk-super-secret', 'secret-gw', 'apiKey', 'baseUrl']) {
      assert.ok(!raw.includes(leak), `探测端点里出现了「${leak}」`);
    }
    // 配好了就该如实说「对手是大模型」
    assert.equal((JSON.parse(raw) as SoloInfo).ai, 'llm');
  } finally {
    await hub.close();
  }
});
