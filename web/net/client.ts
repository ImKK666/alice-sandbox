// web/net/client.ts —— 联机传输
//
// 只有两样东西：一条 SSE 下行、几个 POST 上行。没有重连协议、没有心跳、
// 没有 seq 缺口检测 —— 那 150 行由 `EventSource` 白送（07 §通信），
// 而它们恰好是课堂上最难复现、最难调试的部分。
//
// ---------------------------------------------------------------------------
// 降级
//
// `?poll=1` 走的是**同一个增量端点**，只是不挂着连接。什么时候切过去：
//   · 浏览器没有 EventSource（基线以下的老内核）
//   · SSE 连了三次都断（机房代理掐 text/event-stream 是真会发生的事）
//
// 降级之后除了「冻结要晚 1~2 秒才生效」，功能一样。这不是残废模式，
// 只是把「服务端推」换成「客户端问」。

import type { AdSpend } from '../../engine/types.ts';
import type {
  CreateRoomRequest,
  CreateRoomResponse,
  DraftRoundName,
  Frame,
  HostCommand,
  JoinResponse,
  LoginResponse,
  RoomInfo,
  RoomListEntry,
  SeatSummary,
  SoloInfo,
  SoloResponse,
  SubmitResponse,
  WireQueued,
  LlmCheckResult,
  LlmStateResponse,
  LlmUpdateRequest,
} from '../../server/protocol.ts';
import { PROTOCOL_VERSION } from '../../server/protocol.ts';

export type NetStatus = 'connecting' | 'live' | 'polling' | 'lost';

// ============================================================================
// 开局那一次探测：这台机器上到底是「单机」还是「联机」
// ============================================================================

/**
 * `GET /api/room` 的三种结果。**404 和「连不上」是两回事** —— 这是本节的全部要点。
 *
 * · `room`     有服务端，而且已经开了房间 → 学生能看到座位表
 * · `noRoom`   **有服务端，但一个房间都没有**。`npm run serve` 不带 `--room` 就是这样，
 *              而房间是讲师登录之后才建的
 * · `noServer` 真的没有服务端（`npm run dev` 直接开页面）→ 单机热座
 */
export type Probe =
  | { readonly kind: 'room'; readonly seats: readonly SeatSummary[] }
  | { readonly kind: 'noRoom' }
  | { readonly kind: 'noServer' };

export async function probeRoom(): Promise<Probe> {
  try {
    const res = await fetch('/api/room');
    if (res.status === 404) return { kind: 'noRoom' };
    if (!res.ok) return { kind: 'noServer' };
    const body = (await res.json()) as { room: { seats: readonly SeatSummary[] } };
    return { kind: 'room', seats: body.room.seats };
  } catch {
    return { kind: 'noServer' };
  }
}

/**
 * 探测结果 + 网址上有没有 `?host` → 给哪一屏。
 *
 * ⚠️ 这个函数抽出来只为一件事：**它是可测的**，而原来那段逻辑埋在 `useEffect` 里，
 *    只有真起一台服务器 + 一个浏览器才碰得到。而它错过一次，且错得很难看：
 *
 *    `npm run serve` 起来时服务器上一个房间都没有（房间要讲师登录之后建），
 *    `/api/room` 于是答 404。原来的写法把 404 当成「没有服务端」直接掉回单机热座，
 *    连 `?host` 都不看 —— 于是Alice 老师照着启动横幅打开
 *    `http://…:8080/?host=1`，看到的是**单机热座的开局设置页**。
 *    要建房得先登录，要登录得先有房：一个死结。
 *
 * 两条规则，按顺序：
 *   ① 网址上写着 `?host` → **一定**给讲师登录。奔着控台来的人，
 *     给他一张单机开局设置页只会让他以为服务没起
 *   ② 否则：探测到服务端（有房没房都算）→ 进场页；真连不上 → 单机热座
 */
export function modeAfterProbe(probe: Probe, hostRequested: boolean): 'join' | 'offline' {
  if (hostRequested) return 'join';
  return probe.kind === 'noServer' ? 'offline' : 'join';
}

export type Stream = { close(): void };

/** 连了几次还断就认输，切轮询 */
const SSE_RETRIES = 3;
const POLL_MS = 1000;

/**
 * 进场。
 *
 * @param waitId 上一次拿到的等号。带上它这次就是**复查**（「放行了没有？」）而不是
 *               一次新申请 —— 不带的话学生每轮询一次就在讲师的名单上多排一次队。
 *               令牌只在这条复查里发：讲师放行发生在讲师的机器上，令牌得到学生这边才有用。
 */
export async function joinRoom(
  roomCode: string,
  name: string,
  seatId?: string,
  waitId?: string,
): Promise<JoinResponse> {
  const res = await fetch('/api/join', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      protocol: PROTOCOL_VERSION,
      roomCode,
      name,
      ...(seatId === undefined ? {} : { seatId }),
      ...(waitId === undefined ? {} : { waitId }),
    }),
  });
  return (await res.json()) as JoinResponse;
}

/**
 * 开局**之前**先问一句：这局能不能开、对手是谁在下。
 *
 * ⚠️ 有这一趟是被一个真 bug 逼出来的：「对手是规则机器人」这句提示原来写在
 *    开局响应里，而拿到响应的下一行就跳进游戏了 —— 那句话**一帧都没出现过**。
 *    诚实告知写了等于没写，所以它必须在点按钮之前就摆在屏幕上。
 */
export async function soloInfo(): Promise<SoloInfo | null> {
  try {
    const res = await fetch('/api/solo');
    if (!res.ok) return null;
    return (await res.json()) as SoloInfo;
  } catch {
    return null;
  }
}

/**
 * 开一局单人对战 AI。
 *
 * **一次请求就开完**：建房、落座、其余席位转托管并各定一个性格、开局，
 * 全在服务端一步做完（见 `server/hub.ts` 的 handleSolo）。
 * 客户端这边因此没有中间态可管 —— 拿到 seatToken 就直接进联机那一屏。
 *
 * ⚠️ **没有 seed 参数，而且不该有。** 订单池是按种子派生的，
 *    让学生自己指定种子就等于把课堂那一局的订单池拿去线下预演。
 *
 * 连不上就返回 `NO_SERVER` —— 这个模式**做不成单机**：模型只能从服务端调。
 */
export async function startSolo(teams: number, name: string): Promise<SoloResponse | { ok: false; code: 'NO_SERVER' }> {
  try {
    const res = await fetch('/api/solo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ protocol: PROTOCOL_VERSION, teams, name }),
    });
    return (await res.json()) as SoloResponse;
  } catch {
    return { ok: false, code: 'NO_SERVER' };
  }
}

export async function submitQueue(seatToken: string, groupKey: string, queue: readonly WireQueued[]): Promise<SubmitResponse> {
  const res = await fetch('/api/submit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ seatToken, groupKey, queue }),
  });
  return (await res.json()) as SubmitResponse;
}

export async function submitAds(seatToken: string, round: DraftRoundName, ads: readonly AdSpend[]): Promise<void> {
  await fetch('/api/draft/ads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ seatToken, round, ads }),
  });
}

export async function draftPick(seatToken: string, orderId: number | null): Promise<void> {
  await fetch('/api/draft/pick', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ seatToken, orderId }),
  });
}

/**
 * 讲师命令。
 *
 * ⚠️ `roomCode` 是**必填的，不是可选的**。
 *
 * 这里原来只发 `{hostToken, command}` —— 服务端 `roomFor()` 拿不到房间码时
 * 会回退到「注册表里的第一个房间」（那是 M5 单房间时代的省事写法）。
 * 于是两个班同时上课时，讲师 B 在自己的控台上点冻结、点推进本组、
 * **点讲师修正 +5W**，全部落在讲师 A 的班上 —— 而两边都不会报错。
 *
 * 做成必填参数而不是「记得传」：漏传是编译期错误，不是课堂上的一次事故。
 */
export async function hostCommand(hostToken: string, roomCode: string, command: HostCommand): Promise<{ ok: boolean }> {
  const res = await fetch('/api/host', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hostToken, room: roomCode, command }),
  });
  return (await res.json()) as { ok: boolean };
}

/**
 * 成绩导出：直接让浏览器下载，不经过 JS 拼字符串 —— BOM 由服务端写。
 * 同 `hostCommand`，房间码必填 —— 否则导出的是隔壁班的成绩。
 */
export function standingsUrl(hostToken: string, roomCode: string): string {
  return `/api/standings.csv?hostToken=${encodeURIComponent(hostToken)}&code=${encodeURIComponent(roomCode)}`;
}

/** 诊断包：日志 + 房间状态 + 环境信息。出了问题Alice 老师一键下载发给开发者（C.5） */
export function diagnosticsUrl(hostToken: string, code: string): string {
  return `/api/host/diagnostics?hostToken=${encodeURIComponent(hostToken)}&code=${encodeURIComponent(code)}`;
}

// ============================================================================
// 讲师（M6 / 07 §C.4）
// ============================================================================

export async function hostLogin(password: string): Promise<LoginResponse> {
  const res = await fetch('/api/host/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  return (await res.json()) as LoginResponse;
}

export async function createRoom(hostToken: string, req: CreateRoomRequest): Promise<CreateRoomResponse> {
  const res = await fetch('/api/host/rooms', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...req, hostToken }),
  });
  return (await res.json()) as CreateRoomResponse;
}

/**
 * 拿一个房间的公开状态。
 *
 * 讲师控台靠轮询它来工作 —— **不需要坐进一个席位**。
 * `RoomInfo` 里没有任何令牌，也没有任何一队的金额（那些在 `ClientHead` 里，
 * 而那是按席位遮蔽过、只经 SSE 发给本人的），所以这条路是公开的。
 */
export async function fetchRoomInfo(code: string): Promise<RoomInfo | null> {
  try {
    const res = await fetch(`/api/room?code=${encodeURIComponent(code)}`);
    if (!res.ok) return null;
    const body = (await res.json()) as { room: RoomInfo | null };
    return body.room;
  } catch {
    return null;
  }
}

export async function listRooms(hostToken: string): Promise<readonly RoomListEntry[]> {
  const res = await fetch(`/api/host/rooms?hostToken=${encodeURIComponent(hostToken)}`);
  if (!res.ok) return [];
  const body = (await res.json()) as { rooms?: readonly RoomListEntry[] };
  return body.rooms ?? [];
}

/** 复制房间码给学生。HTTPS 下才有异步剪贴板（D13 §C.3 把它还回来了） */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * 开一条下行。
 *
 * `EventSource` 断线会**自己重连**，并在请求头里带上 `Last-Event-ID` ——
 * 服务端据此只补错过的那几帧。这里因此没有一行重连代码：
 * 有的只是「连丢了三次就换轮询」这条兜底。
 */
export function openStream(
  seatToken: string,
  onFrame: (frame: Frame) => void,
  onStatus: (status: NetStatus) => void,
): Stream {
  let closed = false;
  let failures = 0;
  let source: EventSource | null = null;
  let pollTimer: number | null = null;
  let lastId = 0;

  const handle = (frame: Frame): void => {
    lastId = Math.max(lastId, frame.id);
    onFrame(frame);
  };

  const startPolling = (): void => {
    onStatus('polling');
    const beat = async (): Promise<void> => {
      if (closed) return;
      try {
        const res = await fetch(`/api/stream?token=${encodeURIComponent(seatToken)}&poll=1&lastId=${lastId}`);
        const body = (await res.json()) as { frames: Frame[] };
        for (const f of body.frames) handle(f);
      } catch {
        onStatus('lost');
      }
      if (!closed) pollTimer = setTimeout(() => void beat(), POLL_MS) as unknown as number;
    };
    void beat();
  };

  const startSse = (): void => {
    onStatus('connecting');
    const es = new EventSource(`/api/stream?token=${encodeURIComponent(seatToken)}`);
    source = es;
    es.onopen = (): void => {
      failures = 0;
      onStatus('live');
    };
    es.onmessage = (ev: MessageEvent<string>): void => {
      handle(JSON.parse(ev.data) as Frame);
    };
    es.onerror = (): void => {
      if (closed) return;
      failures += 1;
      onStatus('connecting');
      if (failures >= SSE_RETRIES) {
        // 三次都断 —— 多半是中间设备掐 text/event-stream，换个姿势
        es.close();
        source = null;
        startPolling();
      }
      // 没到三次就什么都不做：EventSource 自己会重连，并带上 Last-Event-ID
    };
  };

  if (typeof EventSource === 'undefined') startPolling();
  else startSse();

  return {
    close(): void {
      closed = true;
      source?.close();
      if (pollTimer !== null) clearTimeout(pollTimer);
    },
  };
}

// ============================================================================
// LLM 设置（M7）
// ============================================================================
//
// 三个端点，全部要讲师身份。⚠️ **响应里从来没有 apiKey** —— 服务端不回传，
// 所以界面上「读出来改一个字符再存回去」这条路根本不存在（见 server/llm/service.ts）。

export async function llmState(hostToken: string): Promise<LlmStateResponse | null> {
  const res = await fetch(`/api/host/llm?hostToken=${encodeURIComponent(hostToken)}`);
  if (!res.ok) return null;
  return (await res.json()) as LlmStateResponse;
}

/** `apiKey` 传空字符串 = 不动 key。改别的设置时不必重输一遍 */
export async function llmUpdate(
  hostToken: string,
  patch: LlmUpdateRequest['patch'],
): Promise<LlmStateResponse | null> {
  const res = await fetch('/api/host/llm', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hostToken, patch }),
  });
  if (!res.ok) return null;
  return (await res.json()) as LlmStateResponse;
}

/** 自检。**唯一**一个会真的打网络到模型那边的按钮 */
export async function llmCheck(
  hostToken: string,
): Promise<(LlmCheckResult & LlmStateResponse) | null> {
  const res = await fetch('/api/host/llm/check', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hostToken }),
  });
  if (!res.ok) return null;
  return (await res.json()) as LlmCheckResult & LlmStateResponse;
}
