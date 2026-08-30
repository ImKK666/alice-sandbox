// engine/dispatch.ts —— 一批排队动作的下发顺序
//
// 引擎按**步**推进，D4 的界面按**组**操作。`apply()` 的契约是
// 「动作声明自己属于第几步，引擎把光标推到那一步的前一格」，而光标**只进不退**。
//
// 于是点一下发一个会出这个后果：光标已经在第 8 步，再提交一个第 5 步的动作，
// `locate()` 往前扫，把它匹配到**下一季**的第 5 步 —— 不报错，只是悄悄做错。
// M2 时六个席位就是这么各自错开了一年。
//
// 所以提交前必须排序。这条纪律 M3 写在 `web/state/hotseat.ts` 里，M5 挪到这里 ——
// 因为服务端收到六个客户端的动作之后要做的是**同一件事**，而这种东西一旦有两份实现，
// 「单机热座跑得通、联机跑出另一个结果」就只是时间问题。
//
// ---------------------------------------------------------------------------
// 为什么 `undispatchable()` 返回代码而不是句子
//
// 它 M3 时直接返回 `T.uiErrors.*` 的中文。挪进引擎后不能这么干（引擎不认识文案表），
// 而且**联机本来就该传代码**：同一个拒绝理由，学生端要显示成一句话、
// 讲师控台要显示成一行统计、导出成绩时要变成一列。传句子的话这三处只能各自去解析中文。

import type { StepGroup } from './groups.ts';
import type { Rules } from './rules.ts';
import type { Action, PhaseId } from './types.ts';

/** 一条排队。`id` 用于同一步内的稳定排序 —— 同一批排队两次下发必须逐字节相同 */
export type Queued = {
  readonly id: number;
  readonly seatId: string;
  readonly action: Action;
};

/** 「随时进行」的四步（9 紧急采购 / 17 出售库存 / 18 厂房贴现 / 19 应收款贴现） */
export function isAnytimeAction(action: Action, rules: Rules): boolean {
  return rules.processFlow.quarterlyAnytimeSteps.includes(action.step);
}

/**
 * 下发顺序。
 *
 * ① 「随时进行」的四步排最前 —— 它们是 D6 的应急抽屉，玩家的心智模型就是
 *    「先把钱凑出来，再去花」。这四步经 applyAnytime 就地执行、不动光标，
 *    所以放前面不会打乱任何顺序。
 * ② 其余按流程表步号升序。
 * ③ 同一步内按席位在 `seatOrder` 里的顺序，再按排队 id。
 *
 * ⚠️ 排序键必须是**动作本身的纯函数**。M3 时这里多判了一个 `phase === 'quarter'`，
 *    于是同一个队列在阶段边界前后排出两种顺序 —— 排队时看到的顺序和实际下发的顺序不一样。
 */
export function dispatchOrder<T extends Queued>(
  queue: readonly T[],
  seatIds: readonly string[],
  rules: Rules,
): readonly T[] {
  const order = new Map(seatIds.map((id, i) => [id, i]));
  const rank = (q: T): number => (isAnytimeAction(q.action, rules) ? q.action.step - 1000 : q.action.step);
  return [...queue].sort((a, b) => {
    const byStep = rank(a) - rank(b);
    if (byStep !== 0) return byStep;
    const bySeat = (order.get(a.seatId) ?? 0) - (order.get(b.seatId) ?? 0);
    if (bySeat !== 0) return bySeat;
    return a.id - b.id;
  });
}

/** 挡下来的理由。**代码 + 数据**，句子由各端自己的文案表出 */
export type Blocked =
  | { readonly code: 'ANYTIME_OUTSIDE_QUARTER' }
  | { readonly code: 'OUT_OF_GROUP'; readonly step: number; readonly group: string };

/**
 * 这条排队现在能不能下发？能就 null。
 *
 * ⚠️ 这道闸是本文件存在的理由。引擎的 `locate()` 只会**向前**扫，所以一个跨组的动作
 *    不会报错，只会变成三个季度之后一笔对不上的账。界面上正常操作走不到这里
 *    （向导只渲染当前组的步），但排队可以跨组攒，而**联机时客户端提交的动作更不可控** ——
 *    服务端必须假设有人会手搓一个 POST。
 */
export function undispatchable(action: Action, group: StepGroup, phase: PhaseId, rules: Rules): Blocked | null {
  if (isAnytimeAction(action, rules)) {
    if (phase !== 'quarter') return { code: 'ANYTIME_OUTSIDE_QUARTER' };
    return null;
  }
  const inGroup =
    group.autoSteps.some((m) => m.step === action.step) || group.decisionSteps.some((m) => m.step === action.step);
  if (!inGroup) return { code: 'OUT_OF_GROUP', step: action.step, group: group.title };
  return null;
}
