// server/llm/transport.ts —— 与模型之间那一根管子
//
// ┌────────────────────────────────────────────────────────────────────┐
// │ 铁律：**`ci.sh` 一个网络请求都不许发。**（M7 验收第 5 条）           │
// │                                                                    │
// │ 所以传输是**注入**进来的，不是 import 进来的。生产用 `fetchTransport`│
// │ ，测试传一个函数进来。这不是「为了可测性」的形式主义 ——             │
// │ 一旦 golden CI 会打网络，它就不再是 golden：网断了会红、            │
// │ 模型改版了会红，而这两件事跟规则引擎有没有坏毫无关系。               │
// └────────────────────────────────────────────────────────────────────┘
//
// ---------------------------------------------------------------------------
// 为什么不装 SDK
//
// `dependencies: {}` 是这个项目的永久承诺（D8）。而 Gemini 的原生接口是一个
// POST + 一段 JSON，装一个 SDK 换来的是「少写三十行」加上「多一条供应链」。
// 更实际的一条：使用者用的是**自己的代理网关**，SDK 的 baseUrl 覆盖各家写法不同，
// 而 `fetch` 就是把字符串拼起来。

/** 一次请求。用最小的形状，免得把 `fetch` 的全部类型拖进来 */
export type LlmRequest = {
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly headers: Readonly<Record<string, string>>;
  /** POST 才有 */
  readonly body?: string;
  readonly timeoutMs: number;
};

export type LlmResponse = {
  readonly status: number;
  readonly text: string;
};

/**
 * 一根管子。
 *
 * 失败**不抛**，返回 `status: 0` —— 网络错误、超时、DNS 失败在这一层
 * 都是「没拿到」这一件事，调用方对它们的处理完全一样（落回 RuleBot）。
 * 抛异常只会让每个调用点都要写一遍 try。
 */
export type Transport = (req: LlmRequest) => Promise<LlmResponse>;

/** 生产用。`AbortSignal.timeout` 不读时钟，所以不违反「只有 clock.ts 读时间」 */
export const fetchTransport: Transport = async (req) => {
  try {
    const res = await fetch(req.url, {
      method: req.method,
      headers: { ...req.headers },
      ...(req.body === undefined ? {} : { body: req.body }),
      signal: AbortSignal.timeout(req.timeoutMs),
    });
    return { status: res.status, text: await res.text() };
  } catch (err) {
    // 超时 / 断网 / 证书错 / 网关 502 之前就断了 —— 对上层是同一件事
    return { status: 0, text: err instanceof Error ? err.message : String(err) };
  }
};
