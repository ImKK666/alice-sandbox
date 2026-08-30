// 年初第 3 步：广告投放 —— 输入广告费并确认，支出
//
// 广告费按「产品 × 市场」填在广告费投放表上（image18），**密封交裁判**（S183），
// 投入决定订货会的选单顺序（04 §2-5）。广告费投放表从**第二年**才开始 —— 第一年没有订货会。
//
// M1 只实现「花掉一笔广告费」这一半；按格分配与选单排序属于订货会，排在 M2。
import { fail, ok, idle, spendOnExpense, payExpense, type StepContext, type StepMeta } from '../kit.ts';
import { w } from '../../money.ts';
import type { Action, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 3,
  name: '广告投放',
  phase: 'yearStart',
  group: 0,
  role: '营销总监',
  auto: false,
  actions: ['payAdvertising'],
  doc: '02-核心玩法.md §2.2',
  source: 'image13 / image18',
};

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  if (action === null) return idle(ctx, seat);
  if (ctx.year < 2) {
    return fail('NO_ORDER_MEETING', '第一年没有订货会，广告费投放表从第二年开始（image18）');
  }

  // 两种提交形式：按格投放表（进订货会用），或一个总额（只花钱、不参选）
  const ads = action.ads;
  let amountFen: number;
  if (ads !== undefined) {
    amountFen = 0;
    for (const cell of ads) {
      if (!Number.isSafeInteger(cell.amountFen) || cell.amountFen < 0) {
        return fail('BAD_ARGUMENT', `广告费必须是非负整数分，${cell.market}/${cell.product} 收到 ${cell.amountFen}`);
      }
      if (ctx.year < ctx.rules.markets[cell.market].adUnlockYear) {
        return fail(
          'MARKET_LOCKED',
          `第 ${ctx.year} 年还不能投${ctx.rules.markets[cell.market].label}市场的广告（image18：第 ${ctx.rules.markets[cell.market].adUnlockYear} 年解锁）`,
        );
      }
      amountFen += cell.amountFen;
    }
  } else {
    const amountW = action.amount;
    if (amountW === undefined || !Number.isSafeInteger(amountW) || amountW < 0) {
      return fail('BAD_ARGUMENT', `广告费必须是非负整数 W，收到 ${String(amountW)}`);
    }
    amountFen = w(amountW);
  }

  // ⚖️ 裁定：**广告费只按正式轮收一次**。
  //    S182 的「非正式投放」是不花钱的试探轮 —— 若两轮都收费，广告成本平白翻倍，
  //    而 image18 的广告费投放表只有一张；S183「投放完交到裁判处」指的是正式轮的密封提交。
  //    所以本步只在正式轮被调用一次，试探轮走 runner 里 fork 出来的沙箱，不碰真实状态。
  const withAds: Seat = { ...seat, adSpend: ads ?? [] };
  if (amountFen === 0) return ok(ctx, withAds, []);

  return ok(ctx, spendOnExpense(withAds, '广告费', amountFen), [
    payExpense('广告费', amountFen, `第 ${ctx.year} 年广告投放（正式轮，${ads === undefined ? '未按格分配' : `${ads.length} 格`}）`),
  ]);
}
