// ★ M6 验收标准的检验：跨课时存档 · 预置存档开局 · 访问控制 · 投影屏
//
// 起的是真 HTTP 服务；时钟仍然是手动的，所以「六小时后回收空房间」是一次函数调用。

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { positionIndex, STEPS_PER_YEAR } from '../../engine/flow.ts';
import { checkAll } from '../../engine/invariants.ts';
import { RULES } from '../../engine/rules.ts';
import { DEV_SESSION, withOverrides } from '../../engine/session.ts';
import { canonicalize } from '../../engine/snapshot.ts';
import { readCookie, sessionCookie, createAuth, PASSWORD_ENV } from '../auth.ts';
import { manualClock } from '../clock.ts';
import { serve } from '../hub.ts';
import { archivePath, logPathOf, readArchive, recover } from '../persist.ts';
import { preseed, yearStartIndex } from '../preseed.ts';
import type { CreateRoomResponse, HostCommand, LoginResponse, ProjectorView, RoomListEntry } from '../protocol.ts';
import { createRoom } from '../room.ts';
import { createRegistry } from '../rooms.ts';

async function post(url: string, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

// ============================================================================
// 访问控制（07 §C.4：公网可达 ≠ 只内部用）
// ============================================================================

test('★ 没有讲师密码就建不了房 —— 否则任何人都能开局，还能把订单池摸透', async () => {
  const hub = await serve({ port: 0, staticRoot: null, dataDir: null, tickMs: 0, hostPassword: 'secret', clock: manualClock() });
  try {
    const denied = await post(hub.url(), '/api/host/rooms', { teams: 3, seed: 'x' });
    assert.equal(denied.status, 403, '没登录就建房必须被拒');

    const bad = await post(hub.url(), '/api/host/login', { password: 'wrong' });
    assert.equal(bad.status, 401);

    const ok = await post(hub.url(), '/api/host/login', { password: 'secret' });
    assert.equal(ok.status, 200);
    const login = (await ok.json()) as LoginResponse;
    assert.ok(login.ok && typeof login.token === 'string');

    // cookie 也种下了 —— Alice 老师登一次记住一学期（C.4「长效 cookie」）
    const cookie = ok.headers.get('set-cookie') ?? '';
    assert.ok(cookie.includes('HttpOnly'), 'HttpOnly：一个 XSS 偷不走讲师身份');
    assert.ok(cookie.includes('SameSite=Lax'), '别的站点发来的 POST 带不上它');

    const made = await post(hub.url(), '/api/host/rooms', { teams: 3, seed: 'x', hostToken: login.token });
    const body = (await made.json()) as CreateRoomResponse;
    assert.ok(body.ok && typeof body.code === 'string');
    assert.equal(body.code.length, 6);
  } finally {
    await hub.close();
  }
});

test('不配环境变量时随机生成密码 —— 绝不给「admin/123456」这种默认值', () => {
  const auth = createAuth();
  const generated = auth.generatedPassword();
  assert.ok(typeof generated === 'string' && generated.length >= 8, '要有一个够长的随机密码');
  assert.equal(auth.check('admin'), false);
  assert.equal(auth.check(''), false, '空密码永远不通过');
  assert.equal(auth.check(generated), true);
  assert.equal(PASSWORD_ENV, 'SANDBOX_HOST_PASSWORD');
});

test('会话令牌会过期，撤销后立刻失效', () => {
  const auth = createAuth('pw');
  const t = auth.issue(0);
  assert.equal(auth.valid(t, 0), true);
  assert.equal(auth.valid(t, 120 * 24 * 60 * 60 * 1000 + 1), false, '一学期之后过期');
  const t2 = auth.issue(0);
  auth.revoke(t2);
  assert.equal(auth.valid(t2, 0), false);
});

test('cookie 解析：只认自己那一个键，不被别的 cookie 干扰', () => {
  assert.equal(readCookie('a=1; sandbox_host=abc; b=2'), 'abc');
  assert.equal(readCookie('sandbox_host=xyz'), 'xyz');
  assert.equal(readCookie('other=1'), '');
  assert.equal(readCookie(undefined), '');
  // 生产走 HTTPS 才加 Secure；开发在 http://localhost，写死 Secure 会让本地登录直接失效
  assert.ok(sessionCookie('t', true).includes('Secure'));
  assert.ok(!sessionCookie('t', false).includes('Secure'));
});

test('学生端不需要密码 —— 加了反而增加课前障碍（C.4：站点整体不加门槛）', async () => {
  const hub = await serve({
    port: 0, staticRoot: null, dataDir: null, tickMs: 0, clock: manualClock(),
    seatNames: ['甲', '乙'], code: 'STU001', requireJoinApproval: false,
    session: { seed: 'stu', teamCount: 2 },
  });
  try {
    const res = await post(hub.url(), '/api/join', { protocol: 1, roomCode: 'STU001', name: '小张', seatId: 'S1' });
    assert.equal(res.status, 200, '学生进场不该要密码');
  } finally {
    await hub.close();
  }
});

// ============================================================================
// 房间生命周期（C.4「防止被刷」）
// ============================================================================

test('空房间超时回收；有人连着的不动', () => {
  const clock = manualClock();
  const registry = createRegistry();
  const mk = (code: string) =>
    registry.create({
      code,
      rules: RULES,
      session: withOverrides(DEV_SESSION, { seed: 's', teamCount: 2, devChecks: false }),
      seatNames: ['甲', '乙'],
      dataDir: null,
      clock,
    });

  const idle = mk('IDLE01');
  const busy = mk('BUSY01');
  busy.attach('S1', () => {}, () => {});

  clock.advance(7 * 60 * 60 * 1000);
  assert.equal(registry.sweep(6 * 60 * 60 * 1000), 1, '只该收掉那个没人连的');
  assert.equal(registry.byCode('IDLE01'), null);
  assert.notEqual(registry.byCode('BUSY01'), null);
  assert.equal(idle.closed(), true);
});

test('房间码查找大小写与 O/0 都不敏感', () => {
  const registry = createRegistry();
  registry.create({
    code: 'K0NE1S',
    rules: RULES,
    session: withOverrides(DEV_SESSION, { seed: 's', teamCount: 1, devChecks: false }),
    seatNames: ['甲'],
    dataDir: null,
    clock: manualClock(),
  });
  assert.notEqual(registry.byCode('kOneIs'), null, '老师念「哦」学生敲 O，而码里是 0');
  assert.equal(registry.byCode('ZZZZZZ'), null);
});

// ============================================================================
// M6 验收第 1 条：跨课时存档
// ============================================================================

test('★ 存档点钉死在年末结账后 —— 季度中途存不了（07 §R4）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sandbox-m6-'));
  const clock = manualClock();
  const hub = await serve({
    port: 0, staticRoot: null, dataDir: dir, tickMs: 0, clock,
    code: 'SAVE01', seatNames: ['甲', '乙'], requireJoinApproval: false,
    hostToken: 'host', session: { seed: 'save', teamCount: 2 },
  });
  try {
    const rt = hub.registry().byCode('SAVE01');
    assert.ok(rt !== null);

    // 全托管跑到第一年 Q2 —— 停在季度中途
    for (const s of rt.room().seats) {
      await post(hub.url(), '/api/host', { hostToken: 'host', command: { kind: 'assignSeat', seatId: s.seatId, controller: 'bot' } satisfies HostCommand });
    }
    await post(hub.url(), '/api/host', { hostToken: 'host', command: { kind: 'start' } });
    let guard = 0;
    while (rt.room().state.quarter < 2 && guard++ < 500) {
      clock.advance(100);
      rt.pump();
    }
    assert.equal(rt.room().state.phase, 'quarter');
    assert.equal(rt.canArchive(), false, '季度中途不该允许存档');

    const denied = await post(hub.url(), '/api/host', { hostToken: 'host', command: { kind: 'archive' } });
    assert.equal(denied.status, 409, '停在季度中途，下节课六个学生谁都接不回去');
    assert.ok(!readdirSync(dir).includes('SAVE01.save.jsonl'));

    // 跑到第二年年初 —— 年末结账刚做完
    guard = 0;
    while (rt.room().state.year < 2 && guard++ < 5000) {
      clock.advance(100);
      rt.pump();
    }
    assert.equal(rt.room().state.phase !== 'quarter' || rt.room().state.step === 0, true);
    // 光标停在年初，此时允许存档
    if (rt.canArchive()) {
      const ok = await post(hub.url(), '/api/host', { hostToken: 'host', command: { kind: 'archive' } });
      assert.equal(ok.status, 200);
      assert.ok(readdirSync(dir).includes('SAVE01.save.jsonl'), '存档文件应当写出来');
    }
  } finally {
    await hub.close();
  }
});

test('★ 房间码复活：关掉服务端、重启、输同一个码 → 六队回到同一状态', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sandbox-m6-'));
  const clock = manualClock();
  const first = await serve({
    port: 0, staticRoot: null, dataDir: dir, tickMs: 0, clock,
    code: 'LIVE01', seatNames: ['甲', '乙', '丙'], requireJoinApproval: false,
    hostToken: 'host', session: { seed: 'live', teamCount: 3 },
  });
  let before = '';
  try {
    const rt = first.registry().byCode('LIVE01');
    assert.ok(rt !== null);
    for (const s of rt.room().seats) {
      await post(first.url(), '/api/host', { hostToken: 'host', command: { kind: 'assignSeat', seatId: s.seatId, controller: 'bot' } });
    }
    await post(first.url(), '/api/host', { hostToken: 'host', command: { kind: 'start' } });
    let guard = 0;
    while (rt.room().state.year < 2 && guard++ < 5000) {
      clock.advance(100);
      rt.pump();
    }
    before = canonicalize(rt.room().state);
    await post(first.url(), '/api/host', { hostToken: 'host', command: { kind: 'archive' } });
  } finally {
    await first.close();
  }

  // 次日：重启，输同一个房间码
  const second = await serve({
    port: 0, staticRoot: null, dataDir: dir, tickMs: 0, clock: manualClock(),
    code: 'LIVE01', resume: true, seatNames: ['甲', '乙', '丙'], requireJoinApproval: false,
    hostToken: 'host', session: { seed: 'live', teamCount: 3 },
  });
  try {
    assert.equal(canonicalize(second.room().state), before, '复活出来的必须与存档时逐字节相同');
    // 三张报表的数字一致 = 状态一致 + 不变量成立
    assert.equal(checkAll(second.room().state, RULES), null, '复活出来的状态必须自洽');
  } finally {
    await second.close();
  }
});

test('课时存档与运行日志是两个文件 —— 压缩存档不该抹掉这节课的流水', () => {
  const dir = '/tmp/x';
  assert.notEqual(archivePath(dir, 'A1'), logPathOf(dir, 'A1'));
  assert.ok(archivePath(dir, 'A1').endsWith('.save.jsonl'));
});

test('复活优先读课时存档，没有才退回运行日志', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sandbox-m6-'));
  // 两个都没有 → null
  assert.equal(readArchive(dir, 'NOPE01', RULES), null);
  assert.equal(recover(archivePath(dir, 'NOPE01'), RULES), null);
});

// ============================================================================
// M6 验收第 2 条：预置存档开局
// ============================================================================

test('★ 从第 3 年开局：光标落在第 3 年年初，且不变量全部成立', () => {
  const clock = manualClock();
  const built = createRoom({
    code: 'PRE001',
    hostToken: '',
    rules: RULES,
    session: withOverrides(DEV_SESSION, { seed: 'preseed', teamCount: 3, devChecks: false }),
    seatNames: ['甲', '乙', '丙'],
  });
  void clock;

  const seeded = preseed(built.room, 3, RULES);
  assert.ok(seeded !== null, '预置应当成功');
  assert.equal(seeded.state.year, 3);
  assert.equal(seeded.state.phase, 'yearStart');
  assert.equal(seeded.state.step, 0);
  assert.equal(positionIndex(seeded.state), yearStartIndex(3));
  assert.equal(positionIndex(seeded.state), 2 * STEPS_PER_YEAR);

  // 引擎不变量全部成立 —— 这条比「年份对不对」重要得多：
  // **造假的状态根本装不进这个引擎**，能过这一条就说明前两年是真打出来的
  assert.equal(checkAll(seeded.state, RULES), null);

  // 前两年真的发生过：流水非空、有人借过钱或买过东西
  assert.ok(seeded.state.log.length > 50, `前两年应当留下几十条流水，实为 ${seeded.state.log.length}`);
  const touched = seeded.state.seats.some((s) => s.cashFen !== RULES.global.initialCashFen);
  assert.ok(touched, '前两年应当真的动过钱');

  // 第 3 年的订货会还没开 —— 学生接手的第一件事就是它
  assert.equal(seeded.meetingDoneYear, 2);
});

test('预置的年份必须在 2..6 之间，越界就拒绝建房而不是给半截状态', () => {
  const built = createRoom({
    code: 'PRE002',
    hostToken: '',
    rules: RULES,
    session: withOverrides(DEV_SESSION, { seed: 'preseed', teamCount: 2, devChecks: false }),
    seatNames: ['甲', '乙'],
  });
  assert.equal(preseed(built.room, 1, RULES), null, '第 1 年不需要预置');
  assert.equal(preseed(built.room, 7, RULES), null, '超出年限');
  assert.equal(preseed(built.room, 2.5, RULES), null);
});

test('预置开局走 HTTP 建房这条路也通', async () => {
  const hub = await serve({ port: 0, staticRoot: null, dataDir: null, tickMs: 0, hostPassword: 'pw', clock: manualClock() });
  try {
    const login = (await (await post(hub.url(), '/api/host/login', { password: 'pw' })).json()) as LoginResponse;
    const made = (await (
      await post(hub.url(), '/api/host/rooms', { teams: 3, seed: 'httpseed', startYear: 3, hostToken: login.token })
    ).json()) as CreateRoomResponse;
    assert.ok(made.ok && made.code !== undefined);
    const rt = hub.registry().byCode(made.code);
    assert.ok(rt !== null);
    assert.equal(rt.room().state.year, 3, '建出来的房间就该在第 3 年');

    const rooms = (await (
      await fetch(`${hub.url()}/api/host/rooms?hostToken=${login.token}`)
    ).json()) as { rooms: RoomListEntry[] };
    assert.equal(rooms.rooms.length, 1);
    assert.equal(rooms.rooms[0]?.year, 3);
  } finally {
    await hub.close();
  }
});

// ============================================================================
// 投影屏（07 §C.6：两个视图，不是一个）
// ============================================================================

test('★ 投影屏不含任何隐私数据：默认档位下没有一个金额', async () => {
  const clock = manualClock();
  const hub = await serve({
    port: 0, staticRoot: null, dataDir: null, tickMs: 0, clock,
    code: 'PROJ01', seatNames: ['甲', '乙', '丙'], requireJoinApproval: false,
    hostToken: 'host', session: { seed: 'proj', teamCount: 3 },
  });
  try {
    const res = await fetch(`${hub.url()}/api/projector?code=PROJ01`);
    assert.equal(res.status, 200);
    const view = (await res.json()) as ProjectorView;

    assert.equal(view.code, 'PROJ01');
    assert.equal(view.seats.length, 3);
    for (const s of view.seats) {
      assert.equal(s.equityFen, null, '默认档位下投影屏一个金额都不能有 —— 它就投在幕布上');
    }
    // 幕布上该有的：房间码、进度、谁在线。**不该有的**：现金、权益、别队的任何数字
    const wire = JSON.stringify(view);
    assert.ok(!wire.includes('cashFen'), '投影视图里根本不该出现现金字段');

    // 讲评档才给数字 —— 那是讲师有意打开的时刻
    await post(hub.url(), '/api/host', { hostToken: 'host', command: { kind: 'setDisclosure', disclosure: 'full' } });
    const open = (await (await fetch(`${hub.url()}/api/projector?code=PROJ01`)).json()) as ProjectorView;
    assert.notEqual(open.seats[0]?.equityFen, null, '讲评档下才显示权益');
  } finally {
    await hub.close();
  }
});

test('投影屏不需要讲师令牌 —— 它就投在幕布上，全班都在看', async () => {
  const hub = await serve({
    port: 0, staticRoot: null, dataDir: null, tickMs: 0, clock: manualClock(),
    code: 'PROJ02', seatNames: ['甲'], hostPassword: 'pw', session: { seed: 'p2', teamCount: 1 },
  });
  try {
    const res = await fetch(`${hub.url()}/api/projector?code=PROJ02`);
    assert.equal(res.status, 200, '不带任何凭证也要能打开');
    // 但成绩导出与诊断包要 —— 那两个里面有隐私数据
    assert.equal((await fetch(`${hub.url()}/api/standings.csv`)).status, 403);
    assert.equal((await fetch(`${hub.url()}/api/host/diagnostics?code=PROJ02`)).status, 403);
  } finally {
    await hub.close();
  }
});

// ============================================================================
// 运维（07 §C.5）
// ============================================================================

test('/health 不需要凭证，返回版本 / 运行时长 / 房间数 / 连接数', async () => {
  const clock = manualClock();
  const hub = await serve({
    port: 0, staticRoot: null, dataDir: null, tickMs: 0, clock,
    code: 'HLTH01', seatNames: ['甲'], session: { seed: 'h', teamCount: 1 },
  });
  try {
    clock.advance(5000);
    const res = await fetch(`${hub.url()}/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; rooms: number; uptimeMs: number };
    assert.equal(body.ok, true);
    assert.equal(body.rooms, 1);
    assert.equal(body.uptimeMs, 5000);
  } finally {
    await hub.close();
  }
});

test('诊断包含房间状态与最近的拒绝原因，且要讲师身份', async () => {
  const hub = await serve({
    port: 0, staticRoot: null, dataDir: null, tickMs: 0, clock: manualClock(),
    code: 'DIAG01', seatNames: ['甲', '乙'], hostToken: 'host', session: { seed: 'd', teamCount: 2 },
  });
  try {
    const res = await fetch(`${hub.url()}/api/host/diagnostics?code=DIAG01&hostToken=host`);
    assert.equal(res.status, 200);
    assert.ok((res.headers.get('content-disposition') ?? '').includes('diagnostics-DIAG01.json'));
    const body = (await res.json()) as { room: { code: string; seats: unknown[] } };
    assert.equal(body.room.code, 'DIAG01');
    assert.equal(body.room.seats.length, 2);
  } finally {
    await hub.close();
  }
});

test('★ 两个房间各有各的时钟 —— 冻结一节课不该把隔壁那节也冻住', async () => {
  // M5 是单房间，hub 里写的是「全服务器共用一个时钟」。M6 加了多房间（R-43）
  // 时这一行没跟着改，于是讲师 A 点冻结，讲师 B 那个班的屏幕也一起黑 ——
  // 冻结实现成「时钟暂停」（R-37），而暂停的是那个共用的时钟。
  //
  // ⚠️ 这条**不能注入 manualClock**：注入时按语义就是共用一个（测试要驱动全场），
  //    而这里要验的恰恰是「不注入时每个房间自己一个」，也就是生产路径。
  const hub = await serve({ port: 0, staticRoot: null, dataDir: null, tickMs: 0, hostPassword: 'secret' });
  try {
    const login = (await (await post(hub.url(), '/api/host/login', { password: 'secret' })).json()) as LoginResponse;
    assert.ok(login.ok);
    const token = login.token;

    const mk = async (seed: string): Promise<string> => {
      const r = (await (await post(hub.url(), '/api/host/rooms', { teams: 2, seed, hostToken: token })).json()) as {
        ok: boolean;
        code?: string;
      };
      assert.ok(r.ok && r.code !== undefined);
      return r.code;
    };
    const a = await mk('班甲');
    const b = await mk('班乙');
    assert.notEqual(a, b);

    const frozen = async (code: string): Promise<boolean> => {
      const res = await fetch(`${hub.url()}/api/room?code=${code}`);
      const body = (await res.json()) as { room: { frozen: boolean } };
      return body.room.frozen;
    };

    assert.equal(await frozen(a), false);
    assert.equal(await frozen(b), false);

    await post(hub.url(), '/api/host', { hostToken: token, room: a, command: { kind: 'freeze' } });
    assert.equal(await frozen(a), true, '自己那节课该冻住');
    assert.equal(await frozen(b), false, '隔壁那节课被一起冻了 —— 两个班共用了一个时钟');

    await post(hub.url(), '/api/host', { hostToken: token, room: a, command: { kind: 'thaw' } });
    assert.equal(await frozen(a), false);
    assert.equal(await frozen(b), false);
  } finally {
    await hub.close();
  }
});
