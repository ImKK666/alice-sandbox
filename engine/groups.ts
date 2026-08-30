// engine/groups.ts —— D4 的六阶段分组
//
// **这份表是算出来的，不是抄出来的。**
//
// 07 号文档的目录里写着「groups/ …… 从 meta.group 生成，不手维护第二份表」。
// 理由很实在：22 步的分组一旦有两份，改了一份忘了另一份，界面就会漏掉一个决策步 ——
// 而漏掉的那一步在界面上是**看不见**的（玩家只会觉得"这局怎么不能建线"），
// 不像文件名对不上那样 CI 当场红。所以这里只有一个来源：steps/*.ts 各自的 meta。
//
// ---------------------------------------------------------------------------
// D4 的核心机制：自动步钉在进组时执行
//
// 02 号文档点名的四个顺序陷阱里，有三个的两端落在同一组内：
//
//     入库付款(4) → 下料单(5)          都在组 2
//     更新应收(11) → 按订单交货(12)     都在组 4
//     付息还本(年初6/7) → 申请长贷(年初8)  都在年初
//
// 如果字面理解「组内自由」，玩家就能先下料单再看到付款、先交货再更新应收
// （平白多收一季的钱）。D4 的解法是把这三个陷阱的前半段全部认定为**自动步** ——
// image13 本来就是这么标的（步 4「需要确认金额」、步 11「需要输入到期金额」、
// 年初付息还本「系统自动」），它们不是「要不要做」的选择，是必须发生的事。
//
// 于是「组内自由」名副其实：**自由的本来就只有决策步**，
// 而决策步之间没有顺序要求（D4 已逐组查过）。
//
// 引擎侧不需要为此写任何代码 —— apply() 的「动作声明自己属于第几步，
// 引擎把光标推到那一步的前一格，沿途自动步逐个执行」已经保证了这一点。
// 本文件只是把同一份 meta 换个索引方式，供界面渲染向导用。

import { QUARTER, YEAR_END, YEAR_START } from './steps/index.ts';
import type { StepMeta } from './steps/kit.ts';
import type { PhaseId } from './types.ts';

/** 一个阶段组：D4 六阶段之一，或年初 / 年末（它们不分组，group === 0） */
export type StepGroup = {
  /** 1~6 = D4 六阶段；0 = 年初 / 年末整段 */
  readonly group: number;
  readonly phase: PhaseId;
  /** 组名，逐字来自 D4 的分组表 */
  readonly title: string;
  /** 进组时自动执行并播报的步（按流程表顺序） */
  readonly autoSteps: readonly StepMeta[];
  /** 玩家可自由操作的决策步（按流程表顺序，但组内无顺序要求） */
  readonly decisionSteps: readonly StepMeta[];
  /** 本组最后一步的步号 —— 界面「完成本组」时把光标推到这里 */
  readonly lastStep: number;
  /** 本组涉及的角色（D14 第三层；v1 不分角色时只用于显示） */
  readonly roles: readonly StepMeta['role'][];
};

/**
 * D4 分组表的**唯一**文字来源：组号 → 组名。
 * 组的成员资格不在这里，在各步文件的 meta.group 里。
 */
const GROUP_TITLES: readonly string[] = [
  '', // 占位：组号从 1 起
  '融资',
  '采购与产能',
  '生产',
  '交付与回款',
  '投资与费用',
  '对账',
];

export const QUARTER_GROUP_COUNT = GROUP_TITLES.length - 1;

function buildGroup(group: number, phase: PhaseId, title: string, metas: readonly StepMeta[]): StepGroup {
  const sorted = [...metas].sort((a, b) => a.step - b.step);
  const roles: StepMeta['role'][] = [];
  for (const m of sorted) if (!roles.includes(m.role)) roles.push(m.role);
  const last = sorted[sorted.length - 1];
  return {
    group,
    phase,
    title,
    // 纯自动步 = meta.auto。注意「自动步」与「不接受动作」不是一回事：
    // 第 4 步入库付款是自动步，但它**也**接受 receiveMaterial 动作
    // （image13 备注「需要确认金额」）—— 玩家确认金额，系统执行付款。
    autoSteps: sorted.filter((m) => m.auto),
    decisionSteps: sorted.filter((m) => !m.auto),
    lastStep: last === undefined ? 0 : last.step,
    roles,
  };
}

/** D4 的六个季度阶段。成员资格全部来自 meta.group，本文件不重复列举步号 */
export const QUARTER_GROUPS: readonly StepGroup[] = GROUP_TITLES.slice(1).map((title, i) => {
  const group = i + 1;
  const metas = QUARTER.map((m) => m.meta).filter((m) => m.group === group);
  if (metas.length === 0) throw new Error(`D4 第 ${group} 组「${title}」在 steps/ 里一个成员都没有`);
  return buildGroup(group, 'quarter', title, metas);
});

/** 年初 8 步整段（不分组，但同样区分自动步与决策步） */
export const YEAR_START_GROUP: StepGroup = buildGroup(0, 'yearStart', '年初', YEAR_START.map((m) => m.meta));

/** 年末 5 步整段。全部是自动步 —— 年末没有任何玩家决策 */
export const YEAR_END_GROUP: StepGroup = buildGroup(0, 'yearEnd', '年末', YEAR_END.map((m) => m.meta));

/** 某一步属于哪个组 */
export function groupOf(phase: PhaseId, step: number): StepGroup | null {
  if (phase === 'yearStart') return YEAR_START_GROUP;
  if (phase === 'yearEnd') return YEAR_END_GROUP;
  if (phase !== 'quarter') return null;
  for (const g of QUARTER_GROUPS) {
    if (g.autoSteps.some((m) => m.step === step)) return g;
    if (g.decisionSteps.some((m) => m.step === step)) return g;
  }
  return null;
}

/**
 * 光标停在 step 时，玩家下一个该操作的组。
 *
 * step === 0 表示本季还没开始 → 第 1 组。
 * 已经做完最后一组 → null（本季结束）。
 */
export function nextQuarterGroup(step: number): StepGroup | null {
  for (const g of QUARTER_GROUPS) {
    if (step < g.lastStep) return g;
  }
  return null;
}
