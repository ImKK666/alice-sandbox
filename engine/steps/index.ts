// engine/steps/index.ts —— 35 个流程步的注册表
//
// **目录即索引**：文件名逐字对应 rules.config.json 的 processFlow（斜杠换成短横），
// flow-consistency 测试会扫这个目录并逐字比对 —— 少一个文件、改错一个字，CI 当场红。
//
// 这里用**显式 import** 而不是动态导入，理由有三：
//   ① 浏览器和打包器都能静态分析，不需要任何构建期魔法
//   ② 读代码的人一眼能看到全部 35 步及其顺序
//   ③ 少一个文件是编译期错误，不是运行期错误

import * as y1 from './year-start/y1-年初现金余额.ts';
import * as y2 from './year-start/y2-新年度规划会议.ts';
import * as y3 from './year-start/y3-广告投放.ts';
import * as y4 from './year-start/y4-参加订货会选订单-登记订单.ts';
import * as y5 from './year-start/y5-支付应付税.ts';
import * as y6 from './year-start/y6-支付长贷利息.ts';
import * as y7 from './year-start/y7-更新长期贷款-长期贷款还款.ts';
import * as y8 from './year-start/y8-申请长期贷款.ts';

import * as q01 from './quarter/q01-季初盘点(产品下线-生产线完工).ts';
import * as q02 from './quarter/q02-更新短期贷款-短期贷款还本付息.ts';
import * as q03 from './quarter/q03-申请短期贷款.ts';
import * as q04 from './quarter/q04-原材料入库-更新原料订单.ts';
import * as q05 from './quarter/q05-下原料订单.ts';
import * as q06 from './quarter/q06-购买-租用--厂房.ts';
import * as q07 from './quarter/q07-更新生产-完工入库.ts';
import * as q08 from './quarter/q08-新建-在建-转产-变卖--生产线.ts';
import * as q09 from './quarter/q09-紧急采购.ts';
import * as q10 from './quarter/q10-开始下一批生产.ts';
import * as q11 from './quarter/q11-更新应收款-应收款收现.ts';
import * as q12 from './quarter/q12-按订单交货.ts';
import * as q13 from './quarter/q13-产品研发投资.ts';
import * as q14 from './quarter/q14-厂房--出售(买转租)-退租-租转买.ts';
import * as q15 from './quarter/q15-新市场开拓-ISO资格投资.ts';
import * as q16 from './quarter/q16-支付管理费-更新厂房租金.ts';
import * as q17 from './quarter/q17-出售库存.ts';
import * as q18 from './quarter/q18-厂房贴现.ts';
import * as q19 from './quarter/q19-应收款贴现.ts';
import * as q20 from './quarter/q20-季末收入合计.ts';
import * as q21 from './quarter/q21-季末支出合计.ts';
import * as q22 from './quarter/q22-季末数额对账.ts';

import * as e1 from './year-end/e1-缴纳违约订单罚款.ts';
import * as e2 from './year-end/e2-缴纳设备维护费.ts';
import * as e3 from './year-end/e3-计提折旧.ts';
import * as e4 from './year-end/e4-新市场-ISO资格换证.ts';
import * as e5 from './year-end/e5-结账.ts';

import type { StepModule } from './kit.ts';
import type { ActionType, PhaseId } from '../types.ts';

/** 年初 8 步，索引 0 = 第 1 步 */
export const YEAR_START: readonly StepModule[] = [y1, y2, y3, y4, y5, y6, y7, y8];

/** 每季 22 步 */
export const QUARTER: readonly StepModule[] = [
  q01, q02, q03, q04, q05, q06, q07, q08, q09, q10, q11,
  q12, q13, q14, q15, q16, q17, q18, q19, q20, q21, q22,
];

/** 年末 5 步 */
export const YEAR_END: readonly StepModule[] = [e1, e2, e3, e4, e5];

export const ALL_STEPS: readonly StepModule[] = [...YEAR_START, ...QUARTER, ...YEAR_END];

/** 取某阶段第 step 步的模块（step 从 1 起） */
export function stepModule(phase: PhaseId, step: number): StepModule | null {
  const table = phase === 'yearStart' ? YEAR_START : phase === 'quarter' ? QUARTER : phase === 'yearEnd' ? YEAR_END : null;
  if (table === null) return null;
  return table[step - 1] ?? null;
}

/** 某个动作类型属于哪个阶段的哪一步 —— 用于把动作精确定位，避免「步号相同但阶段不同」的误配 */
export function stepsAccepting(type: ActionType): readonly { phase: PhaseId; step: number }[] {
  const out: { phase: PhaseId; step: number }[] = [];
  for (const m of YEAR_START) if (m.meta.actions.includes(type)) out.push({ phase: 'yearStart', step: m.meta.step });
  for (const m of QUARTER) if (m.meta.actions.includes(type)) out.push({ phase: 'quarter', step: m.meta.step });
  for (const m of YEAR_END) if (m.meta.actions.includes(type)) out.push({ phase: 'yearEnd', step: m.meta.step });
  return out;
}
