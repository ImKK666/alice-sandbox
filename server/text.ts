// server/text.ts —— 服务端文案登记表（第四张）
//
// D8 的纪律是「中文只准出现在登记表里」，M4 把它精确成了三张（09 号文档 R-29）：
//   ① 界面文案 `web/i18n/text.ts`
//   ② 规则词汇 `engine/structure.ts` 的 ACCOUNT / EXPENSE
//   ③ 盘面词汇 `web/board/board-layout.ts`
// M5 加了第四类：**服务端说给运维和讲师听的话** —— 启动横幅、开课前的排障提示。
//
// ⚠️ 这不是给「懒得抽文案」用的出口。往里加一句之前先问：
//    这句话是不是**只有服务端会说**？给学生看的一律不在这里 ——
//    那些走协议里的**代码**，由界面的文案表渲染（见 protocol.ts 的 JoinErrorCode）。
//    理由很实在：同一个拒绝理由，学生端要显示成一句话、讲师控台要显示成一行统计、
//    导出成绩时要变成一列。传句子的话这三处只能各自去解析中文。

export const S = {
  banner: {
    title: 'Alice · 大冒险 · 课堂服务端',
    listening: (url: string) => `听在 ${url}`,
    roomCode: (code: string) => `房间码：${code}`,
    projector: (url: string) => `投影屏：${url}   ← 投这个，不要投操作台`,
    hostToken: (token: string) => `讲师令牌：${token}`,
    hostUrl: (url: string) => `讲师控台：${url}`,
    hostWarning: '操作台上有上帝模式按钮和各队隐私数据 —— **投影请用投影屏那个网址**。',
    password: (pw: string) => `讲师密码（本次随机生成）：${pw}`,
    passwordHint: (envName: string) =>
      `这个密码每次重启都会变。生产环境请设环境变量 ${envName}=<你的密码>，密码不要进代码库。`,
    passwordFromEnv: (envName: string) => `讲师密码：读自环境变量 ${envName}`,
    healthHint: (url: string) => `健康检查：${url}（外部 uptime 监控指这里）`,
    yearsWord: '年',
    studentHint: '学生只需要打开网址 + 输入房间码。不用注册、不用装任何东西。',
    recovered: (moves: number, skipped: number) => `已从存档恢复：重放 ${moves - skipped} 条移动（快照跳过 ${skipped} 条）`,
    truncated: (n: number) => `⚠️ 存档尾部有 ${n} 行读不出来，已丢弃（kill -9 时最后一行常常只写了一半）`,
    stopHint: 'Ctrl+C 结束课堂。存档会自动落盘，下次课输同一个房间码接着打。',
  },
  /** 席位默认名。学生进场后会改成自己的队名，这只是开局占位 */
  seats: {
    defaults: ['第一队', '第二队', '第三队', '第四队', '第五队', '第六队'] as readonly string[],
    /** 掉线/空席位由规则机器人托管时显示的名字 */
    bot: '托管',

    // ---------------------------------------------------------------- 单人对战
    //
    // ⚠️ AI 的性格**写进席位名**，不另开一个协议字段。
    //
    // 席位名本来就每帧广播（`roomInfo`），所以这样一来：刷新页面还在、
    // 投影屏上也看得见、控台上也看得见 —— 而且界面层一个字都不用改。
    // 加一个 `SeatSummary.persona` 字段能做到的事，它一样能做到，且少一处会漂移的地方。
    //
    // 这些名字**不会进 prompt**：`seat.ts` 的 `anonymize()` 把所有队名换成席位代号，
    // 所以模型看不到自己被叫做「激进」—— 那会变成一句自我暗示。
    solo: {
      you: '我',
      ai: { cautious: 'AI · 稳健', balanced: 'AI · 均衡', aggressive: 'AI · 激进' },
    },
  },
  ops: {
    badPort: (port: string) => `端口 ${port} 不是一个数字`,
    noRoom: '还没有任何房间',
    frozen: '已冻结：所有倒计时停止、所有提交被拒',
    thawed: '已解冻：倒计时从冻结点续算',
  },
} as const;
