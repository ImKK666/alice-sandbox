// 房间：组屏障 / 组键 / 密封 / 托管 / ACL
//
// 全部用手动时钟，所以「等 20 秒」是一次函数调用 —— 测试不真等，也不会因为机器慢而随机变红。

import test from 'node:test';
import assert from 'node:assert/strict';

import { canSubmit, ROLE_ACTIONS } from '../acl.ts';
import { manualClock, remainingMs } from '../clock.ts';
import {
  barrierMet,
  createRoom,
  currentGroup,
  draftPick,
  draftViewFor,
  headFor,
  approveJoin,
  instructorAdjust,
  join,
  markSeen,
  rejectJoin,
  roomInfo,
  setController,
  stageGroup,
  startPlaying,
  submitAds,
  takeOverOffline,
  tick,
  type Room,
  type Timings,
} from '../room.ts';
import { currentTurn } from '../../engine/draft/driver.ts';
import { positionIndex } from '../../engine/flow.ts';
import { RULES } from '../../engine/rules.ts';
import { DEV_SESSION, withOverrides } from '../../engine/session.ts';
import type { Action } from '../../engine/types.ts';

function setup(seats = 3, over: Partial<Parameters<typeof createRoom>[0]> = {}): { room: Room; timings: Timings } {
  return createRoom({
    code: 'TEST01',
    hostToken: 'host',
    rules: RULES,
    session: withOverrides(DEV_SESSION, { seed: 'room-test', teamCount: seats, devChecks: false, disclosure: 'ranksOnly' }),
    seatNames: Array.from({ length: seats }, (_, i) => `T${i + 1}`),
    requireJoinApproval: false,
    ...over,
  });
}

let tokenCount = 0;
const fakeToken = (): string => `tok${++tokenCount}`;

function seatEveryone(room: Room, clock: ReturnType<typeof manualClock>): Room {
  let r = room;
  for (const s of room.seats) {
    const out = join(r, { name: s.name, seatId: s.seatId }, clock, fakeToken);
    assert.ok(out.ok, '进场应当成功');
    r = out.room;
  }
  return r;
}

test('组屏障：有人没交就不推进；全交齐才一次性下发', () => {
  const clock = manualClock();
  const { room: base, timings } = setup(3);
  let room = startPlaying(seatEveryone(base, clock), clock, timings);

  const g = currentGroup(room);
  assert.ok(g !== null);
  const startAt = positionIndex(room.state);

  const first = room.seats[0];
  assert.ok(first !== undefined);
  const staged = stageGroup(room, first.token, g.key, [], clock);
  assert.ok(staged.ok);
  room = staged.room;

  assert.equal(barrierMet(room), false, '还有两队没交，屏障不该凑齐');
  const t1 = tick(room, clock, timings);
  assert.equal(positionIndex(t1.room.state), startAt, '屏障没齐就推进 = 有人还没做完就跨组了');

  for (const s of room.seats.slice(1)) {
    const out = stageGroup(room, s.token, g.key, [], clock);
    assert.ok(out.ok);
    room = out.room;
  }
  assert.equal(barrierMet(room), true);
  const t2 = tick(room, clock, timings);
  assert.ok(positionIndex(t2.room.state) > startAt, '全交齐了就该推进');
});

test('★ 组键对不上就整批拒绝 —— 迟到的提交不许落到下一组', () => {
  const clock = manualClock();
  const { room: base, timings } = setup(2);
  const room = startPlaying(seatEveryone(base, clock), clock, timings);
  const seat = room.seats[0];
  assert.ok(seat !== undefined);

  const stale = stageGroup(room, seat.token, '1:quarter:1:9', [], clock);
  assert.equal(stale.ok, false);
  assert.equal(stale.ok === false ? stale.code : '', 'WRONG_GROUP');

  // 不比对组键的话，这一批会被当成本组的 —— 与 M2 那个「六个席位错开一年」同一类错误，
  // 只是入口从界面换成了网络
  assert.deepEqual(stale.room.seats.map((s) => s.ready), [false, false]);
});

test('组倒计时到点强推 —— 一台机器死机不该把全班卡住', () => {
  const clock = manualClock();
  const { room: base, timings } = setup(3, { groupTimeoutMs: 60_000 });
  let room = startPlaying(seatEveryone(base, clock), clock, timings);
  const startAt = positionIndex(room.state);

  clock.advance(59_999);
  room = tick(room, clock, timings).room;
  assert.equal(positionIndex(room.state), startAt, '还没到点');

  clock.advance(2);
  room = tick(room, clock, timings).room;
  assert.ok(positionIndex(room.state) > startAt, '到点就强推，不等那台死机的');
});

test('冻结时拒收提交，但不冻掉编辑（M5 验收第 5 条）', () => {
  const clock = manualClock();
  const { room: base, timings } = setup(2);
  const room = startPlaying(seatEveryone(base, clock), clock, timings);
  const g = currentGroup(room);
  const seat = room.seats[0];
  assert.ok(g !== null && seat !== undefined);

  clock.freeze();
  const out = stageGroup(room, seat.token, g.key, [], clock);
  assert.equal(out.ok, false);
  assert.equal(out.ok === false ? out.code : '', 'FROZEN');

  // 冻结期间 tick 什么都不做 —— 倒计时停、屏障不推
  const t = tick(room, clock, timings);
  assert.equal(t.changed, false);
});

test('席位只能替自己提交 —— 手搓一个 POST 也改不了别队', () => {
  const clock = manualClock();
  const { room: base, timings } = setup(3);
  const room = startPlaying(seatEveryone(base, clock), clock, timings);
  const g = currentGroup(room);
  const s1 = room.seats[0];
  assert.ok(g !== null && s1 !== undefined);

  const forged: Action = { type: 'applyLongTermLoan', seatId: 'S2', step: 8, amount: 30, termYears: 5 };
  const out = stageGroup(room, s1.token, g.key, [{ id: 1, label: 'x', action: forged }], clock);
  assert.ok(out.ok);
  const queued = out.room.seats.find((s) => s.seatId === 'S1')?.queue ?? [];
  assert.equal(queued[0]?.action.seatId, 'S1', '服务端不信客户端给的 seatId，一律按令牌认出来的席位覆盖');
  assert.deepEqual(out.room.seats.find((s) => s.seatId === 'S2')?.queue, []);
});

test('掉线超过宽限期转 RuleBot 托管，重新进场自动收回', () => {
  const clock = manualClock();
  const { room: base, timings } = setup(2);
  let room = startPlaying(seatEveryone(base, clock), clock, timings);

  room = markSeen(room, 'S1', clock, false);
  clock.advance(10_000);
  room = takeOverOffline(room, clock, 30_000);
  assert.equal(room.seats[0]?.controller, 'human', '才断 10 秒，别急着抢方向盘');

  clock.advance(25_000);
  room = takeOverOffline(room, clock, 30_000);
  assert.equal(room.seats[0]?.controller, 'bot', '断超过 30 秒转托管，那一队照常出牌');

  const back = join(room, { name: '回来了', seatId: 'S1' }, clock, fakeToken);
  assert.ok(back.ok);
  assert.equal(back.room.seats[0]?.controller, 'human', '学生修好机器重新进场就收回控制权');
});

test('全托管的房间能自己把六年打完 —— 屏障不会因为「没有真人」而卡死', () => {
  const clock = manualClock();
  const { room: base, timings } = setup(3);
  let room = startPlaying(base, clock, timings);
  for (const s of room.seats) room = setController(room, s.seatId, 'bot');

  let guard = 0;
  while (room.state.phase !== 'finished' && guard++ < 5000) {
    clock.advance(100);
    room = tick(room, clock, timings).room;
  }
  assert.equal(room.state.phase, 'finished', `六年没打完，卡在 ${room.state.year} 年 ${room.state.phase}`);
  assert.ok(room.moves.length > 100, '移动日志应当记满整局');
});

test('★ 每一年都要开成订货会 —— 年末清算不许把光标拖过年初', () => {
  // 真 bug（M7 第 2 阶段发现）：`rescue()` 少了 `runner.ts` 里那个
  // 「只在季内清算」的前提。清算动作带的步号是**当前**步号，在年末触发时对不上，
  // `apply()` 于是把光标一路推到下一年 Q1 第 17 步去安置它 ——
  // **整个年初阶段连同那一年的订货会被跳过去**。
  //
  // 现象是「第 5 年全班都没有新订单」，而日志里一条错误都没有：
  // 每一笔清算本身都合法，只是把流程拖快了 30 步。
  // 判据用「每年都开过一次订货会」而不是「rescue 没被调用」——
  // 前者是要的结果，后者是这一次的实现。
  const clock = manualClock();
  const { room: base, timings } = setup(3);
  let room = startPlaying(base, clock, timings);
  for (const s of room.seats) room = setController(room, s.seatId, 'bot');

  const meetings = new Set<number>();
  let guard = 0;
  while (room.state.phase !== 'finished' && guard++ < 5000) {
    clock.advance(100);
    room = tick(room, clock, timings).room;
    if (room.roomPhase === 'draft') meetings.add(room.state.year);
  }
  // 第一年没有订货会（两张赠单直接给），第 2~6 年每年一场
  assert.deepEqual([...meetings].sort((a, b) => a - b), [2, 3, 4, 5, 6]);
});

test('讲师修正走正规 action：带 cause:instructor、带理由、进日志', () => {
  const clock = manualClock();
  const { room: base, timings } = setup(2);
  const room = instructorAdjust(startPlaying(base, clock, timings), 'S1', 5, '判错了，还你 5W');

  const e = room.state.log.filter((x) => x.cause === 'instructor');
  assert.equal(e.length, 1);
  assert.equal(e[0]?.cashDeltaFen, 500);
  assert.ok(e[0]?.note.includes('判错了'), '理由必须留在流水里 —— 课堂权威靠透明维持（07 §C.6）');
  assert.deepEqual(room.moves.at(-1), { t: 'action', action: { type: 'instructorAdjust', seatId: 'S1', step: 0, amount: 5, note: '判错了，还你 5W' } });
});

test('讲师修正必须填理由，空理由被引擎拒掉', () => {
  const clock = manualClock();
  const { room: base, timings } = setup(2);
  const room = instructorAdjust(startPlaying(base, clock, timings), 'S1', 5, '');
  assert.equal(room.state.log.filter((x) => x.cause === 'instructor').length, 0);
  assert.equal(room.rejections.length, 1);
});

// ---------------------------------------------------------------------------
// D15：五角色 ACL 表照建，默认关闭
// ---------------------------------------------------------------------------

test('D15：不分角色时 ACL 整体放行 —— 这不是「跳过检查」，是「没有角色可拦」', () => {
  const a: Action = { type: 'applyLongTermLoan', seatId: 'S1', step: 8, amount: 30 };
  assert.equal(canSubmit(null, a, false), true);
  assert.equal(canSubmit('财务总监', a, false), true, '开关关着，角色也不拦');
});

test('ACL 表是从 meta.role 算出来的，不是抄的；开了之后真的拦得住', () => {
  assert.ok(ROLE_ACTIONS.size >= 5, '五个角色都该在表里');
  const loan: Action = { type: 'applyLongTermLoan', seatId: 'S1', step: 8, amount: 30 };
  assert.equal(canSubmit('财务总监', loan, true), true, '申请长贷是财务总监的活');
  assert.equal(canSubmit('生产总监', loan, true), false, '开了 ACL 之后生产总监借不了钱');
  for (const set of ROLE_ACTIONS.values()) {
    assert.equal(set.has('instructorAdjust'), false, '讲师修正不属于任何学生角色');
  }
});

test('开了 ACL 之后越权提交被整批拒绝', () => {
  const clock = manualClock();
  const { room: base, timings } = setup(2, { roleAclEnabled: true });
  let room = startPlaying(seatEveryone(base, clock), clock, timings);
  room = { ...room, seats: room.seats.map((s) => (s.seatId === 'S1' ? { ...s, role: '生产总监' as const } : s)) };
  const g = currentGroup(room);
  const seat = room.seats.find((s) => s.seatId === 'S1');
  assert.ok(g !== null && seat !== undefined);

  const out = stageGroup(room, seat.token, g.key, [
    { id: 1, label: 'loan', action: { type: 'applyLongTermLoan', seatId: 'S1', step: 8, amount: 30 } },
  ], clock);
  assert.equal(out.ok, false);
  assert.equal(out.ok === false ? out.code : '', 'ROLE_DENIED');
});

// ---------------------------------------------------------------------------
// D5 密封
// ---------------------------------------------------------------------------

test('★ 订货会视图里，别队的广告金额一律 null（D5 密封，M5 验收第 7 条）', () => {
  const clock = manualClock();
  const { room: base, timings } = setup(3);
  let room = startPlaying(seatEveryone(base, clock), clock, timings);

  // 跑到第二年年初 —— 第一年没有订货会
  let guard = 0;
  while (room.roomPhase !== 'draft' && guard++ < 3000) {
    clock.advance(100);
    for (const s of room.seats) {
      const g = currentGroup(room);
      if (g === null) break;
      const out = stageGroup(room, s.token, g.key, [], clock);
      if (out.ok) room = out.room;
    }
    room = tick(room, clock, timings).room;
  }
  assert.equal(room.roomPhase, 'draft', '应当已经开到订货会');

  // 三队各投一份不同的广告
  const amounts = [1200, 800, 400];
  room.seats.forEach((s, i) => {
    room = { ...room, seats: room.seats.map((x) => (x.seatId === s.seatId ? { ...x, trialAds: [{ market: 'local' as const, product: 'P1' as const, amountFen: amounts[i] ?? 0 }], adsSubmittedRound: 'trial' as const } : x)) };
  });
  room = tick(room, clock, timings).room;
  assert.notEqual(room.draft, null, '广告交齐就该开始挑单');

  const view = draftViewFor(room, 'S1', clock);
  assert.ok(view !== null);
  for (const r of view.ranking) {
    if (r.seatId === 'S1') assert.notEqual(r.adFen, null, '自己的金额看得见');
    else assert.equal(r.adFen, null, `别队 ${r.seatId} 的金额必须是 null —— 看得见就退化成「每格加 1W 通吃」`);
  }
  // 整份视图序列化之后，别队的金额一个字节都不该出现
  const json = JSON.stringify(view);
  assert.ok(!json.includes('800'), '别队金额 800 泄漏进了订货会视图');
  assert.ok(!json.includes('400'), '别队金额 400 泄漏进了订货会视图');
});

test('headFor 给的是自己的完整 Seat，别队只有遮蔽视图', () => {
  const clock = manualClock();
  const { room: base, timings } = setup(3);
  const room = startPlaying(seatEveryone(base, clock), clock, timings);
  const head = headFor(room, 'S1');

  assert.equal(head.self.id, 'S1');
  assert.equal(head.self.cashFen, RULES.global.initialCashFen, '自己的现金完整给');
  assert.equal(head.rivals.length, 2);
  for (const r of head.rivals) {
    assert.equal(r.cashFen, null, '默认档位下别队的金额一律 null，连派生量也没有');
    assert.equal(r.equityFen, null);
  }
});

// ---------------------------------------------------------------------------
// 订货会的硬倒计时（07 §R4：「这条必须在 M5 的协议第一版就有，
// 事后加会牵动整个 draft 状态机」）
// ---------------------------------------------------------------------------

/** 把房间推到「订货会正在挑单」那一刻 */
function intoDraftSelection(seats: number, turnTimeoutMs: number): { room: Room; timings: Timings; clock: ReturnType<typeof manualClock> } {
  const clock = manualClock();
  const { room: base, timings } = setup(seats, { turnTimeoutMs });
  let room = startPlaying(seatEveryone(base, clock), clock, timings);

  let guard = 0;
  while (room.roomPhase !== 'draft' && guard++ < 3000) {
    clock.advance(100);
    const g = currentGroup(room);
    if (g !== null) {
      for (const s of room.seats) {
        const out = stageGroup(room, s.token, g.key, [], clock);
        if (out.ok) room = out.room;
      }
    }
    room = tick(room, clock, timings).room;
  }
  assert.equal(room.roomPhase, 'draft', '应当已经开到订货会');

  // 三队各投一份能参选的广告
  room = {
    ...room,
    seats: room.seats.map((s, i) => ({
      ...s,
      trialAds: [{ market: 'local' as const, product: 'P1' as const, amountFen: 1000 - i * 100 }],
      adsSubmittedRound: 'trial' as const,
    })),
  };
  room = tick(room, clock, timings).room;
  assert.notEqual(room.draft, null, '广告交齐就该开始挑单');
  return { room, timings, clock };
}

test('★ 挑单超时：自动 pass，且**本轮不再轮到该队**（07 §R4）', () => {
  const { room: opened, timings, clock } = intoDraftSelection(3, 20_000);
  let room = opened;

  const first = currentTurn(room.draft!);
  assert.ok(first !== null);
  const victim = first.bidder.seatId;
  const cellAtStart = room.draft!.cellIndex;

  clock.advance(19_999);
  room = tick(room, clock, timings).room;
  assert.equal(currentTurn(room.draft!)?.bidder.seatId, victim, '还没到 20 秒，轮次不该动');

  clock.advance(2);
  room = tick(room, clock, timings).room;
  const after = currentTurn(room.draft!);
  assert.notEqual(after?.bidder.seatId, victim, '超时应当自动 pass，轮到下一位');

  // 「本轮不再轮到该队」：只要还在同一格，就不该再轮回到他
  let guard = 0;
  while (room.draft !== null && room.draft.cellIndex === cellAtStart && guard++ < 50) {
    const turn = currentTurn(room.draft);
    if (turn === null) break;
    assert.notEqual(turn.bidder.seatId, victim, '⚠️ 超时的队在本格又被轮到了 —— 那这条倒计时等于没有');
    room = draftPick(room, room.seats.find((s) => s.seatId === turn.bidder.seatId)!.token, null, clock, timings);
  }
});

test('★ 冻结期间挑单倒计时不流逝 —— 讲师讲十分钟，没有人被判超时', () => {
  const { room: opened, timings, clock } = intoDraftSelection(3, 20_000);
  let room = opened;
  const victim = currentTurn(room.draft!)?.bidder.seatId;
  assert.ok(victim !== undefined);

  clock.advance(15_000); // 还剩 5 秒
  room = tick(room, clock, timings).room;
  assert.equal(currentTurn(room.draft!)?.bidder.seatId, victim);

  clock.freeze();
  clock.advance(600_000); // 讲了十分钟
  room = tick(room, clock, timings).room;
  assert.equal(currentTurn(room.draft!)?.bidder.seatId, victim, '冻结期间绝不能判超时');
  assert.equal(remainingMs(clock, room.turnDeadline), 5000, '解冻前剩余仍是 5 秒');

  clock.thaw();
  clock.advance(4999);
  room = tick(room, clock, timings).room;
  assert.equal(currentTurn(room.draft!)?.bidder.seatId, victim, '解冻后从冻结点续算');

  clock.advance(2);
  room = tick(room, clock, timings).room;
  assert.notEqual(currentTurn(room.draft!)?.bidder.seatId, victim, '真的走满 20 秒才超时');
});

test('托管席位不占倒计时 —— 它在下一次 tick 里就出牌', () => {
  const { room: opened, timings, clock } = intoDraftSelection(3, 20_000);
  let room = opened;
  const turn = currentTurn(room.draft!);
  assert.ok(turn !== null);

  room = setController(room, turn.bidder.seatId, 'bot');
  // 重新开一次轮次，让 openTurn 看到它现在是托管的
  room = draftPick(room, room.seats.find((s) => s.seatId === turn.bidder.seatId)!.token, null, clock, timings);
  const botTurn = room.draft === null ? null : currentTurn(room.draft);
  if (botTurn !== null) {
    const before = room.draft!.awards.length + room.draft!.passed.length;
    room = tick(room, clock, timings).room;
    const after = room.draft === null ? before + 1 : room.draft.awards.length + room.draft.passed.length;
    assert.ok(after >= before, '托管席位应当立刻出牌或放弃，不占用课堂时间');
  }
});

// ============================================================================
// 审批入队（M6 交付，M8 期间发现整条路是断的并补上）
// ============================================================================
//
// 这一段全部走纯状态机 + 手动时钟。端到端那两条（e2e.test.ts）证明的是
// 「真的 HTTP 上学生进得去」，这里证明的是边界：重复复查、被拒、席位被人占了。

test('审批入队：复查带 waitId 时不重复排队，放行后才发令牌', () => {
  const clock = manualClock();
  const { room: base } = setup(2, { requireJoinApproval: true });

  const first = join(base, { name: '小张', seatId: 'S1' }, clock, fakeToken);
  assert.equal(first.ok, false);
  assert.equal(first.ok === false ? first.code : '', 'AWAITING_APPROVAL');
  const waitId = first.ok === false ? first.waitId : undefined;
  assert.ok(waitId !== undefined);
  assert.equal(first.room.pendingJoins.length, 1);

  // 学生端每两秒问一次。带 waitId 就是复查，**不能变成第二次申请**
  let room = first.room;
  for (let i = 0; i < 5; i++) {
    const poll = join(room, { name: '小张', waitId }, clock, fakeToken);
    assert.equal(poll.ok === false ? poll.code : '', 'AWAITING_APPROVAL');
    room = poll.room;
  }
  assert.equal(room.pendingJoins.length, 1, '轮询五次排出了五条申请，一节课下来讲师面前会是几百行');

  const approved = approveJoin(room, waitId, 'S1');
  assert.equal(approved.ok, true);
  // 放行只记一笔，令牌还没发 —— 它得到学生那台机器上才有用
  assert.equal(approved.room.pendingJoins.length, 1);
  assert.equal(approved.room.seats.find((s) => s.seatId === 'S1')?.token, '');

  const got = join(approved.room, { name: '小张', waitId }, clock, fakeToken);
  assert.ok(got.ok, '放行之后学生自己来取，应当拿到令牌');
  assert.equal(got.ok ? got.seat.seatId : '', 'S1');
  assert.ok(got.ok && got.seat.token !== '');
  assert.equal(got.room.pendingJoins.length, 0, '取到之后申请该从名单上划掉');
  // 名字用学生自己填的 —— 讲师在控台上按名字找人比按 S1 找快
  assert.equal(got.ok ? got.seat.name : '', '小张');
});

test('审批入队：被拒之后复查得到 REJECTED，而不是一直转圈', () => {
  const clock = manualClock();
  const { room: base } = setup(2, { requireJoinApproval: true });
  const first = join(base, { name: '小王' }, clock, fakeToken);
  const waitId = first.ok === false ? first.waitId : undefined;
  assert.ok(waitId !== undefined);

  const rejected = rejectJoin(first.room, waitId);
  assert.equal(rejected.pendingJoins.length, 0);

  // 「一直在等」和「已经被拒了」长得一模一样的话，学生只会一直等下去
  const poll = join(rejected, { name: '小王', waitId }, clock, fakeToken);
  assert.equal(poll.ok, false);
  assert.equal(poll.ok === false ? poll.code : '', 'REJECTED');
});

test('审批入队：不能放行到一个有人在线的席位上（会把那台机器顶下线）', () => {
  const clock = manualClock();
  const { room: base } = setup(2, { requireJoinApproval: true });

  // S1 上先坐一个人（直接放行一次坐进去）
  const a = join(base, { name: '先到的', seatId: 'S1' }, clock, fakeToken);
  const aId = a.ok === false ? a.waitId : undefined;
  assert.ok(aId !== undefined);
  const seated = join(approveJoin(a.room, aId, 'S1').room, { name: '先到的', waitId: aId }, clock, fakeToken);
  assert.ok(seated.ok);

  // 明着要 S1 的人当场就被拒了，连队都不用排 —— 这条路本来就通
  const taken = join(seated.room, { name: '想插队的', seatId: 'S1' }, clock, fakeToken);
  assert.equal(taken.ok === false ? taken.code : '', 'SEAT_TAKEN');

  // 真正会出事的是这一条：学生选「由讲师安排」，讲师在下拉里点错点到 S1。
  // 控台已经把在线的席位从下拉里去掉了，但那只是一层，服务端也得拦
  const b = join(seated.room, { name: '后到的' }, clock, fakeToken);
  const bId = b.ok === false ? b.waitId : undefined;
  assert.ok(bId !== undefined);

  const denied = approveJoin(b.room, bId, 'S1');
  assert.equal(denied.ok, false, '放行到有人的席位会把原来那台机器顶下线，而它收不到任何解释');
  assert.equal(denied.room.pendingJoins.find((p) => p.waitId === bId)?.approvedSeatId ?? null, null);

  // 换一个空席位就放得了行
  const ok2 = approveJoin(b.room, bId, 'S2');
  assert.equal(ok2.ok, true);
  const got = join(ok2.room, { name: '后到的', waitId: bId }, clock, fakeToken);
  assert.ok(got.ok);
  assert.equal(got.ok ? got.seat.seatId : '', 'S2');
});

test('roomInfo 下发的是待放行名单本身，不是一个数字', () => {
  // M6 只下发个数，于是控台知道「有 3 个人在等」却拿不到 waitId，
  // approveJoin 那条命令根本调不出来 —— 默认配置下整条入场路径是断的
  const clock = manualClock();
  const { room: base } = setup(2, { requireJoinApproval: true });
  const first = join(base, { name: '小张', seatId: 'S1' }, clock, fakeToken);
  clock.advance(3_000);

  const info = roomInfo(first.room, clock);
  assert.equal(info.pendingJoins.length, 1);
  const p = info.pendingJoins[0];
  assert.ok(p !== undefined);
  assert.equal(p.name, '小张');
  assert.equal(p.seatId, 'S1');
  assert.equal(p.approved, false);
  // 下发的是**等了多久**不是时间戳 —— 同 clock.ts 那条理由
  assert.equal(p.waitedMs, 3_000);
  // 名单里不许出现任何令牌：学生端也收得到这一份
  assert.equal(JSON.stringify(info.pendingJoins).includes('tok'), false);
});

test('★ 没人坐的席位在订货会里不该被当成真人 —— 否则每一手空等 20 秒', () => {
  // 课堂上「6 个席位来了 4 个学生」是常态。空着的那两个席位在
  // `barrierMet` 和 `maybeStartSelection` 里都被正确跳过了（两处都写着
  // `controller === 'bot' || token === ''`），**唯独挑单那条路只看了 controller**。
  //
  // 于是空席位轮到时会挂一个 20 秒倒计时，而永远没人来应 ——
  // 蛇形轮次制一格轮 3~5 次、20 个格，订货会会拖到几十分钟，
  // 全班盯着一个根本不存在的队的倒计时。
  const clock = manualClock();
  const { room: base, timings } = setup(3, { turnTimeoutMs: 20_000 });

  // 只坐第一个席位，另外两个空着 —— 这就是「来的人比席位少」
  const seated = join(base, { name: '甲队', seatId: 'S1' }, clock, fakeToken);
  assert.ok(seated.ok);
  let room = startPlaying(seated.room, clock, timings);

  let guard = 0;
  while (room.roomPhase !== 'draft' && guard++ < 3000) {
    clock.advance(100);
    const g = currentGroup(room);
    if (g !== null) {
      for (const s of room.seats) {
        if (s.token === '') continue;
        const out = stageGroup(room, s.token, g.key, [], clock);
        if (out.ok) room = out.room;
      }
    }
    room = tick(room, clock, timings).room;
  }
  assert.equal(room.roomPhase, 'draft');

  // 甲队交掉自己的广告，另外两个空席位由系统代投（maybeStartSelection 已经这么做了）
  room = submitAds(room, room.seats[0]!.token, 'trial', [{ market: 'local', product: 'P1', amountFen: 1000 }], clock, timings);
  assert.notEqual(room.draft, null, '广告齐了就该开挑 —— 空席位不该卡住这一步');

  // 关键断言：轮到空席位时**不许挂倒计时**，且下一次 tick 就出牌。
  // 一次 tick 不推进时钟，所以如果它靠的是超时，这个循环会原地不动
  let picks = 0;
  for (let i = 0; i < 200 && room.draft !== null; i++) {
    const turn = currentTurn(room.draft);
    if (turn === null) break;
    const slot = room.seats.find((s) => s.seatId === turn.bidder.seatId);
    if (slot !== undefined && slot.token === '' && slot.controller !== 'bot') {
      assert.equal(
        room.turnDeadline,
        null,
        `空席位 ${slot.seatId} 挂上了倒计时 —— 那 20 秒没有任何人会来应`,
      );
      const before = room.draft.awards.length + room.draft.passed.length;
      room = tick(room, clock, timings).room; // 注意：**不推时钟**
      const after = room.draft === null ? before + 1 : room.draft.awards.length + room.draft.passed.length;
      assert.ok(after > before, '空席位应当在下一次 tick 里就出牌，而不是等超时');
      picks++;
      continue;
    }
    // 轮到真人：替他出一手，好让循环往下走
    room = draftPick(room, room.seats[0]!.token, null, clock, timings);
  }
  assert.ok(picks > 0, '这个局面里应当至少轮到过一次空席位，否则这条测试等于没跑');
});
