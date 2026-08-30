// web/i18n/text.ts —— 全部中文文案
//
// D8 定的「一条几乎免费的纪律」：所有中文文案抽成一份文案表，不硬编码在界面里。
// 它给的现成漂移例子就在这个游戏里 —— **费用区印的是「维修费」，
// 综合费用表写的是「设备维护费」，其实是同一个格子**。
// 界面上这两个词都要出现，且必须各自出现在正确的地方。
//
// 纪律：
//   ① 界面组件里不出现中文字符串字面量，一律从这里取（`tools/check-web-discipline.mjs` 机器检查）
//   ② 规则里已有的名字（费用区 13 格、报表行名、流程步名）**不在这里重复定义** ——
//      它们从 rules.config.json / steps 的 meta 来，那才是权威。这里只放界面自己的话。
//   ③ 数字不进文案表。带数字的句子写成函数，让调用点把数字传进来。

import type { ExpenseAccountId, FactoryTypeId, IsoId, LineTypeId, MarketId, MaterialId, ProductId } from '../../engine/types.ts';
import type { Disclosure, ReportMode, Role } from '../../engine/session.ts';

/** 规则里的标识符 → 盘面上的中文名。权威是 01/02 号文档，不是这里 */
export const MARKET_NAMES: { readonly [K in MarketId]: string } = {
  local: '本地',
  regional: '区域',
  domestic: '国内',
  asian: '亚洲',
  international: '国际',
};

export const LINE_NAMES: { readonly [K in LineTypeId]: string } = {
  manual: '手工线',
  automatic: '自动线',
  flexible: '柔性线',
  leased: '租赁线',
};

export const FACTORY_NAMES: { readonly [K in FactoryTypeId]: string } = {
  large: '大厂房',
  small: '小厂房',
};

export const ISO_NAMES: { readonly [K in IsoId]: string } = {
  ISO9000: 'ISO 9000',
  ISO14000: 'ISO 14000',
};

export const PRODUCT_NAMES: { readonly [K in ProductId]: string } = {
  P1: 'P1',
  P2: 'P2',
  P3: 'P3',
  P4: 'P4',
};

export const MATERIAL_NAMES: { readonly [K in MaterialId]: string } = {
  R1: 'R1',
  R2: 'R2',
  R3: 'R3',
  R4: 'R4',
};

export const DISCLOSURE_NAMES: { readonly [K in Disclosure]: string } = {
  ownOnly: '只看自己',
  ranksOnly: '公示名次',
  full: '全部公开',
};

export const REPORT_MODE_NAMES: { readonly [K in ReportMode]: string } = {
  auto: '全自动',
  keyFields: '关键填空',
  manual: '全手填判错',
};

export const REPORT_MODE_HINTS: { readonly [K in ReportMode]: string } = {
  auto: '报表只读，每行可展开看科目流水。开发者自测、快速跑局用',
  keyFields: '手填季末对账与年度净利，填对才能过年。常规课堂用',
  manual: '三张表全填，系统只判对错并指出差在哪。会计课深度教学用',
};

/**
 * 费用区 13 格在**盘面上**的叫法就是 ExpenseAccountId 本身，所以这里不重复。
 * 需要「报表上的叫法」时读 rules.expenseMapping —— 那是唯一权威（ledger.ts 同源）。
 */
export type ExpenseCellName = ExpenseAccountId;

export const T = {
  app: {
    title: '企业经营模拟沙盘',
    subtitle: '电子版 · 单机热座',
    engineNote: '规则引擎在浏览器里直接跑，不联网、不存档到服务器',
  },

  setup: {
    heading: '开局设置',
    teamCount: '参赛队数',
    teamCountHint: '每个已解锁市场、每种产品放 N 张订单，N = 队数（04 §2-4）',
    seatNames: '队名',
    seed: '随机种子',
    seedHint: '同一个种子的订单池与平手骰完全相同，方便复盘和对照',
    reportMode: '报表档位',
    disclosure: '订货会信息公开度',
    strict: '严格档：租赁线转产照收 2W',
    strictHint: '关掉则复现 PPT 示范局原值（第一年末权益 53 而非 51）',
    loanMin: '贷款最小起借额（W）',
    loanMinHint: '规则表图写「不少于 10」，S030 正文写「大于等于 1」，两处打架（04 §1-2）',
    start: '开局',
    defaultSeatNames: ['甲队', '乙队', '丙队', '丁队', '戊队', '己队'] as readonly string[],
    defaultSeed: '课堂一',
    yearsNote: (n: number) => `共 ${n} 个经营年度`,
  },

  hud: {
    year: '年',
    quarter: '季',
    yearStart: '年初',
    yearEnd: '年末',
    finished: '本局结束',
    step: (n: number) => `第 ${n} 步`,
    progress: (done: number, total: number) => `第 ${done} / ${total} 步`,
    cash: '现金',
    equity: '所有者权益',
    assets: '资产合计',
    liabilities: '负债合计',
    credit: '尚可贷',
    seatSwitch: '切换队伍',
    currentSeat: '当前操作',
    bankrupt: '已出局',
  },

  wizard: {
    groupOf: (n: number, total: number) => `第 ${n} / ${total} 组`,
    autoRan: '进组时自动执行',
    autoNote: '这些步是「必须发生的事」不是「要不要做」的选择，所以由系统按序执行并播报（D4）',
    noAuto: '本组没有自动步',
    decisions: '本组决策',
    noDecisions: '本组没有需要玩家决策的步，直接推进即可',
    pending: '待提交',
    pendingCount: (n: number) => `已排队 ${n} 项`,
    clearPending: '清空排队',
    submitGroup: '提交本组并推进',
    submitGroupHint: '排队的动作会按流程表步号依次提交，所以「组内自由」不会破坏顺序陷阱',
    skipGroup: '本组不操作，直接推进',
    nextSeat: '换下一队',
    allSeatsDone: '各队都已提交，推进到下一组',
    add: '加入排队',
    remove: '移除',
    undo: '撤销上一步',
    undoHint: '季内可撤、跨季不可逆（D6）',
    undoUnavailable: '本季没有可撤销的操作',
    crossQuarterLocked: '已跨季，不能再撤',
  },

  steps: {
    role: '负责角色',
    doc: '规则依据',
    source: '出处',
    autoBadge: '自动',
    anytimeBadge: '随时可用',
    anytimeHint: '这一步在本季内任何时点都能拉开，且不推进流程光标（D6 的应急抽屉）',
  },

  actions: {
    applyShortTermLoan: '申请短期贷款',
    applyOtherLoan: '申请其他贷款（高利贷）',
    applyLongTermLoan: '申请长期贷款',
    orderMaterial: '下原料订单',
    receiveMaterial: '确认原料入库付款',
    rentFactory: '租用厂房',
    buyFactory: '购买厂房',
    buildLine: '新建生产线',
    changeoverLine: '生产线转产',
    sellLine: '变卖生产线',
    emergencyPurchase: '紧急采购',
    startProduction: '开始下一批生产',
    deliverOrder: '按订单交货',
    collectReceivable: '应收款收现',
    investRnD: '产品研发投资',
    disposeFactory: '厂房处置',
    developMarket: '新市场开拓',
    investISO: 'ISO 资格投资',
    payAdminFee: '支付管理费',
    sellInventory: '出售库存',
    discountFactory: '厂房贴现',
    discountReceivable: '应收款贴现',
    payAdvertising: '广告投放',
    registerOrders: '登记订单',
    payIncomeTax: '支付应付税',
    payLongTermInterest: '支付长贷利息',
    rollLongTermLoan: '更新长期贷款',
    payOrderDefaultPenalty: '缴纳违约订单罚款',
    payMaintenance: '缴纳设备维护费',
    depreciate: '计提折旧',
    renewMarketAndIso: '新市场 / ISO 资格换证',
    closeBooks: '结账',
    instructorAdjust: '讲师修正',
  } as { readonly [k: string]: string },

  fields: {
    amount: '金额（W）',
    qty: '数量',
    units: '数量',
    product: '产品',
    material: '原料',
    market: '市场',
    iso: 'ISO 资格',
    factory: '厂房类型',
    factoryId: '厂房',
    lineType: '生产线类型',
    lineId: '生产线',
    orderId: '订单',
    termYears: '年限',
    faceValue: '面额（W）',
    from: '原产品',
    to: '新产品',
    note: '理由',
    choose: '请选择',
    none: '（无）',
  },

  panels: {
    cashPreview: '预计现金',
    cashAfter: (before: number, after: number) => `现金 ${before}W → ${after}W`,
    shortfall: (gap: number) => `预计缺口 ${gap}W —— 需要二次确认`,
    shortfallConfirm: '我知道会缺口，仍然执行',
    noTarget: '当前没有可操作的对象',
    lines: '生产线',
    factories: '厂房',
    materials: '原材料',
    finishedGoods: '产成品',
    orders: '订单',
    loans: '贷款',
    receivables: '应收款',
    receivableAging: (i: number) => `${i} 期`,
    inProgress: '在制品',
    remainingQuarters: (n: number) => `还差 ${n} 季下线`,
    installProgress: (paid: number, total: number) => `安装 ${paid} / ${total} 期`,
    built: '已建成',
    building: '在建',
    noProduct: '未贴标识牌',
    creditAvailable: (w: number) => `按上年权益，尚可贷 ${w}W`,
    creditNote: '额度 = 上年末所有者权益 × 3 − 长短贷余额（S197）。「其他贷款」不占额度',
    deliverable: '可交货',
    notDeliverable: '库存不足或缺 ISO',
    dueQuarter: (q: number) => `第 ${q} 季前交货`,
    paymentTerm: (n: number) => `账期 ${n} 期`,
    isoRequired: (name: string) => `需 ${name}`,
    continueInstallHint: '在建的线要继续付下一期安装费：选中它即可，不用重新填类型。',
    unitPrice: '单价',
    totalPrice: '总价',
  },

  meeting: {
    title: '订货会',
    yearOf: (y: number) => `第 ${y} 年订货会`,
    round1: '第一轮 · 非正式投放',
    round2: '第二轮 · 正式投放',
    round1Hint: '这一轮的投放**不花钱**，只用来试探。试选结果会全部收回（S182–S192）',
    round2Hint: '这一轮是密封的，投出去的广告费**真的会扣**，选到的订单**真的作数**',
    sealed: '密封中',
    sealedHint: '别队看不到你的任何投放金额 —— 这是两轮制成立的前提',
    passScreen: '把屏幕交给下一队',
    passScreenHint: '点「我准备好了」之前，请确保上一队已经离开屏幕',
    ready: '我准备好了',
    adTable: '广告费投放表',
    adTableHint: '每格填投放额（W）。同一格投得多的先挑单（04 §2-5）',
    lockedMarket: '本年度未解锁',
    total: '合计投放',
    submitAds: '提交本队投放',
    runTrial: '跑试选',
    trialResult: '试选结果',
    trialResultHint: '以上全部收回。看清楚哪几格抢的人多，再决定正式轮怎么投',
    contenders: (n: number) => `${n} 家在抢`,
    contendersHeader: '在抢家数',
    unsoldHeader: '流拍',
    wouldWinHeader: '试选中各队能拿到的张数',
    noContenders: '无人投放',
    unsold: (n: number) => `剩 ${n} 张没人要`,
    wouldWin: (n: number) => `试选中你能拿到 ${n} 张`,
    runFormal: '跑正式选单',
    formalResult: '正式选单结果',
    won: '选到的订单',
    wonNone: '本年一张订单都没选到',
    rank: '名次',
    cell: '格',
    proceed: '登记订单，进入第 5 步',
    passCellButton: '放弃本格',
    autoFinish: '剩下的自动选完',
    tieBreak: '平手裁决',
    tieBreakHint: '同额时依次比：该市场总投放 → 上年权益低者优先（扶弱）→ 掷骰',
  },

  reports: {
    title: '财务报表',
    balanceSheet: '资产负债表',
    incomeStatement: '利润表',
    overheadStatement: '综合费用表',
    ledger: '科目流水',
    yearPicker: '年度',
    print: '打印',
    printHint: '打印前请在浏览器的「更多设置」里勾上「背景图形」，否则判错底色不出纸',
    exportCsv: '导出 CSV',
    exportHint: '带 UTF-8 BOM，用 Excel 直接打开中文不乱码',
    csvFileName: (seat: string, year: number) => `报表-${seat}-第${year}年.csv`,
    check: '判错',
    checkAgain: '重新判',
    reveal: '显示答案',
    allCorrect: '全部填对',
    wrongCount: (n: number) => `${n} 处不对`,
    diff: (formatted: string) => `差 ${formatted}W`,
    correctMark: '✓',
    wrongMark: '✗',
    emptyMark: '—',
    expand: '展开',
    collapse: '收起',
    noEvents: '本年该科目没有发生额',
    drillHint: '点科目名看它由哪些操作累加而来',
    identity: '资产 = 负债 + 所有者权益',
    identityOk: '配平',
    identityBroken: '不平',
    column: {
      item: '项目',
      amount: '金额（W）',
      yours: '你填的',
      answer: '正确值',
      mark: '判定',
      seq: '序',
      when: '时点',
      account: '科目',
      note: '说明',
      cash: '现金变动',
    },
    rows: {
      currentAssets: '流动资产',
      cash: '现金',
      receivables: '应收款',
      workInProgress: '在制品',
      finishedGoods: '产成品',
      rawMaterials: '原材料',
      currentAssetsTotal: '流动资产合计',
      fixedAssets: '固定资产',
      factory: '厂房',
      productionLines: '生产线（净值）',
      constructionInProgress: '在建工程',
      fixedAssetsTotal: '固定资产合计',
      totalAssets: '资产合计',
      liabilities: '负债',
      longTerm: '长期负债',
      shortTerm: '短期负债',
      other: '其他负债',
      taxPayable: '应交所得税',
      liabilitiesTotal: '负债合计',
      equity: '所有者权益',
      shareCapital: '股东资本',
      retainedEarnings: '以前年度利润留存',
      netProfit: '年度净利润',
      equityTotal: '所有者权益合计',
      liabilitiesAndEquity: '负债与所有者权益合计',
      salesRevenue: '销售收入',
      directCost: '直接成本',
      grossProfit: '毛利',
      overhead: '综合费用',
      profitBeforeDepreciation: '折旧前利润',
      depreciation: '折旧',
      profitBeforeInterest: '支付利息前利润',
      financialExpense: '财务费用',
      profitBeforeTax: '税前利润',
      incomeTax: '所得税',
      netProfitOfYear: '年度净利润',
      overheadTotal: '综合费用合计',
    },
  },

  instructor: {
    title: '讲师控台',
    open: '讲师控台',
    close: '关闭',
    reportMode: '报表档位',
    disclosure: '信息公开度',
    adjust: '讲师修正',
    adjustHint: '实体沙盘里裁判说「这步不算」手一挥就完了。这里同样能改，但会留痕：'
      + '事件带 cause=instructor 和理由，进日志进快照，学生端看得见（C.6：课堂权威靠透明维持）',
    adjustSeat: '受影响的队伍',
    adjustAmount: '现金增减（W，可为负）',
    adjustReason: '理由（必填，会展示给这支队伍）',
    adjustSubmit: '执行修正',
    reasonRequired: '必须填写理由',
    exportGrades: '导出成绩',
    gradesFileName: (year: number) => `成绩-第${year}年.csv`,
    log: '全局事件日志',
    logCount: (n: number) => `共 ${n} 条`,
  },

  board: {
    title: '盘面',
    placeholder: '94 个格位已按 01 号文档铺齐并接上取值。筹码飞行动画要不要做，看「M4 第 1 天」那一页的验证结果',
    isomorphicNote:
      '同构复刻：格位集合、名称、分区归属、邻接关系与实体盘完全一致，**朝向统一为可读**。'
      + '实体盘上财务中心与费用区是 180° 倒印的、营销与规划中心是 90° 侧转的 —— '
      + '那是「摊在桌上五个人围坐」的家具特性，不是版式设计，照搬会让屏幕上四成中文是倒的。',
    finance: '财务中心',
    production: '生产中心',
    logistics: '物流中心',
    marketing: '营销与规划中心',
    expenses: '费用区',
    expenseZoneNote: '年末结账时 13 格全部清零、收缴银行（S179）',
    playLast: (n: number) => `回放刚才这一组（${n} 条）`,
    playYear: (n: number, sec: number) => `回放全年（${n} 枚筹码 · 约 ${sec} 秒）`,
    skip: '跳过',
    noViewTransitions: '这台机器不支持 View Transitions —— 状态切换会是瞬间的，功能不受影响',
    animation: '动画',
    animationOff: '关闭动画',
    animationOn: '开启动画',
    animationHint: '动画只演状态之间的差，绝不改状态。关掉之后所有功能照常，只是没有过场',
    speed: '倍速',
    barrel: '贷款桶（桶里的字条写着金额，S032）',
  },

  spike: {
    title: 'M4 第 1 天：这 3 周该不该花',
    why:
      'D8 说盘面的价值是「让每个规则动作可见」，但 D4 已定「自动步进组时立即执行」——'
      + '也就是说**筹码是自己动的**，学生看的是过场动画，不是自己的手。'
      + '而实体沙盘的教学机制核心恰恰是「学生自己的手把筹码挪过去」：挪的时候他必须先想清楚'
      + '从哪个格挪到哪个格，那一刻才发生学习。这个机制正是数字化时第一个丢掉的东西。',
    play: '演一遍（筹码飞行）',
    playText: '只看那行字',
    reset: '重置',
    waiting: '（点上面的按钮）',
    optionA: '表达 A · 一行字',
    optionAHint: '现在的界面就是这样：事件流水里滚出一行，看完就过去了',
    optionB: '表达 B · 筹码从现金库飞到「租金」格',
    optionBHint: '纯 HTML/CSS + WAAPI，零依赖。这就是那 3 周要做的东西的样子',
    line: (amount: number, before: number, after: number) => `支付租金 ${amount}W，现金 ${before} → ${after}`,
    floatLabel: (amount: number) => `−${amount}W 租金`,
    question: '把这一页拿给一个没做过这个项目的人看，问他一句话',
    questionHint: '「右边这个，比左边那行字，多教会了你什么？」—— 他的回答决定下面哪一行。',
    answer: '他的回答',
    thenWhat: '那就',
    cost: '成本',
    answerNo: '「没有」/ 说不上来',
    answerYes: '「看见钱从哪儿到哪儿去了」之类的具体收获',
    branchNo: '盘面就停在现在这样：静态格位 + 数字标注 + 高亮（**已完成**）',
    branchYes: '按 07 号方案做：animate.ts（View Transitions + WAAPI）+ 事件类型→格位对照表 + 讲师的动画速度/跳过开关',
    hours: (h: number) => `约 ${h} 小时`,
  },

  errors: {
    rejected: '这一步不行',
    reasonPrefix: '引擎的理由：',
    unknownStep: '找不到对应的流程步',
    noSeat: '找不到席位',
    fixIt: '知道了',
  },

  /**
   * 量词与单位。
   *
   * 单独一节是因为它们会被拼进句子里，而中文量词是**跟着名词走的**：
   * 原料论「颗」、产成品论「个」、安装论「期」、生产论「季」。
   * 散在各个组件里写，迟早出现「2 个 R1」这种别扭的字。
   */
  units: {
    piece: '个',
    grain: '颗',
    quarter: '季',
    phase: '期',
    year: '年',
    slot: '线位',
    perGrain: 'W/颗',
    perPhase: 'W/期',
    perYear: 'W/年',
  },

  labels: {
    owned: '自有',
    rented: '租用',
    idle: '空闲',
    granted: '✓ 已准入',
    qualified: '✓',
    finishedGood: '成品',
    license: '资格',
    pendingMaterialOrders: '未到货料单',
    openOrders: '未交订单',
    bigQty: '量大',
    yearNo: (y: number) => `第 ${y} 年`,
    lead: (q: number) => `提前 ${q} 季`,
    rentOf: (w: string) => `租金 ${w}W/年`,
    buyOf: (w: string) => `买价 ${w}W`,
    slots: (n: number) => `${n} 线位`,
    installOf: (n: number) => `装 ${n} 期`,
    batchOf: (q: number) => `每批 ${q} 季`,
    totalPhases: (n: number) => `共 ${n} 期`,
    surcharged: (w: string) => `加价后 ${w}W/颗`,
    committedSoFar: (n: number) => `本场已接 ${n} 个`,
    phaseOf: (done: number, total: number) => `${done}/${total} 期`,
    termOf: (y: number) => `${y} 年`,
  },

  /** 界面自己产生的拒绝理由。引擎给的理由由引擎自己写，不经这里 */
  uiErrors: {
    noRoot: '找不到 #root',
    needSeat: '至少要有一个席位',
    anytimeOutsideQuarter: '「随时进行」的应急通道只在季度内可用，当前不在季度阶段',
    outOfGroup: (step: number, title: string) =>
      `第 ${step} 步不属于当前的「${title}」组，现在下发会被匹配到下一季的同一步`,
  },

  common: {
    confirm: '确定',
    cancel: '取消',
    close: '关闭',
    back: '返回',
    next: '下一步',
    yes: '是',
    no: '否',
    w: 'W',
    of: '/',
    seat: '队',
    total: '合计',
    empty: '（空）',
  },

  /**
   * 联机（M5）。
   *
   * 服务端传的是**代码**不是句子，句子在这里 —— 同一个拒绝理由，
   * 学生端要显示成一句话、讲师控台要显示成一行统计、导出成绩时要变成一列，
   * 传句子的话这三处只能各自去解析中文。
   */
  net: {
    title: '进入课堂',
    roomCode: '房间码',
    roomCodeHint: '看幕布上那六位。大小写、O 与 0、I 与 1 都不用纠结，系统会认',
    myName: '我是谁',
    myNameHint: '写你的名字或队名。讲师在控台上按这个找人',
    seat: '选择队伍',
    anySeat: '（由讲师安排）',
    enter: '进入',
    changeIdentity: '换个身份',
    changeHint: '坐错队了？点这里重来 —— 机房共用账号，进错队是常事',
    waiting: '已提交申请，等讲师放行……',
    offline: '单机热座（不联网）',
    online: '联机课堂',
    modeHint: '不确定就选单机 —— 它不需要服务端，打开就能玩',

    status: {
      connecting: '连接中……',
      live: '已连接',
      polling: '已降级为轮询（功能一样，冻结会晚一两秒）',
      lost: '连不上服务器',
    },

    joinErrors: {
      BAD_PROTOCOL: '客户端与服务端版本对不上，刷新一下页面',
      NO_SUCH_ROOM: '没有这个房间码，看看幕布上是不是换了一场',
      SEAT_TAKEN: '这个队已经有人在了。换一个，或者请讲师把那台机器踢下线',
      ROOM_FULL: '席位坐满了',
      AWAITING_APPROVAL: '已提交申请，等讲师放行',
      REJECTED: '讲师没有放行这次申请',
    },

    submitErrors: {
      BAD_TOKEN: '身份失效了，请重新进场',
      FROZEN: '讲师正在讲解，暂时交不了',
      WRONG_GROUP: '这一批是上一组的，全班已经往前走了 —— 请重新填一次',
      NOT_PLAYING: '现在不是提交动作的时候',
      ROLE_DENIED: '这一步不归你这个角色管',
      ALREADY_READY: '这一组你已经交过了',
    },

    projectorHint: '打开网址 → 输房间码 → 选自己的队',
    projectorTitle: '投影屏',
    login: '讲师登录',
    password: '讲师密码',
    passwordHint: '服务端启动时打印一次；生产环境由环境变量注入。忘了就看服务器控制台',
    loginFailed: '密码不对',
    createRoom: '开一局',
    resumeRoom: '接着上次课打',
    resumeHint: '输上次课的房间码。存档停在年末结账后，六队都回到那一年年末的状态',
    startYear: '从第几年开打',
    startYearHint: '大于 1 时，前面那些年由 RuleBot 真打一遍生成 —— 六年是结构不是参数，不能砍年限（07 §R4）',
    archive: '存档下课',
    archiveHint: '只有年末结账后才能存 —— 停在季度中途，下节课谁都接不回去',
    archiveNotReady: '还没到年末，现在存下节课接不回去',
    archived: '已存档。下次课输同一个房间码接着打',
    closeRoom: '关闭房间',
    diagnostics: '导出诊断包',
    diagnosticsHint: '日志 + 房间状态 + 环境信息。出了问题一键下载发给开发者',
    rooms: '房间',
    confirmAdjust: (name: string, from: string, to: string) =>
      `确认修正：${name} 的现金将从 ${from} 变成 ${to}。这一笔会带理由进流水，学生看得见。`,
    frozenOverlay: '讲师正在讲解',
    frozenHint: '所有倒计时已停止，解冻后从这里接着走',
    waitingFor: (names: readonly string[]) => `等 ${names.join('、')} 提交`,
    allSubmitted: '全班都交了，正在推进……',
    submitted: '已提交，等其他队',
    submitGroup: '提交本组',
    groupRemaining: (s: number) => `本组还剩 ${s} 秒`,
    turnRemaining: (s: number) => `还剩 ${s} 秒，超时自动放弃本格`,
    yourTurn: '轮到你挑单',
    otherTurn: (name: string) => `${name} 正在挑单`,
    seatOnline: '在线',
    seatOffline: '掉线',
    seatBot: '托管',
    seatReady: '已交',

    host: {
      title: '讲师控台',
      freeze: '全局冻结',
      thaw: '解冻',
      forceGroup: '别等了，推进本组',
      start: '开课',
      approve: '放行',
      reject: '拒绝',
      pending: '待放行',
      toBot: '转托管',
      toHuman: '交还学生',
      roleAcl: '按五角色分权（D15：默认关，Alice 老师上课不分角色）',
      exportCsv: '导出成绩（CSV）',
      autoFinishDraft: '剩下的自动选完',
      skipTurn: '跳过当前这一手',
      tokenHint: '讲师令牌在服务端启动时打印。别贴到幕布上',
    },
  },
} as const;

/** 角色名就是它自己（Role 的取值即中文），这里给一个显式映射便于日后改称呼 */
export function roleName(role: Role): string {
  return role;
}
