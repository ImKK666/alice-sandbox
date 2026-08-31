// server/rooms.ts —— 多房间运行时
//
// M5 时服务端只有一个房间，因为那一轮要证明的是「联机成不成立」。
// M6 必须做成多房间，理由不是排期而是 **07 §C.4**：
// D13 把服务放上公网之后，域名谁都能打开 —— 所以「谁能开局」必须是一道门，
// 而一道门的前提是房间有生命周期：谁建的、什么时候关、多久回收。
//
// 一个房间 = 一份 `Room`（纯状态机）+ 一个**自己的时钟**（冻结是按房间冻的）
//          + 一份存档 + 一组连接 + 每席位一条帧流。
//
// ---------------------------------------------------------------------------
// 课时存档点钉死在「年末结账后」
//
// 07 §R4 的原话：「存档点钉死在『年末结账后』，**绝不停在季度中途，否则学生下节课
// 回不到状态**」。这里要分清两种落盘，它们长得像但用途完全不同：
//
//   · **崩溃恢复快照** —— 季度边界写一次，是给 `kill -9` 用的加速点，随时可写
//   · **课时存档** —— 只有在年末结账后才允许写，是给「下节课接着打」用的
//
// 混为一谈的后果很具体：停在 Q3 第 12 步，下节课六个学生打开屏幕，
// 有人手上有半批在制品、有人订单交了一半、报表全是中间态 —— 没人接得回去。

import { positionIndex } from '../engine/flow.ts';
import type { LedgerEvent } from '../engine/types.ts';
import { systemClock, type Clock } from './clock.ts';
import { newRoomCode, newToken, normalizeRoomCode } from './ids.ts';
import { openLog, readArchive, writeArchive, type LogHeader, type Writer } from './persist.ts';
import { encodeFrame, type Frame } from './protocol.ts';
import {
  createRoom,
  draftViewFor,
  eventsSince,
  headFor,
  roomInfo,
  takeOverOffline,
  tick,
  type Room,
  type RoomOptions,
  type Timings,
} from './room.ts';
import { createFrameLog, type FrameLog } from './stream.ts';
import type { LlmBridge } from './llm/bridge.ts';

/** 一条连接。同一席位可以有多个（一队开了两个标签页） */
export type Conn = {
  readonly id: number;
  readonly seatId: string;
  readonly write: (chunk: string) => void;
  readonly end: () => void;
  lastFrameId: number;
};

type SeatStream = {
  readonly log: FrameLog;
  nextFrameId: number;
  sentThroughSeq: number;
  /** 上一帧发出去时那个状态对象。引用相等 = 状态一个字节都没动 */
  lastState: unknown;
};

export type RuntimeOptions = Omit<RoomOptions, 'code' | 'hostToken'> & {
  readonly code?: string;
  readonly dataDir?: string | null;
  readonly resume?: boolean;
  readonly offlineGraceMs?: number;
  readonly clock?: Clock;
  /** 建这个房间的讲师会话。用于「只有建房的人能管它」 */
  readonly owner?: string;
  /**
   * M7：AI 席位的接线。**不给就是没有 AI** —— 那时这个文件与 M7 之前逐字节相同。
   * 由 `hub.ts` 造一个共用的（设置、预算、统计都是全服务器一份），房间只借用。
   */
  readonly llm?: LlmBridge;
  /**
   * 这是一局**单人对战 AI**（第十三轮）。
   *
   * 只影响两件事，都是生命周期上的：
   *   · 回收得更快 —— 课堂房间空半天可能是课间，单人局空半小时就是人走了
   *   · 计入 `soloCount()`，用来给「同时能开几局」封顶
   *
   * 玩法上一个字都不差：它就是一个 requireJoinApproval 关掉、
   * 除自己以外全部转托管的普通房间。
   */
  readonly solo?: boolean;
};

export type RoomRuntime = {
  readonly code: string;
  readonly clock: Clock;
  readonly timings: Timings;
  readonly owner: string;
  readonly solo: boolean;
  room(): Room;
  patch(next: Room): void;
  pump(force?: boolean): void;
  /** 异步答复写回来（M7 的模型答复走这里）。传函数，不传快照 */
  update(mutate: (room: Room) => Room, opts?: { readonly quiet?: boolean }): void;
  broadcast(): void;
  frame(seatId: string, full: boolean): Frame;
  frames(seatId: string): FrameLog;
  attach(seatId: string, write: (chunk: string) => void, end: () => void): Conn;
  detach(connId: number): boolean;
  connCount(seatId?: string): number;
  /** 课时存档。**只在年末结账后允许** —— 不在返回 false */
  archive(): boolean;
  canArchive(): boolean;
  closed(): boolean;
  close(): void;
  lastActivity(): number;
  logPath(): string | null;
  diagnostics(): DiagnosticBundle;
};

export type DiagnosticBundle = {
  readonly code: string;
  readonly createdWall: number;
  readonly year: number;
  readonly quarter: number;
  readonly phase: string;
  readonly step: number;
  readonly moves: number;
  readonly events: number;
  readonly frozen: boolean;
  readonly seats: readonly { readonly seatId: string; readonly name: string; readonly controller: string; readonly online: boolean; readonly cashFen: number; readonly bankrupt: boolean }[];
  readonly recentRejections: readonly { readonly seatId: string; readonly code: string; readonly message: string }[];
  readonly logPath: string | null;
};

export function createRuntime(opts: RuntimeOptions): RoomRuntime {
  const clock = opts.clock ?? systemClock();
  const code = opts.code ?? newRoomCode();

  const built = createRoom({ ...opts, code, hostToken: '' });
  let room: Room = built.room;
  const timings = built.timings;
  let isClosed = false;
  let lastSeen = clock.now();

  // ------------------------------------------------------------------ 存档
  let writer: Writer | null = null;
  let movesWritten = 0;
  const header: LogHeader = {
    kind: 'header',
    schema: 1,
    code,
    session: opts.session,
    seatNames: opts.seatNames,
    createdAtWall: clock.wall(),
  };
  if (opts.dataDir !== null && opts.dataDir !== undefined) {
    if (opts.resume === true) {
      const found = readArchive(opts.dataDir, code, opts.rules);
      if (found !== null) {
        room = { ...room, state: found.state, moves: found.moves, roomPhase: 'playing' };
        movesWritten = found.moves.length;
      }
    }
    writer = openLog(opts.dataDir, header);
  }

  // ------------------------------------------------------------------ 连接
  const conns = new Map<number, Conn>();
  const streams = new Map<string, SeatStream>();
  let nextConnId = 1;

  const streamOf = (seatId: string): SeatStream => {
    const found = streams.get(seatId);
    if (found !== undefined) return found;
    const fresh: SeatStream = { log: createFrameLog(), nextFrameId: 1, sentThroughSeq: 0, lastState: null };
    streams.set(seatId, fresh);
    return fresh;
  };

  /**
   * 一帧：全量（含自己那份全部流水）或增量（只含新的）。
   *
   * ⚠️ **状态没动就不带 `head`。** 一次组推进要收六个客户端的提交，每次提交都会改
   *    「谁还没交」这个指示灯 —— 值得立刻广播，但只有几百字节。捎上 `head`
   *    等于把同一份状态推六遍：实测下行从几 KB 涨到 240 KB，撞破 50 KB 预算。
   *    判据用引用相等：引擎不可变，状态对象换了就一定有东西变了。
   */
  const frame = (seatId: string, full: boolean): Frame => {
    const s = streamOf(seatId);
    const changed = s.lastState !== room.state;
    const events: readonly LedgerEvent[] = full
      ? room.state.log.filter((e) => e.seatId === seatId)
      : changed
        ? eventsSince(room, seatId, s.sentThroughSeq)
        : [];
    const built2: Frame = {
      id: s.nextFrameId,
      room: roomInfo(room, clock),
      head: full || changed ? headFor(room, seatId) : null,
      newEvents: events,
      resetLog: full,
      draft: draftViewFor(room, seatId, clock),
      rejections: room.rejections.filter((r) => r.seatId === seatId || r.seatId === ''),
    };
    s.nextFrameId += 1;
    s.sentThroughSeq = events.reduce((m, e) => Math.max(m, e.seq), s.sentThroughSeq);
    s.lastState = room.state;
    s.log.push(built2);
    return built2;
  };

  /**
   * 给**每一个席位**都造一帧，然后只写给连着的连接。
   *
   * ⚠️ 别只给「有连接的席位」造帧 —— 那样掉线的那一队在断线期间根本没有帧，
   *    它插回来时「靠 Last-Event-ID 补齐」会补出一个空。M5 的 e2e 抓到过。
   */
  const broadcast = (): void => {
    for (const slot of room.seats) {
      const f = frame(slot.seatId, false);
      const targets = [...conns.values()].filter((c) => c.seatId === slot.seatId);
      if (targets.length === 0) continue;
      const chunk = encodeFrame(f);
      for (const c of targets) {
        c.lastFrameId = f.id;
        c.write(chunk);
      }
    }
  };

  /** 每次有新移动就立刻落盘，不攒 —— 攒着的话 `kill -9` 会丢掉最后一批（M5 R-40） */
  const persist = (): void => {
    if (writer === null) return;
    const fresh = room.moves.slice(movesWritten);
    if (fresh.length === 0) return;
    writer.append(fresh);
    writer.flush();
    movesWritten = room.moves.length;
  };

  /** 崩溃恢复快照：季度边界写一次。**与课时存档是两回事**，见文件头 */
  let lastCheckpoint = '';
  const checkpoint = (): void => {
    if (writer === null) return;
    const key = `${room.state.year}:${room.state.phase}:${room.state.quarter}`;
    if (key === lastCheckpoint) return;
    lastCheckpoint = key;
    persist();
    writer.checkpoint(room.state, movesWritten);
  };

  /**
   * 异步答复写回房间。
   *
   * 传的是**函数**不是新房间：模型回来时房间早就不是发问时那一份了
   * （学生还在提交、倒计时还在走）。拿旧快照整个盖回去会把这中间的一切抹掉。
   */
  const update = (mutate: (r: Room) => Room, opts?: { readonly quiet?: boolean }): void => {
    if (isClosed) return;
    const before = room;
    room = mutate(room);
    if (room === before) return;
    lastSeen = clock.now();
    // `quiet` 给「模型还活着」这类**学生看不见**的改动用：
    // 一次长思考会心跳几十次，跟着广播就是往 30 个客户端推一堆空帧
    if (opts?.quiet === true) return;
    persist();
    broadcast();
  };

  const pump = (force = false): void => {
    if (isClosed) return;
    const before = room;
    room = takeOverOffline(room, clock, opts.offlineGraceMs ?? 30_000);
    // ★ 必须在 tick **之前**：挂上等待，屏障才知道「还有人在想」
    if (opts.llm !== undefined) room = opts.llm.schedule(room, clock, update);
    const t = tick(room, clock, timings);
    room = t.room;
    persist();
    checkpoint();
    if (force || t.changed || room !== before) broadcast();
  };

  /**
   * 能不能存档下课。
   *
   * 只有**年末结账之后**才行：光标规约到下一年年初第 0 步，或整局已经打完。
   * 停在季度中途的存档下节课接不回去 —— 有人手上半批在制品、有人订单交了一半、
   * 报表全是中间态（07 §R4）。
   */
  const canArchive = (): boolean => {
    const s = room.state;
    if (s.phase === 'finished') return true;
    return s.phase === 'yearStart' && s.step === 0;
  };

  return {
    code,
    clock,
    timings,
    owner: opts.owner ?? '',
    solo: opts.solo === true,
    room: () => room,
    patch(next: Room): void {
      room = next;
      lastSeen = clock.now();
    },
    pump,
    update,
    broadcast,
    frame,
    frames: (seatId) => streamOf(seatId).log,
    attach(seatId, write, end): Conn {
      const conn: Conn = { id: nextConnId++, seatId, write, end, lastFrameId: 0 };
      conns.set(conn.id, conn);
      lastSeen = clock.now();
      return conn;
    },
    detach(connId): boolean {
      const conn = conns.get(connId);
      conns.delete(connId);
      lastSeen = clock.now();
      // 同一席位还有别的标签页开着就不算掉线
      return conn !== undefined && ![...conns.values()].some((c) => c.seatId === conn.seatId);
    },
    connCount: (seatId) =>
      seatId === undefined ? conns.size : [...conns.values()].filter((c) => c.seatId === seatId).length,
    canArchive,
    archive(): boolean {
      if (!canArchive() || opts.dataDir === null || opts.dataDir === undefined) return false;
      persist();
      writer?.flush();
      writeArchive(opts.dataDir, header, room.state);
      return true;
    },
    closed: () => isClosed,
    close(): void {
      if (isClosed) return;
      isClosed = true;
      persist();
      writer?.flush();
      for (const c of conns.values()) c.end();
      conns.clear();
    },
    lastActivity: () => lastSeen,
    logPath: () => (writer === null ? null : writer.path()),
    diagnostics(): DiagnosticBundle {
      return {
        code,
        createdWall: header.createdAtWall,
        year: room.state.year,
        quarter: room.state.quarter,
        phase: room.state.phase,
        step: room.state.step,
        moves: room.moves.length,
        events: room.state.log.length,
        frozen: clock.frozen(),
        seats: room.seats.map((s) => {
          const seat = room.state.seats.find((x) => x.id === s.seatId);
          return {
            seatId: s.seatId,
            name: s.name,
            controller: s.controller,
            online: s.online,
            cashFen: seat?.cashFen ?? 0,
            bankrupt: seat?.bankrupt ?? false,
          };
        }),
        recentRejections: room.rejections.slice(-20).map((r) => ({
          seatId: r.seatId,
          code: r.reason.code,
          message: r.reason.message,
        })),
        logPath: writer === null ? null : writer.path(),
      };
    },
  };
}

// ============================================================================
// 房间注册表
// ============================================================================

export type RoomSummary = {
  readonly code: string;
  readonly year: number;
  readonly quarter: number;
  readonly seats: number;
  readonly online: number;
  readonly frozen: boolean;
  readonly canArchive: boolean;
  readonly progress: number;
};

export type Registry = {
  create(opts: RuntimeOptions): RoomRuntime;
  byCode(code: string): RoomRuntime | null;
  bySeatToken(token: string): { readonly runtime: RoomRuntime; readonly seatId: string } | null;
  list(): readonly RoomSummary[];
  all(): readonly RoomRuntime[];
  close(code: string): boolean;
  /**
   * 回收。两条规则（C.4「防止被刷」）：
   *   · 空房间（从来没人进过）超过 `idleMs` 就收掉
   *   · 已关闭的房间立刻从表里摘掉
   * 返回收掉了几个。
   *
   * @param soloIdleMs 单人局的空闲上限，通常**短得多**。课堂房间空半天可能只是课间，
   *                   而单人局没人连着就是人走了 —— 而它是谁都能开的，
   *                   留着不收等于给「谁都能开」这件事去掉了上限。
   */
  sweep(idleMs: number, soloIdleMs?: number): number;
  /** 现在有几局单人对战在跑。`hub.ts` 用它给「同时能开几局」封顶 */
  soloCount(): number;
  size(): number;
};

export function createRegistry(): Registry {
  const rooms = new Map<string, RoomRuntime>();

  return {
    create(opts: RuntimeOptions): RoomRuntime {
      let code = opts.code ?? newRoomCode();
      // 撞码的概率是 32^-6，但撞上一次的后果是两个班的账混在一起，值得这三行
      let guard = 0;
      while (rooms.has(code) && guard++ < 100) code = newRoomCode();
      const rt = createRuntime({ ...opts, code });
      rooms.set(code, rt);
      return rt;
    },
    byCode(code: string): RoomRuntime | null {
      const normalized = normalizeRoomCode(code);
      for (const rt of rooms.values()) {
        if (normalizeRoomCode(rt.code) === normalized) return rt;
      }
      return null;
    },
    bySeatToken(token: string): { runtime: RoomRuntime; seatId: string } | null {
      if (token === '') return null;
      for (const rt of rooms.values()) {
        const seat = rt.room().seats.find((s) => s.token === token);
        if (seat !== undefined) return { runtime: rt, seatId: seat.seatId };
      }
      return null;
    },
    list(): readonly RoomSummary[] {
      return [...rooms.values()].map((rt) => {
        const r = rt.room();
        return {
          code: rt.code,
          year: r.state.year,
          quarter: r.state.quarter,
          seats: r.seats.length,
          online: r.seats.filter((s) => s.online).length,
          frozen: rt.clock.frozen(),
          canArchive: rt.canArchive(),
          progress: positionIndex(r.state),
        };
      });
    },
    all: () => [...rooms.values()],
    close(code: string): boolean {
      const rt = rooms.get(code);
      if (rt === undefined) return false;
      rt.close();
      rooms.delete(code);
      return true;
    },
    sweep(idleMs: number, soloIdleMs?: number): number {
      let removed = 0;
      for (const [code, rt] of [...rooms]) {
        if (rt.closed()) {
          rooms.delete(code);
          removed += 1;
          continue;
        }
        const limit = rt.solo ? (soloIdleMs ?? idleMs) : idleMs;
        const untouched = rt.connCount() === 0 && rt.clock.now() - rt.lastActivity() > limit;
        if (untouched) {
          rt.close();
          rooms.delete(code);
          removed += 1;
        }
      }
      return removed;
    },
    soloCount: () => [...rooms.values()].filter((rt) => rt.solo && !rt.closed()).length,
    size: () => rooms.size,
  };
}

/** 供讲师控台展示的房间码。生成时就规范化过，这里只是重申一次 */
export function displayCode(code: string): string {
  return code.toUpperCase();
}

export { newToken };
