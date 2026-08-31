// server/protocol.ts —— ★线格式，两端共用
//
// 这个文件被**服务端和界面同时 import**，所以它受两边纪律的交集约束：
//   · 不 import 任何 `node:` 模块（否则界面打不了包）
//   · 不 import React（否则服务端跑不起来）
//   · 只有类型和纯函数，没有状态
// `ci.sh` 的纪律检查按这条扫它。
//
// ---------------------------------------------------------------------------
// 推什么：**「不含流水的全量 + 流水的增量」**
//
// 07 §通信 定的是「推事件增量而非全量状态」，对照的数字是全量 51.5 KB × 30 = 1.5 MB。
// 这里的做法是那句话的一个更强的版本，也是一处有意的偏离，说清楚：
//
//   一帧 = `head`（自己那份完整 Seat + 别队遮蔽视图 + 光标，**不含流水**）
//        + `newEvents`（自己那份流水的**增量**）
//
// 为什么不做逐字段的状态补丁：M4 刚被这类做法咬过一口 —— `apply.ts` 逐字段重建
// LedgerEvent，加 `subject` 时漏了一行，于是步函数正确地填了、日志里全是空的、
// 编译期一声不吭。**逐字段同步是那种「看起来对、偶尔错」的做法**，
// 而这里错一次的现象是「某队的产线在别人屏幕上凭空消失」，课堂上没法现场诊断。
//
// 状态里唯一**无上界**增长的是流水（六年几千条），其余部分是有界的、几 KB 的。
// 所以只对流水做增量就已经拿到了几乎全部的收益，同时保住「整块替换、不可能漏字段」。
// 实测数字写在 `server/test/e2e.test.ts` 里，是**量出来的**不是估的。

import type { ClientView } from '../engine/redact.ts';
import type { Action, LedgerEvent, Order, ProductId, MarketId, RuleViolation } from '../engine/types.ts';
import type { AdSpend } from '../engine/types.ts';

/** 协议版本。客户端与服务端不一致时直接拒绝，而不是让它半坏着跑 */
export const PROTOCOL_VERSION = 1;

// ============================================================================
// 房间与席位
// ============================================================================

export type RoomPhase = 'lobby' | 'playing' | 'draft' | 'finished';

/** 一个控制者的来源。D14 三层模型的第二层 */
export type ControllerKind = 'human' | 'bot';

export type SeatSummary = {
  readonly seatId: string;
  readonly name: string;
  readonly controller: ControllerKind;
  readonly online: boolean;
  /** 本组是否已提交（组屏障用） */
  readonly ready: boolean;
  readonly bankrupt: boolean;
};

/** 当前该操作哪一组。步区间给客户端用来只渲染本组的步 */
export type GroupInfo = {
  readonly key: string;
  readonly title: string;
  readonly firstStep: number;
  readonly lastStep: number;
  readonly phase: 'yearStart' | 'quarter' | 'yearEnd';
};

/**
 * 全班可见的房间状态。每帧都带 —— 它只有几百字节，
 * 而「谁在线 / 冻没冻 / 谁还没交」是课堂上老师每三十秒要看一眼的东西。
 */
export type RoomInfo = {
  readonly code: string;
  readonly roomPhase: RoomPhase;
  readonly frozen: boolean;
  readonly year: number;
  readonly quarter: number;
  readonly totalYears: number;
  readonly seats: readonly SeatSummary[];
  readonly group: GroupInfo | null;
  /** 本组剩余毫秒；null = 不限时。**剩余毫秒不是时间戳**，见 clock.ts */
  readonly groupRemainingMs: number | null;
  /**
   * 待审批的进场申请（只有讲师端会用到，学生端看着也无害 —— 里面没有任何令牌）。
   *
   * ⚠️ M6 这里下发的是**一个数字**，于是讲师控台只知道「有 3 个人在等」，
   *    却拿不到 `waitId` 和名字，`approveJoin` 那条命令根本调不出来。
   *    而 `requireJoinApproval` 默认是开着的（只有 `--open` 关掉）——
   *    也就是说默认配置下学生永远卡在「等讲师放行」。M8 期间发现并补上。
   */
  readonly pendingJoins: readonly PendingJoinInfo[];
};

/** 一个正在等放行的人。**不含令牌** —— 令牌只在他自己复查那一次才发 */
export type PendingJoinInfo = {
  readonly waitId: string;
  readonly name: string;
  /** 他自己选的队；null = 由讲师安排 */
  readonly seatId: string | null;
  /** 已经等了多久（毫秒）。**下发的是时长不是时间戳**，同 clock.ts 那条理由 */
  readonly waitedMs: number;
  /** 讲师已经放行、只等他自己来取令牌 */
  readonly approved: boolean;
};

// ============================================================================
// 订货会（已遮蔽）
// ============================================================================

export type DraftRoundName = 'trial' | 'formal';

/**
 * 订货会视图。**每个客户端一份，出厂前已经过遮蔽**：
 * `ranking[].adFen` 只有自己那一行有数字，别队一律 `null`。
 *
 * D5 的密封在联机下才是真的密封 —— M3 单机那道幕布只挡眼睛不挡数据（R-23），
 * 这里挡的是数据本身：别队的金额从来没有离开过服务端进程。
 */
export type DraftView = {
  readonly round: DraftRoundName;
  readonly year: number;
  readonly cellIndex: number;
  readonly cellCount: number;
  readonly cell: { readonly market: MarketId; readonly product: ProductId; readonly unitPriceFen: number } | null;
  readonly ranking: readonly { readonly seatId: string; readonly rank: number; readonly adFen: number | null }[];
  readonly remaining: readonly Order[];
  /** 轮到谁。null = 本场已结束 */
  readonly turnSeatId: string | null;
  /** 这一次挑单还剩多少毫秒。超时**自动 pass 且本轮不再轮到该队**（07 §R4） */
  readonly turnRemainingMs: number | null;
  readonly myAwards: readonly Order[];
  /** 试探轮反馈：每格几家在抢、剩几张。**不含任何金额** */
  readonly heat: readonly { readonly market: MarketId; readonly product: ProductId; readonly contenders: number; readonly unsold: number }[];
  /** 我这一轮的广告费投放还没交 */
  readonly needAds: boolean;
  readonly finished: boolean;
};

// ============================================================================
// 帧
// ============================================================================

/** 不含流水的那一半。整块替换，所以不可能漏字段 */
export type ClientHead = Omit<ClientView, 'log'>;

export type WireRejection = {
  readonly label: string;
  readonly seatId: string;
  readonly reason: RuleViolation;
};

export type Frame = {
  /** 单调递增。EventSource 的 Last-Event-ID 补齐靠它 */
  readonly id: number;
  readonly room: RoomInfo;
  /** null = 本帧只有房间信息变了（如某队上线），状态一个字节没动 */
  readonly head: ClientHead | null;
  /** 自己那份流水的增量 */
  readonly newEvents: readonly LedgerEvent[];
  /** true = `newEvents` 是全量，客户端应当先清空。首次连接与「断得太久补不齐」时为 true */
  readonly resetLog: boolean;
  readonly draft: DraftView | null;
  readonly rejections: readonly WireRejection[];
};

// ============================================================================
// 客户端 → 服务端
// ============================================================================

/** 排队里的一条。`label` 是给玩家看的人话，引擎不关心，但回执要按它报错 */
export type WireQueued = {
  readonly id: number;
  readonly label: string;
  readonly action: Action;
};

export type JoinRequest = {
  readonly protocol: number;
  readonly roomCode: string;
  readonly name: string;
  /** 想坐哪个席位；不给就由讲师指派 */
  readonly seatId?: string;
  /**
   * 上一次进场拿到的 `waitId` —— 带上它就是「我来看看放行了没有」。
   *
   * 令牌**只在这一次复查里发**，不在讲师放行的那次响应里发：
   * 放行是讲师那台机器上的一次点击，令牌得到学生那台机器上才有用。
   * M6 把令牌发回给了讲师，学生那边永远收不到 —— 就是这一步断的。
   */
  readonly waitId?: string;
};

export type JoinResponse =
  | { readonly ok: true; readonly seatToken: string; readonly seatId: string; readonly hostToken?: string }
  | { readonly ok: false; readonly code: JoinErrorCode; readonly waitId?: string };

/** 进场失败的原因。**给的是代码不是句子** —— 句子由界面的文案表出（D8） */
export type JoinErrorCode =
  | 'BAD_PROTOCOL'
  | 'NO_SUCH_ROOM'
  | 'SEAT_TAKEN'
  | 'ROOM_FULL'
  | 'AWAITING_APPROVAL'
  | 'REJECTED';

export type SubmitRequest = {
  readonly seatToken: string;
  /** 提交的是哪一组。与服务端当前组不一致 → 整批拒绝，不猜 */
  readonly groupKey: string;
  readonly queue: readonly WireQueued[];
};

export type SubmitResponse =
  | { readonly ok: true; readonly staged: number }
  | { readonly ok: false; readonly code: SubmitErrorCode };

export type SubmitErrorCode = 'BAD_TOKEN' | 'FROZEN' | 'WRONG_GROUP' | 'NOT_PLAYING' | 'ROLE_DENIED' | 'ALREADY_READY';

export type DraftAdsRequest = {
  readonly seatToken: string;
  readonly round: DraftRoundName;
  readonly ads: readonly AdSpend[];
};

export type DraftPickRequest = {
  readonly seatToken: string;
  /** null = 本格放弃 */
  readonly orderId: number | null;
};

/** 讲师控台的全部操作。一个联合类型，服务端一个 switch 打完 */
export type HostCommand =
  | { readonly kind: 'start' }
  | { readonly kind: 'freeze' }
  | { readonly kind: 'thaw' }
  | { readonly kind: 'forceGroup' }
  | { readonly kind: 'approveJoin'; readonly waitId: string; readonly seatId: string }
  | { readonly kind: 'rejectJoin'; readonly waitId: string }
  | { readonly kind: 'assignSeat'; readonly seatId: string; readonly controller: ControllerKind }
  | { readonly kind: 'setDisclosure'; readonly disclosure: 'ownOnly' | 'ranksOnly' | 'full' }
  | { readonly kind: 'setReportMode'; readonly reportMode: 'auto' | 'keyFields' | 'manual' }
  | { readonly kind: 'setRoleAcl'; readonly enabled: boolean }
  | { readonly kind: 'adjust'; readonly seatId: string; readonly amountW: number; readonly note: string }
  | { readonly kind: 'draftAutoFinish' }
  | { readonly kind: 'draftSkipTurn' }
  /** 存档下课。**只有年末结账后才行**（07 §R4） */
  | { readonly kind: 'archive' }
  | { readonly kind: 'closeRoom' };

export type HostRequest = {
  readonly hostToken: string;
  /** 哪个房间。不给就用唯一的那个（单房间时的省事写法） */
  readonly room?: string;
  readonly command: HostCommand;
};

export type HostResponse = { readonly ok: boolean; readonly code?: string };

// ============================================================================
// 讲师登录与建房（M6 / 07 §C.4）
// ============================================================================

export type LoginRequest = { readonly password: string };
export type LoginResponse = { readonly ok: boolean; readonly token?: string };

export type CreateRoomRequest = {
  readonly teams: number;
  readonly seed: string;
  readonly seatNames?: readonly string[];
  readonly reportMode?: 'auto' | 'keyFields' | 'manual';
  readonly disclosure?: 'ownOnly' | 'ranksOnly' | 'full';
  /** 每次挑单的硬倒计时（秒）。0 = 不限时 */
  readonly turnSeconds?: number;
  /** 每组作答时限（秒）。0 = 不限时（默认：讲师自己掌握节奏） */
  readonly groupSeconds?: number;
  readonly requireJoinApproval?: boolean;
  /** 从存档复活：给一个已有的房间码 */
  readonly resumeCode?: string;
  /**
   * 预置存档开局：直接从第 N 年开打（M6 验收第 2 条）。
   * 前面的年份由 RuleBot 无头快进生成 —— D10 已论证六年是结构不是参数，
   * 所以「跳过前 N 年」用预置存档，**不是缩短年限**（07 §R4）。
   */
  readonly startYear?: number;
};

export type CreateRoomResponse = { readonly ok: boolean; readonly code?: string; readonly reason?: string };

// ============================================================================
// 单人对战 AI（第十三轮）
// ============================================================================
//
// 第三种玩法，与前两种的区别只在**谁坐在别的席位上**：
//
//   单机热座    引擎跑在浏览器里，一个人轮流替 N 支队伍操作。零服务端、零网络
//   联机课堂    N 支真人队伍，讲师建房、放行、掌控节奏
//   单人对战    **一个人 + N−1 个 AI**。要联网，因为模型只能从服务端调
//
// ⚠️ 「要联网」不是实现上的偷懒，是一条安全边界：API key 只在服务端，
//    浏览器里从来没有过（见 `server/llm/service.ts`）。所以这个模式做不成纯单机 ——
//    做成纯单机就意味着把 key 发给每一个学生。
//
// ---------------------------------------------------------------------------
// 为什么这条端点**不要讲师令牌**，而建房要
//
// 建房是讲师专属的，理由在 `hub.ts` 头部：一是防止服务器被开局塞满，
// 二是「订单池按 seed 派生，摸透一次就知道下节课每格有几张什么单」。
//
// 这两条在单人局上分别用别的办法挡住了，所以不必再加一道密码：
//
//   · 塞满  →  同时存在的单人局有硬上限（`soloMax`），到顶就明说「现在人太多」
//   · 摸池  →  **种子由服务端随机生成，客户端根本没有这个字段**（见 `ids.ts` 的 newSeed）
//
// 加密码反而会把这个模式变成废的：它存在的意义就是「谁都能点开自己打一局」。
// 真正花钱的那一半（模型调用）另有闸门 —— 讲师没配 key 时 AI 就是规则机器人，
// 一个网络请求都不会发。

/** 除了自己之外至少要有一个对手 —— 否则这个模式没有「对战」可言 */
export const SOLO_MIN_TEAMS = 2;

export type SoloRequest = {
  readonly protocol: number;
  /** 连自己一起算。2 = 我 + 1 个 AI */
  readonly teams: number;
  /** 我的队名。留空就用默认席位名 */
  readonly name?: string;
};

/**
 * `GET /api/solo` —— 开局**之前**先问一句「这局能不能开、对手是谁在下」。
 *
 * ⚠️ 有这个探测是被一个真 bug 逼出来的：原来「对手是规则机器人」这句提示写在
 *    POST 的**响应**里，而拿到响应的下一行就 `onJoined()` 跳进游戏了 ——
 *    那句话在屏幕上**一帧都没出现过**。诚实告知写了等于没写。
 *
 * 里面**没有任何秘密**：不说 key、不说网关、不说模型名，只回答两件事 ——
 * 这台服务器开不开放这个模式，以及对手会不会由大模型驱动。所以它可以是公开的。
 */
export type SoloInfo = {
  readonly enabled: boolean;
  /** `llm` = 对手由大模型驱动；`rule` = 讲师还没配好，对手是规则机器人 */
  readonly ai: 'llm' | 'rule';
  /** 现在还能再开几局。0 = 满了 */
  readonly slotsLeft: number;
  readonly minTeams: number;
  readonly maxTeams: number;
};

export type SoloResponse =
  | {
      readonly ok: true;
      readonly code: string;
      readonly seatId: string;
      readonly seatToken: string;
      /**
       * 对手到底是谁在下。**如实告知，不含糊**：
       * 讲师没配 key（或把 seat 环节关了）时它就是 `rule`，界面要照实说 ——
       * 否则学生会以为自己在跟大模型过招，而其实是那个确定性的规则机器人。
       */
      readonly ai: 'llm' | 'rule';
    }
  | { readonly ok: false; readonly code: SoloErrorCode };

export type SoloErrorCode = 'BAD_PROTOCOL' | 'DISABLED' | 'TOO_MANY' | 'FAILED';

// ============================================================================

export type RoomListEntry = {
  readonly code: string;
  readonly year: number;
  readonly quarter: number;
  readonly seats: number;
  readonly online: number;
  readonly frozen: boolean;
  /** 能不能存档下课 —— 只有年末结账后才行 */
  readonly canArchive: boolean;
  readonly progress: number;
};

// ============================================================================
// 投影屏（07 §C.6：两个视图，不是一个）
// ============================================================================

/**
 * 投影到幕布上的那一份。
 *
 * 07 §C.6 把它单列成一个**独立 URL**，理由很实在：操作台上有上帝模式按钮和各队隐私数据，
 * 投出去等于把它们present给全班。所以这一份是**只读、大字、无控件**，
 * 而且**只含全班本来就该看见的信息**：
 *
 *   · 房间码与网址（学生照着敲）
 *   · 各队进度与在线状态（谁还没交）
 *   · 当前阶段与倒计时
 *   · 订货会热度（几家在抢、剩几张）—— **不含任何金额**，密封的是金额不是热度
 *
 * 各队的现金/权益只在讲师把 `disclosure` 打到 `full`（讲评档）时才出现。
 */
export type ProjectorView = {
  readonly code: string;
  readonly year: number;
  readonly quarter: number;
  readonly totalYears: number;
  readonly phaseLabel: string;
  readonly frozen: boolean;
  readonly groupTitle: string | null;
  readonly groupRemainingMs: number | null;
  readonly seats: readonly {
    readonly name: string;
    readonly online: boolean;
    readonly ready: boolean;
    readonly bankrupt: boolean;
    readonly controller: ControllerKind;
    /** 只在讲评档（disclosure === 'full'）有值 */
    readonly equityFen: number | null;
  }[];
  readonly draft: {
    readonly round: DraftRoundName;
    readonly cellIndex: number;
    readonly cellCount: number;
    readonly turnName: string | null;
    readonly turnRemainingMs: number | null;
    readonly heat: readonly { readonly market: MarketId; readonly product: ProductId; readonly contenders: number; readonly unsold: number }[];
  } | null;
};

export type HealthView = {
  readonly ok: true;
  readonly version: number;
  /** 进程起来多久了（毫秒） */
  readonly uptimeMs: number;
  readonly rooms: number;
  readonly connections: number;
};

// ============================================================================
// SSE 编帧
// ============================================================================

/**
 * 把一帧编成 `text/event-stream` 的一段。
 *
 * `id:` 那一行是**整条重连协议的全部实现** —— 浏览器内建的 EventSource 会把最后
 * 见过的 id 记住，断线自动重连时放进 `Last-Event-ID` 请求头。07 §通信 选 SSE 而不是
 * WebSocket 的决定性理由就是这个：手写 WS 重连/心跳/seq 缺口检测那 150 行，
 * 恰好是课堂上最难复现、最难调试的部分。
 *
 * ⚠️ 数据里绝不能出现裸换行 —— SSE 用空行分帧。JSON.stringify 会把换行转义成 `\n`
 *    两个字符，所以这里天然安全；但**别改成直接拼字符串**。
 */
export function encodeFrame(frame: Frame): string {
  return `id: ${frame.id}\ndata: ${JSON.stringify(frame)}\n\n`;
}

/** 心跳。课堂上代理/防火墙掐空闲连接是常事，一行注释就能保活 */
export function encodeHeartbeat(): string {
  return `: ping\n\n`;
}

export function parseLastEventId(header: string | undefined | null): number {
  if (header === undefined || header === null) return 0;
  const n = Number(header);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

// ============================================================================
// LLM 设置（M7）
// ============================================================================
//
// 使用者的要求：**「设置都在老师控制台，单独设置 LLM，包括 LLM 接入哪些环节。」**
// 所以这一段是那份设置的线格式。
//
// 它放在 protocol.ts 而不是 `server/llm/service.ts`，理由和别的线格式一样：
// 那个文件 import 了 `node:fs`（要落盘），而本文件是**两端共用**的，
// 界面 import 了它就打不了包。类型放这儿、实现放那儿，是同一条分层。
//
// ⚠️ 这里**没有 apiKey 字段**，而且是故意的：key 从来不回传给浏览器。
//    控台看到的只有 `hasKey` 和末四位。

/**
 * key 怎么送出去。网关怎么透传只有真机上才知道，所以三条都留，自检会挨个试：
 *
 *   · `header`  `x-goog-api-key: <key>`      —— Gemini 官方推荐
 *   · `query`   `?key=<key>`                 —— 老写法，有些网关只认它
 *   · `bearer`  `Authorization: Bearer <key>` —— 自建代理网关很常见的一种
 */
export type KeyPlacement = 'header' | 'query' | 'bearer';

/** AI 席位的性格。只进 prompt，**不进规则** —— 它改的是偏好，不是能做什么 */
export type Persona = 'cautious' | 'balanced' | 'aggressive';

/** 四个接入点，每一个都能单独关 */
export type LlmFeature = 'seat' | 'review' | 'advisor' | 'debrief';

export type LlmSettings = {
  /** 网关根。服务端从 `/v1beta` 开始拼 */
  readonly baseUrl: string;
  readonly model: string;
  readonly keyPlacement: KeyPlacement;
  /**
   * 思考预算（token）。**−1 = 让模型自己定（默认）**，0 = 关掉，正数 = 上限。
   *
   * 真机上量过同一个 prompt：开思考 **20.8 秒**、关掉 **1.4 秒**（744 个思考 token）。
   * 使用者的裁定是**「慢就慢没事」** —— 想清楚比抢那 19 秒值，
   * 所以默认让它自己想，靠下面那条「多久没动静」兜底而不是靠掐时间。
   */
  readonly thinkingBudget: number;
  /**
   * ★ **多久没有任何返回就放弃**（毫秒）。默认 60 秒。
   *
   * 使用者的原话：**「慢就慢没事，时限无上限；60 秒内没返回（流式，包括思考）
   * 就回退。」** 这两件事必须分开，合成一个数就必然选错：
   *
   *   · 按**总时长**掐 → 模型正在认真想（思考块一段一段地出来），到点被砍掉。
   *     慢不是故障，砍掉它等于把好答案扔了
   *   · 按**静默**掐 → 只要还有字节在流就继续等，彻底没声了才是真出事
   *
   * 所以调用走流式：不是为了打字机效果（服务端没人看），
   * 而是因为**「有没有返回」只有在字节一段一段流过来的时候才看得见**。
   */
  readonly stallMs: number;
  /** 十分之一为单位的整数（7 = 0.7）。不让小数进配置文件 */
  readonly temperatureTenths: number;
  readonly timeoutMs: number;
  readonly features: { readonly [K in LlmFeature]: boolean };
  /** 每局最多打多少次网络（含重试）。防跑飞 */
  readonly maxCallsPerGame: number;
  /** 每个席位每分钟最多问几次顾问 */
  readonly advisorPerMinute: number;
  readonly persona: Persona;
};

/** 控台看得到的那一份 */
export type LlmSettingsView = LlmSettings & {
  readonly hasKey: boolean;
  /** 末四位，用来确认「存进去的是不是我以为的那把」 */
  readonly keyTail: string;
  /** 三样都齐了才算配好 */
  readonly ready: boolean;
};

export type LlmStats = {
  /** 网络请求次数，含修复重试。预算按它扣 */
  readonly calls: number;
  readonly ok: number;
  readonly repaired: number;
  readonly fallback: number;
  readonly lastOutcome: string;
  readonly lastDetail: string;
  readonly lastLatencyMs: number;
};

/** 自检结果。两种 key 放法都试过之后的结论 */
export type LlmCheckResult = {
  readonly ok: boolean;
  readonly worked: KeyPlacement | null;
  /**
   * 是靠哪一步验通的。
   *
   * · `models`   列模型接口通了 —— 模型可以从下拉里选
   * · `generate` **列模型不通，但真正的生成接口通了**。很多代理网关只转发
   *   `generateContent`，这时候模型名手填就行，功能一点不缺
   * · `null`     没通
   */
  readonly verified: 'models' | 'generate' | null;
  /** 网关实际支持的模型 —— 让讲师从里面选，比让他猜模型名靠谱 */
  readonly models: readonly { readonly id: string; readonly usable: boolean }[];
  readonly latencyMs: number;
  /** 两种都不通时，两条错误分开报 */
  readonly detail: string;
};

/** `POST /api/host/llm`。`apiKey` 传空字符串 = 不动 key */
export type LlmUpdateRequest = {
  readonly hostToken: string;
  readonly patch: Partial<LlmSettings> & { readonly apiKey?: string };
};

/**
 * AI 席位的一次战略决策。
 *
 * ⚠️ **只发给讲师。** 里面是那一队今年打算主推什么、投多少广告 ——
 * 那正是 D5 要密封的东西。混进 `RoomInfo` 广播出去，别队就能照着抄。
 */
export type LlmSeatDecision = {
  readonly seatId: string;
  readonly name: string;
  /** `plan:3` / `bid:3:trial` */
  readonly tag: string;
  readonly source: string;
  /** 模型自己写的那句「为什么这么定」。讲师可以直接念给学生听（D9） */
  readonly reason: string;
  readonly latencyMs: number;
};

export type LlmStateResponse = {
  readonly ok: boolean;
  readonly settings: LlmSettingsView;
  readonly stats: LlmStats;
  /** 当前房间里 AI 席位做过的决定，**最近的在前**。没选房间就是空 */
  readonly decisions: readonly LlmSeatDecision[];
  /** 命中率（`llm` + `llm_repaired` 占比）。M7 验收第 4 条要求 ≥ 70% */
  readonly hitRate: number;
};
