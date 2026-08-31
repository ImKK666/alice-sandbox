// server/llm/gemini.ts —— Gemini 原生接口的客户端
//
// 零依赖：不装 `@google/genai`。原生接口就是一个 POST 加一段 JSON，
// 装 SDK 换来「少写三十行」和「多一条供应链」，而 `dependencies: {}` 是永久承诺（D8）。
// 更实际的一条：使用者走的是**自己的代理网关**，各家 SDK 覆盖 baseUrl 的写法都不同，
// 而 `fetch` 就是把字符串拼起来。
//
// ---------------------------------------------------------------------------
// URL 怎么拼
//
// `baseUrl` 是**网关根**，本文件从 `/v1beta` 开始接：
//
//     {baseUrl}/v1beta/models/{model}:generateContent
//     {baseUrl}/v1beta/models                          ← 自检用，列出网关支持哪些模型
//
// 官方直连就把 baseUrl 填 `https://generativelanguage.googleapis.com`。
//
// ---------------------------------------------------------------------------
// key 走哪里
//
// 两条路都留着，因为**网关的透传方式不确定**，而这件事只有在真机上才知道：
//   · `x-goog-api-key` 请求头（默认，官方推荐）
//   · `?key=` 查询串（老写法，有些网关只认这个）
// 自检按钮会把两条都试一遍，告诉讲师哪条通 —— 这比让他去猜强。
//
// ---------------------------------------------------------------------------
// ⚠️ 时间只准从注入的 `Clock` 读
//
// 纪律第 ⑦ 条：服务端只有 `clock.ts` 可以读系统时钟。这里要报延迟，
// 所以 `Clock` 是构造参数而不是 `Date.now()`。顺带的好处是测试里延迟可控。

import type { Clock } from '../clock.ts';
import { P } from './prompt.ts';
import { extractJson, type Checked, type GeminiSchema } from './schema.ts';
import { fetchTransport, type Transport } from './transport.ts';

import type { KeyPlacement } from '../protocol.ts';
export type { KeyPlacement };

export type GeminiConfig = {
  /** 网关根。末尾有没有斜杠都行 */
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly timeoutMs: number;
  readonly keyPlacement: KeyPlacement;
  /** 0~2。给 0 = 尽量稳定 */
  readonly temperature: number;
  /** 思考预算（token）。−1 = 让模型自己定。见 protocol.ts 里那段实测数字 */
  readonly thinkingBudget: number;
  /** 多久没收到任何字节就放弃。**慢不算故障，没声才算** */
  readonly stallMs: number;
};

export type GeminiDeps = {
  readonly clock: Clock;
  /** 注入式 —— `ci.sh` 一个网络请求都不许发（M7 验收第 5 条） */
  readonly transport?: Transport;
};

/**
 * 一次调用的「它还活着」回调。
 *
 * ★ 这是使用者要的那条语义的落点：**「没返回流式（包括思考）就回退」**。
 * 模型在认真想的时候，思考块一个接一个地出来 —— 那是它活着的证据，
 * 房间那边就该继续等；彻底没声了才是真出事，那时才回退。
 * 所以这个回调每收到一段字节就叫一次，房间拿它把「还在等」的截止往后推。
 */
export type OnAlive = () => void;

/** 一次调用的结果。**失败不抛** —— 上层对所有失败的处理都一样：落回规则 */
export type Call<T> = {
  readonly ok: boolean;
  readonly value: T | null;
  /** 'ok' | 'repaired' | 'invalid' | 'http' | 'blocked' | 'empty' | 'offline' */
  readonly outcome: CallOutcome;
  /** 夹过的字段（`repaired` 时非空），进讲师控台的统计 */
  readonly repaired: readonly string[];
  /** 人能看懂的失败原因，只给讲师控台 —— 不给学生 */
  readonly detail: string;
  readonly latencyMs: number;
  /** 这一次一共打了几次网络（含修复重试）。预算按它扣 */
  readonly requests: number;
};

export type CallOutcome = 'ok' | 'repaired' | 'invalid' | 'http' | 'blocked' | 'empty' | 'offline';

export type ModelInfo = {
  readonly id: string;
  readonly displayName: string;
  /** 支不支持 generateContent。不支持的（比如纯 embedding 模型）不该出现在下拉里 */
  readonly usable: boolean;
};

const trimSlash = (s: string): string => s.replace(/\/+$/, '');

function urlFor(cfg: GeminiConfig, path: string): string {
  const base = `${trimSlash(cfg.baseUrl)}/v1beta${path}`;
  if (cfg.keyPlacement !== 'query') return base;
  return `${base}${base.includes('?') ? '&' : '?'}key=${encodeURIComponent(cfg.apiKey)}`;
}

function headersFor(cfg: GeminiConfig): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' };
  if (cfg.keyPlacement === 'header') h['x-goog-api-key'] = cfg.apiKey;
  if (cfg.keyPlacement === 'bearer') h.authorization = `Bearer ${cfg.apiKey}`;
  return h;
}

/**
 * 从回文里取出模型说的那段文字。
 *
 * 三种「没有内容」要分开，因为讲师需要知道是哪一种：
 *   · `blocked` —— 被安全策略拦了（改 prompt 有用）
 *   · `empty`   —— 有 candidate 但没有 text（多半是 token 用光，`MAX_TOKENS`）
 *   · `http`    —— 根本没到模型（网关问题）
 */
function textOf(body: unknown): { readonly text: string | null; readonly why: CallOutcome; readonly detail: string } {
  if (body === null || typeof body !== 'object') return { text: null, why: 'empty', detail: 'body' };
  const b = body as Record<string, unknown>;

  const feedback = b.promptFeedback as { blockReason?: string } | undefined;
  if (feedback?.blockReason !== undefined) {
    return { text: null, why: 'blocked', detail: feedback.blockReason };
  }
  const candidates = Array.isArray(b.candidates) ? b.candidates : [];
  const first = candidates[0] as
    | { content?: { parts?: { text?: string }[] }; finishReason?: string }
    | undefined;
  if (first === undefined) return { text: null, why: 'empty', detail: 'no candidates' };

  const parts = first.content?.parts ?? [];
  const text = parts.map((p) => p.text ?? '').join('');
  if (text === '') return { text: null, why: 'empty', detail: first.finishReason ?? 'no text' };
  return { text, why: 'ok', detail: '' };
}

/**
 * 把 SSE 那一串 `data: {...}` 拼回一段文字。
 *
 * ⚠️ **思考块要丢掉。** 开着思考时模型先吐一大段 `parts[].thought === true`
 *    的内心戏（英文的、几百个 token），它不是答案 ——
 *    混进去的话 `extractJson` 会从那段散文里抠出第一个花括号块，
 *    而那多半是模型在自言自语时举的一个例子。
 *
 * 一行都解析不出来不算「格式错」，算 `empty`：那意味着网关回了 200
 * 但里面不是 SSE（有些网关会回一段 HTML 或者一个 JSON 数组）。
 */
function textOfStream(raw: string): { readonly text: string | null; readonly why: CallOutcome; readonly detail: string } {
  let text = '';
  let sawAny = false;
  let blocked = '';
  let finish = '';
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (payload === '' || payload === '[DONE]') continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      continue;
    }
    sawAny = true;
    const feedback = obj.promptFeedback as { blockReason?: string } | undefined;
    if (feedback?.blockReason !== undefined) blocked = feedback.blockReason;
    const first = (Array.isArray(obj.candidates) ? obj.candidates[0] : undefined) as
      | { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }
      | undefined;
    if (first?.finishReason !== undefined) finish = first.finishReason;
    for (const part of first?.content?.parts ?? []) {
      if (part.thought === true) continue; // ← 内心戏不是答案
      text += part.text ?? '';
    }
  }
  if (blocked !== '') return { text: null, why: 'blocked', detail: blocked };
  if (!sawAny) return { text: null, why: 'empty', detail: 'not an SSE stream' };
  if (text === '') return { text: null, why: 'empty', detail: finish === '' ? 'no text' : finish };
  return { text, why: 'ok', detail: '' };
}

export type GeminiClient = {
  /**
   * 要一个结构化结果。
   *
   * `check` 是**我们自己**的校验器 —— `responseSchema` 不是保证（网关可能降级、
   * 模型可能给出格式合法但数值荒唐的东西），所以两层都要。见 schema.ts 头部。
   *
   * 结构性失败会做**一次**修复重试：把校验器的抱怨原样发回去。一次，不是无限 ——
   * 无限重试在课堂上表现为「这一队卡了两分钟」，而落回规则只要 0 毫秒。
   */
  generate<T>(args: {
    readonly system: string;
    readonly user: string;
    readonly schema: GeminiSchema;
    readonly check: (raw: unknown) => Checked<T>;
    /** 每收到一段字节叫一次。见 `OnAlive` */
    readonly onAlive?: OnAlive;
  }): Promise<Call<T>>;

  /** 自检：网关支持哪些模型。拿不到就返回空数组，由界面退回手填 */
  listModels(): Promise<{ readonly ok: boolean; readonly models: readonly ModelInfo[]; readonly detail: string; readonly latencyMs: number }>;

  /**
   * 最小的一次**真**调用：确认这个网关真的能生成。
   *
   * 存在的理由很具体：**很多代理网关只转发 `generateContent`，不转发列模型接口。**
   * 那种网关上 `listModels()` 会 404，而它其实完全能用 —— 如果自检只看列模型，
   * 就会把一个好网关判成「不通」，讲师照着排查一晚上也查不出问题在哪。
   * 所以自检的兜底是**去打我们真正会用的那个接口**。
   */
  ping(): Promise<{ readonly ok: boolean; readonly detail: string; readonly latencyMs: number }>;
};

export function createGeminiClient(cfg: GeminiConfig, deps: GeminiDeps): GeminiClient {
  const send = deps.transport ?? fetchTransport;

  const post = async (
    path: string,
    payload: unknown,
    onData?: (chunk: string) => void,
  ): Promise<{ status: number; text: string }> =>
    send(
      {
        url: urlFor(cfg, path),
        method: 'POST',
        headers: headersFor(cfg),
        body: JSON.stringify(payload),
        // 0 = 不封顶。使用者定的：**「时限无上限，60 秒没返回就回退」**
        timeoutMs: cfg.timeoutMs,
        stallMs: cfg.stallMs,
      },
      onData,
    );

  /** 请求体两条路共用，只有 URL 不同 */
  const payloadFor = (system: string, prompt: string, schema: GeminiSchema): unknown => ({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: schema,
      temperature: cfg.temperature,
      // −1 = 交给模型自己定（官方的 dynamic），那时就别发这个字段。
      // ⚠️ 判据写成「是不是一个 ≥ 0 的有限数」而不是「< 0 吗」——
      //    字段缺失时 `undefined < 0` 是 false，于是会发出
      //    `thinkingConfig: {}`（JSON.stringify 把 undefined 丢掉了），
      //    看起来配了、实际上思考照开。真机上就是这么被骗了一次
      ...(Number.isFinite(cfg.thinkingBudget) && cfg.thinkingBudget >= 0
        ? { thinkingConfig: { thinkingBudget: cfg.thinkingBudget } }
        : {}),
    },
  });

  const generate: GeminiClient['generate'] = async ({ system, user, schema, check, onAlive }) => {
    const started = deps.clock.wall();
    let requests = 0;
    /** 流式那条路走通过一次没有。走不通（网关不转发）就整场改走一次性的 */
    let streaming = true;

    const attempt = async (prompt: string): Promise<
      { kind: 'value'; checked: Checked<unknown> } | { kind: 'fail'; outcome: CallOutcome; detail: string }
    > => {
      requests += 1;
      const body = payloadFor(system, prompt, schema);
      const name = encodeURIComponent(cfg.model);

      // ── 先走流式。
      //
      // 不是为了「打字机效果」——服务端根本没人看它。是为了**判断它是不是还活着**：
      // 使用者定的规矩是「60 秒没返回就回退，总时长不封顶」，
      // 而「有没有返回」只有在字节一段一段流过来的时候才看得见。
      // 模型在认真想的时候思考块一个接一个地出来，那就是活着；
      // 一次性接口在那 20 秒里和一根断掉的管子长得一模一样。
      if (streaming) {
        const res = await post(`/models/${name}:streamGenerateContent?alt=sse`, body, onAlive);
        if (res.status === 200) {
          const got = textOfStream(res.text);
          if (got.text === null) return { kind: 'fail', outcome: got.why, detail: got.detail };
          return { kind: 'value', checked: check(extractJson(got.text)) as Checked<unknown> };
        }
        // 网关不转发流式接口（404/405）→ 这一整场都改走一次性的，别每次都白试一遍
        if (res.status === 404 || res.status === 405) {
          streaming = false;
        } else if (res.status === 0) {
          return { kind: 'fail', outcome: 'offline', detail: res.text.slice(0, 200) };
        } else {
          return { kind: 'fail', outcome: 'http', detail: `${res.status} ${res.text.slice(0, 200)}` };
        }
      }

      // ── 一次性。**没有流式就没有「还活着」的信号**，只能靠总时限兜底
      const res = await post(`/models/${name}:generateContent`, body);
      if (res.status === 0) return { kind: 'fail', outcome: 'offline', detail: res.text.slice(0, 200) };
      if (res.status !== 200) return { kind: 'fail', outcome: 'http', detail: `${res.status} ${res.text.slice(0, 200)}` };

      let parsed: unknown = null;
      try {
        parsed = JSON.parse(res.text);
      } catch {
        return { kind: 'fail', outcome: 'empty', detail: 'bad json envelope' };
      }
      const got = textOf(parsed);
      if (got.text === null) return { kind: 'fail', outcome: got.why, detail: got.detail };
      return { kind: 'value', checked: check(extractJson(got.text)) as Checked<unknown> };
    };

    const done = (
      outcome: CallOutcome,
      value: unknown,
      repaired: readonly string[],
      detail: string,
    ): Call<never> =>
      ({
        ok: value !== null,
        value,
        outcome,
        repaired,
        detail,
        latencyMs: deps.clock.wall() - started,
        requests,
      }) as Call<never>;

    const first = await attempt(user);
    if (first.kind === 'fail') return done(first.outcome, null, [], first.detail);
    if (first.checked.ok) {
      const outcome = first.checked.repaired.length > 0 ? 'repaired' : 'ok';
      return done(outcome, first.checked.value, first.checked.repaired, '');
    }

    // ── 一次修复重试。**这是常态路径，不是异常分支**（M7 验收第 3 条的说法）
    const second = await attempt(`${user}\n\n${P.repair(first.checked.problems)}`);
    if (second.kind === 'fail') return done(second.outcome, null, [], second.detail);
    if (!second.checked.ok) return done('invalid', null, [], second.checked.problems.join('；'));
    // 修完才对的，一律记 repaired —— 讲师控台上「一次就对」和「重试才对」要分得开
    return done('repaired', second.checked.value, second.checked.repaired, '');
  };

  const listModels: GeminiClient['listModels'] = async () => {
    const started = deps.clock.wall();
    const res = await send({
      url: urlFor(cfg, '/models'),
      method: 'GET',
      headers: headersFor(cfg),
      timeoutMs: cfg.timeoutMs,
    });
    const latencyMs = deps.clock.wall() - started;
    if (res.status !== 200) {
      return { ok: false, models: [], detail: `${res.status} ${res.text.slice(0, 200)}`, latencyMs };
    }
    try {
      const body = JSON.parse(res.text) as {
        models?: { name?: string; displayName?: string; supportedGenerationMethods?: string[] }[];
      };
      // ⚠️ **200 但没有 `models` 数组 ≠ 成功。**
      //    有些网关对任何路径都回 200（一个空对象、一段占位 JSON、甚至一份别的东西）。
      //    当成「列出来了，只是一个都没有」的话，界面会给一个空下拉、自检会说「通了」，
      //    而**真正要用的生成接口从来没被试过** —— 讲师要等到上课时才发现不能用。
      //    答不出模型就算这条路不通，让自检去打生成接口那一轮。
      if (!Array.isArray(body.models)) {
        return { ok: false, models: [], detail: 'no models field', latencyMs };
      }
      const models = body.models.map((m) => ({
        // 回来的是 `models/gemini-x`，下拉里要的是 `gemini-x`
        id: (m.name ?? '').replace(/^models\//, ''),
        displayName: m.displayName ?? m.name ?? '',
        usable: (m.supportedGenerationMethods ?? []).includes('generateContent'),
      })).filter((m) => m.id !== '');
      return { ok: true, models, detail: '', latencyMs };
    } catch {
      return { ok: false, models: [], detail: 'bad json', latencyMs };
    }
  };

  const ping: GeminiClient['ping'] = async () => {
    const started = deps.clock.wall();
    const res = await post(`/models/${encodeURIComponent(cfg.model)}:generateContent`, {
      contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
      // 只要证明这条路通就够，别为自检烧钱。思考也一并关掉 ——
      // 开着思考的自检会跑二十几秒，讲师会以为卡死了
      generationConfig: { maxOutputTokens: 8, thinkingConfig: { thinkingBudget: 0 } },
    });
    const latencyMs = deps.clock.wall() - started;
    if (res.status === 0) return { ok: false, detail: res.text.slice(0, 200), latencyMs };
    if (res.status !== 200) return { ok: false, detail: `${res.status} ${res.text.slice(0, 200)}`, latencyMs };
    // 200 就算通 —— 这一步验的是「这条路能走通」，不是「模型答得对不对」
    return { ok: true, detail: '', latencyMs };
  };

  return { generate, listModels, ping };
}
