// server/llm/service.ts —— LLM 的**唯一一处设置**，以及它的预算与统计
//
// 使用者的要求很明确：**「老师后台设置好 key 之后就不用其他设置了，
// 设置都在老师控制台，单独设置 LLM，包括 LLM 接入哪些环节。」**
//
// 所以这一层的设计目标不是「灵活」，是**配一次就不用再管**：
//
//   · 讲师要填的只有三样：网关地址、key、模型。其余全部有能用的默认值
//   · 「接入哪些环节」是四个开关，配好之后**默认全开** ——
//     他选了要这四个功能，那就不该再让他去一个个打开
//   · 没配 key 的时候，所有环节自动当成关：不报错、不弹窗，就是没有 AI
//
// ---------------------------------------------------------------------------
// key 存在哪
//
// 存服务端的 `data/llm.json`（`data/` 本来就在 .gitignore 里）。三条纪律：
//
//   ① **永远不回传给浏览器。** 控台看到的是 `hasKey: true` 和末四位，
//      仅此而已。改 key 只能整条覆盖，不能「读出来改一个字符再存回去」
//   ② 提交空字符串 = **不改动** key，而不是清空。否则每次改别的设置
//      都要重新输一遍 key
//   ③ 环境变量 `GEMINI_API_KEY` 只作为**没配过时的兜底**，用于无人值守部署。
//      控台里存过就以控台为准 —— 一条规则，不存在「两个地方都改了听谁的」
//
// ⚠️ 它在服务器上是明文。这是诚实的说法：加密要有密钥，而密钥又要存在同一台机器上，
//    换来的只是心理安慰。真正的防线是文件权限和那台机器本身。
//
// ---------------------------------------------------------------------------
// 预算：为什么必须有
//
// 学生顾问是**学生随时能点**的东西。30 个人 × 一节课 = 不可控的调用量和账单，
// 而账单是月底才知道的。所以每局有调用上限、每个席位有每分钟提问上限，
// 上限到了就**安静地落回规则**（学生看到的是「AI 现在有点忙」，不是报错）。

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Clock } from '../clock.ts';
import type {
  KeyPlacement,
  LlmCheckResult,
  LlmFeature,
  LlmSettings,
  LlmSettingsView,
  LlmStats,
} from '../protocol.ts';
import { createGeminiClient, type CallOutcome, type GeminiClient } from './gemini.ts';
import type { Transport } from './transport.ts';

export type { LlmCheckResult, LlmFeature, LlmSettings, LlmSettingsView, LlmStats };

export const LLM_FEATURES: readonly LlmFeature[] = ['seat', 'review', 'advisor', 'debrief'];

export const DEFAULT_SETTINGS: LlmSettings = {
  baseUrl: '',
  model: '',
  keyPlacement: 'header',
  temperatureTenths: 7,
  // −1 = 让模型自己决定想多久。使用者的裁定：**慢就慢没事**
  thinkingBudget: -1,
  // ★ 总时长**不封顶**（0 = 不限）。判「死没死」用的是下面那条静默时限
  timeoutMs: 0,
  // 60 秒一个字节都没有 → 回退。只要还在出块（包括思考块）就继续等
  stallMs: 60_000,
  // ★ 默认全开。使用者点名要这四个功能，配好 key 之后不该再让他一个个打开
  features: { seat: true, review: true, advisor: true, debrief: true },
  maxCallsPerGame: 400,
  advisorPerMinute: 4,
  persona: 'balanced',
};

const ZERO_STATS: LlmStats = {
  calls: 0, ok: 0, repaired: 0, fallback: 0, lastOutcome: '', lastDetail: '', lastLatencyMs: 0,
};

type Stored = { readonly settings: LlmSettings; readonly apiKey: string };

const FILE = 'llm.json';

function readStored(dir: string): Stored | null {
  const path = join(dir, FILE);
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<Stored>;
    if (raw.settings === undefined) return null;
    const saved: Partial<LlmSettings> = { ...raw.settings };

    // ⚠️ **迁移：`timeoutMs` 换过意思，老文件里那个数不能直接用。**
    //
    // 加 `stallMs` 之前，`timeoutMs` 是「等模型的上限」，默认 20 秒。
    // 现在它是「总时限」，默认 0（不封顶），判死改由 `stallMs` 负责。
    // 直接沿用老值的后果很具体：讲师什么都没改，AI 却在 20 秒被砍掉 ——
    // 而真机上一次带思考的调用就要 21 秒。**升级完反而全线落回规则，且无人知晓。**
    // 判据用「有没有 stallMs」而不是版本号：那正是这次改动的分界。
    const migrated: Partial<LlmSettings> =
      saved.stallMs === undefined ? { ...saved, timeoutMs: DEFAULT_SETTINGS.timeoutMs } : saved;

    // 老版本文件缺字段时用默认值补齐 —— 少一个字段不该让整份设置作废
    return {
      settings: { ...DEFAULT_SETTINGS, ...migrated, features: { ...DEFAULT_SETTINGS.features, ...raw.settings.features } },
      apiKey: raw.apiKey ?? '',
    };
  } catch {
    return null;
  }
}

function writeStored(dir: string, value: Stored): void {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, FILE);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, path); // 原子替换：断电时要么旧的要么新的，不会是半份
}

export type LlmServiceDeps = {
  readonly clock: Clock;
  /** 存哪。null = 只在内存里（`npm run dev` 与测试） */
  readonly dataDir: string | null;
  /** 注入式传输 —— 测试用。见 transport.ts 头部 */
  readonly transport?: Transport;
  /** 没配过时的兜底 key，用于无人值守部署 */
  readonly envKey?: string;
};

export type LlmService = {
  view(): LlmSettingsView;
  stats(): LlmStats;
  /** 改设置。`apiKey` 传空字符串 = 不动 key */
  update(patch: Partial<LlmSettings> & { readonly apiKey?: string }): LlmSettingsView;
  /** 这个环节现在能用吗（配齐了 + 开关开着 + 预算没用完） */
  enabled(feature: LlmFeature): boolean;
  /**
   * 拿一个客户端。没配齐返回 null —— 调用方据此走规则路径。
   * `override` 只给自检用：**试另一种 key 放法而不改动讲师存好的设置**。
   */
  client(override?: { readonly keyPlacement?: KeyPlacement }): GeminiClient | null;
  /** 记一次调用的结果。**预算按 requests 扣**，不是按调用次数 */
  record(outcome: CallOutcome, requests: number, latencyMs: number, detail: string): void;
  /** 学生顾问的限流：这个席位现在还能问吗 */
  takeAdvisorSlot(seatId: string): boolean;
  /** 新一局开始，预算和统计清零 */
  resetBudget(): void;
};

export function createLlmService(deps: LlmServiceDeps): LlmService {
  const stored = deps.dataDir === null ? null : readStored(deps.dataDir);
  let settings: LlmSettings = stored?.settings ?? DEFAULT_SETTINGS;
  // 控台存过就以控台为准；没存过才看环境变量。一条规则，不存在「听谁的」
  let apiKey: string = stored?.apiKey !== undefined && stored.apiKey !== '' ? stored.apiKey : (deps.envKey ?? '');
  let stats: LlmStats = ZERO_STATS;
  /** seatId → 最近一分钟的提问时刻（虚拟时钟） */
  const advisorHits = new Map<string, number[]>();

  /** 三样都配齐了 —— AI 环节能不能开看它 */
  const ready = (): boolean => apiKey !== '' && settings.baseUrl !== '' && settings.model !== '';

  /**
   * **能不能打网络**。注意它比 `ready()` 松：**不要求模型名。**
   *
   * ⚠️ 这个区分是被一个死结逼出来的：列模型本来就是「你还不知道该填哪个模型」
   *    的时候干的事，而 `client()` 原来要求 `ready()` —— 于是
   *    **没填模型名就造不出客户端，自检当场空转返回，一个模型都列不出来**。
   *    「要填模型名得先列模型，要列模型得先填模型名。」
   *
   *    现象比死结本身还糟：自检没报错、没提示，就是下拉里空空如也。
   */
  const canCall = (): boolean => apiKey !== '' && settings.baseUrl !== '';

  const persist = (): void => {
    if (deps.dataDir === null) return;
    writeStored(deps.dataDir, { settings, apiKey });
  };

  const enabled = (feature: LlmFeature): boolean => {
    if (!ready() || !settings.features[feature]) return false;
    return stats.calls < settings.maxCallsPerGame;
  };

  const view = (): LlmSettingsView => ({
    ...settings,
    hasKey: apiKey !== '',
    keyTail: apiKey.length >= 4 ? apiKey.slice(-4) : '',
    ready: ready(),
  });

  return {
    view,
    stats: () => stats,

    update(patch) {
      const { apiKey: nextKey, ...rest } = patch;
      settings = {
        ...settings,
        ...rest,
        features: { ...settings.features, ...(rest.features ?? {}) },
      };
      // 空字符串 = 不动。否则每次改别的设置都要重输一遍 key
      if (nextKey !== undefined && nextKey !== '') apiKey = nextKey;
      persist();
      return view();
    },

    enabled,

    client(override) {
      // 只要有 key 和网关就能打 —— 模型名是 `enabled()` 那一层的事，见 `canCall`
      if (!canCall()) return null;
      return createGeminiClient(
        {
          baseUrl: settings.baseUrl,
          apiKey,
          model: settings.model,
          timeoutMs: settings.timeoutMs,
          keyPlacement: override?.keyPlacement ?? settings.keyPlacement,
          temperature: settings.temperatureTenths / 10,
          thinkingBudget: settings.thinkingBudget,
          stallMs: settings.stallMs,
        },
        { clock: deps.clock, ...(deps.transport === undefined ? {} : { transport: deps.transport }) },
      );
    },

    record(outcome, requests, latencyMs, detail) {
      const good = outcome === 'ok';
      const fixed = outcome === 'repaired';
      stats = {
        calls: stats.calls + requests,
        ok: stats.ok + (good ? 1 : 0),
        repaired: stats.repaired + (fixed ? 1 : 0),
        fallback: stats.fallback + (good || fixed ? 0 : 1),
        lastOutcome: outcome,
        lastDetail: detail,
        lastLatencyMs: latencyMs,
      };
    },

    takeAdvisorSlot(seatId) {
      if (!enabled('advisor')) return false;
      const now = deps.clock.now();
      const recent = (advisorHits.get(seatId) ?? []).filter((t) => now - t < 60_000);
      if (recent.length >= settings.advisorPerMinute) {
        advisorHits.set(seatId, recent);
        return false;
      }
      advisorHits.set(seatId, [...recent, now]);
      return true;
    },

    resetBudget() {
      stats = ZERO_STATS;
      advisorHits.clear();
    },
  };
}

/**
 * 自检：把每一种 key 放法都试一遍，告诉讲师哪条通。
 *
 * 为什么不让他猜：网关怎么透传 key 只有在**那台机器上**才知道，
 * 而猜错的表现是 401 —— 一个既像「key 错了」又像「网关没配好」的错误。
 * 多打两次网络，比让他排查半小时便宜得多。
 *
 * ---------------------------------------------------------------------------
 * ★ 两轮，第二轮才是要紧的那一轮
 *
 *   第一轮  `listModels()`      通了就能把模型做成下拉，讲师不用记模型名
 *   第二轮  `ping()`（真生成）  **列模型不通时的兜底**
 *
 * 第二轮是真机上撞出来的：**很多代理网关只转发 `generateContent`，
 * 不转发列模型那个接口。** 那种网关上第一轮必然 404，而它其实完全能用 ——
 * 如果自检只看第一轮，就会把一个好网关判成「不通」，讲师照着排查一晚上
 * 也查不出问题在哪，因为问题根本不在他那边。
 *
 * 所以判据换成了**「我们真正要用的那个接口通不通」**，
 * 列模型退化成一个「顺便，通了就更好用」的东西。
 */
export async function selfCheck(service: LlmService): Promise<LlmCheckResult> {
  const s = service.view();
  if (!s.hasKey || s.baseUrl === '') {
    return { ok: false, worked: null, verified: null, models: [], latencyMs: 0, detail: 'NO_KEY_OR_BASEURL' };
  }
  // 讲师原来选的那个排最前 —— 大多数时候一次就成，不必白打后面几次网络
  const rest: readonly KeyPlacement[] = (['header', 'query', 'bearer'] as const).filter((k) => k !== s.keyPlacement);
  const order: readonly KeyPlacement[] = [s.keyPlacement, ...rest];
  const problems: string[] = [];

  /** 通了就把这种放法记下来。使用者要的是「配好之后不用再管」 */
  const remember = (placement: KeyPlacement): void => {
    if (placement !== s.keyPlacement) service.update({ keyPlacement: placement });
  };

  // ── 第一轮：列模型
  for (const placement of order) {
    const c = service.client({ keyPlacement: placement });
    if (c === null) break;
    const res = await c.listModels();
    if (res.ok) {
      remember(placement);
      return {
        ok: true,
        worked: placement,
        verified: 'models',
        models: res.models.map((m) => ({ id: m.id, usable: m.usable })),
        latencyMs: res.latencyMs,
        detail: '',
      };
    }
    problems.push(`models/${placement}: ${res.detail}`);
  }

  // ── 第二轮：直接打我们真正会用的那个接口
  //    没填模型名就跳过 —— 那时候能给的最有用的回答是「先填一个模型名」，
  //    而不是拿一个空模型名去打网络凑一条更费解的错误
  if (s.model !== '' && problems.length > 0) {
    for (const placement of order) {
      const c = service.client({ keyPlacement: placement });
      if (c === null) break;
      const res = await c.ping();
      if (res.ok) {
        remember(placement);
        return { ok: true, worked: placement, verified: 'generate', models: [], latencyMs: res.latencyMs, detail: '' };
      }
      problems.push(`generate/${placement}: ${res.detail}`);
    }
  }

  // 全不通：每一条错误分开报，否则排查不动
  return { ok: false, worked: null, verified: null, models: [], latencyMs: 0, detail: problems.join(' | ') };
}
