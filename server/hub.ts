// server/hub.ts —— HTTP 路由 + 多房间调度（服务端**唯一**带 I/O 的一层）
//
// `room.ts` 是纯的、`rooms.ts` 管一个房间的运行时，这里只做三件事：
// 认路由、查权限、把请求转给对应的房间。
//
// ---------------------------------------------------------------------------
// 三层门槛（07 §C.4）
//
//   | 层       | 门槛                                     | 为什么 |
//   |----------|------------------------------------------|--------|
//   | 讲师控台 | 密码（环境变量注入）+ 长效 cookie          | 公网上任何人都能打开域名 |
//   | 学生端   | 房间码 + 房间生命周期（课后即失效）         | 学生要能直接进，不能有注册 |
//   | 站点整体 | **不加门槛**                              | 加了反而增加课前障碍 |
//
// 建房是**讲师专属**的：不然任何人都能开局把服务器塞满，
// 而且学生可以在课后自己开局把订单池摸透 —— 订单池是按 seed 派生的，
// 摸透一次就等于知道了下节课每一格有几张什么单。

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { positionIndex, STEPS_PER_YEAR } from '../engine/flow.ts';
import { ownersEquity } from '../engine/ledger.ts';
import { RULES } from '../engine/rules.ts';
import type { Rules } from '../engine/rules.ts';
import { DEV_SESSION, withOverrides, type Session } from '../engine/session.ts';
import { createAuth, clearCookie, readCookie, sessionCookie, type Auth } from './auth.ts';
import { createLlmBridge } from './llm/bridge.ts';
import { hitRate } from './llm/seat.ts';
import { createLlmService, selfCheck } from './llm/service.ts';
import type { Transport } from './llm/transport.ts';
import { S } from './text.ts';
import { systemClock, type Clock } from './clock.ts';
import { newSeed, newToken, normalizeRoomCode } from './ids.ts';
import { openSse, pathOf, query, readJson, sendJson, sendText, serveStatic } from './http.ts';
import { encodeFrame, parseLastEventId, PROTOCOL_VERSION, SOLO_MIN_TEAMS } from './protocol.ts';
import type {
  CreateRoomRequest,
  CreateRoomResponse,
  Frame,
  HealthView,
  HostRequest,
  JoinRequest,
  JoinResponse,
  LlmStateResponse,
  LlmUpdateRequest,
  LoginRequest,
  LoginResponse,
  Persona,
  ProjectorView,
  SoloInfo,
  SoloRequest,
  SoloResponse,
  SubmitRequest,
} from './protocol.ts';
import {
  approveJoin,
  draftAutoFinish,
  draftPick,
  findSeatByToken,
  forceGroup,
  instructorAdjust,
  join,
  markSeen,
  rejectJoin,
  roomInfo,
  setController,
  setPersona,
  stageGroup,
  standings,
  startPlaying,
  submitAds,
  type Room,
} from './room.ts';
import { createRegistry, type Registry, type RoomRuntime } from './rooms.ts';
import { preseed } from './preseed.ts';

export type Hub = {
  /** 第一个（通常也是唯一的）房间。单房间用法的省事入口 */
  room(): Room;
  clock(): Clock;
  pump(): void;
  broadcast(): void;
  close(): Promise<void>;
  url(): string;
  hostToken(): string;
  code(): string;
  logPath(): string | null;
  registry(): Registry;
  auth(): Auth;
};

export type ServeOptions = {
  readonly port?: number;
  readonly host?: string;
  readonly staticRoot?: string | null;
  readonly rules?: Rules;
  readonly session?: Partial<Session>;
  /** 给了就开一个房间（M5 的用法）；不给就只有讲师能建房 */
  readonly seatNames?: readonly string[];
  readonly code?: string;
  readonly hostToken?: string;
  readonly hostPassword?: string;
  readonly groupTimeoutMs?: number;
  readonly turnTimeoutMs?: number;
  readonly requireJoinApproval?: boolean;
  readonly roleAclEnabled?: boolean;
  readonly dataDir?: string | null;
  readonly resume?: boolean;
  readonly offlineGraceMs?: number;
  /** 心跳间隔。给 0 就不起定时器 —— 测试里手动 pump() */
  readonly tickMs?: number;
  /**
   * LLM 传输的注入口，**只给测试**。
   *
   * 不给就用真的 `fetch`。有了它，端到端测试能验完整条「控台改设置 → 自检 →
   * 统计更新」的路，而 `ci.sh` 仍然一个网络请求都不发（M7 验收第 5 条）。
   */
  readonly llmTransport?: Transport;
  readonly clock?: Clock;
  /** 空房间多久回收。默认 6 小时 */
  readonly roomIdleMs?: number;
  /**
   * 单人对战局多久回收。默认 30 分钟 —— 比课堂房间短一个数量级。
   * 课堂房间空半天可能只是课间，单人局没人连着就是人走了。
   */
  readonly soloIdleMs?: number;
  /**
   * 同时最多几局单人对战。**0 = 关掉这个模式。**
   *
   * 它是这条公开端点唯一的闸门（见 protocol.ts 那一段）：建房要讲师密码，
   * 而单人局谁都能开 —— 那就得有个数把「谁都能开」封住。
   */
  readonly soloMax?: number;
  /** cookie 要不要 Secure。生产走 HTTPS 应当为 true */
  readonly secureCookies?: boolean;
};

const DEFAULT_SEATS = S.seats.defaults;

export async function serve(opts: ServeOptions = {}): Promise<Hub> {
  const clock = opts.clock ?? systemClock();
  const rules = opts.rules ?? RULES;
  const auth = createAuth(opts.hostPassword);
  const registry = createRegistry();

  /**
   * LLM 的唯一一处设置（M7）。
   *
   * 使用者定的：**设置全在讲师控台**，服务端只提供存放和自检。
   * 没配 key 的时候它一律返回「这个环节关着」—— 不报错、不弹窗，就是没有 AI，
   * 与 M7 之前的行为**逐字节相同**。
   */
  const llm = createLlmService({
    clock,
    dataDir: opts.dataDir ?? null,
    ...(opts.llmTransport === undefined ? {} : { transport: opts.llmTransport }),
    ...(process.env.GEMINI_API_KEY === undefined ? {} : { envKey: process.env.GEMINI_API_KEY }),
  });
  /**
   * AI 席位的接线。**全服务器一份** —— 设置、预算、统计都是一份，
   * 而房间只是借用它。讲师控台上那个「这一局用得怎么样」统计的就是它。
   */
  const llmBridge = createLlmBridge({ service: llm });

  const startedWall = clock.wall();

  // M5 那条兼容路径：`hostToken` 直接当一个已登录的会话用，测试与 `--open` 靠它
  const bootToken = opts.hostToken ?? newToken();
  const bootSessions = new Set<string>([bootToken]);

  const baseSession = (over?: Partial<Session>): Session =>
    // 课堂默认**信息不公开**。DEV_SESSION 是开发者配置（全公开），
    // 直接拿它当课堂配置，别队的现金权益就全裸着 —— D5 的密封当场失效
    withOverrides(DEV_SESSION, { disclosure: 'ranksOnly', devChecks: false, ...opts.session, ...over });

  /**
   * ⚠️ **每个房间自己一个时钟。**
   *
   * M5 是单房间，这里原来写的是 `clock: over.clock ?? clock` —— 全服务器共用一个。
   * M6 加了多房间（R-43）时这一行没跟着改，后果是
   * **讲师 A 冻结自己那节课，会把隔壁讲师 B 的课一起冻住**：
   * 冻结实现成「时钟暂停」（R-37），而暂停的是那个共用的时钟。
   * 现象在两个班同时上课时才出现，本机开一个房间永远看不见。
   *
   * 显式注入时仍然共用 —— 测试要用**一个**手动时钟驱动全场，那是它想要的语义。
   * 不注入（生产路径：`server/index.ts` 不传 clock）就一房一个 systemClock。
   */
  const injectedClock = (over: Partial<ServeOptions>): Clock | undefined => over.clock ?? opts.clock;

  const runtimeOf = (
    names: readonly string[],
    over: Partial<ServeOptions> & { session?: Partial<Session>; owner?: string; solo?: boolean } = {},
  ): RoomRuntime =>
    registry.create({
      rules,
      session: baseSession({ teamCount: names.length, ...over.session }),
      seatNames: names,
      llm: llmBridge,
      ...(injectedClock(over) === undefined ? {} : { clock: injectedClock(over) as Clock }),
      ...(over.code === undefined ? (opts.code === undefined ? {} : { code: opts.code }) : { code: over.code }),
      ...(over.groupTimeoutMs === undefined
        ? opts.groupTimeoutMs === undefined
          ? {}
          : { groupTimeoutMs: opts.groupTimeoutMs }
        : { groupTimeoutMs: over.groupTimeoutMs }),
      ...(over.turnTimeoutMs === undefined
        ? opts.turnTimeoutMs === undefined
          ? {}
          : { turnTimeoutMs: opts.turnTimeoutMs }
        : { turnTimeoutMs: over.turnTimeoutMs }),
      ...(over.requireJoinApproval === undefined
        ? opts.requireJoinApproval === undefined
          ? {}
          : { requireJoinApproval: opts.requireJoinApproval }
        : { requireJoinApproval: over.requireJoinApproval }),
      ...(opts.roleAclEnabled === undefined ? {} : { roleAclEnabled: opts.roleAclEnabled }),
      ...(opts.dataDir === undefined ? {} : { dataDir: opts.dataDir }),
      ...(over.resume === undefined ? (opts.resume === undefined ? {} : { resume: opts.resume }) : { resume: over.resume }),
      ...(opts.offlineGraceMs === undefined ? {} : { offlineGraceMs: opts.offlineGraceMs }),
      ...(over.owner === undefined ? {} : { owner: over.owner }),
      ...(over.solo === undefined ? {} : { solo: over.solo }),
    });

  // M5 的用法：启动即开一个房间
  const boot: RoomRuntime | null = opts.seatNames === undefined && opts.code === undefined && opts.resume !== true
    ? null
    : runtimeOf(opts.seatNames ?? DEFAULT_SEATS.slice(0, (opts.session?.teamCount ?? DEFAULT_SEATS.length)));

  const first = (): RoomRuntime => {
    const all = registry.all();
    const one = all[0];
    if (one === undefined) throw new Error(S.ops.noRoom);
    return one;
  };

  // ------------------------------------------------------------------ 鉴权
  const hostSession = (req: IncomingMessage, body?: { hostToken?: string }): string | null => {
    const fromCookie = readCookie(req.headers.cookie);
    const fromBody = body?.hostToken ?? '';
    const fromQuery = query(req).get('hostToken') ?? '';
    for (const t of [fromBody, fromCookie, fromQuery]) {
      if (t === '') continue;
      if (bootSessions.has(t) || auth.valid(t, clock.wall())) return t;
    }
    return null;
  };

  const roomFor = (req: IncomingMessage, body?: { room?: string }): RoomRuntime | null => {
    const code = body?.room ?? query(req).get('code') ?? '';
    if (code !== '') return registry.byCode(code);
    return registry.all()[0] ?? null;
  };

  // ------------------------------------------------------------------ 路由
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = pathOf(req);

    if (path === '/health') return void handleHealth(res);
    if (path === '/api/host/login' && req.method === 'POST') return void handleLogin(req, res);
    if (path === '/api/host/logout' && req.method === 'POST') {
      const t = hostSession(req);
      if (t !== null) auth.revoke(t);
      res.setHeader('set-cookie', clearCookie());
      return sendJson(res, 200, { ok: true });
    }
    if (path === '/api/host/rooms' && req.method === 'POST') return void handleCreateRoom(req, res);
    if (path === '/api/host/rooms' && req.method === 'GET') {
      if (hostSession(req) === null) return sendJson(res, 403, { ok: false });
      return sendJson(res, 200, { ok: true, rooms: registry.list() });
    }
    if (path === '/api/host/diagnostics' && req.method === 'GET') return void handleDiagnostics(req, res);
    if (path === '/api/host/llm' && req.method === 'GET') return void handleLlmState(req, res);
    if (path === '/api/host/llm' && req.method === 'POST') return void handleLlmUpdate(req, res);
    if (path === '/api/host/llm/check' && req.method === 'POST') return void handleLlmCheck(req, res);
    if (path === '/api/projector' && req.method === 'GET') return void handleProjector(req, res);

    if (path === '/api/solo' && req.method === 'POST') return void handleSolo(req, res);
    if (path === '/api/solo' && req.method === 'GET') return void handleSoloInfo(res);
    if (path === '/api/join' && req.method === 'POST') return void handleJoin(req, res);
    if (path === '/api/stream' && req.method === 'GET') return void handleStream(req, res);
    if (path === '/api/submit' && req.method === 'POST') return void handleSubmit(req, res);
    if (path === '/api/draft/ads' && req.method === 'POST') return void handleAds(req, res);
    if (path === '/api/draft/pick' && req.method === 'POST') return void handlePick(req, res);
    if (path === '/api/host' && req.method === 'POST') return void handleHost(req, res);
    if (path === '/api/standings.csv' && req.method === 'GET') return void handleExport(req, res);
    if (path === '/api/room' && req.method === 'GET') {
      const rt = roomFor(req);
      if (rt === null) return sendJson(res, 404, { protocol: PROTOCOL_VERSION, room: null });
      return sendJson(res, 200, { protocol: PROTOCOL_VERSION, room: roomInfo(rt.room(), rt.clock) });
    }

    const root = opts.staticRoot;
    if (root !== null && root !== undefined) {
      if (serveStatic(root, path === '/' ? '/index.html' : path, res)) return;
      if (serveStatic(root, '/index.html', res)) return; // 单页应用：未知路径回首页
    }
    sendText(res, 404, 'not found');
  };

  /** C.5：一个 `/health` 端点，外部 uptime 监控指着它。零运维 */
  const handleHealth = (res: ServerResponse): void => {
    const body: HealthView = {
      ok: true,
      version: PROTOCOL_VERSION,
      uptimeMs: clock.wall() - startedWall,
      rooms: registry.size(),
      connections: registry.all().reduce((n, rt) => n + rt.connCount(), 0),
    };
    sendJson(res, 200, body);
  };

  const handleLogin = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJson<LoginRequest>(req);
    if (body === null || !auth.check(body.password)) {
      // 不区分「没这个用户」和「密码错」—— 这里本来也只有一个身份
      return sendJson(res, 401, { ok: false } satisfies LoginResponse);
    }
    const token = auth.issue(clock.wall());
    res.setHeader('set-cookie', sessionCookie(token, opts.secureCookies === true));
    sendJson(res, 200, { ok: true, token } satisfies LoginResponse);
  };

  const handleCreateRoom = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJson<CreateRoomRequest & { hostToken?: string }>(req);
    const session = hostSession(req, body ?? undefined);
    if (session === null) return sendJson(res, 403, { ok: false, reason: 'FORBIDDEN' } satisfies CreateRoomResponse);
    if (body === null) return sendJson(res, 400, { ok: false, reason: 'BAD_BODY' } satisfies CreateRoomResponse);

    const teams = Math.max(1, Math.min(6, Math.trunc(body.teams)));
    const names = body.seatNames ?? DEFAULT_SEATS.slice(0, teams);

    // 房间码复活：给了 resumeCode 就从那份存档接着打
    if (body.resumeCode !== undefined && body.resumeCode !== '') {
      const code = normalizeRoomCode(body.resumeCode);
      const existing = registry.byCode(code);
      if (existing !== null) return sendJson(res, 200, { ok: true, code: existing.code } satisfies CreateRoomResponse);
      const rt = runtimeOf(names, {
        code,
        resume: true,
        owner: session,
        session: { seed: body.seed, teamCount: teams },
      });
      rt.pump(true);
      return sendJson(res, 200, { ok: true, code: rt.code } satisfies CreateRoomResponse);
    }

    const rt = runtimeOf(names, {
      owner: session,
      session: {
        seed: body.seed,
        teamCount: teams,
        ...(body.reportMode === undefined ? {} : { reportMode: body.reportMode }),
        ...(body.disclosure === undefined ? {} : { disclosure: body.disclosure }),
      },
      ...(body.turnSeconds === undefined ? {} : { turnTimeoutMs: body.turnSeconds * 1000 }),
      ...(body.groupSeconds === undefined ? {} : { groupTimeoutMs: body.groupSeconds * 1000 }),
      ...(body.requireJoinApproval === undefined ? {} : { requireJoinApproval: body.requireJoinApproval }),
    });

    // 预置存档开局（M6 验收第 2 条）：前 N−1 年由 RuleBot 无头快进生成
    const startYear = body.startYear ?? 1;
    if (startYear > 1) {
      const seeded = preseed(rt.room(), startYear, rules);
      if (seeded === null) return sendJson(res, 400, { ok: false, reason: 'PRESEED_FAILED' } satisfies CreateRoomResponse);
      rt.patch(seeded);
    }
    rt.pump(true);
    sendJson(res, 200, { ok: true, code: rt.code } satisfies CreateRoomResponse);
  };

  // ───────────────────────────────────────────────── 单人对战 AI（第十三轮）
  //
  // 一整局在**一次请求**里配好：建房 → 落座 → 其余席位转托管并各定一个性格
  // → 开局。返回 seatToken，浏览器拿着它直接进联机那一屏 ——
  // 与课堂那条路走的是同一套组件、同一条 SSE、同一个引擎。
  //
  // 「一次请求」是有意的：这个模式的卖点就是**点一下就开打**。
  // 拆成「建房 / 进场 / 开课」三步，中间任何一步失败都会留下一个半开的房间，
  // 而没有讲师在旁边收拾它。
  const SOLO_PERSONAS: readonly Persona[] = ['aggressive', 'balanced', 'cautious'];
  const soloMax = opts.soloMax ?? 24;

  /**
   * 开局之前先问一句。**公开端点，但里面没有任何秘密**（见 protocol.ts 的 `SoloInfo`）。
   *
   * 它存在的唯一理由：「对手是规则机器人」这句话必须在**点开局之前**说，
   * 而不是写在开局的响应里 —— 那时界面下一行就跳进游戏了，那句话一帧都不会出现。
   */
  const handleSoloInfo = (res: ServerResponse): void => {
    registry.sweep(opts.roomIdleMs ?? 6 * 60 * 60 * 1000, opts.soloIdleMs ?? 30 * 60 * 1000);
    sendJson(res, 200, {
      enabled: soloMax > 0,
      ai: llm.enabled('seat') ? 'llm' : 'rule',
      slotsLeft: Math.max(0, soloMax - registry.soloCount()),
      minTeams: SOLO_MIN_TEAMS,
      maxTeams: DEFAULT_SEATS.length,
    } satisfies SoloInfo);
  };

  const handleSolo = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJson<SoloRequest>(req);
    if (body === null || body.protocol !== PROTOCOL_VERSION) {
      return sendJson(res, 400, { ok: false, code: 'BAD_PROTOCOL' } satisfies SoloResponse);
    }
    if (soloMax <= 0) return sendJson(res, 403, { ok: false, code: 'DISABLED' } satisfies SoloResponse);
    // 先扫一遍：不然被回收的名额要等下一次 sweep（60 秒）才还回来
    registry.sweep(opts.roomIdleMs ?? 6 * 60 * 60 * 1000, opts.soloIdleMs ?? 30 * 60 * 1000);
    if (registry.soloCount() >= soloMax) {
      return sendJson(res, 429, { ok: false, code: 'TOO_MANY' } satisfies SoloResponse);
    }

    const teams = Math.max(SOLO_MIN_TEAMS, Math.min(DEFAULT_SEATS.length, Math.trunc(body.teams)));
    /** 性格写进席位名（见 server/text.ts）—— 于是刷新、投影、控台上都看得见 */
    const personas = Array.from({ length: teams - 1 }, (_, i) => SOLO_PERSONAS[i % SOLO_PERSONAS.length] as Persona);
    const names = [S.seats.solo.you, ...personas.map((p) => S.seats.solo.ai[p])];

    const rt = runtimeOf(names, {
      solo: true,
      // ★ 种子由服务端随机生成，客户端**没有这个字段**。见 ids.ts 的 newSeed
      session: { seed: newSeed(), teamCount: teams },
      // 谁都不用等，所以挑单不挂倒计时。课堂上那 20 秒是为了不让一支队卡住三十个人
      turnTimeoutMs: 0,
      groupTimeoutMs: 0,
      requireJoinApproval: false,
    });

    let room = rt.room();
    const mine = room.seats[0];
    if (mine === undefined) return sendJson(res, 500, { ok: false, code: 'FAILED' } satisfies SoloResponse);

    const outcome = join(room, { name: body.name ?? '', seatId: mine.seatId }, rt.clock, newToken);
    if (!outcome.ok) {
      registry.close(rt.code);
      return sendJson(res, 500, { ok: false, code: 'FAILED' } satisfies SoloResponse);
    }
    room = outcome.room;

    // 除自己以外全部转托管，并一人一个性格。
    //
    // ⚠️ 必须是 `controller: 'bot'`，不能只是「空着没人来」——
    //    `llmTasks()` 只问明确转成托管的席位（见 bridge.ts 那段注释），
    //    空席位它一律不问，因为讲师随时可能放个学生进去。
    for (const [i, persona] of personas.entries()) {
      const slot = room.seats[i + 1];
      if (slot === undefined) continue;
      room = setPersona(setController(room, slot.seatId, 'bot'), slot.seatId, persona);
    }
    rt.patch(startPlaying(room, rt.clock, rt.timings));
    rt.pump(true);

    sendJson(res, 200, {
      ok: true,
      code: rt.code,
      seatId: outcome.seat.seatId,
      seatToken: outcome.seat.token,
      // ★ 如实告知对手是谁在下。没配 key 时它就是规则机器人，界面要照实说 ——
      //   否则学生以为自己在跟大模型过招，而其实不是
      ai: llm.enabled('seat') ? 'llm' : 'rule',
    } satisfies SoloResponse);
  };

  // ──────────────────────────────────────────────────────────── LLM 设置
  //
  // 三个端点，全部要讲师身份。⚠️ **一个都不回传 apiKey** —— 控台只看得到
  // `hasKey` 和末四位。改 key 是整条覆盖，读不出来。
  /**
   * AI 席位这一局做过的决定。**跟着当前房间走** —— 与 `/api/host/diagnostics`
   * 同一个取房间的方式。没选房间就只有全局的设置和统计。
   *
   * 只到讲师这里为止：里面有各队的主推产品和广告预算，那是密封信息。
   */
  const llmState = (req: IncomingMessage): LlmStateResponse => {
    const rt = roomFor(req);
    const room = rt?.room();
    const log = room?.llmLog ?? [];
    const nameOf = (seatId: string): string =>
      room?.seats.find((s) => s.seatId === seatId)?.name ?? seatId;
    return {
      ok: true,
      settings: llm.view(),
      stats: llm.stats(),
      // 最近的在前，最多 40 条 —— 讲师要看的是「现在这一局怎么样」
      decisions: [...log].reverse().slice(0, 40).map((d) => ({
        seatId: d.seatId,
        name: nameOf(d.seatId),
        tag: d.tag,
        source: d.source,
        reason: d.reason,
        latencyMs: d.latencyMs,
      })),
      hitRate: hitRate(log),
    };
  };

  const handleLlmState = (req: IncomingMessage, res: ServerResponse): void => {
    if (hostSession(req) === null) return sendJson(res, 403, { ok: false });
    sendJson(res, 200, llmState(req));
  };

  const handleLlmUpdate = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJson<LlmUpdateRequest>(req);
    if (body === null || hostSession(req, body as { hostToken?: string }) === null) {
      return sendJson(res, 403, { ok: false });
    }
    llm.update(body.patch ?? {});
    sendJson(res, 200, llmState(req));
  };

  /**
   * 自检。两种 key 放法都试，通了的那种自动记下来。
   *
   * 这是**唯一**一个会真的打网络的端点，而且只有讲师按按钮时才打 ——
   * `ci.sh` 因此仍然一个网络请求都不发（M7 验收第 5 条）。
   */
  const handleLlmCheck = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJson<{ hostToken?: string }>(req);
    if (hostSession(req, body ?? undefined) === null) return sendJson(res, 403, { ok: false });
    const result = await selfCheck(llm);
    // ⚠️ **顺序不能反。** `llmState()` 里有一个恒为 true 的 `ok`（那是「这次请求成没成功」），
    //    而 `result.ok` 是「自检通没通」。把 llmState 摊在后面，自检失败会被盖成成功 ——
    //    界面于是显示「通了」、下拉里一个模型都没有、错误原因一个字都不给。
    //    真机上就是这么把一个死结藏了整整一轮。
    sendJson(res, 200, { ...llmState(req), ...result });
  };

  const handleDiagnostics = (req: IncomingMessage, res: ServerResponse): void => {
    if (hostSession(req) === null) return sendJson(res, 403, { ok: false });
    const rt = roomFor(req);
    if (rt === null) return sendJson(res, 404, { ok: false });
    // C.5：讲师控台上一个「导出诊断包」按钮，Alice 老师一键下载发给你
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="diagnostics-${rt.code}.json"`,
    });
    res.end(JSON.stringify({ server: { uptimeMs: clock.wall() - startedWall, rooms: registry.size() }, room: rt.diagnostics() }, null, 2));
  };

  /**
   * 投影屏（07 §C.6）。
   *
   * **只读、大字、无控件，只含全班本来就该看见的信息。**
   * 不需要讲师令牌 —— 它就投在幕布上，全班都在看；但也因此**一个金额都不能有**，
   * 除非讲师把公开度打到讲评档。
   */
  const handleProjector = (req: IncomingMessage, res: ServerResponse): void => {
    const rt = roomFor(req);
    if (rt === null) return sendJson(res, 404, { ok: false });
    const room = rt.room();
    const info = roomInfo(room, rt.clock);
    const d = room.draft;
    const full = room.session.disclosure === 'full';
    const view: ProjectorView = {
      code: rt.code,
      year: room.state.year,
      quarter: room.state.quarter,
      totalYears: room.rules.global.years,
      phaseLabel: room.state.phase,
      frozen: rt.clock.frozen(),
      groupTitle: info.group?.title ?? null,
      groupRemainingMs: info.groupRemainingMs,
      seats: room.seats.map((s) => {
        const seat = room.state.seats.find((x) => x.id === s.seatId);
        return {
          name: s.name,
          online: s.online,
          ready: s.ready,
          bankrupt: seat?.bankrupt ?? false,
          controller: s.controller,
          equityFen: full && seat !== undefined ? ownersEquity(seat) : null,
        };
      }),
      draft:
        room.roomPhase !== 'draft'
          ? null
          : {
              round: room.draftRound,
              cellIndex: d?.cellIndex ?? 0,
              cellCount: d?.pool.cells.length ?? 0,
              turnName:
                d === null
                  ? null
                  : (room.seats.find((s) => s.seatId === d.queue[d.turn]?.seatId)?.name ?? null),
              turnRemainingMs: info.groupRemainingMs === null ? null : null,
              // 热度**不含任何金额** —— 密封的是金额不是热度
              heat: room.trialHeat,
            },
    };
    sendJson(res, 200, view);
  };

  const handleJoin = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJson<JoinRequest>(req);
    if (body === null || body.protocol !== PROTOCOL_VERSION) {
      return sendJson(res, 400, { ok: false, code: 'BAD_PROTOCOL' } satisfies JoinResponse);
    }
    const rt = registry.byCode(body.roomCode);
    if (rt === null || rt.closed()) return sendJson(res, 404, { ok: false, code: 'NO_SUCH_ROOM' } satisfies JoinResponse);

    const outcome = join(
      rt.room(),
      {
        name: body.name,
        ...(body.seatId === undefined ? {} : { seatId: body.seatId }),
        // 带了 waitId 就是「放行了没有」的复查，不是一次新申请
        ...(body.waitId === undefined ? {} : { waitId: body.waitId }),
      },
      rt.clock,
      newToken,
    );
    rt.patch(outcome.room);
    if (!outcome.ok) {
      rt.broadcast();
      return sendJson(res, outcome.code === 'AWAITING_APPROVAL' ? 202 : 409, {
        ok: false,
        code: outcome.code,
        ...(outcome.waitId === undefined ? {} : { waitId: outcome.waitId }),
      } satisfies JoinResponse);
    }
    rt.patch(startPlaying(rt.room(), rt.clock, rt.timings));
    rt.broadcast();
    sendJson(res, 200, { ok: true, seatToken: outcome.seat.token, seatId: outcome.seat.seatId } satisfies JoinResponse);
  };

  /** 增量端点。SSE 与 `?poll=1` 降级**共用同一段计算**（07 §通信） */
  const handleStream = (req: IncomingMessage, res: ServerResponse): void => {
    const q = query(req);
    const token = q.get('token') ?? '';
    const found = registry.bySeatToken(token);
    if (found === null) return sendText(res, 401, 'bad token');
    const rt = found.runtime;
    const seat = findSeatByToken(rt.room(), token);
    if (seat === null) return sendText(res, 401, 'bad token');

    const lastId = parseLastEventId(
      (req.headers['last-event-id'] as string | undefined) ?? q.get('lastId') ?? undefined,
    );
    const missed = rt.frames(seat.seatId).since(lastId);

    // 三条路，结果都是「客户端拿到当下这一份」，只差几 KB（见 stream.ts）
    const needFull = missed === null || lastId === 0;
    const framesFor = (): readonly Frame[] =>
      needFull
        ? [rt.frame(seat.seatId, true)]
        : missed.length > 0
          ? missed
          : [rt.frame(seat.seatId, false)];

    rt.patch(markSeen(rt.room(), seat.seatId, rt.clock, true));

    if (q.get('poll') === '1') return sendJson(res, 200, { frames: framesFor() });

    openSse(res);
    const conn = rt.attach(
      seat.seatId,
      (chunk) => res.write(chunk),
      () => res.end(),
    );
    for (const f of framesFor()) {
      conn.lastFrameId = f.id;
      res.write(encodeFrame(f));
    }

    const drop = (): void => {
      if (rt.detach(conn.id)) rt.patch(markSeen(rt.room(), conn.seatId, rt.clock, false));
    };
    req.on('close', drop);
    res.on('close', drop);
  };

  const handleSubmit = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJson<SubmitRequest>(req);
    if (body === null) return sendJson(res, 400, { ok: false, code: 'BAD_TOKEN' });
    const found = registry.bySeatToken(body.seatToken);
    if (found === null) return sendJson(res, 401, { ok: false, code: 'BAD_TOKEN' });
    const rt = found.runtime;

    const outcome = stageGroup(rt.room(), body.seatToken, body.groupKey, body.queue, rt.clock);
    rt.patch(outcome.room);
    if (!outcome.ok) {
      rt.broadcast();
      return sendJson(res, outcome.code === 'FROZEN' ? 423 : 409, { ok: false, code: outcome.code });
    }
    rt.pump(true);
    sendJson(res, 200, { ok: true, staged: outcome.staged });
  };

  const handleAds = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJson<{ seatToken: string; round: 'trial' | 'formal'; ads: [] }>(req);
    if (body === null) return sendJson(res, 400, { ok: false });
    const found = registry.bySeatToken(body.seatToken);
    if (found === null) return sendJson(res, 401, { ok: false });
    const rt = found.runtime;
    rt.patch(submitAds(rt.room(), body.seatToken, body.round, body.ads, rt.clock, rt.timings));
    rt.pump(true);
    sendJson(res, 200, { ok: true });
  };

  const handlePick = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJson<{ seatToken: string; orderId: number | null }>(req);
    if (body === null) return sendJson(res, 400, { ok: false });
    const found = registry.bySeatToken(body.seatToken);
    if (found === null) return sendJson(res, 401, { ok: false });
    const rt = found.runtime;
    rt.patch(draftPick(rt.room(), body.seatToken, body.orderId, rt.clock, rt.timings));
    rt.pump(true);
    sendJson(res, 200, { ok: true });
  };

  const handleHost = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJson<HostRequest>(req);
    if (body === null || hostSession(req, body) === null) {
      return sendJson(res, 403, { ok: false, code: 'BAD_HOST_TOKEN' });
    }
    const rt = roomFor(req, body);
    if (rt === null) return sendJson(res, 404, { ok: false, code: 'NO_SUCH_ROOM' });

    const c = body.command;
    switch (c.kind) {
      case 'start':
        rt.patch(startPlaying(rt.room(), rt.clock, rt.timings));
        break;
      case 'freeze':
        // ★ 冻结 = **暂停时钟**，不是在每个倒计时里加一个 if。见 clock.ts
        rt.clock.freeze();
        break;
      case 'thaw':
        rt.clock.thaw();
        break;
      case 'forceGroup':
        rt.patch(forceGroup(rt.room(), rt.clock, rt.timings));
        break;
      case 'approveJoin': {
        // 放行只记一笔，**令牌不在这条响应里** —— 它得到学生那台机器上才有用，
        // 由学生自己带 waitId 来取（room.ts 的 join）。M6 把令牌发回给了讲师，
        // 于是学生永远收不到，默认配置下整条入场路径是断的
        const out = approveJoin(rt.room(), c.waitId, c.seatId);
        rt.patch(out.room);
        rt.broadcast();
        return sendJson(res, 200, { ok: out.ok });
      }
      case 'rejectJoin':
        rt.patch(rejectJoin(rt.room(), c.waitId));
        break;
      case 'assignSeat':
        rt.patch(setController(rt.room(), c.seatId, c.controller));
        break;
      case 'setDisclosure':
        rt.patch({ ...rt.room(), session: { ...rt.room().session, disclosure: c.disclosure } });
        break;
      case 'setReportMode':
        rt.patch({ ...rt.room(), session: { ...rt.room().session, reportMode: c.reportMode } });
        break;
      case 'setRoleAcl':
        rt.patch({ ...rt.room(), roleAclEnabled: c.enabled });
        break;
      case 'adjust':
        rt.patch(instructorAdjust(rt.room(), c.seatId, c.amountW, c.note));
        break;
      case 'draftAutoFinish':
        rt.patch(draftAutoFinish(rt.room(), rt.clock, rt.timings));
        break;
      case 'draftSkipTurn': {
        const d = rt.room().draft;
        const turnSeat = d === null ? undefined : d.queue[d.turn]?.seatId;
        const tok = rt.room().seats.find((s) => s.seatId === turnSeat)?.token ?? '';
        rt.patch(draftPick(rt.room(), tok, null, rt.clock, rt.timings));
        break;
      }
      case 'archive': {
        // 存档下课。**只有年末结账后才行** —— 停在季度中途下节课接不回去（07 §R4）
        const ok = rt.archive();
        rt.broadcast();
        return sendJson(res, ok ? 200 : 409, { ok, code: ok ? undefined : 'NOT_AT_YEAR_END' });
      }
      case 'closeRoom':
        registry.close(rt.code);
        return sendJson(res, 200, { ok: true });
    }

    // 冻结时 tick 什么都不做，但仍要广播一次 —— 全班要在一帧之内看到「讲师正在讲解」
    if (rt.clock.frozen()) rt.broadcast();
    else rt.pump(true);
    sendJson(res, 200, { ok: true });
  };

  const handleExport = (req: IncomingMessage, res: ServerResponse): void => {
    if (hostSession(req) === null) return sendText(res, 403, 'forbidden');
    const rt = roomFor(req);
    if (rt === null) return sendText(res, 404, 'no room');
    const rows = standings(rt.room());
    const head = 'seatId,name,equityW,cashW,bankrupt\n';
    const body = rows
      .map((r) => `${r.seatId},${csvCell(r.name)},${r.equityFen / 100},${r.cashFen / 100},${r.bankrupt ? 1 : 0}`)
      .join('\n');
    // ★ UTF-8 BOM：Excel 靠文件头识别编码，无 BOM 按本地 ANSI 读 ——
    //   失败形态极阴险：WPS 打开正常、真 Excel 全乱码（07 §打印与导出、R13）
    res.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="standings-${rt.code}.csv"`,
    });
    res.end(`﻿${head}${body}\n`);
  };

  // ------------------------------------------------------------------ 起服务
  const server: Server = createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) sendText(res, 500, 'error');
      else res.end();
    });
  });

  await new Promise<void>((done) => server.listen(opts.port ?? 0, opts.host ?? '0.0.0.0', done));
  const addr = server.address() as AddressInfo;

  const tickMs = opts.tickMs ?? 250;
  const pumpAll = (): void => {
    for (const rt of registry.all()) rt.pump();
  };
  const timer = tickMs > 0 ? setInterval(pumpAll, tickMs) : null;
  const beat = tickMs > 0
    ? setInterval(() => {
        for (const rt of registry.all()) rt.broadcast();
      }, 25_000)
    : null;
  // 空房间回收（C.4「防止被刷」）
  const sweeper =
    tickMs > 0
      ? setInterval(
          () => registry.sweep(opts.roomIdleMs ?? 6 * 60 * 60 * 1000, opts.soloIdleMs ?? 30 * 60 * 1000),
          60_000,
        )
      : null;
  timer?.unref();
  beat?.unref();
  sweeper?.unref();

  return {
    room: () => first().room(),
    clock: () => (boot === null ? clock : boot.clock),
    pump: () => pumpAll(),
    broadcast: () => {
      for (const rt of registry.all()) rt.broadcast();
    },
    url: () =>
      `http://${addr.address === '::' || addr.address === '0.0.0.0' ? '127.0.0.1' : addr.address}:${addr.port}`,
    hostToken: () => bootToken,
    code: () => first().code,
    logPath: () => first().logPath(),
    registry: () => registry,
    auth: () => auth,
    async close(): Promise<void> {
      if (timer !== null) clearInterval(timer);
      if (beat !== null) clearInterval(beat);
      if (sweeper !== null) clearInterval(sweeper);
      for (const rt of registry.all()) rt.close();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

function csvCell(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.split('"').join('""')}"` : text;
}

/** 整局共 606 步 —— 投影屏的进度条按它算 */
export function totalSteps(rules: Rules): number {
  return STEPS_PER_YEAR * rules.global.years;
}

export { positionIndex };
