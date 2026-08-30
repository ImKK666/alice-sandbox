// engine/seats/advisor.ts —— D9 / D14 的席位抽象
//
//   席位 Seat        一个经济实体 = 一家公司 = 一份资产负债表
//   控制者 Controller 一个决策来源 = 真人 / RuleBot / LlmBot   ← 本文件定义它的接口
//   角色 Role        一个权限子集
//
// D11-3 决定 v1 **只有 RuleBotSeat**，但 D9 的全部架构第一天就立起来 ——
// 也就是这个接口（约 40 行）、决策进事件日志、回放重放记录的决策而非重调模型。
// M7 加 LlmBotSeat 时，只是多一个实现，引擎一行不用动。
//
// ---------------------------------------------------------------------------
// 三个接口方法对应 D9 定的「战略层 + 出价」职责划分：
//
//   planYear —— 每年的年度规划（建什么线、研发什么、贷多少、开哪个市场）。6 次/局。
//   bid      —— 订货会出价，**同时**产出一组选单偏好权重。10 次/局（第 2~6 年 × 两轮）。
//   act      —— 战术执行（下料单、投产、交货、贴现）。
//
// M7 接 LLM 时只接前两个（合计 16 次/局，成本可忽略），act 永远由规则完成。
// D11-3 已经论证过：若把选单也交给模型，蛇形轮次制一格轮 3~5 次、20 个格，
// 单次订货会就是几十次调用、每次等 3~10 秒，课堂彻底卡死。
//
// ---------------------------------------------------------------------------
// 为什么 Advisor 只吃 Observation 而不是 GameState
//
// M7 的验收标准第 1 条是**差分不变性**：对任意两个仅在其他席位密封信息上不同的状态，
// 观测必须逐字节相同。要做到这一点，适配器就不能有 GameState 的类型可用 ——
// 拿不到就不可能泄漏。所以这里的签名只出现 Observation。

import type { Observation } from '../redact.ts';
import type { PickPreference } from '../draft/meeting.ts';
import type { Rules } from '../rules.ts';
import type { StepMeta } from '../steps/kit.ts';
import type { Action, AdSpend, IsoId, LineTypeId, MarketId, ProductId } from '../types.ts';

/** 年度规划。LLM 输出这个结构，规则层执行它 */
export type YearPlan = {
  /** 年初想借多少长贷（W） */
  readonly longLoanW: number;
  /** 今年想把产线补到几条 */
  readonly targetLineCount: number;
  /** 新建产线优先用哪种 */
  readonly preferredLine: LineTypeId;
  /** 今年主推哪些产品 */
  readonly focusProducts: readonly ProductId[];
  /** Q4 开拓哪个市场（null = 不开拓） */
  readonly developMarket: MarketId | null;
  /** Q4 投哪张 ISO（null = 不投） */
  readonly investIso: IsoId | null;
  /** 广告总预算（W） */
  readonly adBudgetW: number;
};

/** 订货会的一次出价：投放表 + 选单偏好权重（D11-3：一次调用产出两样） */
export type Bid = {
  readonly ads: readonly AdSpend[];
  readonly prefs: PickPreference;
};

/** 试探轮之后能看到什么 —— 只有「每格几家在抢 / 有几张没卖掉」，没有别队的金额 */
export type TrialFeedback = {
  readonly heat: readonly { readonly market: MarketId; readonly product: ProductId; readonly contenders: number; readonly unsold: number }[];
  /** 自己在试探轮拿到了哪些订单（收回后作废，只作参考） */
  readonly wouldWin: number;
};

export type Advisor = {
  readonly kind: 'human' | 'rulebot' | 'llmbot';
  readonly name: string;

  planYear(obs: Observation, rules: Rules): YearPlan;

  /**
   * @param trial 试探轮的反馈；正式轮才有值，非正式轮传 null。
   *              D5 待定细节之一「LLM prompt 里要不要明说这是试探轮」就落在这个参数上 ——
   *              传 null 即「这是试探轮」。
   */
  bid(obs: Observation, plan: YearPlan, rules: Rules, trial: TrialFeedback | null): Bid;

  act(obs: Observation, plan: YearPlan, meta: StepMeta, rules: Rules): readonly Action[];
};

/**
 * 决策的来源，进事件日志。
 *
 * D9 的关键设计：**LLM 输出的是「决策」，决策进事件日志；回放时重放记录的决策，不重新调用模型。**
 * 这样确定性回放、批量跑局、golden 回归三件资产一条都不丢。
 * 讲师控台会显示这个统计（llm 命中率 / 兜底率），否则「AI 变笨」是隐形的。
 */
export type DecisionSource = 'human' | 'rulebot' | 'llm' | 'llm_repaired' | 'llm_fallback';
