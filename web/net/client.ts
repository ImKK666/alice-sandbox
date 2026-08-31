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
  RoomListEntry,
  SubmitResponse,
  WireQueued,
  LlmCheckResult,
  LlmStateResponse,
  LlmUpdateRequest,
} from '../../server/protocol.ts';
import { PROTOCOL_VERSION } from '../../server/protocol.ts';

export type NetStatus = 'connecting' | 'live' | 'polling' | 'lost';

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
