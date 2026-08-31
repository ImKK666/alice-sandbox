// server/llm/prompt.ts —— 第五张登记表：**说给模型听的话**
//
// D8 的纪律是「中文只准出现在登记表里」。到 M7 之前有四张：
//
//   ① 界面文案   `web/i18n/`               —— 说给学生听
//   ② 规则词汇   `engine/structure.ts`     —— 科目名、费用格名
//   ③ 盘面词汇   `web/board/board-layout.ts` —— 94 个格位的名字
//   ④ 运维话     `server/text.ts`          —— 启动横幅、排障提示，说给Alice 老师和运维听
//
// 这是第五张：**说给模型听的话**。它是一类独立的中文，理由不是「多一个出口方便」：
//
//   · 它的读者不是人。判断它写得好不好的标准是**模型的命中率**，不是可读性
//   · 它会被反复调参（换个说法命中率就变），而文案表是**稳定**的东西
//   · 它必须能和 `rules` 里的真数字拼在一起 —— 塞进 `server/text.ts` 就得
//     把规则参数也拖进那张表，那才是真的把两类东西混在一起
//
// ---------------------------------------------------------------------------
// ★ 写 prompt 的第一条规矩：**规则数字一律从 `rules` 里取**
//
// 与 `web/i18n/guide.ts` 的 `detail()` 同一条纪律。把「年息 5%」写死在 prompt 里，
// 讲师控台一改配置，模型就在按一套**不存在的规则**做决策 —— 而且不会报错，
// 只会表现为「AI 突然变笨了」。
//
// ---------------------------------------------------------------------------
// ⚠️ 第二条规矩：**prompt 里不许出现学生填的任何自由文本**（M7 验收第 7 条）
//
// 队名是学生自己输入的，很可能是真名。所以观测送进来之前要脱敏成席位代号，
// 这件事由 `seat.ts` 的 `anonymize()` 负责，本文件只负责不去用那些字段。

import { FEN_PER_W } from '../../engine/money.ts';
import type { Rules } from '../../engine/rules.ts';

/** 给模型的性格。只进 prompt，**不进规则** —— 它改的是偏好，不是能做什么 */
export type Persona = 'cautious' | 'balanced' | 'aggressive';

export const P = {
  // ------------------------------------------------------ schema 字段说明
  //
  // 这些字符串会随 `responseSchema` 一起发出去，是模型理解字段含义的唯一来源。
  // 写得越具体，`llm_repaired` 的比例越低。
  schema: {
    longLoanW: '今年年初想借多少长期贷款，单位 W。不借填 0',
    targetLineCount: '今年想把生产线补到几条（含已经有的）',
    preferredLine: '新建生产线优先用哪一种',
    focusProducts: '今年主推哪些产品，按优先级从高到低排',
    developMarketOf: (none: string) => `今年第 4 季开拓哪个市场；不开拓就填 ${none}`,
    investIsoOf: (none: string) => `今年第 4 季投哪张 ISO；不投就填 ${none}`,
    adBudgetW: '今年订货会的广告总预算，单位 W',
    product: '产品',
    market: '市场',
    adsList: '广告投放表：想抢哪几个「市场 × 产品」格子，各投多少 W',
    adAmountW: '这一格投多少 W',
    qtyWeight: '数量权重。正数 = 偏好大单',
    termPenalty: '账期惩罚。正数 = 讨厌长账期',
    deadlineWeight: '交货期权重。正数 = 偏好交货期宽松的单',
    minUnitPriceW: '保底单价（W）。低于它的格子整格放弃',
    maxQty: '单张订单最多接几个',
    maxTotalQty: '本次订货会**总共**最多接几个 —— 量力而行，接多了年末全部违约',
    acceptUnqualifiedIso: '没有 ISO 资质时，要不要接点名要求 ISO 的单',
  },

  // ------------------------------------------------------ 角色与规则底稿
  role:
    '你在一场《企业经营模拟沙盘》里经营一家制造公司，和另外几家公司同场竞争。'
    + '你要做的是**战略决定**，具体的下料、投产、交货由系统按你的策略自动执行。',

  /**
   * 规则底稿。★ 每一个数都来自 `rules`，一个都没写死。
   *
   * 只写**影响战略**的那些：时间差、利率、罚则、产能。战术细节不写 ——
   * 模型不执行战术，写了只是占 token 并且增加它跑偏的机会。
   */
  rules: (r: Rules): string => {
    const W = (fen: number): string => `${Math.round(fen / FEN_PER_W)}W`;
    const pct = (rate: { readonly num: number; readonly den: number }): string =>
      `${(rate.num * 100) / rate.den}%`;
    const lines = Object.values(r.lines)
      .map(
        (l) =>
          `${l.label}（购置 ${W(l.purchaseCostFen)}，安装 ${l.installQuarters} 季，`
          + `生产 ${l.productionQuarters} 季/件，年维护 ${W(l.maintenancePerYearFen)}）`,
      )
      .join('；');
    const factories = Object.values(r.factories)
      .map((f) => `${f.label}（买 ${W(f.buyPriceFen)} / 年租 ${W(f.rentPerYearFen)}，${f.lineCapacity} 个线位）`)
      .join('；');
    const materials = Object.entries(r.materials)
      .map(([id, m]) => `${id} 提前期 ${m.leadTimeQuarters} 季`)
      .join('，');
    const dev = Object.entries(r.products)
      .map(([id, p]) => `${id} 需 ${p.devQuarters} 期`)
      .join('，');

    return [
      `全局：一局 ${r.global.years} 年，每年 ${r.global.quartersPerYear} 季；开局现金 ${W(r.global.initialCashFen)}。`,
      `排名比的是**所有者权益**，不是现金。`,
      `贷款：长贷年息 ${pct(r.loans.longTermRate)}、最长 ${r.loans.longTermMaxTermYears} 年、到期还本；`
      + `短贷年息 ${pct(r.loans.shortTermRate)}、${r.loans.shortTermTermQuarters} 季到期连本带息还。`
      + `两者共用额度 = 上年年末权益 × ${r.loans.creditLimitMultiplier} − 已借。`,
      `⏳ 时间差是这个游戏的核心：原料 ${materials}；产线 ${lines}；`
      + `研发 ${dev}（每季最多 1 期）；市场准入与 ISO 只能第 ${r.marketDevelopment.onlyInQuarter} 季投、`
      + `每年 ${r.marketDevelopment.maxPhasesPerYear} 期、**年末换证下一年才能用**。`,
      `厂房：${factories}。`,
      `⚠️ **违约**：订单过了最晚交货季还没交，订单作废、收入没了，还要按订单总价罚 `
      + `${pct(r.penalties.orderDefaultRate)}。`
      + `所以接单必须量力而行 —— 接得多而做不出来，比少接坏得多。`,
      `应收款账期 1~${r.receivables.termSlots} 季；提前贴现扣 ${pct(r.receivables.discountRate)}。`,
      `所得税 ${pct(r.tax.incomeTaxRate)}，亏损不交税。`,
    ].join('\n');
  },

  persona: {
    cautious: '你的风格是**保守**：现金安全第一，宁可少接单也不让现金断流，负债尽量低。',
    balanced: '你的风格是**均衡**：在产能、订单和现金之间求平衡，不赌单一路线。',
    aggressive: '你的风格是**激进**：敢借钱扩产能、敢抢高价市场，接受更高的违约与断流风险。',
  } satisfies { readonly [K in Persona]: string },

  // ------------------------------------------------------ 三个调用点的任务说明
  task: {
    planYear: (year: number, total: number) =>
      `现在是第 ${year} 年年初（共 ${total} 年）。请给出今年的年度规划。`
      + '⏳ 记住这一年做的投入，很多要到明年才见效 —— 越靠后的年份，长线投入越不划算。',
    bidTrial:
      '现在是订货会**第一轮（试探轮）**：这一轮的投放**不花钱**，只用来看别队想抢哪几格。'
      + '请给出你的试探投放和选单偏好。',
    bidReal:
      '现在是订货会**第二轮（正式轮）**：这一轮的钱**真的会扣**，而且选不到单也不退。'
      + '下面是试探轮的结果，据此调整。',
    review: (year: number, quarter: number) =>
      `现在是第 ${year} 年第 ${quarter} 季结束。回顾一下：本季的执行和年初规划有没有偏差，`
      + '接下来一季要不要调整。只给需要改的地方。',
  },

  /** 校验器的抱怨。它们会**原样发回给模型**做修复重试，所以是「说给模型听的话」 */
  problem: {
    notAnObject: '返回的不是一个 JSON 对象',
  },

  /** 修复重试：把校验器的抱怨原样发回去。**一次**，不无限重试 */
  repair: (problems: readonly string[]) =>
    `上一次的回答不能用：${problems.join('；')}。请严格按 schema 重新给一份，只输出 JSON。`,

  /** 观测里出现的席位代号说明 —— 队名已脱敏，模型看到的是 S1/S2 这类代号 */
  anonymityNote: '各家公司用代号表示（你自己是 SELF）。代号没有含义，不要据此推测任何东西。',
} as const;
