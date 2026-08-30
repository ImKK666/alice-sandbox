// web/board/board-values.ts —— 格位取值
//
// 几何在 `board-layout.ts`，状态在引擎里，这里是两者的接线。分开是有理由的：
// 换配色、换布局不该动取值；改规则不该动坐标。
//
// ---------------------------------------------------------------------------
// 一处必须说明的对应：**应付款四格放的是「已下单未入库的原料」**
//
// 引擎的 `Seat` 里没有「应付款」这个字段，因为这个游戏里唯一的应付款就是原料订单：
// 下单不付钱、入库才付钱（S040 / S095）。所以盘面的应付款一~四期，
// 对应的是「还有几季到货」的那批料单的**货款**。
// 这不是我编的映射，是盘面上那四个格子本来的用法 —— R3/R4 提前 2 季，
// 它们的货款在盘面上就该待在「二期」格里。

import { productionLinesValue } from '../../engine/ledger.ts';
import type { Rules } from '../../engine/rules.ts';
import type { IsoId, MarketId, MaterialId, ProductId, Seat } from '../../engine/types.ts';
import { formatW } from '../components/money.ts';
import { ISO_NAMES, PRODUCT_NAMES, T } from '../i18n/text.ts';
import { factoryOfSlot, type BoardCell } from './board-layout.ts';

export type CellValue = {
  /** 格子里最显眼的那个数或标记；空格给 '' */
  readonly primary: string;
  /** 副标：产品名、剩余季数、期数进度 */
  readonly secondary: string;
  /** 有内容 —— 界面据此加粗边框，空格保持灰 */
  readonly filled: boolean;
  /** 筹码枚数。0 表示这格不放筹码（如资格牌） */
  readonly chips: number;
};

const EMPTY: CellValue = { primary: '', secondary: '', filled: false, chips: 0 };

function money(fen: number, chips = 1): CellValue {
  if (fen === 0) return EMPTY;
  return { primary: formatW(fen), secondary: '', filled: true, chips };
}

/**
 * 线位号 → 这条线。
 *
 * 引擎里的 `Line` 只记 `factoryId`，不记「盘面第几格」—— 那是界面的事。
 * 分配规则：大厂房里的线按 id 升序占 1~6 位，小厂房的占 7~10 位。
 * 按 id 排是为了**确定**：同一份状态两次渲染，产线不会在盘面上跳来跳去。
 */
export function lineAtSlot(seat: Seat, slot: number): Seat['lines'][number] | null {
  const wanted = factoryOfSlot(slot);
  const inFactory = seat.lines
    .filter((l) => {
      const f = seat.factories.find((x) => x.id === l.factoryId);
      return f !== undefined && f.type === wanted;
    })
    .slice()
    .sort((a, b) => a.id - b.id);
  const offset = wanted === 'large' ? slot - 1 : slot - 7;
  return inFactory[offset] ?? null;
}

/** 还有 n 季到货的料单货款（n = 1…4，对应应付款一~四期） */
function payableAt(seat: Seat, quartersAway: number, rules: Rules, year: number, quarter: number): number {
  let total = 0;
  // 年初 / 年末阶段的 quarter 是 0（flow.ts 的约定），按第 1 季算，
  // 否则整列会往后偏一格 —— 这种偏移在界面上看起来完全正常，只是数字对不上
  const q = quarter === 0 ? 1 : quarter;
  for (const o of seat.materialOrders) {
    const away = (o.arrivesYear - year) * rules.global.quartersPerYear + (o.arrivesQuarter - q);
    if (away === quartersAway) total += o.qty * rules.materials[o.material].unitPriceFen;
  }
  return total;
}

export function valueOf(cell: BoardCell, seat: Seat, rules: Rules, year: number, quarter: number): CellValue {
  switch (cell.kind) {
    case 'cash':
      return { primary: formatW(seat.cashFen), secondary: '', filled: true, chips: 1 };

    case 'receivable': {
      const fen = seat.receivablesFen[(cell.index ?? 1) - 1] ?? 0;
      return money(fen);
    }

    case 'payable':
      return money(payableAt(seat, cell.index ?? 1, rules, year, quarter));

    case 'loanLong':
    case 'loanShort':
    case 'loanOther': {
      const kind = cell.kind === 'loanLong' ? 'long' : cell.kind === 'loanShort' ? 'short' : 'other';
      // 贷款放法（S032）：一个空桶放进对应格，桶里放张字条写金额。
      // 长贷按剩余**年**数放 FY 格，短贷与其他按剩余**季**数放 Q 格。
      const here = seat.loans.filter((l) => l.kind === kind && l.remaining === cell.index);
      if (here.length === 0) return EMPTY;
      const total = here.reduce((a, l) => a + l.principalFen, 0);
      return { primary: formatW(total), secondary: '', filled: true, chips: here.length };
    }

    case 'line': {
      const line = lineAtSlot(seat, cell.index ?? 0);
      if (line === null) return EMPTY;
      if (!line.built) {
        return {
          primary: T.panels.building,
          secondary: T.labels.phaseOf(line.installPaidPhases, line.installTotalPhases),
          filled: true,
          chips: 0,
        };
      }
      if (line.inProgress === null) {
        return { primary: T.labels.idle, secondary: '', filled: true, chips: 0 };
      }
      return {
        primary: formatW(line.inProgress.directCostFen),
        secondary: T.panels.remainingQuarters(line.inProgress.remainingQuarters),
        filled: true,
        chips: 1,
      };
    }

    case 'tag': {
      const line = lineAtSlot(seat, cell.index ?? 0);
      if (line === null) return EMPTY;
      // 标识牌翻正面 = 贴上了产品；没贴的线不能投产（第 10 步会拒）
      if (line.product === null) return { primary: T.panels.noProduct, secondary: '', filled: false, chips: 0 };
      return { primary: PRODUCT_NAMES[line.product], secondary: '', filled: true, chips: 0 };
    }

    case 'netValue': {
      const line = lineAtSlot(seat, cell.index ?? 0);
      if (line === null) return EMPTY;
      // 租赁线不是自有资产，盘面上这一格恒为 0（04 §2-9）
      const net = productionLinesValue({ ...seat, lines: [line] }, rules);
      return money(net);
    }

    case 'materialWarehouse': {
      const n = seat.materials[cell.key as MaterialId];
      return n === 0 ? EMPTY : { primary: String(n), secondary: T.units.grain, filled: true, chips: n };
    }

    case 'materialTransit': {
      // 在途 = 还要 2 季才到（只有 R3/R4 会落在这里）
      const q = quarter === 0 ? 1 : quarter;
      const n = seat.materialOrders
        .filter((o) => o.material === cell.key && (o.arrivesYear - year) * rules.global.quartersPerYear + (o.arrivesQuarter - q) >= 2)
        .reduce((a, o) => a + o.qty, 0);
      return n === 0 ? EMPTY : { primary: String(n), secondary: T.units.grain, filled: true, chips: n };
    }

    case 'materialOrder': {
      const n = seat.materialOrders.filter((o) => o.material === cell.key).reduce((a, o) => a + o.qty, 0);
      return n === 0 ? EMPTY : { primary: String(n), secondary: T.units.grain, filled: true, chips: 0 };
    }

    case 'productWarehouse': {
      const n = seat.finishedGoods[cell.key as ProductId];
      return n === 0 ? EMPTY : { primary: String(n), secondary: T.units.piece, filled: true, chips: n };
    }

    case 'productOrder': {
      const open = seat.orders.filter((o) => o.product === cell.key && o.deliveredQuarter === 0 && !o.defaulted);
      if (open.length === 0) return EMPTY;
      const qty = open.reduce((a, o) => a + o.qty, 0);
      return { primary: String(open.length), secondary: `${qty}${T.units.piece}`, filled: true, chips: 0 };
    }

    case 'market': {
      const m = cell.key as MarketId;
      if (seat.marketAccess.includes(m)) return { primary: T.labels.qualified, secondary: '', filled: true, chips: 0 };
      const done = seat.marketPhases[m];
      if (done === 0) return EMPTY;
      return { primary: T.labels.phaseOf(done, rules.markets[m].phasesRequired), secondary: '', filled: false, chips: 0 };
    }

    case 'license': {
      const p = cell.key as ProductId;
      if (seat.licenses.includes(p)) return { primary: T.labels.qualified, secondary: '', filled: true, chips: 0 };
      const done = seat.rndPhases[p];
      if (done === 0) return EMPTY;
      return { primary: T.labels.phaseOf(done, rules.products[p].devQuarters), secondary: '', filled: false, chips: 0 };
    }

    case 'iso': {
      const i = cell.key as IsoId;
      if (seat.isoQualified.includes(i)) return { primary: T.labels.qualified, secondary: '', filled: true, chips: 0 };
      const done = seat.isoPhases[i];
      if (done === 0) return EMPTY;
      return { primary: T.labels.phaseOf(done, rules.iso.phasesRequired[i]), secondary: '', filled: false, chips: 0 };
    }

    case 'expense': {
      const fen = seat.expenseZoneFen[cell.key as keyof Seat['expenseZoneFen']] ?? 0;
      return money(fen);
    }
  }
}

/** 卡牌类的格子（资格牌、标识牌）翻正面才算「有」；其余按 filled */
export function isCard(cell: BoardCell): boolean {
  return cell.kind === 'market' || cell.kind === 'license' || cell.kind === 'iso' || cell.kind === 'tag';
}

/** 贷款格里放的是「桶 + 字条」，不是筹码堆（S032） */
export function isBarrel(cell: BoardCell): boolean {
  return cell.kind === 'loanLong' || cell.kind === 'loanShort' || cell.kind === 'loanOther';
}

export { ISO_NAMES };
