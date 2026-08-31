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
    title: 'Alice · 大冒险',
    subtitle: '电子版 · 单机热座',
    engineNote: '规则引擎在浏览器里直接跑，不联网、不存档到服务器',
  },

  setup: {
    heading: '开局设置',
    teamCount: '参赛队数',
    teamCountHint: '几支队伍一起打。队越多，订货会上抢单越激烈 —— 订单数量是按队数放的',
    seatNames: '队名',
    seed: '随机种子',
    seedHint: '同一个种子的订单池与平手骰完全相同，方便复盘和对照',
    reportMode: '报表档位',
    disclosure: '订货会信息公开度',
    strict: '严格档：租赁线转产照收 2W',
    strictHint: '关掉则复现 PPT 示范局原值（第一年末权益 53 而非 51）',
    loanMin: '贷款最小起借额（W）',
    loanMinHint: '一次至少要借这么多。原始规则里这个数有两种写法，所以做成了可调的',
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
    quarterOf: (q: number) => `第 ${q} 季`,
    whenOf: (year: number, where: string) => `第 ${year} 年 · ${where}`,
    progressTitle: '整局进度',
    finished: '本局结束',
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

  /**
   * 主屏文案。
   *
   * ⚠️ 这一节整体重写过。原来的词是**实现词汇**：「本组决策」「加入排队」
   *    「进组时自动执行」「提交本组并推进」—— 每一个都在描述引擎怎么工作，
   *    而不是学生在做什么。学生的脑子里没有「组」，只有「这一季我要做几件事」。
   */
  wizard: {
    thisQuarter: (n: number) => (n === 0 ? '这一季不用你做决定' : `这一季你要定 ${n} 件事`),
    thisYearStart: (n: number) => (n === 0 ? '新的一年开始了' : `新的一年 —— 先定 ${n} 件事`),
    thisYearEnd: '这一年结束了，正在结账',
    nothingToDecide: '这一段没有你要做的决定',
    nothingToDecideHint: '系统会把该发生的事做完。看一眼右边发生了什么，然后继续。',

    /** 右栏：系统替你做了什么。原来这是一排空白卡片，学生只看得到它们是空的 */
    autoRan: '系统替你做了',
    decided: '本季已定',
    decidedNone: '还没定任何事',
    settleNote: '这些在本季结束时一起结算 —— 右上角的盘面会把钱的去向演一遍。',

    goOn: '这一季就这样，继续',
    goOnEmpty: '这一季什么都不做，继续',
    goOnHint: '继续之后就进下一段了。已定的事会在这一刻真正发生。',
    waitingOthers: '你交了，在等别的队',

    yourCompany: '你的公司',
    boardBig: '放大盘面',
    boardSmall: '缩小',
    // ⚠️ 这两条原来是「这条规则出自哪里？」/「收起」，点开是文档名与幻灯片号。
    //    使用者的原话：「点开又是给你看的，不是给玩家学员看的了。」
    //    现在点开的是**这条规则怎么算**（guide.detail），出处退到讲师开关后面。
    showRule: '这一步的详细规则 ▾',
    hideRule: '收起详细规则 ▴',

    noDecisions: '这一步这一季用不上',
    clearPending: '全部撤掉',
    remove: '撤掉',
    add: '记下来',
    nextSeat: '换下一队',
    allSeatsDone: '各队都交了，进入下一段',
    undo: '上一步做错了？',
    undoHint: '本季之内可以撤回；跨了季就定死了',
    undoUnavailable: '这一季还没有可以撤的操作',
    crossQuarterLocked: '已经跨季，撤不回来了',
  },

  /**
   * 页签名。
   *
   * 原来第一个页签叫当前组名（「融资」「采购与产能」……）—— 它每过一组就换一个词，
   * 学生根本认不出那是同一个地方。现在它固定叫「经营」，组名去了主屏的标题上。
   */
  tabs: {
    play: '经营',
    reports: '报表',
    review: '复盘',
    instructor: '讲师控台',
  },

  steps: {
    role: '负责角色',
    doc: '规则依据',
    source: '出处',
    autoBadge: '自动',
    anytimeBadge: '随时可用',
    anytimeHint: '应急用的。本季之内随时能做，做了也不会推着流程往前走',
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
    creditNote: '能借多少看上一年年末你的所有者权益：它的三倍，再减掉现在还欠着的。亏得越多，能借的越少',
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
    openHint: '这一年的订单要在订货会上抢。投多少广告费决定你先挑还是后挑 —— '
      + '钱花出去就没了，挑不到好单也不退。',
    round1: '第一轮 · 非正式投放',
    round2: '第二轮 · 正式投放',
    round1Hint: '这一轮的投放**不花钱**，只用来试探行情。选到的单等一下会全部收回，不作数',
    round2Hint: '这一轮是密封的，投出去的广告费**真的会扣**，选到的订单**真的作数**',
    sealed: '密封中',
    sealedHint: '别队看不到你的任何投放金额 —— 这是两轮制成立的前提',
    passScreen: '把屏幕交给下一队',
    passScreenHint: '点「我准备好了」之前，请确保上一队已经离开屏幕',
    ready: '我准备好了',
    adTable: '广告费投放表',
    adTableHint: '每一格填你愿意为「这个市场的这种产品」花多少广告费。同一格里投得多的那队先挑',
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
    proceed: '收下这些订单，开始经营',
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

  /**
   * 年末复盘卡（M8）。
   *
   * D3 验收标准第 2 条要的是「学生**说得出**自己为什么亏钱」—— 说得出，就得有话可说。
   * 所以这一节的句子刻意写成「陈述事实 + 给出数字」，**不写建议**：
   * 「你接了 8 张只交了 5 张」是复盘的起点；「你应该建第三条线」是替学生把课上完了，
   * 而那一步恰恰是这门课唯一要他自己走的。
   *
   * 每条诊断都同时带符号和数字（`severityMark`），理由同报表的判错标记（R6）：
   * 复盘卡是要**打印发下去**的，黑白纸上颜色不存在。
   */
  review: {
    title: '复盘卡',
    heading: (seat: string, year: number) => `${seat} · 第 ${year} 年复盘`,
    inProgress: '进行中',
    inProgressHint: '本年尚未结账 —— 所得税还没计提，下面的数字会随后面几步继续变',
    closed: '已结账',
    print: '打印复盘卡',
    printHint: '一队一张，发下去当复盘课的底稿',
    noData: '这一年还没有任何流水',
    yearPicker: '复盘年度',
    sourceNote: '这张卡上的每个数字都来自科目流水本身，没有第二份计算',

    promise: {
      title: '年初押下去的',
      note: '这三笔是你年初**真金白银押下去**的：接了单就等于承诺交货，广告费花了，长贷借了。'
        + '年末回过头看，它们兑现了多少。',
      orders: '接单承诺收入',
      ordersCount: (n: number) => `${n} 张`,
      ad: '广告费',
      longLoan: '本年借入长贷',
      openingCash: '年初现金',
      openingEquity: '年初权益',
    },

    result: {
      title: '年末拿回来的',
      delivered: '已交付',
      missed: '没交出去',
      closingCash: '年末现金',
      closingEquity: '年末权益',
      netProfit: '年度净利',
    },

    bridge: {
      title: '利润桥 —— 接的单在哪一层漏掉的',
      note: '前两行是三张报表上没有的：没交出去的订单进不了利润表，'
        + '于是「我明明接了很多单」这个疑问在报表里查不到答案。',
      promised: '年初接单总额',
      notDelivered: '没交出去的',
      otherRevenue: '其他收入差额',
    },

    cash: {
      title: '现金桥 —— 钱去哪了',
      note: '按净额从大到小排，先看最大的那个口子。',
      column: { account: '科目', in: '流入', out: '流出', net: '净额', count: '笔数' },
      inTotal: '流入合计',
      outTotal: '流出合计',
      lowPoint: '全年现金最低点',
      // ⚠️ 时点传的是**算好的字符串**（「年初」「Q2」「年末」）不是季号：
      //    年初与年末阶段的 quarter 是 0，写成「第 ${q} 季」会渲出「第 0 季」，
      //    而最低点十有八九就落在年末那五步里。
      //    步号也不给了 —— 「第 6 步」对学生没有意义，而那一笔是什么事，
      //    紧跟着的那行流水备注已经说了
      lowPointAt: (when: string) => when,
      lowPointNote: '报表上看不到这个数 —— 资产负债表只有年末那一列。'
        + '而破产是现金问题不是利润问题：年末好看，不代表年中付得出钱。',
    },

    findings: {
      title: '这一年发生了什么',
      severityMark: { good: '✓', warn: '!', bad: '✗' } as { readonly [k: string]: string },
      noOrders: () => '这一年一张订单都没接 —— 没有收入，但固定开销照付',
      ordersAllDone: (n: number, amount: string) => `接了 ${n} 张单共 ${amount}W，全部交出去了`,
      ordersMissed: (taken: number, takenW: string, missed: number, missedW: string, share: number) =>
        `接了 ${taken} 张单共 ${takenW}W，其中 ${missed} 张没交出去（${missedW}W，占 ${share}%）：`
        + '这部分既没有收入，还要按订单总价缴违约罚款',
      grossNegative: (gross: string) => `毛利 ${gross}W —— 交出去的货本身就不赚钱，交得越多亏得越多`,
      fixedHeavy: (gross: string, overhead: string, dep: string, share: number) =>
        `毛利 ${gross}W，综合费用 ${overhead}W 加折旧 ${dep}W 就吃掉了其中 ${share}%：`
        + '这两笔交不交货都要付',
      fixedNoGross: (overhead: string, dep: string, total: string) =>
        `这一年没有毛利，综合费用 ${overhead}W 加折旧 ${dep}W 共 ${total}W 照样得付`
        + ' —— 固定开销不看你交没交货',
      financialHeavy: (financial: string, gross: string, share: number) =>
        `利息与贴息 ${financial}W，占毛利 ${gross}W 的 ${share}% —— 借来的钱在替谁赚钱`,
      cashNegative: (low: string, when: string, steps: number) =>
        `全年现金最低到 ${low}W（${when}），有 ${steps} 笔之后账上是负的`,
      cashThin: (low: string, when: string, quarterly: string) =>
        `最紧张的时候现金只剩 ${low}W（${when}），还不够一个季度的固定开销 ${quarterly}W`,
      cashLow: (low: string, when: string) => `最紧张的时候现金还剩 ${low}W（${when}）`,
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
    /* 「同构复刻」那段设计理由原来是直接印在盘面上方的一段正文。
       它解释的是**我为什么把实体盘倒印的财务中心正过来** —— 那是给读代码的人看的，
       已经移进 board-layout.ts 的注释里。学生看盘面不需要先读一段版式说明。 */
    finance: '财务中心',
    production: '生产中心',
    logistics: '物流中心',
    marketing: '营销与规划中心',
    expenses: '费用区',
    expenseZoneNote: '这一年花掉的钱都记在这里。年末结账时全部清零 —— 花出去的就是花出去了',
    playLast: (n: number) => `回放刚才这一组（${n} 条）`,
    playYear: (n: number, sec: number) => `回放全年（${n} 枚筹码 · 约 ${sec} 秒）`,
    skip: '跳过',
    animation: '动画',
    animationOff: '关闭动画',
    animationOn: '开启动画',
    animationHint: '动画只演状态之间的差，绝不改状态。关掉之后所有功能照常，只是没有过场',
    speed: '倍速',
    barrel: '贷款桶 —— 桶里那张字条写着借了多少',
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
      `这件事不属于现在的「${title}」，等轮到它的时候再做（否则会落到下一季去）` + (step > 0 ? '' : ''),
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
    waitingHint: '讲师会在控台上看到你的名字。放行后这一页会自己进去，不用刷新',
    offline: '单机热座（不联网）',
    online: '联机课堂',
    /**
     * ⚠️ 这一句原来是「不确定就选单机 —— 它不需要服务端，打开就能玩」，
     *    而它现在挂在**两个**按钮下面（单人对战 + 单机热座）。
     *    只描述其中一个的提示语摆在两个按钮下面，比没有提示更容易让人选错。
     */
    modeHint: '上面一排是「我来上课」，下面一排是「我自己玩」：'
      + '单人对战要联网，对手在服务器上；单机热座不需要服务端，打开就能玩。',

    // ---------------------------------------------------------------- 单人对战
    //
    // 第三种玩法。它与前两种的差别只有一句话：**别的队伍由 AI 来打。**
    // 所以这一段文案要回答的就是三个问题 ——
    // 跟谁打、要几个对手、为什么这个模式必须联网。
    solo: {
      title: '单人对战 AI',
      button: '单人对战 AI',
      hint: '你一个人开一局，其他队伍全部由 AI 来打。规则、报表、订货会与课堂完全一样。',
      teams: '一共几支队伍',
      teamsHint: (min: number, max: number) =>
        `连你自己一起算：${min} = 你 + 1 个 AI，${max} = 你 + ${max - 1} 个 AI。对手越多，好格子越难抢`,
      name: '我的队名',
      nameHint: '随便写。这一局只有你和 AI，写什么都不影响规则',
      start: '开局',
      starting: '正在开局……',
      /** ★ 如实告知对手是谁在下 —— 这两句不能含糊，见 server/protocol.ts */
      aiLlm: '对手由大模型驱动：它会自己定年度规划和广告投放，每一步都有理由。想得慢是正常的。',
      aiRule: '⚠️ 讲师还没配好大模型，这一局的对手是**规则机器人** —— 打法固定、瞬时出牌，练手够用，但不会随机应变。',
      whyOnline: '这个模式需要联网：模型只能从服务器上调，浏览器里没有、也不该有那把钥匙。',
      errors: {
        BAD_PROTOCOL: '客户端与服务端版本对不上，刷新一下页面',
        DISABLED: '这台服务器没有开放单人对战',
        TOO_MANY: '同时在打的单人局太多了，过几分钟再试 —— 或者请讲师开一局课堂',
        FAILED: '开局没成功，再点一次',
        NO_SERVER: '连不上服务器。单人对战必须联网，先试试上面的单机热座',
      },
    },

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

    retry: '重新连接',
    lostHint: '先刷新一次；还是连不上就叫讲师 —— 服务器起不来时他可以退回单机模式把课上完。',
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
    startYearHint: '填大于 1 就跳过前面那些年：系统会让机器人**真打一遍**生成开局，不是造一个好看的数字',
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
      approved: '已放行',
      reject: '拒绝',
      pending: '待放行',
      pendingHint: '学生那一页每两秒自己问一次，放行后他会自动进来 —— 不用叫他刷新。'
        + '已经有人在线的队不出现在下拉里：放行到那里会把原来那台机器顶下线',
      waited: '等了（秒）',

      /**
       * 控台的信息层级（M8）。
       *
       * 原来五张卡权重完全一样，可它们的使用频率差两个数量级：
       * 冻结是**每分钟**可能要按的，局配置是**开课前配一次**的，
       * 上帝模式是**整节课可能一次都不用、用错了会改学生账本**的。
       * 排在一起等于让老师每次都在一堆按钮里找那一个。
       */
      sectionNow: '现在',
      sectionSeats: '各队状态',
      sectionTools: '课堂用品',
      sectionConfig: '开课前配一次',
      // ---------------------------------------------------------------- LLM
      //
      // 使用者的要求：**「设置都在老师控制台，单独设置 LLM，
      // 包括 LLM 接入哪些环节。」** 所以它是一整块，不是塞进「开课前配一次」。
      llm: {
        section: 'AI（大模型）',
        sectionHint: '配一次就不用再管。没配的时候全部环节自动关着 —— 不影响上课。',

        // 三样要填的东西
        baseUrl: '网关地址',
        baseUrlHint: '你的代理网关根地址。服务端会自己从 /v1beta 往后拼',
        apiKey: 'API Key',
        apiKeyKept: (tail: string) => `已保存（末四位 ${tail}）。留空 = 不改动`,
        apiKeyNone: '还没保存过',
        apiKeyHint: '★ 只存在服务器上，永远不会回传到这个页面。改只能整条覆盖。',
        model: '模型',
        modelPick: '先点自检，从网关支持的模型里选',
        modelManual: '手填',

        // 自检
        check: '自检：测一下通不通',
        checking: '正在测……',
        checkOk: (ms: number, placement: string) => `通了（${ms} 毫秒，key 走${placement}）`,
        checkFail: '不通',
        checkFailHint: '三种 key 放法、列模型和生成两个接口都试过了。下面是各自的错：',
        placementHeader: '请求头',
        placementQuery: '查询串',
        placementBearer: 'Bearer 头',
        // ★ 只有生成通、列模型不通 —— 这是代理网关最常见的形态，不是故障
        checkGenerateOnly:
          '这个网关不转发「列模型」那个接口，所以下拉是空的 —— **但真正要用的生成接口已经验过，能用**。模型名手填即可。',
        checkNeedModel: '先填一个模型名再自检 —— 列模型这条路不通时，只能拿具体模型去试生成',
        probeHint: '还是不通就跑一次：node tools/llm-probe.mjs —— 它会把每一种拼法都试一遍，把网关的原话打出来',
        modelsFound: (n: number) => `网关支持 ${n} 个模型`,
        modelUnusable: '不支持生成，不能选',
        notConfigured: '先填网关地址和 API Key',

        // ★ 接入哪些环节
        features: '接入哪些环节',
        featuresHint: '每一个都能单独关。关掉之后那一处退回没有 AI 时的行为。',
        featureSeat: 'AI 席位',
        featureSeatHint: '队伍不满时 AI 顶一个席位；单人练习时全场都是 AI',
        featureReview: '每季战术复盘',
        featureReviewHint: 'AI 席位每季回顾一次，按情况调整策略。调用量翻一倍多',
        featureAdvisor: '学生顾问',
        featureAdvisorHint: '学生右下角的聊天框，随时能问「我现在该干嘛」',
        featureDebrief: '复盘讲评',
        featureDebriefHint: '年末拿复盘卡的数据写一段「你这一年为什么亏」',

        // 其余（都有默认值，一般不用动）
        advanced: '其余设置（有默认值，一般不用动）',
        persona: 'AI 性格',
        personaCautious: '保守',
        personaBalanced: '均衡',
        personaAggressive: '激进',
        personaHint: '只影响 AI 的偏好，不改变它能做什么',
        temperature: '发挥程度',
        temperatureHint: '低 = 稳定，高 = 多变。默认 0.7',
        thinking: 'AI 思考',
        thinkingAuto: '让它自己定（默认）',
        thinkingOff: '关掉（快，答得糙）',
        thinkingLow: '少想一点',
        thinkingHint:
          '实测同一个问题：让它想要 20 秒，关掉 1.4 秒。**慢不要紧** —— 只要它还在往外吐东西，课堂就一直等着',
        stall: '多久没动静就不等了（秒）',
        stallHint:
          '★ 这是**静默**时限，不是总时限。模型每吐一块（包括思考）就重新计时，所以想多久都行；这个时间里一个字都没来，才判定它挂了、退回规则策略',
        timeout: '总时限（秒，0 = 不限）',
        timeoutHint: '一般填 0。除非你的网关会挂着不断开，那时用它兜底',
        maxCalls: '每局调用上限',
        maxCallsHint: '防跑飞。用完之后全部环节自动落回规则，不报错',
        advisorPerMinute: '每队每分钟提问次数',

        // 统计
        stats: '这一局用得怎么样',
        statsHint: 'AI 变笨是隐形的 —— 兜底占比高就说明模型或 prompt 出了问题',
        statCalls: '已用调用',
        statOk: '一次就对',
        statRepaired: '修一下才对',
        statFallback: '落回规则',
        statLast: '最近一次',
        statNone: '这一局还没调用过',
        save: '保存',
        saved: '已保存',

        // AI 席位做过的决定
        decisions: 'AI 席位做了什么决定',
        decisionsHint: '★ 只有你看得到 —— 里面是各队的主推产品和广告预算，学生看到就等于抄答案',
        decisionsNone: '这一局还没有 AI 席位做过决定。把某一队「转托管」就会开始',
        decisionSeat: '席位',
        decisionWhen: '哪一步',
        decisionSource: '来源',
        decisionReason: '它自己说的理由',
        decisionPlan: (year: number) => `第 ${year} 年年度规划`,
        decisionBid: (year: number, formal: boolean) => `第 ${year} 年订货会·${formal ? '正式轮' : '试探轮'}`,
        sourceLlm: 'AI',
        sourceRepaired: 'AI（修过）',
        sourceFallback: '规则兜底',
        hit: (pct: number) => `命中率 ${pct}%`,
        hitLow: '低于 70% 说明模型或 prompt 有问题 —— 学生此刻面对的其实是规则机器人',
      },

      // 页签：按**使用频率**排，不按功能分类排
      tabNow: '现在',
      tabAi: 'AI（大模型）',
      tabConfig: '开课前',
      tabDanger: '危险操作',
      loadingRoom: '正在读这个房间……',
      enterConsole: '进入控台',
      enterConsoleHint: '★ 放行学生、冻结、转托管、上帝模式都在里面。不用占席位',
      waitingHere: (n: number) => `有 ${n} 个人在等放行`,
      sectionDanger: '危险操作',
      sectionDangerHint: '这一栏会改学生的账本，且学生看得见。不确定就别点',
      nobodyWaiting: '各队都交了，可以推进',
      waitingCount: (n: number, names: readonly string[]) => `还等 ${n} 队：${names.join('、')}`,
      notPlaying: '还没开课 —— 点「开课」把全班放进第一年年初',
      copyCode: '复制房间码',
      copied: '已复制',
      seatsEmpty: '这个房间还没有席位',
      toBot: '转托管',
      toHuman: '交还学生',
      roleAcl: '按五个角色分权（默认关：一队一台机器，不分角色）',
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
