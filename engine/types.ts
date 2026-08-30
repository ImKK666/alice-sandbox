// engine/types.ts —— 引擎的全部数据形状
//
// ┌─────────────────────────────────────────────────────────────────────┐
// │ 三条禁令（07 号文档 R9，违反会造成"静默出错"，不是报错）              │
// │                                                                     │
// │ ① 禁止 Map / Set 进入 GameState。                                    │
// │    JSON.stringify(new Map([['P1',1]])) === '{}'，数据直接丢失；      │
// │    而 structuredClone 却支持 Map —— 两条路径不一致比单纯丢数据更危险。│
// │                                                                     │
// │ ② 禁止用数字 id 当对象键。                                           │
// │    JS 引擎会把"整数样式的键"重排到最前并升序：                       │
// │    插入序 P2,P1,"10","2" → Object.keys 返回 2,10,P2,P1。             │
// │    订单、产线一律用「数组 + id 字段」，用 find/filter 取。            │
// │                                                                     │
// │ ③ 禁止 localeCompare / Intl / toLocaleString。                       │
// │    结果依赖运行时的 ICU 数据，破坏跨机器可复现。                     │
// │    排序一律用「码位序」，格式化一律走界面层。                        │
// └─────────────────────────────────────────────────────────────────────┘
//
// 另外两条纪律（由 ci.sh 机器检查）：
//   · 引擎层禁止 import 任何 node: 前缀模块与任何 npm 包（cli.ts 是唯一例外，见该文件顶部）
//   · 引擎层禁止小数字面量 —— 金额一律以「分」为单位的整数，1W = 100 分

// ============================================================================
// 1. 标识类型
// ============================================================================

/** 产品 P1~P4。见 02 号文档 §七 */
export type ProductId = 'P1' | 'P2' | 'P3' | 'P4';

/** 原材料 R1~R4。R3/R4 盘面上多一格「在途」，提前期 2 季。见 02 号文档 §3.3 */
export type MaterialId = 'R1' | 'R2' | 'R3' | 'R4';

/** 五个市场，由内向外。见 02 号文档 §八 */
export type MarketId = 'local' | 'regional' | 'domestic' | 'asian' | 'international';

/** 两张 ISO 资格牌。期数为补设，见 04 号文档 §2-6 */
export type IsoId = 'ISO9000' | 'ISO14000';

/** 四种生产线。租赁线不是自有资产：不入固定资产、不计提折旧 */
export type LineTypeId = 'manual' | 'automatic' | 'flexible' | 'leased';

/** 两种厂房。见 02 号文档 §六 */
export type FactoryTypeId = 'large' | 'small';

/** 一个会计年度的四个阶段。finished = 六年打完 */
export type PhaseId = 'yearStart' | 'quarter' | 'yearEnd' | 'finished';

// ============================================================================
// 2. 科目
// ============================================================================

/**
 * 费用区的 13 个格子，逐字抄自盘面（image56 / S105）。
 * 年末第 5 步「结账」时全部清零、收缴银行（S179）。
 *
 * 注意这 13 格不等于综合费用表的 10 行：
 *   · 其中 9 格进综合费用表（「维修费」在报表上叫「设备维护费」—— 盘面与报表的用词漂移，
 *     由 rules.config.json 的 expenseAccounts.mapping 统一，不在代码里写死）
 *   · 「利息」「贴息」走利润表的〈财务费用〉，不进综合费用表
 *   · 「税金」走〈所得税〉，「折旧」在利润表单独一行
 * 见 06 号文档 D7「手填档要保住的六个认知点」第 1~3 条。
 */
export type ExpenseAccountId =
  | '税金'
  | '贴息'
  | '利息'
  | '维修费'
  | '产品研发费'
  | '租金'
  | '管理费'
  | '广告费'
  | '转产费'
  | '市场开拓费'
  | 'ISO认证费'
  | '其他'
  | '折旧';

/** 资产负债表 / 利润表上会被事件触及的科目（费用区之外的部分） */
export type StatementAccountId =
  | '现金'
  | '应收款'
  | '原材料'
  | '在制品'
  | '产成品'
  | '厂房'
  | '生产线'
  | '在建工程'
  | '长期负债'
  | '短期负债'
  | '其他负债'
  | '应交所得税'
  | '股东资本'
  | '销售收入'
  | '直接成本';

/** 事件的科目标签。D7 要求每一笔现金流动都带一个 */
export type AccountId = ExpenseAccountId | StatementAccountId;

// ============================================================================
// 3. 事件日志（D5 事件溯源 + D7 科目标签）
// ============================================================================

/**
 * 事件由谁引起。
 *   player     —— 玩家的决策步
 *   auto       —— 流程表标「系统自动」的步，进组时自动执行（D4）
 *   system     —— 引擎内部结算（下线入库、产线完工、清算等）
 *   instructor —— 讲师上帝模式（D10 R10）。这一类在学生端可见
 */
export type EventCause = 'player' | 'auto' | 'system' | 'instructor';

/**
 * 一条科目流水。这一份数据一份投入五处用（D7）：
 * 撤销 · 回放 · 报表展开 · 年末复盘卡 · AI 试算。
 */
export type LedgerEvent = {
  readonly seq: number;
  readonly year: number;
  /** 1~4；年初/年末阶段为 0 */
  readonly quarter: number;
  readonly phase: PhaseId;
  /** 流程表步号 */
  readonly step: number;
  readonly seatId: string;
  readonly account: AccountId;
  /** 该科目的发生额（分）。费用类为正表示发生了费用 */
  readonly amountFen: number;
  /** 现金变动（分），非现金事件为 0。不变量②：Σ cashDeltaFen === 期末现金 − 期初现金 */
  readonly cashDeltaFen: number;
  readonly cause: EventCause;
  readonly note: string;
  /**
   * 这一笔**具体涉及哪个东西**：产品 / 原料 / 市场 / ISO / 线位号（形如 `line:3`）。
   *
   * 为什么需要它：`account` 只说到「原材料」这一层，说不出是 R1 还是 R3。
   * 实测第一年 43 笔现金事件里有 12 笔（28%）只靠 account 定位不到具体格子。
   * 而这个信息在**造事件的那一刻是有的**，丢掉再去下游从备注串里猜，
   * 是那种「看起来对、偶尔错」的做法 —— 恰恰是 D10 裁定优先级第 1 条要防的静默出错。
   *
   * 可选：账面结转类的事件（销售收入、税金）本来就不指向某一个具体东西。
   * ⚠️ 没有值时**不要写 `subject: undefined`** —— canonicalize 会抛，
   *    而且会让快照多出一个键。用条件展开，见 steps/kit.ts 的 event()。
   */
  readonly subject?: string;
};

// ============================================================================
// 4. 席位持有的经济实体
// ============================================================================

/** 已下、尚未入库的原料订单。下单不付钱、入库才付钱（S040 / S095） */
export type MaterialOrder = {
  readonly id: number;
  readonly material: MaterialId;
  readonly qty: number;
  /** 到货的年 / 季，= 下单季 + leadTimeQuarters */
  readonly arrivesYear: number;
  readonly arrivesQuarter: number;
};

/** 在制品：投产后压在产线上的那一批。按直接成本计价（D7 认知点 4） */
export type InProgress = {
  readonly product: ProductId;
  /** 还差几个季初盘点才下线 */
  readonly remainingQuarters: number;
  /** 直接成本（分）= 原料 + 加工费，投产时已全部付讫 */
  readonly directCostFen: number;
};

/**
 * 一条生产线。
 *
 * 安装与完工的时点由示范局验证（05 号文档 §2.2 ①）：
 *   · installQuarters === 0（手工线 / 租赁线）—— 付清即建成，当季可投产
 *   · installQuarters  >  0（自动线 2 期 / 柔性线 3 期）—— 付清最后一期后，
 *     **下一季的第 1 步「季初盘点」**才翻正面
 */
export type Line = {
  readonly id: number;
  readonly type: LineTypeId;
  readonly factoryId: number;
  /** 标识牌上写的产品；null = 还没定产品 */
  readonly product: ProductId | null;
  readonly installPaidPhases: number;
  readonly installTotalPhases: number;
  /** 标识牌是否已翻正面 */
  readonly built: boolean;
  /** 建成年份；0 = 未建成。折旧从「建成第二年」起计提（S161） */
  readonly builtYear: number;
  /** 已投入的购置费（分）。未完工时挂〈在建工程〉，完工后转〈生产线〉 */
  readonly costFen: number;
  /** 累计折旧（分） */
  readonly accumDepFen: number;
  readonly inProgress: InProgress | null;
};

/** 一处厂房。买 = 计入固定资产；租 = 全额费用化到费用区「租金」格（S044 / S045） */
export type Factory = {
  readonly id: number;
  readonly type: FactoryTypeId;
  /** true = 买，false = 租 */
  readonly owned: boolean;
  /** 买入价（分）；租的为 0 */
  readonly costFen: number;
  /** 租金已付到哪一年（租的才有意义） */
  readonly rentPaidThroughYear: number;
};

/** 一张订单卡 */
export type Order = {
  readonly id: number;
  readonly year: number;
  readonly market: MarketId;
  readonly product: ProductId;
  readonly qty: number;
  /** 总价（分）。单价可带半 W，总价必须是整 W —— 见 money.ts orderTotalPrice */
  readonly totalPriceFen: number;
  /** 最晚交货季 */
  readonly deliveryDeadlineQuarter: number;
  /** 账期（季）。交货后落在「应收款(账期)期」格 */
  readonly paymentTermQuarters: number;
  readonly isoRequired: IsoId | null;
  /** 已交货的季；0 = 未交货 */
  readonly deliveredQuarter: number;
  readonly defaulted: boolean;
};

/**
 * 一笔贷款。
 *   long  —— 年初可借，年利率 10%，最多 5 年，年初付息、到期还本
 *   short —— 季初可借，年利率 5%，1 年期（4 季），到期一次还本付息
 *   other —— 盘面的「其他贷款」区。D6 把它启用为破产三级台阶的第二级（高利贷）
 * 三种都不允许提前还款（S030）。
 */
export type LoanKind = 'long' | 'short' | 'other';

export type Loan = {
  readonly id: number;
  readonly kind: LoanKind;
  readonly principalFen: number;
  /** 年利率写成整数分子 / 分母，不用小数。见 money.ts */
  readonly rateNum: number;
  readonly rateDen: number;
  /** 长贷 = 剩余年数（盘面 FY 格）；短贷 / 其他 = 剩余季数（盘面 Q 格） */
  readonly remaining: number;
  /** 借入的年 / 季，用于复盘 */
  readonly takenYear: number;
  readonly takenQuarter: number;
};

/**
 * 广告费投放表（image18）的一格投放额。
 *
 * ⚠️ 这是 D5 密封两轮投标的**密封物**：redact.ts 在任何公开度档位下
 *    都不会把它放进别队的视图里。
 */
export type AdSpend = {
  readonly market: MarketId;
  readonly product: ProductId;
  readonly amountFen: number;
};

/** 每种产品 / 原料 / 市场 / ISO 各一个计数。键写全，避免可选属性带来的 undefined */
export type ByProduct = { readonly P1: number; readonly P2: number; readonly P3: number; readonly P4: number };
export type ByMaterial = { readonly R1: number; readonly R2: number; readonly R3: number; readonly R4: number };
export type ByMarket = {
  readonly local: number;
  readonly regional: number;
  readonly domestic: number;
  readonly asian: number;
  readonly international: number;
};
export type ByIso = { readonly ISO9000: number; readonly ISO14000: number };
export type ByExpense = { readonly [K in ExpenseAccountId]: number };

/**
 * 一个席位 = 一个经济实体 = 一家公司 = 一份资产负债表。
 *
 * D14 的三层模型里，Seat **不持有「谁在操作」**——控制者（真人 / RuleBot / LlmBot）
 * 和角色（五角色分权）都在 session 里，不在这里。队数和角色数因此都是局配置。
 */
export type Seat = {
  readonly id: string;
  readonly name: string;

  readonly cashFen: number;
  /** 本季第 1 步记下的期初余额，供第 22 步对账 (1)+(20)−(21) 用 */
  readonly quarterOpeningCashFen: number;

  readonly factories: readonly Factory[];
  readonly lines: readonly Line[];

  /** 原材料库存（颗） */
  readonly materials: ByMaterial;
  readonly materialOrders: readonly MaterialOrder[];
  /** 产成品库存（个） */
  readonly finishedGoods: ByProduct;

  /** 产品研发已投期数；投满翻开生产资格牌 */
  readonly rndPhases: ByProduct;
  readonly licenses: readonly ProductId[];

  /** 市场开拓已投期数；投满在年末第 4 步换证 */
  readonly marketPhases: ByMarket;
  /** 各市场最近一次投入的年份。每年每个市场只能投 1 期，靠它守住（0 = 从未投过） */
  readonly marketLastInvestYear: ByMarket;
  readonly marketAccess: readonly MarketId[];
  readonly isoPhases: ByIso;
  readonly isoLastInvestYear: ByIso;
  readonly isoQualified: readonly IsoId[];

  readonly orders: readonly Order[];
  /** 本年度的广告费投放表，年初重置。**密封**，见 redact.ts */
  readonly adSpend: readonly AdSpend[];
  /** 应收款四格（分）。索引 0 = 一期（下一次「更新应收款」即到期） */
  readonly receivablesFen: readonly number[];

  readonly loans: readonly Loan[];

  /** 费用区 13 格（分），年末结账清零 */
  readonly expenseZoneFen: ByExpense;
  readonly taxPayableFen: number;

  /** 本年累计销售收入（分），年末结账清零。交货时确认，不是收现时 */
  readonly revenueYtdFen: number;
  /** 本年累计直接成本（分），年末结账清零。与收入配比，交货时结转 */
  readonly directCostYtdFen: number;

  readonly shareCapitalFen: number;
  /**
   * **上年末**所有者权益（分），年末结账时定格。贷款额度按它算，不是按当前权益。
   * 示范局校验（S197）：第一年末 53 → 第二年额度 53×3 = 159。
   * 第一年没有上一年，取期初股东资本。
   */
  readonly priorYearEquityFen: number;
  /** 上年及以前累计的利润留存（分） */
  readonly retainedEarningsFen: number;
  /** 年末结账时定格的本年净利（分），下一年第 1 步滚进利润留存 */
  readonly netProfitOfYearFen: number;
  /** 可向后结转弥补的亏损余额（分，非负）。见 04 号文档 §2-1 */
  readonly lossCarryForwardFen: number;
  /**
   * 已经结过账的年份（0 = 还没结过）。
   *
   * 结账不是幂等的：它把本年损益定格进 netProfitOfYearFen 之后就把费用区清零，
   * 再跑一次会读到一个空的费用区、算出净利 0、把刚才定格的数字覆盖掉，
   * 而现金早就花出去了 —— 资产 = 负债 + 权益 当场不平。
   * 属性测试灌随机动作时抓到过这个（同一年提交了两次 closeBooks）。
   */
  readonly booksClosedYear: number;

  readonly bankrupt: boolean;
};

// ============================================================================
// 5. 全局状态
// ============================================================================

/**
 * 整局状态。不可变：任何 apply 都返回新对象，绝不就地改。
 *
 * D5 要求订货会能整体回滚（发出去的订单卡全部收回、恢复到试选之前），
 * 回滚 = 丢弃一个状态对象，而不是反向操作一堆副作用。
 */
export type GameState = {
  readonly schemaVersion: number;
  readonly year: number;
  /** 1~4；yearStart / yearEnd 阶段为 0 */
  readonly quarter: number;
  readonly phase: PhaseId;
  /** 当前已推进到的流程步号；0 = 本阶段尚未开始 */
  readonly step: number;

  readonly seats: readonly Seat[];

  /** RNG 状态住在 state 里，否则 fork 出的沙箱会与主线共用随机流、回放当场失效（07 §确定性） */
  readonly rngState: readonly [number, number, number, number];

  readonly eventSeq: number;
  readonly log: readonly LedgerEvent[];

  /** 下一个可用的实体 id（产线 / 订单 / 贷款 / 厂房 / 料单共用一个计数器，保证回放确定） */
  readonly nextEntityId: number;
};

// ============================================================================
// 6. 动作与结果
// ============================================================================

/**
 * 动作类型名**逐字照抄** docs/data/demo-year1.golden.json 里的 action 字符串。
 * 该文件因此成为 action schema 的权威定义，不会与文档漂移（07 §测试与 CI）。
 */
export type ActionType =
  // 年初 8 步
  | 'payAdvertising'
  | 'payIncomeTax'
  | 'payLongTermInterest'
  | 'rollLongTermLoan'
  | 'applyLongTermLoan'
  // 季度 22 步
  | 'applyShortTermLoan'
  | 'applyOtherLoan'
  | 'receiveMaterial'
  | 'orderMaterial'
  | 'rentFactory'
  | 'buyFactory'
  | 'buildLine'
  | 'changeoverLine'
  | 'sellLine'
  | 'emergencyPurchase'
  | 'startProduction'
  | 'collectReceivable'
  | 'deliverOrder'
  | 'investRnD'
  | 'disposeFactory'
  | 'developMarket'
  | 'investISO'
  | 'payAdminFee'
  | 'sellInventory'
  | 'discountFactory'
  | 'discountReceivable'
  // 年末 5 步
  | 'payOrderDefaultPenalty'
  | 'payMaintenance'
  | 'depreciate'
  | 'renewMarketAndIso'
  | 'closeBooks'
  // 订货会撮合结果的登记（营销总监登记进订单登记表，S190）
  | 'registerOrders'
  // 讲师上帝模式（D10 R10：第一天就是正规引擎 action，不是后门）
  | 'instructorAdjust';

/**
 * 一个动作。字段是各步的并集 —— 保持扁平、可 JSON 化、可逐字对照 golden 文件。
 * 每一步只读自己关心的字段，多余字段由该步的校验拒绝。
 */
export type Action = {
  readonly type: ActionType;
  readonly seatId: string;
  /** 该动作属于流程表第几步 */
  readonly step: number;

  readonly amount?: number;
  readonly material?: MaterialId;
  readonly product?: ProductId;
  readonly qty?: number;
  readonly units?: number;
  readonly market?: MarketId;
  readonly iso?: IsoId;
  readonly factory?: FactoryTypeId;
  readonly factoryId?: number;
  readonly lineType?: LineTypeId;
  /** startProduction 在 golden 里用的是 line 而不是 lineType，两个都收 */
  readonly line?: LineTypeId;
  readonly lineId?: number;
  readonly orderId?: number;
  readonly termYears?: number;
  readonly faceValue?: number;
  readonly from?: ProductId;
  readonly to?: ProductId;
  /** 形如 "1/2"，仅用于校验「这是第几期」，值本身由引擎自己推 */
  readonly installment?: string;
  /** 形如 "1/2"，研发第几期，同上 */
  readonly phase?: string;
  /** payAdvertising 的按格投放表。给了它就以合计为准，不再看 amount */
  readonly ads?: readonly AdSpend[];
  /** registerOrders 的撮合结果 */
  readonly orders?: readonly Order[];
  readonly note?: string;
};

/** 一条规则违反。失败必须给出人能读懂的理由 —— 课堂上要当场告诉学生为什么不行 */
export type RuleViolation = {
  readonly code: string;
  readonly message: string;
  readonly step: number;
  readonly seatId: string;
};

/**
 * apply 的返回。
 * **失败时 state 必须 === 传入的 state（引用相等）** —— M1 验收标准第 6 条，
 * 由 invariants 的「非法动作零副作用」属性测试守住。
 */
export type ApplyResult =
  | { readonly ok: true; readonly state: GameState; readonly events: readonly LedgerEvent[] }
  | { readonly ok: false; readonly state: GameState; readonly reason: RuleViolation };

/** 单个流程步的返回。events 里不带 seq —— seq 由 apply 统一编号 */
export type StepEvent = Omit<LedgerEvent, 'seq' | 'year' | 'quarter' | 'phase' | 'step' | 'seatId'>;

export type StepResult =
  | { readonly ok: true; readonly seat: Seat; readonly events: readonly StepEvent[] }
  | { readonly ok: false; readonly reason: Omit<RuleViolation, 'step' | 'seatId'> };

/** 每个流程步文件导出的元信息。文件名、步号、名称三者由 flow-consistency 测试锁死 */
export type StepMeta = {
  readonly step: number;
  /** **逐字**等于 rules.config.json processFlow 里的那一条 */
  readonly name: string;
  readonly phase: 'yearStart' | 'quarter' | 'yearEnd';
  /** D4 的六阶段分组；年初 / 年末步为 0 */
  readonly group: number;
  readonly role: '总裁' | '财务总监' | '生产总监' | '物流总监' | '营销总监';
  /** true = 流程表标「系统自动」，进组时立即按序执行并播报（D4） */
  readonly auto: boolean;
  readonly doc: string;
  readonly source: string;
};
