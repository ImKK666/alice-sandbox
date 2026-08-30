// 季度第 9 步：紧急采购 —— 「随时进行」，输入并确认
//
// ⚙️ 04 §2-3 的补设：仅原材料、单价 ×2、当季立即入库当场付款、无数量限制，
//    差价那一半计入费用区「其他」。
//
// 为什么必须当季到货：它在流程里排第 9 步，紧跟第 10 步「开始下一批生产」之前 ——
// 设计目的就是「这季料不够、想开工」。否则这个位置没有意义。
//
// **不允许紧急采购产成品**：否则可以绕过整个生产系统直接买产品交单，游戏就塌了。
import { addCash, addExpense, cashOnly, fail, idle, nonCash, ok, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 9,
  name: '紧急采购',
  phase: 'quarter',
  group: 3,
  role: '物流总监',
  auto: false,
  actions: ['emergencyPurchase'],
  doc: '04-规则补全与裁定.md §2-3',
  source: 'image13（规则为补设）',
};

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  if (action === null) return idle(ctx, seat);
  if (!ctx.rules.emergencyPurchase.enabled) return fail('DISABLED', '本局未启用紧急采购');

  const material = action.material;
  const qty = action.qty;
  if (material === undefined) return fail('BAD_ARGUMENT', '紧急采购必须指定原材料种类');
  if (qty === undefined || !Number.isSafeInteger(qty) || qty <= 0) {
    return fail('BAD_ARGUMENT', `紧急采购数量必须是正整数，收到 ${String(qty)}`);
  }

  const unit = ctx.rules.materials[material].unitPriceFen;
  const normal = unit * qty;
  const total = normal * ctx.rules.emergencyPurchase.priceMultiplier;
  const premium = total - normal;

  const stock = { ...seat.materials, [material]: seat.materials[material] + qty };
  let next: Seat = { ...addCash(seat, -total), materials: stock as Seat['materials'] };
  next = addExpense(next, '其他', premium);

  return ok(ctx, next, [
    cashOnly('原材料', normal, -total, `紧急采购 ${material} × ${qty}，付 ${fenToW(total)}W`, 'player', material),
    nonCash('其他', premium, `紧急采购加价 ${fenToW(premium)}W 计入「其他」（04 §2-3）`, 'player'),
  ]);
}
