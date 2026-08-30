// server/acl.ts —— 五角色 ACL：**表照建，默认关闭**
//
// ┌────────────────────────────────────────────────────────────────────────┐
// │ D15（2026-08-30，Alice 老师上课不分角色）：                                  │
// │ 一队 = 1 个席位 + 1 个控制者，学生以整队为单位做全部决策。               │
// │                                                                        │
// │ 所以这张表**默认是关的**。之所以还是建：                                 │
// │   ① D14 已经把模型分成了席位 / 控制者 / 角色三层，第三层的实现就是       │
// │      「一张 role → 允许的 action 类型 的表」，而这张表可以直接从         │
// │      `steps/*.ts` 的 `meta.role` **算出来** —— 那个字段 D4 分组时        │
// │      就已经定义了。所以成本几乎为零。                                    │
// │   ② 别的老师要分角色上课，开一个局配置开关即可，不用改代码。             │
// │                                                                        │
// │ 关掉时 `canSubmit()` 一律放行 —— 注意这不是「跳过检查」，                │
// │ 是「不分角色」这件事本身的正确语义：没有角色，就没有角色能拦的东西。      │
// └────────────────────────────────────────────────────────────────────────┘
//
// ⚠️ 这张表是**算出来的，不是抄出来的**，理由与 `engine/groups.ts` 一模一样：
//    抄一份就会有两份，改了一份忘了另一份，现象是「营销总监点不动某个按钮」——
//    而那在界面上看不出是权限问题还是坏了。

import { ALL_STEPS } from '../engine/steps/index.ts';
import type { Role } from '../engine/session.ts';
import type { Action, ActionType } from '../engine/types.ts';

/** 角色 → 它能提交的动作类型。来源只有一个：各步文件的 `meta.role` + `meta.actions` */
export const ROLE_ACTIONS: ReadonlyMap<Role, ReadonlySet<ActionType>> = buildTable();

function buildTable(): ReadonlyMap<Role, ReadonlySet<ActionType>> {
  const table = new Map<Role, Set<ActionType>>();
  for (const module of ALL_STEPS) {
    const role = module.meta.role;
    const bucket = table.get(role) ?? new Set<ActionType>();
    for (const t of module.meta.actions) bucket.add(t);
    table.set(role, bucket);
  }
  // 讲师修正不属于任何学生角色 —— 它走 HOST 令牌那条路，不走席位令牌
  for (const set of table.values()) set.delete('instructorAdjust');
  return table;
}

/**
 * 这个角色能不能提交这个动作。
 *
 * `enabled === false`（D15 的默认）时一律放行；`role === null`（没分角色）同理。
 */
export function canSubmit(role: Role | null, action: Action, enabled: boolean): boolean {
  if (!enabled || role === null) return true;
  if (action.type === 'instructorAdjust') return false;
  return ROLE_ACTIONS.get(role)?.has(action.type) === true;
}

/** 供讲师控台展示：每个角色管哪些动作 */
export function aclSummary(): readonly { readonly role: Role; readonly actions: readonly ActionType[] }[] {
  return [...ROLE_ACTIONS].map(([role, set]) => ({ role, actions: [...set].sort() }));
}
