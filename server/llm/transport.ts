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
//
// 真机上验过之后又多了一条：这一层要做的三件事 —— 三种 key 放法轮着试、
// 三种路径前缀轮着试、**按「静默多久」而不是「总共多久」掐断** ——
// 都要伸到 SDK 的封装底下去改。装了它反而是多一层要绕开的东西。

/** 一次请求。用最小的形状，免得把 `fetch` 的全部类型拖进来 */
export type LlmRequest = {
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly headers: Readonly<Record<string, string>>;
  /** POST 才有 */
  readonly body?: string;
  /** 总时限：到点无论如何放弃。**0 = 不封顶** —— 那时全靠下面的静默时限 */
  readonly timeoutMs: number;
  /**
   * **静默时限**：多久没收到任何一个字节就放弃。给 0 或不给 = 不看静默。
   *
   * 使用者的原话：**「慢就慢没事，60 秒；没返回流式（包括思考）就回退。」**
   * 这两个数管的是两件不同的事，混成一个就必然选错：
   *
   *   · 只有总时限 → 模型在认真想（思考块一个接一个地出来），到 60 秒被砍掉。
   *     慢不是故障，砍掉它是把好答案扔了
   *   · 只有静默时限 → 一个卡住不动但每隔几秒吐一个空块的网关能吊住你一整节课
   *
   * 所以：**只要还在出块就继续等，彻底没声了才回退，总时限兜底。**
   */
  readonly stallMs?: number;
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
export type Transport = (req: LlmRequest, onData?: OnData) => Promise<LlmResponse>;

/**
 * 收到一段字节时叫一声。**这是「它还活着」的唯一信号。**
 *
 * 上层拿它做两件事：把静默计时器往后推、把房间那边「还在等模型」的截止也往后推。
 * 参数是这一段原文（SSE 的话就是若干行 `data: {...}`），
 * 解析交给 `gemini.ts` —— 这一层只管管子，不管里面流的是什么。
 */
export type OnData = (chunk: string) => void;

/**
 * 生产用。
 *
 * `AbortSignal.timeout` 与 `Date.now()` 在这里读的是真实时间 ——
 * 这是纪律第 ⑦ 条（「只有 clock.ts 读系统时钟」）的一处**有意例外**，理由是：
 * 那条纪律要守的是**游戏内的时间**（倒计时、冻结、超时判定）必须可被测试推着走，
 * 而这里量的是**网络本身**，它既不进游戏状态也不进任何判定，
 * 只决定「这根管子还要不要继续拉着」。真机上唯一能量它的就是真实时间。
 * 测试里这整个函数被替换掉，所以它一行都不会跑到。
 */
export const fetchTransport: Transport = async (req, onData) => {
  const ctl = new AbortController();
  // 0 = 不封顶。使用者定的：「时限无上限，60 秒没返回就回退」
  const total = req.timeoutMs > 0 ? setTimeout(() => ctl.abort(new Error('timeout')), req.timeoutMs) : null;
  /** 静默计时器：每收到一段就重置。收不到就到点掐断 */
  let stall: ReturnType<typeof setTimeout> | null = null;
  const armStall = (): void => {
    if (req.stallMs === undefined || req.stallMs <= 0) return;
    if (stall !== null) clearTimeout(stall);
    stall = setTimeout(() => ctl.abort(new Error('stalled')), req.stallMs);
  };

  try {
    armStall();
    const res = await fetch(req.url, {
      method: req.method,
      headers: { ...req.headers },
      ...(req.body === undefined ? {} : { body: req.body }),
      signal: ctl.signal,
    });
    // 不要流式（或者没有 body）就照老路走
    if (onData === undefined || res.body === null) {
      const text = await res.text();
      return { status: res.status, text };
    }
    let text = '';
    for await (const buf of res.body) {
      armStall();
      const chunk = typeof buf === 'string' ? buf : Buffer.from(buf as Uint8Array).toString('utf8');
      text += chunk;
      onData(chunk);
    }
    return { status: res.status, text };
  } catch (err) {
    // 超时 / 静默 / 断网 / 证书错 —— 对上层是同一件事：没拿到
    return { status: 0, text: err instanceof Error ? err.message : String(err) };
  } finally {
    if (total !== null) clearTimeout(total);
    if (stall !== null) clearTimeout(stall);
  }
};
