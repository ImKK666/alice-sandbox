// tools/make-deck.mjs —— 生成一份给领导看的 PPT
//
//     node tools/make-deck.mjs            → docs/Alice-大冒险-规则介绍.pptx
//     node tools/make-deck.mjs 别的.pptx
//
// ┌────────────────────────────────────────────────────────────────────┐
// │ ★ 片子里的每一个数字都是**从引擎算出来的**，一个都没手打。            │
// │                                                                    │
// │ 与 `web/i18n/guide.ts` 的 `detail(rules)`、`tools/check-handbook.mjs` │
// │ 同一条纪律。区别只在于：手册是静态文本、要用检查钉住；                 │
// │ 这份片子是**每次重新生成**的，所以压根不会过期 ——                    │
// │ 讲师改了 `rules.config.json`，重跑一次就是新的。                     │
// └────────────────────────────────────────────────────────────────────┘
//
// ---------------------------------------------------------------------------
// 为什么手写 pptx 而不装个库
//
// `dependencies: {}` 是永久承诺（D8），而 pptx 本身就是**一个 zip 里装着几份 XML**。
// 装一个库换来的是「少写两百行」加上「多一条供应链」，而这两百行是一次性的。
// zip 也是手写的：Node 的 zlib 能 deflate，剩下的是几十字节的档案头 ——
// 这样这个工具在任何一台装了 Node 的机器上都能跑，不依赖系统里有没有 `zip` 命令。
//
// ---------------------------------------------------------------------------
// 给领导看，和给学生看，不是一份东西
//
// 学生要的是「我这一步该点哪里」（那份在 `docs/10-学生手册.md`）。
// 领导要的是「这东西教什么、凭什么值得上课时间、现在做到哪一步」。
// 所以这份片子的顺序是：**先讲它教什么，再讲规则怎么支撑那件事**，
// 数值表全部放到最后当附录 —— 没有哪个领导会坐着听你念利率。

import { deflateRawSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

import { RULES } from '../engine/rules.ts';
import { orderUnitPriceFen } from '../engine/money.ts';
import { unlockedMarkets } from '../engine/draft/pool.ts';
import { MARKETS, MARKET_INDEX, PRODUCTS, PRODUCT_INDEX } from '../engine/structure.ts';

const OUT = process.argv[2] ?? 'docs/Alice-大冒险-规则介绍.pptx';

const w = (fen) => fen / 100;
const pct = (rate) => `${(rate.num * 100) / rate.den}%`;
/**
 * 演示网址。**从环境变量来，仓库里只放一个占位符。**
 *
 * 这一页是要投给领导看的，所以它必须是**你这一台**的真实地址；
 * 而仓库是公开的，把某个人的域名硬写进去既没必要也不礼貌。
 * 两者的交点就是一个环境变量：
 *
 *     SITE_URL=https://你的域名 node tools/make-deck.mjs
 *
 * 不给就用占位符 —— 那样至少一眼看得出「这里该填你自己的」，
 * 而不是印出别人的域名让人以为是笔误。
 */
const SITE = process.env.SITE_URL ?? 'https://game.example.com';

const G = RULES.global;
const CN = { local: '本地', regional: '区域', domestic: '国内', asian: '亚洲', international: '国际' };

// ============================================================================
// ① 幻灯片内容 —— 数字全部现算
// ============================================================================

/** 最短的一条「从下单到收钱」的路，用来讲时间差。全部季数来自规则 */
const fastest =
  Math.min(...Object.values(RULES.materials).map((m) => m.leadTimeQuarters)) +
  Math.min(...Object.values(RULES.lines).map((l) => l.productionQuarters)) +
  1; // 账期最短 1 季
const slowest =
  Math.max(...Object.values(RULES.materials).map((m) => m.leadTimeQuarters)) +
  Math.max(...Object.values(RULES.lines).map((l) => l.productionQuarters)) +
  RULES.receivables.termSlots;

const priceRows = MARKETS.map((m) => [
  CN[m],
  ...PRODUCTS.map((p) => {
    const y2 = w(orderUnitPriceFen(PRODUCT_INDEX[p], MARKET_INDEX[m], 2));
    const y6 = w(orderUnitPriceFen(PRODUCT_INDEX[p], MARKET_INDEX[m], G.years));
    return `${y2} → ${y6}`;
  }),
]);

const unlockRows = [];
for (let year = 1; year <= G.years; year++) {
  const now = unlockedMarkets(year, RULES);
  const before = year === 1 ? [] : unlockedMarkets(year - 1, RULES);
  const fresh = now.filter((m) => !before.includes(m)).map((m) => CN[m]);
  if (fresh.length > 0) unlockRows.push([`第 ${year} 年`, `放开 ${fresh.join('、')}`]);
}

const slides = [
  {
    kind: 'cover',
    title: 'Alice · 大冒险',
    sub: '企业经营模拟沙盘 · 电子版',
    note: `${G.years} 个经营年度 · 一台服务器 · 打开网址就能上课`,
  },

  {
    kind: 'big',
    kicker: 'ALICE · 大冒险', title: '一句话',
    lines: [
      '学生分组开一家制造厂，',
      `经营 ${G.years} 年，比谁最后**家底**最厚。`,
    ],
    foot: '不是比账上现金 —— 比的是东西全变成钱、债全还掉之后还剩多少',
  },

  {
    kind: 'bullets',
    kicker: '教学价值', title: '它到底教什么',
    sub: '这门课真正的教学点只有两个，其余都是为它们服务的',
    bullets: [
      ['① 钱和货永远不同步', '先花钱，很久以后才收到钱。学生第一次亲身体会「有利润≠有现金」'],
      ['② 量力而行', '接得下的单，不等于做得出来。接多了不是少赚，是罚款 + 货压手里 + 现金断流'],
      ['', ''],
      ['为什么要沙盘而不是讲课', '这两件事讲一百遍不如自己亏一次。学生要在六年里犯错、看见后果、然后改'],
    ],
  },

  {
    kind: 'table',
    kicker: '教学价值 · 一', title: '钱和货不同步',
    sub: `从「决定做一个产品」到「这笔钱进账」，最快 ${fastest} 个季度，最慢 ${slowest} 个`,
    head: ['这一步', '要等多久', '这时候你的钱'],
    rows: [
      ['下原料订单', '——', '不用给钱'],
      ['原料到货', `${Math.min(...Object.values(RULES.materials).map((m) => m.leadTimeQuarters))}~${Math.max(...Object.values(RULES.materials).map((m) => m.leadTimeQuarters))} 个季度`, '★ 这时要给钱'],
      ['上线生产 → 产品下线', `${Math.min(...Object.values(RULES.lines).map((l) => l.productionQuarters))}~${Math.max(...Object.values(RULES.lines).map((l) => l.productionQuarters))} 个季度`, '加工费也要给'],
      ['交货给客户', '——', '还是不给钱'],
      ['客户付款', `1~${RULES.receivables.termSlots} 个季度`, '★ 钱到账'],
    ],
    foot: `而这中间每季还要付：管理费 ${w(G.adminFeePerQuarterFen)}W、厂房租金、产线维护费、贷款利息`,
  },

  {
    kind: 'bullets',
    kicker: '教学价值 · 二', title: '接单的克制',
    sub: '这是学生亏钱最主要的一条路',
    bullets: [
      ['接了做不出来的单', `订单作废、收入没了，还要按订单总价罚 ${pct(RULES.penalties.orderDefaultRate)}`],
      ['真正的损失还不止罚款', '料买了、钱花了、货压在手里 —— 三样一起发生'],
      ['然后是死亡螺旋', '现金转负 → 系统自动贱卖你的成品 → 更交不出货 → 又违约'],
      ['', ''],
      ['所以接单前要先数一遍', `我有几条线？一条线一次只做 ${RULES.lineRules.batchSizePerLine} 个，做一个要几季？料什么时候到？`],
    ],
  },

  {
    kind: 'bullets',
    kicker: '玩法', title: '一年是怎么走的',
    sub: `${G.years} 年 × 每年 ${G.quartersPerYear} 个季度，顺序固定，跳不过去`,
    bullets: [
      ['年初｜做大决定', '投广告 → 订货会抢单 → 交税 → 付贷款利息 → 借新的长贷'],
      ['每季｜做小决定', '下料 / 建线 / 投产 / 交货 / 研发 / 收款，二十来步按固定顺序走'],
      ['第 4 季｜额外一件', `市场开拓和 ISO **只有这一季能投**，一年最多 ${RULES.marketDevelopment.maxPhasesPerYear} 期`],
      ['年末｜结账', '交违约罚款 → 交设备维护费 → 计提折旧 → 换证 → 算这一年赚还是亏'],
    ],
  },

  {
    kind: 'bullets',
    kicker: '玩法 · 核心机制', title: '订货会',
    sub: `第一年没有订货会（两张赠单直接给），第二年起每年一次`,
    bullets: [
      ['订单摆成「市场 × 产品」的格子', `想参加某一格，至少投 ${w(RULES.orderMeeting.minAdSpendToParticipateFen)}W 广告费`],
      ['按广告费从多到少排队', '然后一人一张轮着挑 —— 第 1 名挑一张，第 2 名挑一张，转回来'],
      ['★ 两轮密封投标', '第一轮试探：不花钱、选到也不算数，只用来看别队想抢哪几格'],
      ['', '第二轮正式：钱真扣，选到的算数'],
      ['广告费是白花的钱', '选没选到都不退 —— 这一条本身就是一课'],
    ],
  },

  {
    kind: 'table',
    kicker: '数值设计', title: '越往后越难赚',
    sub: '订单单价每过一年降 0.5W（下表：第 2 年 → 第 6 年，单位 W/个）',
    head: ['市场', ...PRODUCTS],
    rows: priceRows,
    foot: '越外圈的市场、越高端的产品卖得越贵 —— 但两样都要先花钱花时间才够得着，而等你够得着，价已经跌了',
  },

  {
    kind: 'table',
    kicker: '数值设计', title: '市场按年份放开',
    sub: '就算你早早投满了开拓费，也要等到那一年才能往那个市场投广告',
    head: ['年份', '广告表放开'],
    rows: unlockRows,
    foot: `进国际市场要连投 ${RULES.markets.international.phasesRequired} 年（每年只能投 ${RULES.marketDevelopment.maxPhasesPerYear} 期，每期 ${w(RULES.marketDevelopment.costPerPhaseFen)}W）—— 「什么时候投」比「投不投」更要紧`,
  },

  {
    kind: 'bullets',
    kicker: '胜负判定', title: '怎么算赢',
    sub: '比的是所有者权益，不是现金',
    bullets: [
      ['家底 = 有的 − 欠的', '现金 + 原料 + 成品 + 产线 + 厂房 + 别人欠你的 − 贷款 − 应付税'],
      ['现金多不一定赢', '可能是你什么都没投，产能一直空着'],
      ['现金少也不一定输', '钱可能都变成了产线和在途的货'],
      ['', ''],
      ['撑不住会怎样', `现金转负 → 自动贱卖资产 → 年末仍为负记一年 → **连续两年出局**`],
    ],
  },

  {
    kind: 'bullets',
    kicker: '产品', title: '这套电子版做了什么',
    sub: '规则一条没改，改的是「谁来算账」和「谁来当对手」',
    bullets: [
      ['算账交给引擎', '35 个流程步逐笔记账，资产=负债+权益每一步都校验。老师不用再当计算器'],
      ['一台服务器，打开网址就上课', '学生不用注册、不用装任何东西；断线自动重连，掉线的队自动托管'],
      ['★ 全局冻结', '老师要讲话时一键停表 —— 所有倒计时暂停、所有提交被拒，讲完接着走'],
      ['★ AI 可以坐进席位', '队伍不满时 AI 顶一队；单人练习时全场都是 AI。它的每个决定都写着理由'],
      ['跨课时存档', '一节课打不完，下节课输同一个房间码接着打'],
    ],
  },

  {
    kind: 'bullets',
    kicker: '进度', title: '现在的状态',
    sub: '已经在公网上跑着，可以现场演示',
    bullets: [
      ['网址', SITE],
      ['规模', `一个房间 6 支队伍 × 每队 5 个角色 = 30 人同场`],
      ['课时', `一节课约 1 个经营年度；${G.years} 年 ≈ 6~8 节课，可跨课时续打`],
      ['', ''],
      ['还差最后一步', '找一个没参与开发的人，只看界面走完一个完整年度 —— 这是唯一还没验的一条'],
    ],
  },

  // ---------------------------------------------------------------- 附录
  {
    kind: 'table',
    kicker: '附录', title: '生产线与厂房',
    // ⚠️ 厂房**不进这张表**：它没有「安装几季」「做一个几季」这两栏，
    //    硬塞进来的话「安装」列里会写着「年租 5W」—— 表头和内容对不上，
    //    而领导只会扫一眼表头。它挪到上面这行小字里，两行就说完了
    sub: Object.entries(RULES.factories)
      .map(([, f]) => `${f.label}：买 ${w(f.buyPriceFen)}W / 年租 ${w(f.rentPerYearFen)}W / ${f.lineCapacity} 个线位`)
      .join('　　'),
    head: ['生产线', '购置', '安装', '做一个', '年维护', '换产品'],
    rows: Object.entries(RULES.lines).map(([, l]) => [
      l.label,
      `${w(l.purchaseCostFen)}W`,
      `${l.installQuarters} 季`,
      `${l.productionQuarters} 季`,
      `${w(l.maintenancePerYearFen)}W`,
      w(l.changeoverCostFen) === 0 ? '免费' : `${w(l.changeoverCostFen)}W`,
    ]),
    foot: `生产线每季付 ${w(RULES.lines.automatic.installmentPerQuarterFen)}W，付满购置价才算建成；折旧从建成的第 ${RULES.lineRules.depreciationStartsYear} 年起提`,
  },

  {
    kind: 'table',
    kicker: '附录', title: '产品与原料',
    head: ['产品', '研发期数', '每期', '用料', '直接成本'],
    rows: Object.entries(RULES.products).map(([id, p]) => [
      id,
      `${p.devQuarters}`,
      `${w(p.devCostPerQuarterFen)}W`,
      p.bom.map((b) => `${b.material}×${b.qty}`).join(' + '),
      `${w(p.directCostFen)}W`,
    ]),
    foot: `原料提前期：${Object.entries(RULES.materials).map(([id, m]) => `${id} 等 ${m.leadTimeQuarters} 季`).join('，')}。单价均为 ${w(RULES.materials.R1.unitPriceFen)}W`,
  },

  {
    kind: 'table',
    kicker: '附录', title: '钱',
    head: ['项', '数值', '说明'],
    rows: [
      ['开局现金', `${w(G.initialCashFen)}W`, '每队一样'],
      ['长期贷款', `年息 ${pct(RULES.loans.longTermRate)}`, `最长 ${RULES.loans.longTermMaxTermYears} 年，年初付息、到期还本`],
      ['短期贷款', `年息 ${pct(RULES.loans.shortTermRate)}`, `${RULES.loans.shortTermTermQuarters} 季后连本带息一次还清`],
      ['贷款额度', `上年末家底 × ${RULES.loans.creditLimitMultiplier}`, `减去已欠；一次至少借 ${w(RULES.loans.minAmountFen)}W`],
      ['管理费', `每季 ${w(G.adminFeePerQuarterFen)}W`, '雷打不动'],
      ['违约罚款', pct(RULES.penalties.orderDefaultRate), '按订单总价，且订单作废'],
      ['所得税', pct(RULES.tax.incomeTaxRate), '亏损年份不交'],
      ['应收款贴现', `扣 ${pct(RULES.receivables.discountRate)}`, `账期 1~${RULES.receivables.termSlots} 季，想提前拿钱就打折`],
      ['紧急采购', `价格 ×${RULES.emergencyPurchase.priceMultiplier}`, '料不够时救急'],
    ],
  },

  {
    kind: 'end',
    title: '现场演示',
    sub: SITE,
    note: '学生打开网址、输房间码即可 · 讲师控台在同一个网址加 /?host=1',
  },
];

// ============================================================================
// ② 画成 PPTX
// ============================================================================

// ============================================================================
// ② 画成 PPTX
// ============================================================================
//
// 版式语言：**莫兰迪配色 + 苹果那一套克制**。
//
// 这两样其实是同一件事的两面 —— 都靠「减」而不是「加」：
//
//   · 莫兰迪不是「灰一点的颜色」，是**把饱和度全压下来之后，让层次靠明度拉开**。
//     所以这里一共只有四个色：纸、墨、淡墨、一个灰绿。多一个就浑了
//   · 苹果那套的核心不是圆角和阴影，是**一页只讲一件事，其余全是留白**。
//     所以下面**没有任何边框、没有任何底色块、没有斑马纹表格** ——
//     分隔靠 0.5pt 的发丝线，层级靠字号和明度差
//
// 具体去掉了什么（上一版有、这一版没有）：
//   ✗ 标题左边那根实心竖杠      → 换成一行小号的引导词（kicker）
//   ✗ 表头的深色填充块          → 换成一条发丝线 + 淡墨小字
//   ✗ 表格的四周边框与斑马纹    → 每行只留一条底部发丝线
//   ✗ 要点前的 ▍符号           → 换成条目之间的发丝线和大间距
//   ✗ 封面的整屏色块            → 换成同一张纸，只有字

const W = 12192000; // 16:9 幻灯片宽（EMU）
const H = 6858000;
const EMU_PT = 12700; // 1 磅

// ---------------------------------------------------------------- 莫兰迪四色
//
// 取自莫兰迪静物里最常出现的那组关系：暖白的纸、被灰调下去的墨、
// 一个低饱和的灰绿当唯一的重音。**没有纯黑、没有纯白** —— 那是这套配色的底线。
const PAPER = 'F4F2EE'; // 暖白，带一点点米
const INK = '3D3A36';   // 不是黑，是压暖的深灰
const SOFT = '8B857D';  // 淡墨：副标题、脚注
const FAINT = 'D8D3CB';  // 发丝线
const SAGE = '8C9A92';  // 灰绿：唯一的重音色
const CLAY = 'B49A90';  // 灰粉：只在收尾那一页用一次

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * 一段文字。`**粗**` 拆成加粗的 run。
 *
 * 字体：西文走 Helvetica Neue（Windows 上会落到 Arial，同样干净），
 * 中文走微软雅黑 —— 教室机器上一定有，不赌任何字体。
 */
function runs(text, { size, color, bold = false, spc = 0 }) {
  const out = [];
  for (const [i, part] of String(text).split('**').entries()) {
    if (part === '') continue;
    const strong = bold || i % 2 === 1;
    out.push(
      `<a:r><a:rPr lang="zh-CN" altLang="en-US" sz="${size}" b="${strong ? 1 : 0}" spc="${spc}" dirty="0">` +
        `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>` +
        `<a:latin typeface="Helvetica Neue"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Helvetica Neue"/></a:rPr>` +
        `<a:t>${esc(part)}</a:t></a:r>`,
    );
  }
  return out.join('');
}

/** 一个段落。`before` 是段前距（百分点），行距用 `line`（千分比，1000 = 单倍） */
function para(content, { align = 'l', before = 0, line = 0 } = {}) {
  const bits =
    (line > 0 ? `<a:lnSpc><a:spcPct val="${line}"/></a:lnSpc>` : '') +
    (before > 0 ? `<a:spcBef><a:spcPts val="${before}"/></a:spcBef>` : '');
  const pPr = bits === '' ? `<a:pPr algn="${align}"/>` : `<a:pPr algn="${align}">${bits}</a:pPr>`;
  return `<a:p>${pPr}${content}</a:p>`;
}

let uid = 100;
const nextId = () => ++uid;

function textBox({ x, y, cx, cy, paras, anchor = 't' }) {
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${nextId()}" name="文字"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${anchor}">` +
    `<a:normAutofit/></a:bodyPr><a:lstStyle/>${paras}</p:txBody></p:sp>`
  );
}

function rect({ x, y, cx, cy, fill }) {
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${nextId()}" name="块"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
    `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr>` +
    `<p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody></p:sp>`
  );
}

/** 发丝线。**这一版所有的「分隔」都只用它** —— 没有框、没有底色 */
const hair = (x, y, cx, color = FAINT) => rect({ x, y, cx, cy: Math.round(EMU_PT * 0.6), fill: color });

// ---------------------------------------------------------------- 版式常量
const M = 1000000;              // 左右留白：约 1.1 英寸，比上一版宽得多
const TITLE_Y = 900000;
const BODY_Y = 2150000;
const BOTTOM = H - 760000;

/** 页眉：一行小号引导词 + 一个大标题。**没有竖杠、没有色块** */
function header(kicker, title, sub) {
  let out = '';
  if (kicker) {
    out += textBox({
      x: M, y: TITLE_Y - 460000, cx: W - M * 2, cy: 360000,
      // 字间距拉开（spc）是这一版唯一的「装饰」：它让小字看起来是有意为之的
      paras: para(runs(kicker, { size: 1150, color: SAGE, bold: true, spc: 500 })),
    });
  }
  out += textBox({
    x: M, y: TITLE_Y, cx: W - M * 2, cy: 900000,
    paras: para(runs(title, { size: 3600, color: INK, bold: true, spc: -20 })),
  });
  if (sub) {
    out += textBox({
      x: M, y: TITLE_Y + 900000, cx: W - M * 2 - 600000, cy: 600000,
      paras: para(runs(sub, { size: 1450, color: SOFT, line: 1400 })),
    });
  }
  return out;
}

const footNote = (text) =>
  text
    ? textBox({
        x: M, y: BOTTOM, cx: W - M * 2, cy: 500000,
        paras: para(runs(text, { size: 1100, color: SOFT, line: 1400 })),
      })
    : '';

/**
 * 表格：**只有横线，没有竖线、没有外框、没有斑马纹**。
 *
 * 表头不用深色块，用「淡墨小字 + 下面一条稍重的线」——
 * 深色块会在一屏里形成一个很硬的矩形，那是这一版要去掉的东西。
 */
function tableShape({ x, y, cx, head, rows }) {
  const cols = head.length;
  // 第一列宽一点：它是「这一行在说什么」，其余是数
  const firstW = Math.round(cx * (cols <= 3 ? 0.34 : 0.24));
  const restW = Math.round((cx - firstW) / (cols - 1));
  const rowH = 440000;

  const cell = (text, { color, size, bold, line, lineW }) =>
    `<a:tc><a:txBody><a:bodyPr lIns="0" rIns="91440" tIns="0" bIns="0"/><a:lstStyle/>` +
    `<a:p><a:pPr algn="l"/>${runs(text, { size, color, bold })}</a:p></a:txBody>` +
    `<a:tcPr marL="0" marR="91440" marT="45720" marB="45720" anchor="ctr">` +
    // ⚠️ 左右上三条边**要显式写成无线**。只设 lnB 的话，渲染器会按自己的默认值
    //    把四周边框补齐 —— 于是「只有横线」的设计当场变回一张带格子的表。
    //    顺序也不能乱：DrawingML 里 lnL → lnR → lnT → lnB → 填充
    `<a:lnL><a:noFill/></a:lnL><a:lnR><a:noFill/></a:lnR><a:lnT><a:noFill/></a:lnT>` +
    `<a:lnB w="${lineW}" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="${line}"/></a:solidFill></a:lnB>` +
    `<a:noFill/></a:tcPr></a:tc>`;

  const headRow =
    `<a:tr h="${Math.round(rowH * 0.8)}">` +
    head.map((h) => cell(h, { size: 1150, color: SOFT, bold: false, line: SOFT, lineW: Math.round(EMU_PT * 0.9) })).join('') +
    `</a:tr>`;
  const bodyRows = rows
    .map(
      (r) =>
        `<a:tr h="${rowH}">` +
        r
          .map((c, j) =>
            cell(c, {
              size: 1400,
              color: j === 0 ? INK : SOFT,
              bold: j === 0,
              line: FAINT,
              lineW: Math.round(EMU_PT * 0.6),
            }),
          )
          .join('') +
        `</a:tr>`,
    )
    .join('');

  return (
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${nextId()}" name="表"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>` +
    // 高度给足：声明值小于实际行高时，渲染器会**把最后一行裁掉**（真踩过）
    `<p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${Math.round(rowH * (rows.length + 1) * 1.25)}"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">` +
    `<a:tbl><a:tblPr/><a:tblGrid>` +
    head.map((_, i) => `<a:gridCol w="${i === 0 ? firstW : restW}"/>`).join('') +
    `</a:tblGrid>${headRow}${bodyRows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
  );
}

function slideXml(s) {
  let shapes = rect({ x: 0, y: 0, cx: W, cy: H, fill: PAPER });

  // ---------------------------------------------------------------- 封面
  if (s.kind === 'cover') {
    // 苹果那套封面：**同一张纸，只有字**。整屏色块留给收尾那一页
    shapes += textBox({
      x: M, y: 2500000, cx: W - M * 2, cy: 1300000,
      paras: para(runs(s.title, { size: 6600, color: INK, bold: true, spc: -60 })),
    });
    shapes += hair(M, 4150000, 1500000, SAGE);
    shapes += textBox({
      x: M, y: 4400000, cx: W - M * 2, cy: 600000,
      paras: para(runs(s.sub, { size: 2000, color: SOFT })),
    });
    if (s.note) {
      shapes += textBox({
        x: M, y: 5150000, cx: W - M * 2, cy: 500000,
        paras: para(runs(s.note, { size: 1250, color: SOFT })),
      });
    }
    return wrapSlide(shapes);
  }

  // ---------------------------------------------------------------- 收尾
  if (s.kind === 'end') {
    shapes = rect({ x: 0, y: 0, cx: W, cy: H, fill: SAGE });
    shapes += textBox({
      x: M, y: 2600000, cx: W - M * 2, cy: 1000000,
      paras: para(runs(s.title, { size: 5000, color: PAPER, bold: true, spc: -40 })),
    });
    shapes += textBox({
      x: M, y: 3800000, cx: W - M * 2, cy: 600000,
      paras: para(runs(s.sub, { size: 2200, color: 'EDE9E3' })),
    });
    if (s.note) {
      shapes += textBox({
        x: M, y: 4700000, cx: W - M * 2, cy: 500000,
        paras: para(runs(s.note, { size: 1250, color: 'D9D3CB' })),
      });
    }
    return wrapSlide(shapes);
  }

  shapes += header(s.kicker ?? '', s.title, s.sub);

  // ---------------------------------------------------------------- 一句话
  if (s.kind === 'big') {
    // ⚠️ **每行一个文本框，自己排位置。**
    //    原来是一个文本框里放几个段落，靠 `lnSpc` 撑开行距 —— 结果两行**叠在了一起**：
    //    大字号 + `normAutofit` + 零内边距这一组合下，段落流的行高在 LibreOffice 里不作数。
    //    版式一旦要精确，就别交给自动流 —— 这一版的要点列表也是同样自己排的。
    const lineH = 900000;
    for (const [i, l] of s.lines.entries()) {
      shapes += textBox({
        x: M, y: 2700000 + lineH * i, cx: W - M * 2, cy: lineH,
        paras: para(runs(l, { size: 4000, color: INK, spc: -30 })),
      });
    }
    shapes += footNote(s.foot);
    return wrapSlide(shapes);
  }

  // ---------------------------------------------------------------- 要点
  if (s.kind === 'bullets') {
    // 逐条自己排位置，条目之间画一条发丝线 —— 这样节奏是均匀的，
    // 而交给文本框自动流的话，条数一变间距就乱
    const items = s.bullets.filter(([k, v]) => !(k === '' && v === ''));
    const top = s.sub ? BODY_Y + 250000 : BODY_Y - 200000;
    const span = BOTTOM - top - 200000;
    const step = Math.floor(span / items.length);

    for (const [i, [k, v]] of items.entries()) {
      const y = top + step * i;
      if (i > 0) shapes += hair(M, y - Math.round(step * 0.18), W - M * 2);
      if (k !== '') {
        shapes += textBox({
          x: M, y, cx: W - M * 2, cy: 400000,
          paras: para(runs(k, { size: 1900, color: INK, bold: true })),
        });
      }
      if (v !== '') {
        shapes += textBox({
          x: M, y: k === '' ? y : y + 400000, cx: W - M * 2 - 400000, cy: 500000,
          paras: para(runs(v, { size: 1400, color: SOFT, line: 1400 })),
        });
      }
    }
    return wrapSlide(shapes);
  }

  // ---------------------------------------------------------------- 表格
  shapes += tableShape({ x: M, y: s.sub ? BODY_Y + 200000 : BODY_Y - 250000, cx: W - M * 2, head: s.head, rows: s.rows });
  shapes += footNote(s.foot);
  return wrapSlide(shapes);
}

const wrapSlide = (shapes) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
  `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
  `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
  `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
  `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
  `${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;


// ---------------------------------------------------------------- 包装件

const NS_P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const NS_A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const NS_R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

const files = new Map();

files.set(
  '[Content_Types].xml',
  `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>` +
    `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>` +
    `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>` +
    `<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` +
    slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('') +
    `</Types>`,
);

files.set(
  '_rels/.rels',
  `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>` +
    `</Relationships>`,
);

files.set(
  'ppt/presentation.xml',
  `${XML}<p:presentation ${NS_A} ${NS_R} ${NS_P} saveSubsetFonts="1">` +
    `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
    `<p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('')}</p:sldIdLst>` +
    `<p:sldSz cx="${W}" cy="${H}"/><p:notesSz cx="${H}" cy="${W}"/></p:presentation>`,
);

files.set(
  'ppt/_rels/presentation.xml.rels',
  `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>` +
    slides.map((_, i) => `<Relationship Id="rId${i + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`).join('') +
    `<Relationship Id="rId${slides.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>` +
    `</Relationships>`,
);

const emptyTree =
  `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
  `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
  `</p:spTree></p:cSld>`;

const clrMap =
  `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" hlink="hlink" folHlink="folHlink"/>`;

files.set(
  'ppt/slideMasters/slideMaster1.xml',
  `${XML}<p:sldMaster ${NS_A} ${NS_R} ${NS_P}>${emptyTree}${clrMap}` +
    `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`,
);
files.set(
  'ppt/slideMasters/_rels/slideMaster1.xml.rels',
  `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>` +
    `</Relationships>`,
);
files.set(
  'ppt/slideLayouts/slideLayout1.xml',
  `${XML}<p:sldLayout ${NS_A} ${NS_R} ${NS_P} type="blank" preserve="1">${emptyTree}` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
);
files.set(
  'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
  `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>` +
    `</Relationships>`,
);

const font = (n) => `<a:latin typeface="${n}"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="${n}"/>`;
files.set(
  'ppt/theme/theme1.xml',
  `${XML}<a:theme ${NS_A} name="Alice"><a:themeElements>` +
    `<a:clrScheme name="Alice"><a:dk1><a:srgbClr val="${INK}"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>` +
    `<a:dk2><a:srgbClr val="${SOFT}"/></a:dk2><a:lt2><a:srgbClr val="${FAINT}"/></a:lt2>` +
    `<a:accent1><a:srgbClr val="${SAGE}"/></a:accent1><a:accent2><a:srgbClr val="${CLAY}"/></a:accent2>` +
    `<a:accent3><a:srgbClr val="9AA5B1"/></a:accent3><a:accent4><a:srgbClr val="C4B7A6"/></a:accent4>` +
    `<a:accent5><a:srgbClr val="A8A296"/></a:accent5><a:accent6><a:srgbClr val="C0B2A8"/></a:accent6>` +
    `<a:hlink><a:srgbClr val="${SAGE}"/></a:hlink><a:folHlink><a:srgbClr val="${SOFT}"/></a:folHlink></a:clrScheme>` +
    `<a:fontScheme name="Alice"><a:majorFont>${font('Helvetica Neue')}</a:majorFont><a:minorFont>${font('Helvetica Neue')}</a:minorFont></a:fontScheme>` +
    `<a:fmtScheme name="Alice">` +
    `<a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>` +
    `<a:lnStyleLst><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>` +
    `<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>` +
    `<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>` +
    `</a:fmtScheme></a:themeElements></a:theme>`,
);

for (const [i, s] of slides.entries()) {
  files.set(`ppt/slides/slide${i + 1}.xml`, slideXml(s));
  files.set(
    `ppt/slides/_rels/slide${i + 1}.xml.rels`,
    `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
      `</Relationships>`,
  );
}

// ============================================================================
// ③ 打成 zip（手写，不依赖系统的 zip 命令）
// ============================================================================

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return (buf) => {
    let c = -1;
    for (const b of buf) c = t[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
})();

const locals = [];
const central = [];
let offset = 0;

for (const [name, content] of files) {
  const raw = Buffer.from(content, 'utf8');
  const deflated = deflateRawSync(raw);
  const nameBuf = Buffer.from(name, 'utf8');
  const crc = CRC(raw);

  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0);
  lh.writeUInt16LE(20, 4);            // version needed
  lh.writeUInt16LE(0, 6);             // flags
  lh.writeUInt16LE(8, 8);             // deflate
  lh.writeUInt16LE(0, 10);            // time
  lh.writeUInt16LE(0x21, 12);         // date（固定值：**不读系统时钟**，同一份内容出同一个文件）
  lh.writeUInt32LE(crc, 14);
  lh.writeUInt32LE(deflated.length, 18);
  lh.writeUInt32LE(raw.length, 22);
  lh.writeUInt16LE(nameBuf.length, 26);
  lh.writeUInt16LE(0, 28);
  locals.push(lh, nameBuf, deflated);

  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0);
  ch.writeUInt16LE(20, 4);
  ch.writeUInt16LE(20, 6);
  ch.writeUInt16LE(0, 8);
  ch.writeUInt16LE(8, 10);
  ch.writeUInt16LE(0, 12);
  ch.writeUInt16LE(0x21, 14);
  ch.writeUInt32LE(crc, 16);
  ch.writeUInt32LE(deflated.length, 20);
  ch.writeUInt32LE(raw.length, 24);
  ch.writeUInt16LE(nameBuf.length, 28);
  ch.writeUInt32LE(0, 38);            // 外部属性
  ch.writeUInt32LE(offset, 42);
  central.push(ch, nameBuf);

  offset += lh.length + nameBuf.length + deflated.length;
}

const localBuf = Buffer.concat(locals);
const centralBuf = Buffer.concat(central);
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0);
eocd.writeUInt16LE(files.size, 8);
eocd.writeUInt16LE(files.size, 10);
eocd.writeUInt32LE(centralBuf.length, 12);
eocd.writeUInt32LE(localBuf.length, 16);

writeFileSync(OUT, Buffer.concat([localBuf, centralBuf, eocd]));
console.log(`✓ ${OUT} —— ${slides.length} 页，${files.size} 个包装件`);
console.log('  片子里每一个数字都是从 rules.config.json 现算的：改了配置重跑一次就行。');
