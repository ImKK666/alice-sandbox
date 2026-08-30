// engine/session.ts —— 局配置
//
// 06 号文档识别出的模式：D5（信息公开度）和 D7（报表归属）都选了「讲师可控」，
// 这不是巧合 —— **讲师控台的本质是一组模式开关的集合**。所以引擎行为由一份局配置
// 对象驱动，而不是硬编码：
//
//     局配置 = rules.config.json（规则数值）+ 本文件（教学模式开关）
//
// 好处：开局前设定、局中可调；自己单人测试用一份「开发者配置」，跟课堂配置共用同一个引擎；
// 以后加挑战关卡 = 加一份配置 JSON，不用改代码。

/** D5：订货会信息公开度。默认只公示每格名次和自己的金额 */
export type Disclosure = 'ownOnly' | 'ranksOnly' | 'full';

/** D7：报表归属三档。三档只是同一份科目流水的不同遮罩，引擎只实现一份数据 */
export type ReportMode = 'auto' | 'keyFields' | 'manual';

/** D14：一个控制者的角色 = 一个权限子集 */
export type Role = '总裁' | '财务总监' | '生产总监' | '物流总监' | '营销总监';

export type Session = {
  /** 所有随机的源头。同一个 seed 两次重放必须逐字节相同 */
  readonly seed: string;

  /** 参赛队数。04 §2-4：每个已解锁市场、每种产品放 N 张订单，N = 队数 */
  readonly teamCount: number;

  /**
   * T8②「严格 vs 宽松」。
   *   true （严格，引擎默认）—— 租赁线转产照 image58 收 2W。年末权益 51。
   *   false（宽松）—— 复现 PPT 示范局原值，那一笔不收。年末权益 53。
   *
   * 05 号文档 §2.2③ 查实：示范局 Q3 租赁线由 P1 改产 P2，按规则表该收 2W 但源文件没收，
   * 这是本次核对中**唯一**没有对平的地方。golden 回归用例跑宽松档以复现 PPT 原值；
   * 引擎默认走严格档 —— 依据 D10 裁定优先级第 4 条「存疑时选对玩家更严格的一边」。
   */
  readonly strictLeasedChangeover: boolean;

  /**
   * T8③ 贷款最小起借额（分）。04 §1-2 两处打架：
   * image30 规则表写「不少于 10 的整数」、S030 正文写「大于等于 1W 的整数」。
   * 两者都是**下限**不是倍数。默认取表图版 10W。
   */
  readonly loanMinAmountFen: number;

  readonly disclosure: Disclosure;
  readonly reportMode: ReportMode;

  /** D6：撤销粒度 —— 季内可撤、跨季不可逆。跨季不可逆由数据结构保证，不靠 if */
  readonly allowUndoWithinQuarter: boolean;

  /**
   * dev 检查：每步 deepFreeze + 跑一遍不变量自检。
   * 实测整局仅 0.044 ms，而 ESM 是严格模式，误写会直接抛
   * "Cannot assign to read only property" 而不是静默失效（07 号文档 R9）。
   * 批量跑局时关掉。
   */
  readonly devChecks: boolean;

  /** 讲师上帝模式是否开放（D10 R10：它是正规引擎 action，不是后门） */
  readonly instructorOverrideEnabled: boolean;
};

/** 开发者配置：全部检查打开、信息全公开、报表全自动。单人跑 golden 和批量模拟用这个 */
export const DEV_SESSION: Session = {
  seed: 'demo',
  teamCount: 1,
  strictLeasedChangeover: true,
  loanMinAmountFen: 1000,
  disclosure: 'full',
  reportMode: 'auto',
  allowUndoWithinQuarter: true,
  devChecks: true,
  instructorOverrideEnabled: true,
};

/**
 * golden 回归专用：宽松档，复现 PPT 示范局的原始数字（年末权益 53）。
 * demo-year1.golden.json 的 meta 里写明「回归测试请选 lenientMode 复现 PPT 原值」。
 */
export const GOLDEN_SESSION: Session = {
  ...DEV_SESSION,
  strictLeasedChangeover: false,
};

export function withOverrides(base: Session, overrides: Partial<Session>): Session {
  return { ...base, ...overrides };
}
