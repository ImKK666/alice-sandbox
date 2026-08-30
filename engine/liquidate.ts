// engine/liquidate.ts —— D6 的破产三级台阶
//
// D6 定的是「**放行 + 三级台阶**」：放行任何操作（只做提示，不硬拦），
// 真断裂时才走台阶：
//
//   第一级  **自动清算** —— 按资产负债表的流动性梯度变现
//   第二级  **高利贷**   —— 启用 04 §2-10 的「其他贷款」：20% 年息、1 年期、不占权益 3 倍额度
//   第三级  **连续两年还不上才出局**
//
// 清算优先级（D6 给的表，就是流动性梯度）：
//
//   | 顺序 | 手段       | 代价                                   |
//   |  1  | 应收款贴现  | 付 10% 贴息                            |
//   |  2  | 卖产成品    | 只回收料钱，加工费全亏                   |
//   |  3  | 卖原材料    | 成本价                                 |
//   |  4  | 厂房贴现    | 九折                                   |
//   |  5  | 变卖产线    | 按残值。**租赁线撤线倒付 6W，可能越卖越穷** |
//
// ⚖️ 裁定（D6 点名要单独裁的「清算死循环」）：
//    **第 5 级跳过残值为负的产线。** 租赁线撤线要倒付 6W —— 一支现金为负的队伍去撤租赁线，
//    只会让缺口更大，这正是 D6 担心的「越卖越穷」。清算的目的是补缺口，
//    一条会加深缺口的手段不该出现在清算梯度里。玩家仍然可以主动撤（那是战略决策），
//    但自动清算不会替他做这个决定。
//
// 本模块**只产出动作**，不直接改状态 —— 所有变化都经 apply() 落地，
// 于是清算的每一笔都带科目标签进事件日志（D7），课后可以逐笔复盘给学生看。

import { fenToW, w } from './money.ts';
import type { Rules } from './rules.ts';
import { MATERIALS, PRODUCTS } from './structure.ts';
import type { Action, Seat } from './types.ts';

export type LiquidationStep = {
  readonly action: Action;
  /** 预计能补多少现金（分），用于决定还要不要继续往下走 */
  readonly estimatedFen: number;
  readonly why: string;
};

/**
 * 第一级：按流动性梯度列出要变现的动作，直到补上缺口为止。
 *
 * @param needFen     还差多少现金（正数）
 * @param currentStep 当前在本季第几步。
 *
 * 前四级走的都是「随时进行」的步（19 应收贴现 / 17 出售库存 / 18 厂房贴现），
 * 本季任何时点都能拉开；**但第五级「变卖产线」是第 8 步**，流程表没把它列进「随时进行」，
 * 所以只有走到第 8 步时才排得上。早期版本忽略了这个区别，
 * 结果第 3 步触发的清算把光标一路拖到第 8 步，中间五步的决策机会被静默吞掉。
 */
export function liquidationPlan(
  seat: Seat,
  rules: Rules,
  needFen: number,
  currentStep: number,
): readonly LiquidationStep[] {
  const out: LiquidationStep[] = [];
  let left = needFen;
  const at = (type: Action['type'], step: number, extra: Partial<Action>): Action =>
    ({ type, seatId: seat.id, step, ...extra }) as Action;

  // ---- 1. 应收款贴现（付 10% 贴息）
  const receivable = seat.receivablesFen.reduce((a, b) => a + b, 0);
  if (left > 0 && receivable > 0) {
    // 贴 X 面额只到手 X×90%，所以要贴的面额比缺口大
    const wantFen = Math.min(receivable, left + Math.ceil(left / 9));
    const faceW = Math.ceil(wantFen / w(1));
    const cappedW = Math.min(faceW, Math.floor(receivable / w(1)));
    if (cappedW > 0) {
      const gets = w(cappedW) - Math.round(w(cappedW) / 10);
      out.push({
        action: at('discountReceivable', 19, { faceValue: cappedW }),
        estimatedFen: gets,
        why: `应收款贴现 ${cappedW}W，付 10% 贴息得 ${fenToW(gets)}W`,
      });
      left -= gets;
    }
  }

  // ---- 2. 卖产成品（只回收料钱，加工费全亏）
  //
  // ⚖️ 裁定：**只卖没被订单占用的那部分。**
  //    这是 D6「清算死循环」那条待裁问题的另一面。一个 P2 卖掉只回收 2W 料钱，
  //    但它如果是某张 15W 订单的交货物，卖掉就等于把那张单变成违约 ——
  //    赔 3W 罚款、丢掉 15W 收入，为了 2W 现金。
  //    批量跑局时这条看得很清楚：现金一转负，自动清算就把待交的货卖光，
  //    于是「投产 3 件、交货 0 件」，第二年连本带利崩掉。
  //    清算的目的是补缺口，不是制造更大的窟窿 —— 与「不撤残值为负的租赁线」是同一条原则。
  const committed: Record<string, number> = { P1: 0, P2: 0, P3: 0, P4: 0 };
  for (const o of seat.orders) {
    if (o.deliveredQuarter !== 0 || o.defaulted) continue;
    committed[o.product] = (committed[o.product] ?? 0) + o.qty;
  }
  for (const p of PRODUCTS) {
    if (left <= 0) break;
    const have = seat.finishedGoods[p] - (committed[p] ?? 0);
    if (have <= 0) continue;
    const unit = rules.liquidation.sellFinishedGoodsPriceFen[p];
    if (unit <= 0) continue;
    const qty = Math.min(have, Math.ceil(left / unit));
    out.push({
      action: at('sellInventory', 17, { product: p, qty }),
      estimatedFen: unit * qty,
      why: `出售 ${qty} 个 ${p}，只回收料钱 ${fenToW(unit * qty)}W（加工费亏掉）`,
    });
    left -= unit * qty;
  }

  // ---- 3. 卖原材料（成本价，没有损益）
  for (const m of MATERIALS) {
    if (left <= 0) break;
    const have = seat.materials[m];
    if (have <= 0) continue;
    const unit = rules.liquidation.sellMaterialUnitPriceFen;
    const qty = Math.min(have, Math.ceil(left / unit));
    out.push({
      action: at('sellInventory', 17, { material: m, qty }),
      estimatedFen: unit * qty,
      why: `出售 ${qty} 颗 ${m}，成本价回收 ${fenToW(unit * qty)}W`,
    });
    left -= unit * qty;
  }

  // ---- 4. 厂房贴现（九折）。只处置空厂房 —— 里面还有产线就动不了
  for (const f of seat.factories) {
    if (left <= 0) break;
    if (!f.owned) continue;
    if (seat.lines.some((l) => l.factoryId === f.id)) continue;
    const price = rules.factories[f.type].sellPriceFen;
    const gets = price - Math.round(price / 10);
    out.push({
      action: at('discountFactory', 18, { factoryId: f.id }),
      estimatedFen: gets,
      why: `${rules.factories[f.type].label}贴现，${fenToW(price)}W 打九折得 ${fenToW(gets)}W`,
    });
    left -= gets;
  }

  // ---- 5. 变卖产线（按残值）。**跳过残值为负的**，见文件顶部的裁定。
  //         只有走到第 8 步才办得了 —— 它不是「随时进行」的步。
  const LINE_STEP = 8;
  for (const line of seat.lines) {
    if (left <= 0 || currentStep !== LINE_STEP) break;
    if (line.inProgress !== null) continue; // 线上还有在制品，卖不了
    const salvage = rules.lines[line.type].salvageFen;
    if (salvage <= 0) continue; // 租赁线倒付 6W —— 越卖越穷，自动清算不碰
    out.push({
      action: at('sellLine', 8, { lineType: line.type, lineId: line.id }),
      estimatedFen: salvage,
      why: `变卖${rules.lines[line.type].label}，按残值收回 ${fenToW(salvage)}W`,
    });
    left -= salvage;
  }

  return out;
}

/**
 * 第二级：高利贷。只在清算完仍然为负时申请，且只能在季初第 3 步办理
 * （贷款只在季初可申请，这是规则本身，不是实现限制）。
 */
export function emergencyLoan(seat: Seat, rules: Rules): Action | null {
  if (!rules.loans.otherLoans.enabled) return null;
  if (seat.cashFen >= 0) return null;
  const needW = Math.ceil(-seat.cashFen / w(1));
  const minW = Math.ceil(rules.loans.minAmountFen / w(1));
  const amountW = Math.max(needW, minW);
  return { type: 'applyOtherLoan', seatId: seat.id, step: 3, amount: amountW };
}

/**
 * 第三级：连续两年还不上才出局（D6）。
 * 判定放在年末结账之后 —— 那时本年的账已经全部结清，现金是最终数。
 */
export function isInsolventAtYearEnd(seat: Seat): boolean {
  return seat.cashFen < 0;
}
