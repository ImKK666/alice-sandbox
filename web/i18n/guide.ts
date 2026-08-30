// web/i18n/guide.ts —— 每一步的「人话」
//
// 这个文件以前不存在，而它的缺席就是使用者看完界面之后那句话的来源：
// **「这个前端是给谁看的？」**
//
// 原来每张步骤卡上写的是引擎的 `meta`：步号、`02-核心玩法.md §3.1`、
// `[总裁][财务总监]`、`（D4）`。那些是**开发者的坐标系** —— 它们让我能验证
// 606 步每一步都有入口，但对一个第一次坐下来的大二学生来说，
// 「3 申请短期贷款 · 财务总监 · 02-核心玩法.md §五」这一行里没有一个字
// 告诉他：**现在为什么要考虑借钱、借了会怎样、不借会怎样。**
//
// ---------------------------------------------------------------------------
// 写作规矩（使用者已确认：学生**没学过会计**）
//
//   ① 说人话，不说术语。非说不可的术语进 `terms.ts`，第一次出现时可展开
//   ② 说**后果**，不说定义。「不开工那条线这一季就白摆着，折旧照提、维护费照付」
//      比「本步用于启动生产批次」有用一百倍
//   ③ 说**时间差**。这游戏一半的坑是时间差：料要等 1~2 季、线要装几期、
//      货交了钱还要等账期。这些必须写在决定的旁边，不能等他亏一年才发现
//   ④ 不出现步号、不出现文档引用、不出现决策记录编号
//
// 规则依据（`meta.doc` / `meta.source`）**没有被删掉**，它移到了每张卡的
// 「为什么」折叠里，默认关，讲师控台上有一个全班开关 —— 上会计课时那些出处
// 是有用的，只是不该默认糊在学生脸上。
//
// ---------------------------------------------------------------------------
// 键就是 `phase:step`，与 `wizard/registry.ts` 同一种写法。
// `wizard-coverage.test.ts` 会逐条比对：**每一个步都必须有一条**，
// 少一条就是界面上有一块地方在说引擎的话。

import { rateToWholeW, w, type Rate } from '../../engine/money.ts';
import type { Rules } from '../../engine/rules.ts';
import type { FactoryTypeId, LineTypeId } from '../../engine/types.ts';
import { formatWUnit as W } from '../components/money.ts';

/** 一个需要玩家决定的步 */
export type DecisionGuide = {
  /** 卡片标题。用问句或动作句，不用流程表上的步名 */
  readonly title: string;
  /** 一两句：这一步在做什么、为什么是现在、不做会怎样 */
  readonly why: string;
  /**
   * 展开之后的详细规则。**说这条规则怎么算，不说它写在哪份文档里。**
   *
   * 卡上原来那个折叠写的是「这条规则出自哪里？」，点开是
   * `文档：02-核心玩法.md §五 · 出处：S030` —— 那是开发者的坐标系。
   * 使用者的原话：「点开又是给你看的，不是给玩家学员看的了。」
   *
   * ★ 参数一律从 `rules` 里取，**不许写死**。写死的那一刻它就成了数值的第二份实现，
   *   而讲师控台改一个数（比如起借额从 10W 改成 1W），这里就开始骗人 ——
   *   并且不会报错。所以它是一个函数，不是一段字符串。
   *
   * 每行以 `· ` 开头，`\n` 换行（`.detail` 那条 CSS 是 `white-space: pre-line`）。
   */
  readonly detail: (rules: Rules) => string;
};

/** 一个系统自动执行的步。学生要的是「发生了什么」，不是一张空白表单 */
export type AutoGuide = {
  /** 播报用的一句话。主语是系统，宾语是学生看得见的结果 */
  readonly did: string;
};

export type StepGuide = DecisionGuide | AutoGuide;

export function isDecision(g: StepGuide): g is DecisionGuide {
  return 'title' in g;
}

// ---------------------------------------------------------------------------
// 写详细规则用的几个小工具
//
// ⚠️ 这里只**格式化**规则里的数，不做任何规则判断（`web/README.md` 头一条）。
//    利息、罚金那几个举例的数字直接调引擎的 `rateToWholeW()` 算 ——
//    自己乘一遍就是把舍入规则实现了第二遍，而两份实现必然发散。
// ---------------------------------------------------------------------------

/** `{num:1,den:20}` → `5%` */
function pct(rate: Rate): string {
  const value = (rate.num * 100) / rate.den;
  return `${Number.isInteger(value) ? value : Math.round(value * 10) / 10}%`;
}

/** 一条生产线的一行说明，全部字段来自规则表 */
function lineLine(r: Rules, id: LineTypeId): string {
  const l = r.lines[id];
  const buy =
    l.purchaseCostFen === 0
      ? '不用买'
      : l.installTotalPhases > 1
        ? `买 ${W(l.purchaseCostFen)}，分 ${l.installTotalPhases} 期装，每期付 ${W(l.installmentPerQuarterFen)}`
        : `买 ${W(l.purchaseCostFen)}，一次付清、装好即用`;
  const changeover = !l.canChangeover
    ? '不能转产'
    : l.changeoverCostFen === 0
      ? '转产免费'
      : `转产 ${W(l.changeoverCostFen ?? 0)}`;
  const depreciation = l.isOwnedAsset
    ? `每年折旧 ${W(l.annualDepreciationFen)}、${l.depreciationYears} 年折到残值 ${W(l.salvageFen)}`
    : '不算折旧（不是你的资产）';
  return `· ${l.label}：${buy}；做一件要 ${l.productionQuarters} 季；${changeover}；`
    + `每年维护 ${W(l.maintenancePerYearFen)}；${depreciation}`;
}

/** 一间厂房的一行说明 */
function factoryLine(r: Rules, id: FactoryTypeId): string {
  const f = r.factories[id];
  return `· ${f.label}：买 ${W(f.buyPriceFen)} / 租每年 ${W(f.rentPerYearFen)}；能摆 ${f.lineCapacity} 条线`;
}

export const GUIDE: { readonly [key: string]: StepGuide } = {
  // ══════════════════════════════════════════════════════════════ 年初
  'yearStart:1': { did: '记下年初有多少钱。这一年的账从这个数起算。' },
  'yearStart:2': {
    did: '开年度会议。实体沙盘里这一步是各队在白纸上做预算 —— 今年要花多少、想赚多少，先想清楚。',
  },
  'yearStart:3': {
    title: '今年打多少广告',
    why:
      '广告费决定订货会上你**先挑还是后挑**订单：同一格里投得多的那队先选。'
      + '钱花出去就没了，选不到好单也不退。第一年没有订货会，从第二年开始。',
    detail: (r) =>
      '· 按「市场 × 产品」一格一格投，每格投多少自己定\n'
      + '· 订货会分两轮：第一轮**不花钱**，只用来试探别队想抢哪几格；第二轮才是真的\n'
      + '· 同一格里投得多的先挑单。一样多时依次比：这个市场的总投放 → 上年权益低的优先 → 掷骰\n'
      + `· **投出去的钱不退**：一张单都没选到，钱也没了${
        r.orderMeeting.minAdSpendToParticipateFen > 0
          ? `。想参与至少要投 ${W(r.orderMeeting.minAdSpendToParticipateFen)}`
          : ''
      }\n`
      + `· 各市场解锁广告的年份不同：${Object.values(r.markets)
        .map((m) => `${m.label}第 ${m.adUnlockYear} 年`)
        .join('、')}`
      + (r.orderMeeting.year1HasNoOrderMeeting ? '\n· 第 1 年没有订货会，两张赠单直接给你' : ''),
  },
  'yearStart:4': { did: '订货会开完了，你选到的订单已经登记在手上。' },
  'yearStart:5': { did: '把去年欠的所得税交掉。去年亏钱的话这里是 0。' },
  'yearStart:6': { did: '付长期贷款的利息。借 10W，一年 1W。' },
  'yearStart:7': { did: '到期的长期贷款还本；没到期的往前挪一格。' },
  'yearStart:8': {
    title: '今年要不要借长期贷款',
    why:
      '长贷是这个游戏里唯一能一次拿到大钱的办法 —— 建生产线、买厂房都靠它。'
      + '年息 10%、最长 5 年、**到期才还本金**，中间每年只付利息。'
      + '能借多少有上限：上年的所有者权益 × 3，再减掉已经借着的。',
    detail: (r) => {
      const example = w(60);
      const interest = rateToWholeW(example, r.loans.longTermRate);
      return (
        `· 年息 ${pct(r.loans.longTermRate)}，**每年年初只付利息**，本金到期一次还清\n`
        + `· 最长借 ${r.loans.longTermMaxTermYears} 年，借几年借的时候自己定\n`
        + `· 一次至少借 ${W(r.loans.minAmountFen)}，而且必须是整数\n`
        + `· 能借多少 = 上一年年末的所有者权益 × ${r.loans.creditLimitMultiplier} − 现在还欠着的长贷和短贷\n`
        + `· 例：借 ${W(example)} 借 ${r.loans.longTermMaxTermYears} 年 —— 每年年初付 ${W(interest)} 利息，`
        + `到第 ${r.loans.longTermMaxTermYears} 年年初再一次还 ${W(example)} 本金\n`
        + '· ⚠️ 亏得越多，上年权益越低，明年能借的就越少 —— 这是这个游戏的死亡螺旋'
      );
    },
  },

  // ══════════════════════════════════════════════════════════════ 季度
  'quarter:1': { did: '做完的产品下线入库；在建的生产线往前推一期。' },
  'quarter:2': { did: '到期的短期贷款连本带息还掉；没到期的往前挪一格。' },
  'quarter:3': {
    title: '这一季要不要借钱周转',
    why:
      '短期贷款借一年（四个季度），年息 5%，**到期那一季要一次性拿出本金加利息**。'
      + '手头钱不够买料、付费用时用它救急。',
    detail: (r) => {
      const example = w(20);
      const interest = rateToWholeW(example, r.loans.shortTermRate);
      return (
        `· 借 ${r.loans.shortTermTermQuarters} 个季度，**到期那一季连本带息一起还**，中间不用还\n`
        + `· 年息 ${pct(r.loans.shortTermRate)}：借 ${W(example)}，到期还 ${W(example + interest)}\n`
        + `· 一次至少借 ${W(r.loans.minAmountFen)}，而且必须是整数\n`
        + `· 和长贷**共用一个额度**：上年年末权益 × ${r.loans.creditLimitMultiplier} − 已经借着的\n`
        + `· ${r.loans.allowEarlyRepayment ? '可以提前还' : '⚠️ 不能提前还 —— 借了就得扛到到期那一季'}`
      );
    },
  },
  'quarter:4': {
    title: '确认原料到货、付款',
    why: '前几季下的料单到了，现在付钱收货。这笔钱是躲不掉的 —— 下单的时候就欠下了。',
    detail: () =>
      '· 下单的时候不付钱，**到货这一季才付** —— 所以这笔支出是几个季度前就定下的\n'
      + '· 付完就进原料库，这一季就能拿去开工\n'
      + '· ⚠️ 现金不够也照扣：系统不拦你，只会让现金变成负数并提示。'
      + '真的付不出来，就得靠这一季的应急通道（卖库存 / 贴现）补上',
  },
  'quarter:5': {
    title: '买原料',
    why:
      '⏳ **原料不是下单就到**：R1、R2 要等一个季度，R3、R4 要等两个季度，到货那一季才付钱。'
      + '也就是说 —— 想在第三季生产，第一季就得开始买料。这是这个游戏最常见的一个坑。',
    detail: (r) =>
      Object.entries(r.materials)
        .map(
          ([id, m]) =>
            `· ${id}：${W(m.unitPriceFen)}/颗，下单后 **${m.leadTimeQuarters} 个季度**到货`
            + `${m.hasTransitSlot ? '（路上那一格盘面看得见）' : ''}`,
        )
        .join('\n')
      + '\n· 下单不付钱，到货那一季才付\n'
      + '· 做一件成品要几颗料：'
      + Object.entries(r.products)
        .map(([id, p]) => `${id} 用 ${p.bom.map((b) => `${b.qty} 颗 ${b.material}`).join(' + ')}`)
        .join('；'),
  },
  'quarter:6': {
    title: '要不要厂房',
    why:
      '生产线得放在厂房里，厂房的线位数决定你最多能摆几条线。'
      + '**租**：每年付租金，不想要了随时退。**买**：一次付清，以后能卖、能抵押换钱。'
      + '开局钱紧，通常先租。',
    detail: (r) =>
      `${factoryLine(r, 'large')}\n${factoryLine(r, 'small')}\n`
      + '· 租金是**按年**算的：租的当季付掉一整年，以后每跨一年在第一个季度自动再付一年\n'
      + '· 退租不退当年已付的租金\n'
      + '· 买下来的厂房才能卖、才能抵押换现金；租的只能退',
  },
  'quarter:7': { did: '在制品往前推一个季度；做完的进成品库。' },
  'quarter:8': {
    title: '生产线：新建 / 继续建 / 转产 / 变卖',
    why:
      '生产线是你的产能。手工线便宜但慢，自动线贵但快，柔性线能随时换做别的产品。'
      + '⏳ **新建要分几期安装，装完才能用** —— 想第三季投产，第一季就得开工。'
      + '「转产」是把一条线从做 P1 改成做 P2，要交转产费。',
    detail: (r) =>
      `${lineLine(r, 'manual')}\n${lineLine(r, 'automatic')}\n${lineLine(r, 'flexible')}\n${lineLine(r, 'leased')}\n`
      + '· ⏳ 分期安装的线**装完那一季才能开工**，安装期里它只吃钱不产出\n'
      + '· 一条线同时只能做一种产品，换产品要转产（费用见上）\n'
      + `· 厂房的线位摆满就得再租一间；全场最多 ${r.maxLineSlots} 个线位\n`
      // ⚠️ 引擎的判据是 `year >= builtYear + depreciationStartsYear - 1`，
      //    也就是「建成当年不提，从建成的第 N 年起提」——  不是「游戏第 N 年」。
      //    这句话第一版写成了后者，看起来通顺但意思是错的
      + `· 折旧从**建成的第 ${r.lineRules.depreciationStartsYear} 年**起提（建成那一年不提），`
      + '**不花现金但压利润**',
  },
  'quarter:9': {
    title: '紧急采购（加价，但马上到）',
    why:
      '应急通道，本季随时能用。缺料交不了货的时候，加价买一批**立刻到手**。'
      + '比正常下单贵，但通常比违约罚款便宜 —— 算一下再决定。',
    detail: (r) => {
      const r1 = r.materials.R1.unitPriceFen;
      return (
        `· 价格是正常的 **${r.emergencyPurchase.priceMultiplier} 倍**（例：R1 平时 ${W(r1)}/颗，`
        + `紧急采购 ${W(r1 * r.emergencyPurchase.priceMultiplier)}/颗）\n`
        + '· 但**当场到货、当场付钱**，这一季就能拿去开工\n'
        + `· 什么时候划算：差料交不了货，而违约要罚订单总价的 ${pct(r.penalties.orderDefaultRate)}。`
        + '把多花的钱和罚金比一下再决定\n'
        + '· 这一步整季随时能做，不用等轮到它'
      );
    },
  },
  'quarter:10': {
    title: '开工生产',
    why:
      '把原料放进生产线，开始做产品，几个季度后下线。'
      + '⚠️ **这一步不开工，那条线这一季就白摆着** —— 折旧照提、年底的维护费照付，'
      + '但什么都没产出。空转的产线是这个游戏里最贵的东西。',
    detail: (r) =>
      `· 一条线一次做 ${r.lineRules.batchSizePerLine} 件\n`
      + '· 开工的那一刻：料从原料库扣掉，同时付加工费'
      + `（${Object.entries(r.products).map(([id, p]) => `${id} ${W(p.processingFeeFen)}`).join(' / ')}）\n`
      + '· 做多久看线：'
      + Object.values(r.lines).map((l) => `${l.label} ${l.productionQuarters} 季`).join('、')
      + '\n· 做完的那一季，在**季初盘点**自动下线进成品库 —— 不用你再点一次\n'
      + '· ⚠️ 这一季不开工，这条线的折旧和年底维护费一分不少，产出是零',
  },
  'quarter:11': { did: '应收款往前挪一格；到期的那一格变成现金进账。' },
  'quarter:12': {
    title: '交货',
    why:
      '把成品交给订单。交了才算**卖出去了**（销售收入），但 ⏳ **钱不是马上到**：'
      + '按订单上的账期，1~4 个季度之后才收得到现金。'
      + '⚠️ 拖过订单的最晚交货季还没交，订单作废，还要按总价罚 20%。',
    detail: (r) =>
      '· 交货 = 确认销售收入，同时把成品从库里扣掉\n'
      + `· ⏳ 钱按订单上的账期到账：账期 1~${r.receivables.termSlots} 期，`
      + `就是 1~${r.receivables.termSlots} 个季度之后才变成现金\n`
      + `· ⚠️ 过了订单的最晚交货季还没交：订单作废、这笔收入没了，`
      + `还要按订单总价罚 ${pct(r.penalties.orderDefaultRate)}\n`
      + '· 一张单要么整张交，要么不交；成品不够就交不了\n'
      + '· 急着用钱可以把应收款提前贴现（见「应收款提前变现」那一步），代价是打折',
  },
  'quarter:13': {
    title: '研发新产品',
    why:
      'P2、P3、P4 不是想做就能做，要先投研发：每季投一期，投满才拿到生产资格。'
      + '越靠后的产品卖得越贵，但研发要花时间也要花钱 —— 而且⏳ **投的这一季还用不上**。',
    detail: (r) =>
      Object.entries(r.products)
        .map(
          ([id, p]) =>
            `· ${id}：投 ${p.devQuarters} 期，每期 ${W(p.devCostPerQuarterFen)}，一共 ${W(p.devTotalFen)}`,
        )
        .join('\n')
      + '\n· 一个季度最多投一期，不能一次投满\n'
      + '· ⏳ 投满之后资格在**下一季的季初**才翻牌生效，当季还不能生产\n'
      + '· 研发费当期就付，属于综合费用，年底会压利润',
  },
  'quarter:14': {
    title: '处理不要的厂房',
    why: '不用的厂房可以处理掉，省下每年的租金或者换回一笔钱。',
    detail: (r) =>
      `· 自有厂房：按买价原价卖（${Object.values(r.factories).map((f) => `${f.label} ${W(f.sellPriceFen)}`).join(' / ')}），`
      + '不打折\n'
      + `· ⚠️ 但**钱不是马上到**：售价全额转成应收款，分 ${r.liquidation.factorySaleReceivableTerms} 期收\n`
      + '· 想立刻拿现金，得走「厂房抵押换现金」那一步 —— 那边打九折但当场到账\n'
      + '· 租的厂房：只能退租，本年已经付掉的租金不退\n'
      + '· 厂房里还有生产线的，先把线处置掉才能动厂房',
  },
  'quarter:15': {
    title: '开拓新市场 / 投 ISO 认证',
    why:
      '不同市场的订单价格不一样，但要先有那个市场的准入资格才能接单。'
      + '每年投一期，⏳ **投满之后年末换证，下一年才能用**。'
      + 'ISO 认证同理 —— 有些订单点名要求，没有就接不了。',
    detail: (r) =>
      `· 只能在**第 ${r.marketDevelopment.onlyInQuarter} 季**投，每年最多 ${r.marketDevelopment.maxPhasesPerYear} 期，`
      + `每期 ${W(r.marketDevelopment.costPerPhaseFen)}\n`
      + '· 各市场要投几期：'
      + Object.values(r.markets)
        .map((m) => (m.freeForLocalCompany ? `${m.label}免费` : `${m.label} ${m.phasesRequired} 期`))
        .join('、')
      + '\n· ISO 也在这一步投，每期 '
      + `${W(r.iso.costPerPhaseFen)}：`
      + Object.entries(r.iso.phasesRequired).map(([id, n]) => `${id} ${n} 期`).join('、')
      + '\n· ⏳ 投满之后**年末**才换成正式资格，**下一年**才能拿它接单\n'
      + '· 也就是说：想第 4 年接国际单，第 3 年（甚至更早）就得开始投',
  },
  'quarter:16': { did: '交这一季的管理费和厂房租金。这两笔不管你干不干活都要付。' },
  'quarter:17': {
    title: '卖库存换现金（会亏）',
    why:
      '应急通道。成品和原料能卖掉换钱，但⚠️ **只收得回料钱，加工费全亏**。'
      + '而且卖掉了就交不了货 —— 现金真的断了才用这一招。',
    detail: (r) =>
      `· 原料：${W(r.liquidation.sellMaterialUnitPriceFen)}/颗，**原价收回，不亏**\n`
      + '· 成品：只收得回料钱（'
      + Object.entries(r.liquidation.sellFinishedGoodsPriceFen).map(([id, p]) => `${id} ${W(p)}`).join(' / ')
      + '），⚠️ 加工费全亏掉\n'
      + '· 在制品（还在线上没做完的）不能卖\n'
      + '· ⚠️ 卖掉的成品就交不了货了 —— 手上还有单没交的时候要先算清楚，'
      + `违约要罚订单总价的 ${pct(r.penalties.orderDefaultRate)}\n`
      + '· 这一步整季随时能做',
  },
  'quarter:18': {
    title: '厂房抵押换现金（折得狠）',
    why: '应急通道。把自有厂房折价换成现金，当场到账。这一步之后厂房就不是你的了。',
    detail: (r) => {
      const one = (id: FactoryTypeId): string => {
        const f = r.factories[id];
        const fee = rateToWholeW(f.sellPriceFen, r.liquidation.factoryDiscountRate);
        return `${f.label} ${W(f.sellPriceFen)} → 到手 ${W(f.sellPriceFen - fee)}（贴息 ${W(fee)}）`;
      };
      return (
        `· 按售价扣掉 ${pct(r.liquidation.factoryDiscountRate)} 拿现金，**当场到账**：${one('large')}；${one('small')}\n`
        + '· 扣掉的那一笔算「贴息」，进财务费用\n'
        + '· ⚠️ 只有**自有**厂房能抵押，租的只能退租\n'
        + '· ⚠️ 厂房里还有生产线的不行 —— 先把线处置掉\n'
        + '· 不急着用钱的话，走「处理不要的厂房」原价卖更划算，只是要分期收\n'
        + '· 这一步整季随时能做'
      );
    },
  },
  'quarter:19': {
    title: '应收款提前变现（扣一笔）',
    why:
      '应急通道。还没到期的应收款可以提前拿到手，但要扣一笔手续费（贴息）。'
      + '货已经交了、钱还在路上、而这一季就要用钱 —— 那种时候用它。',
    detail: (r) => {
      const face = w(10);
      const fee = rateToWholeW(face, r.receivables.discountRate);
      return (
        `· 还没到期的应收款可以提前变现，扣 ${pct(r.receivables.discountRate)} 贴息\n`
        + `· 例：面值 ${W(face)} 提前拿，扣 ${W(fee)}，到手 ${W(face - fee)}\n`
        + `· ${r.receivables.allowPartialDiscount ? '可以只贴一部分，缺多少贴多少' : '只能整笔贴现'}\n`
        + '· 贴息进财务费用，年底压利润 —— 贴得多，利润表上「财务费用」那行就会很难看\n'
        + '· 这一步整季随时能做'
      );
    },
  },
  'quarter:20': { did: '本季收入合计。' },
  'quarter:21': { did: '本季支出合计。' },
  'quarter:22': { did: '季末对账：期初现金 + 本季收入 − 本季支出 = 期末现金。对得上就过。' },

  // ══════════════════════════════════════════════════════════════ 年末
  'yearEnd:1': { did: '没交出去的订单作废，按订单总价罚 20%。' },
  'yearEnd:2': { did: '每条生产线交一年设备维护费。⚠️ 不管这一年它有没有开过工。' },
  'yearEnd:3': { did: '自有生产线计提折旧。折旧不花现金，但它是实实在在的成本。' },
  'yearEnd:4': { did: '投满期数的市场准入和 ISO 资格换成正式的，明年就能用了。' },
  'yearEnd:5': {
    did: '结账：算这一年赚了多少、该交多少税，费用区清零收缴银行。结完账就能看复盘卡了。',
  },
};

export function guideOf(phase: string, step: number): StepGuide | undefined {
  return GUIDE[`${phase}:${step}`];
}
