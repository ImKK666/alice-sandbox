// web/board/routes.ts —— 事件类型 → [起始格位, 目标格位] 对照表
//
// D7 已经规定「每一笔现金流动都是带科目标签的事件」，而**每个事件本质都是
// 「钱从科目 X 移到科目 Y」** —— 所以一个「筹码从格 A 飞到格 B」的组件就能覆盖 80% 的事件类型。
// 07 号文档正是照这个判断选的 View Transitions + WAAPI，本文件是那句话的落地。
//
// ---------------------------------------------------------------------------
// 三条定位规则，按顺序试
//
//   ① 现金流出（cashDeltaFen < 0）→ 现金库 ⇒ 该科目的格
//   ② 现金流入（cashDeltaFen > 0）→ 该科目的格 ⇒ 现金库
//   ③ 不动现金（cashDeltaFen === 0）→ 账面结转，两端都由科目决定（原料⇒在制品、在制品⇒产成品……）
//
// 「该科目的格」靠 `account` + `subject` 两个字段定：
// account 说到「原材料」这一层，subject 说清是 R1 还是 R3。
// 实测第一年 53 笔涉及具体标的的事件，**全部**能定位到唯一格子。
//
// ⚠️ 只演差，绝不改状态。本文件是纯函数，不 import 任何会改东西的东西。

import { ACCOUNT, EXPENSE_ACCOUNTS } from '../../engine/structure.ts';
import type { AccountId, ExpenseAccountId, LedgerEvent } from '../../engine/types.ts';
import { cellById, expenseCellId, type BoardCell } from './board-layout.ts';

/** 一次筹码飞行 */
export type Flight = {
  readonly seq: number;
  /** null = 从盘外来（如年初注资、订单卡发下来） */
  readonly from: BoardCell | null;
  /** null = 飞出盘外（如结账收缴银行） */
  readonly to: BoardCell | null;
  /** 筹码上写的数（分）。恒为正 —— 方向由 from/to 表达，不靠正负号 */
  readonly amountFen: number;
  readonly note: string;
  readonly cause: LedgerEvent['cause'];
};

const CASH = 'cash';

function isExpense(account: AccountId): account is ExpenseAccountId {
  return (EXPENSE_ACCOUNTS as readonly string[]).includes(account);
}

/**
 * 科目（+ 标的）→ 格位 id。定位不到返回 null，调用方据此把这一端当作「盘外」。
 *
 * 贷款的格位取决于**剩余期数**，而事件本身不带这个信息 ——
 * 所以借款一律画在最远的一格（长贷 FY5 / 短贷 Q4），还款一律画在最近的一格（FY1 / Q1）。
 * 这与盘面的实际用法一致：借入时放最远格，逐期往回挪，挪到头即到期（S032）。
 */
export function cellIdFor(event: LedgerEvent): string | null {
  const { account, subject, cashDeltaFen } = event;

  if (isExpense(account)) return expenseCellId(account);

  switch (account) {
    case ACCOUNT.cash:
      return CASH;
    case ACCOUNT.receivables:
      // 收现从「一期」格来（那一格次季到期）；确认应收时按账期落格，
      // 但事件不带账期，所以统一画在一期 —— 动画只是提示方向，精确的期数看盘面本身
      return 'ar-1';
    case ACCOUNT.rawMaterials:
      return subject === undefined ? null : `mat-wh-${subject}`;
    case ACCOUNT.finishedGoods:
      return subject === undefined ? null : `prod-wh-${subject}`;
    case ACCOUNT.workInProgress:
    case ACCOUNT.productionLines:
    case ACCOUNT.constructionInProgress: {
      // subject 形如 'line:3'
      if (subject === undefined || !subject.startsWith('line:')) return null;
      const id = subject.slice('line:'.length);
      // 在制品放在「生产线」格里（盘面上在制品筹码就压在产线上），净值放「净值」格
      const prefix = account === ACCOUNT.productionLines ? 'netvalue' : 'line';
      return slotCellOf(prefix, id);
    }
    case ACCOUNT.longTermLiabilities:
      return cashDeltaFen > 0 ? 'loan-long-5' : 'loan-long-1';
    case ACCOUNT.shortTermLiabilities:
      return cashDeltaFen > 0 ? 'loan-short-4' : 'loan-short-1';
    case ACCOUNT.otherLiabilities:
      return cashDeltaFen > 0 ? 'loan-other-4' : 'loan-other-1';
    case ACCOUNT.factory:
      // 盘面上厂房是生产中心那两块区域本身，没有单独的筹码格 —— 画在 1 号线位上
      return 'line-1';
    case ACCOUNT.salesRevenue:
      return subject === undefined ? null : `prod-order-${subject}`;
    case ACCOUNT.directCost:
      return subject === undefined ? null : `prod-wh-${subject}`;
    case ACCOUNT.taxPayable:
    case ACCOUNT.shareCapital:
      // 这两个在盘面上没有格子（税挂在费用区「税金」，股本就是现金）
      return null;
    default:
      return null;
  }
}

/**
 * 线位 id → 盘面第几格。
 *
 * `board-values.ts` 的 `lineAtSlot()` 是「盘面第 n 格 → 哪条线」，这里要反过来，
 * 而反过来需要席位状态（哪条线在哪个厂房）。事件里没有这个信息，
 * 所以退而求其次：**按线的 id 顺序猜格子**，界面渲染时再用真实映射校正。
 * 见 `flightsOf()` 的 `resolveSlot` 参数。
 */
function slotCellOf(prefix: string, lineId: string): string {
  return `${prefix}#${lineId}`;
}

/** 把 `line#7` 这种占位换成真正的格位 id。resolveSlot 由界面提供（它知道席位状态） */
function resolvePlaceholder(id: string, resolveSlot: (lineId: number) => number | null): string | null {
  const hash = id.indexOf('#');
  if (hash < 0) return id;
  const prefix = id.slice(0, hash);
  const lineId = Number(id.slice(hash + 1));
  const slot = resolveSlot(lineId);
  if (slot === null) return null;
  return `${prefix}-${slot}`;
}

/**
 * 一条事件 → 一次飞行。
 *
 * @param resolveSlot 线 id → 盘面线位号（1~10）。界面从席位状态算，见 board-values.lineAtSlot
 */
export function flightOf(event: LedgerEvent, resolveSlot: (lineId: number) => number | null): Flight | null {
  const amount = Math.abs(event.cashDeltaFen !== 0 ? event.cashDeltaFen : event.amountFen);
  // 零额事件（资格换证、标识牌翻面）不飞筹码 —— 它们是翻牌不是移钱，由 FlipCard 演
  if (amount === 0) return null;

  const raw = cellIdFor(event);
  const resolved = raw === null ? null : resolvePlaceholder(raw, resolveSlot);
  const other = resolved === null ? null : cellById(resolved);
  const cash = cellById(CASH);

  if (event.cashDeltaFen < 0) {
    return { seq: event.seq, from: cash, to: other, amountFen: amount, note: event.note, cause: event.cause };
  }
  if (event.cashDeltaFen > 0) {
    return { seq: event.seq, from: other, to: cash, amountFen: amount, note: event.note, cause: event.cause };
  }

  // 不动现金的账面结转：方向由 amountFen 的正负表达（减少的一端是起点）
  const counter = counterpartOf(event, resolveSlot);
  if (event.amountFen < 0) {
    return { seq: event.seq, from: other, to: counter, amountFen: amount, note: event.note, cause: event.cause };
  }
  return { seq: event.seq, from: counter, to: other, amountFen: amount, note: event.note, cause: event.cause };
}

/**
 * 非现金结转的另一端。
 *
 * 这些结转在引擎里成对出现（原材料 −x 紧跟在制品 +x），所以严格说另一端可以从
 * 相邻事件推。但那样就依赖了事件的顺序，而顺序是步函数的实现细节。
 * 这里改成按科目查一张小表 —— 少一个隐含依赖。
 */
function counterpartOf(event: LedgerEvent, resolveSlot: (lineId: number) => number | null): BoardCell | null {
  const { account, subject } = event;
  const pick = (id: string | null): BoardCell | null => {
    if (id === null) return null;
    const r = resolvePlaceholder(id, resolveSlot);
    return r === null ? null : cellById(r);
  };
  switch (account) {
    // 领料投产：原材料库 → 产线（在制品压在产线上）
    case ACCOUNT.rawMaterials:
      return null; // 另一端是产线，但事件本身不知道是哪条 —— 由配对的「在制品」事件负责画
    // 下线入库：产线 → 产品库
    case ACCOUNT.workInProgress:
      return subject === undefined ? null : pick(`prod-wh-${subject}`);
    case ACCOUNT.finishedGoods:
      return null;
    // 完工转固：在建工程 → 生产线净值
    case ACCOUNT.constructionInProgress:
      return subject === undefined ? null : pick(subject.replace('line:', 'netvalue#'));
    case ACCOUNT.productionLines:
      return subject === undefined ? null : pick(subject.replace('line:', 'line#'));
    default:
      return null;
  }
}

/** 一批事件 → 一串飞行（丢掉不需要飞的） */
export function flightsOf(
  events: readonly LedgerEvent[],
  resolveSlot: (lineId: number) => number | null,
): readonly Flight[] {
  const out: Flight[] = [];
  for (const e of events) {
    const f = flightOf(e, resolveSlot);
    // 两端都定位不到就没什么可演的
    if (f !== null && (f.from !== null || f.to !== null)) out.push(f);
  }
  return out;
}

/** 这批事件会点亮哪些格子（不飞筹码的翻牌类事件也算） */
export function litCellsOf(
  events: readonly LedgerEvent[],
  resolveSlot: (lineId: number) => number | null,
): readonly string[] {
  const ids = new Set<string>();
  for (const e of events) {
    const raw = cellIdFor(e);
    if (raw === null) continue;
    const resolved = resolvePlaceholder(raw, resolveSlot);
    if (resolved !== null && cellById(resolved) !== null) ids.add(resolved);
  }
  return [...ids].sort();
}
