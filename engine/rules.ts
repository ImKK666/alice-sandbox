// engine/rules.ts —— 「参数」层：把 docs/data/rules.config.json 编译成引擎内部形状
//
// 本文件**只读、无逻辑**。它做三件事：
//   ① W → 分（乘 100，全整数）
//   ② 小数利率 → 整数分子/分母（money.toRate，唯一让小数进来又立刻消灭它的地方）
//   ③ 装载时自检 —— 配置被改坏时当场抛错，而不是等到第三年报表对不平
//
// 用 import attributes 读 JSON 而不是 node:fs，这样同一份代码在浏览器和 Node 两端都能跑
// （D8：引擎层禁止 import 任何 node: 前缀模块）。

import rawConfig from '../docs/data/rules.config.json' with { type: 'json' };
import { toRate, w, type Rate } from './money.ts';
import { MARKETS, MATERIALS, PRODUCTS } from './structure.ts';
import type {
  FactoryTypeId,
  IsoId,
  LineTypeId,
  MarketId,
  MaterialId,
  Order,
  ProductId,
} from './types.ts';

// ============================================================================
// 编译后的形状
// ============================================================================

export type ProductRule = {
  readonly devCostPerQuarterFen: number;
  readonly devTotalFen: number;
  readonly devQuarters: number;
  readonly processingFeeFen: number;
  /** 直接成本 = 原料成本 + 加工费。在制品与产成品都按这个价计（D7 认知点 4） */
  readonly directCostFen: number;
  /** 物料清单：每个成品要几颗什么料 */
  readonly bom: readonly { readonly material: MaterialId; readonly qty: number }[];
};

export type MaterialRule = {
  readonly unitPriceFen: number;
  /** 提前期。R1/R2 = 1 季（示范局验证），R3/R4 = 2 季（盘面有「在途」格） */
  readonly leadTimeQuarters: number;
  readonly hasTransitSlot: boolean;
};

export type LineRule = {
  readonly label: string;
  readonly purchaseCostFen: number;
  readonly installQuarters: number;
  readonly installmentPerQuarterFen: number;
  /** 安装分几期付。手工线/租赁线无安装期，付一次（租赁线为 0 次） */
  readonly installTotalPhases: number;
  readonly productionQuarters: number;
  readonly changeoverCostFen: number | null;
  readonly canChangeover: boolean;
  readonly maintenancePerYearFen: number;
  /** 租赁线为负：中途撤线要倒付（04 §2-9 读法 A） */
  readonly salvageFen: number;
  readonly annualDepreciationFen: number;
  readonly depreciationYears: number;
  /** 租赁线不是自有资产：不入固定资产、不计提折旧 */
  readonly isOwnedAsset: boolean;
};

export type FactoryRule = {
  readonly label: string;
  readonly buyPriceFen: number;
  readonly rentPerYearFen: number;
  readonly sellPriceFen: number;
  readonly lineCapacity: number;
};

export type MarketRule = {
  readonly label: string;
  readonly index: number;
  readonly phasesRequired: number;
  readonly freeForLocalCompany: boolean;
  readonly adUnlockYear: number;
};

export type Rules = {
  readonly global: {
    readonly teamSize: number;
    readonly years: number;
    readonly quartersPerYear: number;
    readonly initialCashFen: number;
    readonly adminFeePerQuarterFen: number;
  };
  readonly products: { readonly [K in ProductId]: ProductRule };
  readonly materials: { readonly [K in MaterialId]: MaterialRule };
  readonly lines: { readonly [K in LineTypeId]: LineRule };
  readonly lineRules: {
    readonly batchSizePerLine: number;
    readonly depreciationStartsYear: number;
  };
  readonly factories: { readonly [K in FactoryTypeId]: FactoryRule };
  readonly maxLineSlots: number;
  readonly loans: {
    readonly longTermRate: Rate;
    readonly longTermMaxTermYears: number;
    readonly shortTermRate: Rate;
    readonly shortTermTermQuarters: number;
    readonly creditLimitMultiplier: number;
    /** 04 §1-2 裁定：默认 10W（表图版），可切到 1W */
    readonly minAmountFen: number;
    readonly minAmountAlternativeFen: number;
    readonly allowEarlyRepayment: boolean;
    readonly otherLoans: {
      readonly enabled: boolean;
      readonly rate: Rate;
      readonly termQuarters: number;
      readonly exemptFromCreditLimit: boolean;
    };
  };
  readonly markets: { readonly [K in MarketId]: MarketRule };
  readonly marketDevelopment: {
    readonly costPerPhaseFen: number;
    readonly onlyInQuarter: number;
    readonly maxPhasesPerYear: number;
  };
  readonly iso: {
    readonly costPerPhaseFen: number;
    readonly onlyInQuarter: number;
    readonly maxPhasesPerYear: number;
    readonly phasesRequired: { readonly [K in IsoId]: number };
  };
  readonly receivables: {
    readonly termSlots: number;
    readonly discountRate: Rate;
    readonly allowPartialDiscount: boolean;
  };
  readonly tax: {
    readonly incomeTaxRate: Rate;
    readonly noTaxOnLoss: boolean;
    readonly lossCarryForward: boolean;
  };
  readonly penalties: {
    readonly orderDefaultRate: Rate;
    readonly voidsOrder: boolean;
  };
  readonly emergencyPurchase: {
    readonly enabled: boolean;
    readonly priceMultiplier: number;
  };
  readonly liquidation: {
    readonly sellMaterialUnitPriceFen: number;
    readonly sellFinishedGoodsPriceFen: { readonly [K in ProductId]: number };
    readonly factoryDiscountRate: Rate;
    readonly factorySaleReceivableTerms: number;
  };
  readonly orderMeeting: {
    readonly year1HasNoOrderMeeting: boolean;
    readonly minAdSpendToParticipateFen: number;
  };
  readonly initialOrders: readonly Order[];
  readonly processFlow: {
    readonly yearStart: readonly string[];
    readonly quarterly: readonly string[];
    readonly yearEnd: readonly string[];
    readonly quarterlyAnytimeSteps: readonly number[];
    readonly quarterlyQ4OnlySteps: readonly number[];
  };
  /** 费用区 13 格 → 报表行。盘面印「维修费」、报表印「设备维护费」，靠这张表统一 */
  readonly expenseMapping: Readonly<Record<string, string>>;
};

// ============================================================================
// 编译
// ============================================================================

function bomOf(entries: Readonly<Record<string, number>>): readonly { material: MaterialId; qty: number }[] {
  const out: { material: MaterialId; qty: number }[] = [];
  for (const m of MATERIALS) {
    const qty = entries[m];
    if (qty !== undefined && qty > 0) out.push({ material: m, qty });
  }
  return out;
}

function lineOf(raw: {
  label: string;
  purchaseCost: number;
  installQuarters: number;
  installmentPerQuarter: number;
  productionQuarters: number;
  changeoverCost: number | null;
  canChangeover: boolean;
  maintenancePerYear: number;
  salvage: number;
  annualDepreciation: number;
  depreciationYears: number;
  isOwnedAsset: boolean;
}): LineRule {
  // 安装期数：有安装期的按期数分摊（自动线 5W×2、柔性线 5W×3）；
  // 无安装期的一次付清（手工线 5W×1）；租赁线购置费为 0，付 0 次。
  const installTotalPhases =
    raw.installQuarters > 0 ? raw.installQuarters : raw.purchaseCost > 0 ? 1 : 0;
  return {
    label: raw.label,
    purchaseCostFen: w(raw.purchaseCost),
    installQuarters: raw.installQuarters,
    installmentPerQuarterFen: w(raw.installmentPerQuarter),
    installTotalPhases,
    productionQuarters: raw.productionQuarters,
    changeoverCostFen: raw.changeoverCost === null ? null : w(raw.changeoverCost),
    canChangeover: raw.canChangeover,
    maintenancePerYearFen: w(raw.maintenancePerYear),
    salvageFen: w(raw.salvage),
    annualDepreciationFen: w(raw.annualDepreciation),
    depreciationYears: raw.depreciationYears,
    isOwnedAsset: raw.isOwnedAsset,
  };
}

function factoryOf(raw: {
  label: string;
  buyPrice: number;
  rentPerYear: number;
  sellPrice: number;
  lineCapacity: number;
}): FactoryRule {
  return {
    label: raw.label,
    buyPriceFen: w(raw.buyPrice),
    rentPerYearFen: w(raw.rentPerYear),
    sellPriceFen: w(raw.sellPrice),
    lineCapacity: raw.lineCapacity,
  };
}

function marketOf(raw: {
  label: string;
  index: number;
  phasesRequired: number;
  freeForLocalCompany: boolean;
  adUnlockYear: number;
}): MarketRule {
  return {
    label: raw.label,
    index: raw.index,
    phasesRequired: raw.phasesRequired,
    freeForLocalCompany: raw.freeForLocalCompany,
    adUnlockYear: raw.adUnlockYear,
  };
}

function compile(): Rules {
  const c = rawConfig;
  const p = c.products;
  const m = c.materials;
  const l = c.productionLines;

  const products = {
    P1: {
      devCostPerQuarterFen: w(p.P1.devCostPerQuarter),
      devTotalFen: w(p.P1.devTotal),
      devQuarters: p.P1.devQuarters,
      processingFeeFen: w(p.P1.processingFee),
      directCostFen: w(p.P1.directCost),
      bom: bomOf(p.P1.bom),
    },
    P2: {
      devCostPerQuarterFen: w(p.P2.devCostPerQuarter),
      devTotalFen: w(p.P2.devTotal),
      devQuarters: p.P2.devQuarters,
      processingFeeFen: w(p.P2.processingFee),
      directCostFen: w(p.P2.directCost),
      bom: bomOf(p.P2.bom),
    },
    P3: {
      devCostPerQuarterFen: w(p.P3.devCostPerQuarter),
      devTotalFen: w(p.P3.devTotal),
      devQuarters: p.P3.devQuarters,
      processingFeeFen: w(p.P3.processingFee),
      directCostFen: w(p.P3.directCost),
      bom: bomOf(p.P3.bom),
    },
    P4: {
      devCostPerQuarterFen: w(p.P4.devCostPerQuarter),
      devTotalFen: w(p.P4.devTotal),
      devQuarters: p.P4.devQuarters,
      processingFeeFen: w(p.P4.processingFee),
      directCostFen: w(p.P4.directCost),
      bom: bomOf(p.P4.bom),
    },
  } as const;

  const materials = {
    R1: { unitPriceFen: w(m.R1.unitPrice), leadTimeQuarters: m.R1.leadTimeQuarters, hasTransitSlot: m.R1.hasTransitSlot },
    R2: { unitPriceFen: w(m.R2.unitPrice), leadTimeQuarters: m.R2.leadTimeQuarters, hasTransitSlot: m.R2.hasTransitSlot },
    R3: { unitPriceFen: w(m.R3.unitPrice), leadTimeQuarters: m.R3.leadTimeQuarters, hasTransitSlot: m.R3.hasTransitSlot },
    R4: { unitPriceFen: w(m.R4.unitPrice), leadTimeQuarters: m.R4.leadTimeQuarters, hasTransitSlot: m.R4.hasTransitSlot },
  } as const;

  const rules: Rules = {
    global: {
      teamSize: c.global.teamSize,
      years: c.global.years,
      quartersPerYear: c.global.quartersPerYear,
      initialCashFen: w(c.global.initialCash),
      adminFeePerQuarterFen: w(c.global.adminFeePerQuarter),
    },
    products,
    materials,
    lines: {
      manual: lineOf(l.manual),
      automatic: lineOf(l.automatic),
      flexible: lineOf(l.flexible),
      leased: lineOf(l.leased),
    },
    lineRules: {
      batchSizePerLine: l.rules.batchSizePerLine,
      depreciationStartsYear: l.rules.depreciationStartsYear,
    },
    factories: {
      large: factoryOf(c.factories.large),
      small: factoryOf(c.factories.small),
    },
    maxLineSlots: c.factories.maxLineSlots,
    loans: {
      longTermRate: toRate(c.loans.longTerm.annualRate),
      longTermMaxTermYears: c.loans.longTerm.maxTermYears,
      shortTermRate: toRate(c.loans.shortTerm.annualRate),
      shortTermTermQuarters: c.loans.shortTerm.termYears * c.global.quartersPerYear,
      creditLimitMultiplier: c.loans.creditLimitMultiplier,
      minAmountFen: w(c.loans.minAmount),
      minAmountAlternativeFen: w(c.loans.minAmountAlternative),
      allowEarlyRepayment: c.loans.allowEarlyRepayment,
      otherLoans: {
        enabled: c.loans.otherLoans.enabled,
        rate: toRate(c.loans.otherLoans.suggestedAnnualRate),
        termQuarters: c.loans.otherLoans.suggestedTermYears * c.global.quartersPerYear,
        exemptFromCreditLimit: c.loans.otherLoans.exemptFromCreditLimit,
      },
    },
    markets: {
      local: marketOf(c.markets.local),
      regional: marketOf(c.markets.regional),
      domestic: marketOf(c.markets.domestic),
      asian: marketOf(c.markets.asian),
      international: marketOf(c.markets.international),
    },
    marketDevelopment: {
      costPerPhaseFen: w(c.markets.developmentCostPerPhase),
      onlyInQuarter: c.markets.developmentOnlyInQuarter,
      maxPhasesPerYear: c.markets.maxPhasesPerYear,
    },
    iso: {
      costPerPhaseFen: w(c.iso.costPerPhase),
      onlyInQuarter: c.iso.onlyInQuarter,
      maxPhasesPerYear: c.iso.maxPhasesPerYear,
      phasesRequired: { ISO9000: c.iso.ISO9000.phasesRequired, ISO14000: c.iso.ISO14000.phasesRequired },
    },
    receivables: {
      termSlots: c.receivables.termSlots,
      discountRate: toRate(c.receivables.discountRate),
      allowPartialDiscount: c.receivables.allowPartialDiscount,
    },
    tax: {
      incomeTaxRate: toRate(c.tax.incomeTaxRate),
      noTaxOnLoss: c.tax.noTaxOnLoss,
      lossCarryForward: c.tax.lossCarryForward,
    },
    penalties: {
      orderDefaultRate: toRate(c.penalties.orderDefaultPenaltyRate),
      voidsOrder: c.penalties.orderDefaultVoidsOrder,
    },
    emergencyPurchase: {
      enabled: c.emergencyPurchase.enabled,
      priceMultiplier: c.emergencyPurchase.priceMultiplier,
    },
    liquidation: {
      sellMaterialUnitPriceFen: w(c.liquidation.sellMaterialUnitPrice),
      sellFinishedGoodsPriceFen: {
        P1: w(c.liquidation.sellFinishedGoodsPrice.P1),
        P2: w(c.liquidation.sellFinishedGoodsPrice.P2),
        P3: w(c.liquidation.sellFinishedGoodsPrice.P3),
        P4: w(c.liquidation.sellFinishedGoodsPrice.P4),
      },
      factoryDiscountRate: toRate(c.liquidation.factoryDiscountRate),
      factorySaleReceivableTerms: c.liquidation.factorySaleReceivableTerms,
    },
    orderMeeting: {
      year1HasNoOrderMeeting: c.orderDefault.year1HasNoOrderMeeting,
      minAdSpendToParticipateFen: w(c.orderMeeting.minAdSpendToParticipate),
    },
    initialOrders: c.initialOrders.orders.map((o) => ({
      id: o.id,
      year: o.year,
      market: o.market as MarketId,
      product: o.product as ProductId,
      qty: o.qty,
      totalPriceFen: w(o.totalPrice),
      deliveryDeadlineQuarter: o.deliveryDeadlineQuarter,
      paymentTermQuarters: o.paymentTermQuarters,
      isoRequired: o.isoRequired as IsoId | null,
      deliveredQuarter: 0,
      defaulted: false,
    })),
    processFlow: {
      yearStart: c.processFlow.yearStart,
      quarterly: c.processFlow.quarterly,
      yearEnd: c.processFlow.yearEnd,
      quarterlyAnytimeSteps: c.processFlow.quarterlyAnytimeSteps,
      quarterlyQ4OnlySteps: c.processFlow.quarterlyQ4OnlySteps,
    },
    expenseMapping: c.expenseAccounts.mapping,
  };

  selfCheck(rules);
  return rules;
}

// ============================================================================
// 装载自检 —— 配置被改坏时当场抛错
// ============================================================================

function selfCheck(r: Rules): void {
  // ① 直接成本 = Σ(原料用量 × 单价) + 加工费。
  //    02 号文档 §七 就是靠这条反推出「原材料单价全部 1W/颗」的，四个产品全部自洽。
  for (const id of PRODUCTS) {
    const prod = r.products[id];
    let materialCost = 0;
    for (const item of prod.bom) {
      materialCost += r.materials[item.material].unitPriceFen * item.qty;
    }
    const expected = materialCost + prod.processingFeeFen;
    if (expected !== prod.directCostFen) {
      throw new Error(
        `配置自检失败：${id} 的直接成本应为 ${expected} 分（原料 ${materialCost} + 加工费 ${prod.processingFeeFen}），` +
          `配置写的是 ${prod.directCostFen} 分`,
      );
    }
  }

  // ② 研发：devTotal 必须等于 devCostPerQuarter × devQuarters（1W/季，研发不能加速）
  for (const id of PRODUCTS) {
    const prod = r.products[id];
    if (prod.devCostPerQuarterFen * prod.devQuarters !== prod.devTotalFen) {
      throw new Error(`配置自检失败：${id} 的研发总额与「每季 × 期数」对不上`);
    }
  }

  // ③ 折旧：(购置费 − 残值) ÷ 年折旧额 必须整除且等于折旧年数。
  //    这正是 04 §1-1 裁定的算术依据 —— image58 的购置费配 image59 的年折旧额，
  //    三种线恰好 4 年折完；反过来用 image59 自己的购置费则除不尽。
  for (const t of ['manual', 'automatic', 'flexible'] as const) {
    const line = r.lines[t];
    const depreciable = line.purchaseCostFen - line.salvageFen;
    if (depreciable % line.annualDepreciationFen !== 0) {
      throw new Error(`配置自检失败：${line.label} 的可折旧额除不尽年折旧额`);
    }
    if (depreciable / line.annualDepreciationFen !== line.depreciationYears) {
      throw new Error(
        `配置自检失败：${line.label} 应在 ${depreciable / line.annualDepreciationFen} 年折完，` +
          `配置写的是 ${line.depreciationYears} 年`,
      );
    }
  }

  // ④ 租赁线不是自有资产，必须不计提折旧
  if (r.lines.leased.isOwnedAsset || r.lines.leased.annualDepreciationFen !== 0) {
    throw new Error('配置自检失败：租赁线不应是自有资产、不应计提折旧（04 §2-9）');
  }

  // ⑤ 分期付款：每期金额 × 期数 必须刚好等于购置费
  for (const t of ['manual', 'automatic', 'flexible'] as const) {
    const line = r.lines[t];
    if (line.installmentPerQuarterFen * line.installTotalPhases !== line.purchaseCostFen) {
      throw new Error(`配置自检失败：${line.label} 的分期金额 × 期数 ≠ 购置费`);
    }
  }

  // ⑥ 市场开拓期数必须与「广告解锁年份」对齐：
  //    第一年 Q4 起投、每年 1 期，投满 phasesRequired 期的次年可用 = adUnlockYear。
  //    这条对齐关系反过来印证了期数推导是对的（02 号文档 §八）。
  for (const id of MARKETS) {
    const mk = r.markets[id];
    if (mk.phasesRequired === 0) continue;
    const readyYear = mk.phasesRequired + 1;
    if (readyYear !== mk.adUnlockYear) {
      throw new Error(
        `配置自检失败：${mk.label}市场投满 ${mk.phasesRequired} 期后第 ${readyYear} 年可用，` +
          `但广告解锁年份写的是第 ${mk.adUnlockYear} 年`,
      );
    }
  }

  // ⑦ 应收款格数必须与 structure 的 RECEIVABLE_SLOTS 一致
  if (r.receivables.termSlots !== 4) {
    throw new Error('配置自检失败：盘面应收款是四格，termSlots 必须为 4');
  }
}

/** 默认规则（六年局）。换年限 = 换一份配置文件，见 D11-2 */
export const RULES: Rules = compile();
