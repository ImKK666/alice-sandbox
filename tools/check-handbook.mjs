// tools/check-handbook.mjs —— 学生手册上的数字必须和引擎里的一致
//
// ┌────────────────────────────────────────────────────────────────────┐
// │ 一份印出来发给学生的规则纸，最坏的失效方式不是写错，是**过期**：      │
// │ 讲师在控台改了一个参数，游戏里立刻生效，而学生手上那张纸还是旧的 ——   │
// │ 他照着算，算完发现对不上账，然后开始怀疑自己。                       │
// │ 而这件事**不会报任何错**。                                          │
// └────────────────────────────────────────────────────────────────────┘
//
// 所以这里不是「检查文档写得对不对」，是**把文档里的每一个关键数字
// 重新从 `rules.config.json` 算一遍，再回到文档里找**。找不到就红。
//
// 与 `web/i18n/guide.ts` 的 `detail(rules)` 是同一条纪律的两种形态：
// 界面上的说明是**函数**（跟着配置走），纸面上的说明是**静态文本**（跟不了），
// 那就用一条检查把它钉在配置上。
//
// ⚠️ 只钉**数字**，不钉写法。想改一句话的说法随便改，
//    只要那个数还在那一行里就行 —— 所以下面比对的是「整行」而不是「整段」。

import { readFileSync } from 'node:fs';
import { RULES } from '../engine/rules.ts';
import { orderUnitPriceFen } from '../engine/money.ts';
import { unlockedMarkets } from '../engine/draft/pool.ts';
import { MARKET_INDEX, PRODUCTS, PRODUCT_INDEX } from '../engine/structure.ts';

const DOC = 'docs/10-学生手册.md';
const text = readFileSync(DOC, 'utf8');

const w = (fen) => fen / 100;
const pct = (rate) => `${(rate.num * 100) / rate.den}%`;
const g = RULES.global;

/** [这一条在讲什么, 从引擎算出来、必须原样出现在手册里的片段] */
const MUST = [
  ['开局现金', `**现金 ${w(g.initialCashFen)}W**`],
  ['局长', `六年`],
  ['管理费', `**管理费**：每季 ${w(g.adminFeePerQuarterFen)}W`],

  // 厂房：整行比对
  ['大厂房那一行', `| 大厂房 | ${w(RULES.factories.large.buyPriceFen)}W | ${w(RULES.factories.large.rentPerYearFen)}W | ${RULES.factories.large.lineCapacity} |`],
  ['小厂房那一行', `| 小厂房 | ${w(RULES.factories.small.buyPriceFen)}W | ${w(RULES.factories.small.rentPerYearFen)}W | ${RULES.factories.small.lineCapacity} |`],

  // 生产线：整行比对（购置价 / 安装季 / 生产季 / 维护费）
  ['手工线那一行', `| 超级手工线 | ${w(RULES.lines.manual.purchaseCostFen)}W | **${RULES.lines.manual.installQuarters}（当季能用）** | **${RULES.lines.manual.productionQuarters}** | ${w(RULES.lines.manual.maintenancePerYearFen)}W |`],
  ['自动线那一行', `| 自动线 | ${w(RULES.lines.automatic.purchaseCostFen)}W | ${RULES.lines.automatic.installQuarters} | ${RULES.lines.automatic.productionQuarters} | ${w(RULES.lines.automatic.maintenancePerYearFen)}W | ${w(RULES.lines.automatic.changeoverCostFen)}W |`],
  ['柔性线那一行', `| 柔性线 | ${w(RULES.lines.flexible.purchaseCostFen)}W | ${RULES.lines.flexible.installQuarters} | ${RULES.lines.flexible.productionQuarters} | ${w(RULES.lines.flexible.maintenancePerYearFen)}W |`],
  ['租赁线那一行', `| 租赁线 | **${w(RULES.lines.leased.purchaseCostFen)}** | ${RULES.lines.leased.installQuarters} | ${RULES.lines.leased.productionQuarters} | **${w(RULES.lines.leased.maintenancePerYearFen)}W** |`],
  ['每期付多少', `每季付 ${w(RULES.lines.automatic.installmentPerQuarterFen)}W，付满购置价就算建成`],
  ['一次只做几个', `一条线一次只做 ${RULES.lineRules.batchSizePerLine} 个`],
  ['折旧', `建成的第${RULES.lineRules.depreciationStartsYear === 2 ? '二' : RULES.lineRules.depreciationStartsYear}年**才开始提，提 ${RULES.lines.automatic.depreciationYears} 年`],

  // 产品与原料
  ...Object.entries(RULES.products).map(([id, p]) => [
    `产品 ${id} 那一行`,
    `| ${id} | ${p.devQuarters} | ${w(p.devCostPerQuarterFen)}W | ${p.bom.map((b) => `${b.material} × ${b.qty}`).join(' + ')} | ${w(p.directCostFen)}W |`,
  ]),
  ...Object.entries(RULES.materials).map(([id, m]) => [
    `原料 ${id} 那一行`,
    `| ${id} | ${w(m.unitPriceFen)}W | ${m.leadTimeQuarters === 1 ? '1' : `**${m.leadTimeQuarters}**`} |`,
  ]),

  // 市场 / ISO
  ['市场开拓每期', `每期 **${w(RULES.marketDevelopment.costPerPhaseFen)}W**`],
  ['只能第几季投', `只有第 ${RULES.marketDevelopment.onlyInQuarter} 季能投，而且一年只能投 ${RULES.marketDevelopment.maxPhasesPerYear} 期`],
  ['国际要几年', `最少要花 **${RULES.markets.international.phasesRequired} 年**`],
  ['ISO9000', `| ISO 9000 | ${RULES.iso.phasesRequired.ISO9000} |`],
  ['ISO14000', `| ISO 14000 | ${RULES.iso.phasesRequired.ISO14000} |`],

  // 钱
  ['长贷', `| 长期贷款 | **${pct(RULES.loans.longTermRate)}** | 最长 ${RULES.loans.longTermMaxTermYears} 年`],
  ['短贷', `| 短期贷款 | **${pct(RULES.loans.shortTermRate)}** | **${RULES.loans.shortTermTermQuarters} 个季度后**`],
  ['起借额', `一次至少借 ${w(RULES.loans.minAmountFen)}W`],
  ['额度倍数', `× ${RULES.loans.creditLimitMultiplier} − 已经欠着的`],
  ['违约罚率', `还要按订单总价罚 ${pct(RULES.penalties.orderDefaultRate)}`],
  ['所得税', `**所得税**：${pct(RULES.tax.incomeTaxRate)}`],
  ['贴现率', `扣 ${pct(RULES.receivables.discountRate)}`],
  ['紧急采购', `价格翻倍`],
  ['参选门槛', `至少投 ${w(RULES.orderMeeting.minAdSpendToParticipateFen)}W 广告费`],

  // 清算梯度
  ['清算卖料', `原料**按 ${w(RULES.liquidation.sellMaterialUnitPriceFen)}W 一颗卖掉`],
  ['清算卖成品', `P1=${w(RULES.liquidation.sellFinishedGoodsPriceFen.P1)}W / P2=${w(RULES.liquidation.sellFinishedGoodsPriceFen.P2)}W / P3=${w(RULES.liquidation.sellFinishedGoodsPriceFen.P3)}W / P4=${w(RULES.liquidation.sellFinishedGoodsPriceFen.P4)}W`],

  // 赠单
  ...RULES.initialOrders.map((o, i) => [
    `赠单 ${i + 1} 那一行`,
    `| ${o.product} | ${o.qty} | ${w(o.totalPriceFen)}W | ${o.paymentTermQuarters} 季 | 第 ${o.deliveryDeadlineQuarter} 季 |`,
  ]),
];

// 单价表：五行，每行四个「第2年→第6年」
//
// ⚠️ 序号**从引擎 import**，不在这里重写一份。
//    第一版我照着印象写了 `{ local: 1, regional: 2, ... }`，整张单价表全错一档 ——
//    一个「专门用来防止数字被抄第二遍」的检查器，自己把数字抄了第二遍。
//    这条检查抓到的第一个 bug 就是它自己。
const MARKET_CN = { local: '本地', regional: '区域', domestic: '国内', asian: '亚洲', international: '国际' };
for (const [id, cn] of Object.entries(MARKET_CN)) {
  const cells = PRODUCTS.map((p) => {
    const y2 = w(orderUnitPriceFen(PRODUCT_INDEX[p], MARKET_INDEX[id], 2));
    const y6 = w(orderUnitPriceFen(PRODUCT_INDEX[p], MARKET_INDEX[id], g.years));
    return `${y2} → ${y6}`;
  });
  MUST.push([`单价表 ${cn} 那一行`, `| ${cn} | ${cells.join(' | ')} |`]);
}

// 广告解锁：第 2~5 年各放开了什么
for (let year = 2; year <= 5; year++) {
  const now = unlockedMarkets(year, RULES);
  const before = unlockedMarkets(year - 1, RULES);
  const fresh = now.filter((m) => !before.includes(m)).map((m) => MARKET_CN[m]);
  if (fresh.length === 0) continue;
  const row = year === 2
    ? `| 第 2 年 | ${fresh.join('、')} |`
    : `| 第 ${year} 年 | + ${fresh.join('、')} |`;
  MUST.push([`广告解锁 第 ${year} 年`, row]);
}

// ============================================================================

const missing = MUST.filter(([, snippet]) => !text.includes(snippet));

if (missing.length > 0) {
  console.error(`✗ ${DOC} 里这些数字与引擎对不上（或者那一行被改动过）：`);
  for (const [what, snippet] of missing) {
    console.error(`    ${what}`);
    console.error(`      引擎算出来应该是：${snippet}`);
  }
  console.error('');
  console.error('  学生手上那张纸一旦和游戏里的数对不上，他照着算、算不平，然后开始怀疑自己。');
  console.error('  改了 rules.config.json 就要同步改这份手册 —— 这条检查就是为了让你想不起来的时候它提醒你。');
  process.exit(1);
}

console.log(`✓ 学生手册的 ${MUST.length} 个数字与引擎一致`);
