// web/reports/ReviewCard.tsx —— 年末复盘卡（M8）
//
// 全部数字来自 `review-card.ts`，本文件只管排版。分成四块，顺序就是复盘课的顺序：
//
//   ① 这一年发生了什么   —— 带符号的几句话，学生先读这个
//   ② 押下去 vs 拿回来   —— 两栏对照，一眼看出差距
//   ③ 利润桥             —— 接的单在哪一层漏掉的
//   ④ 现金桥             —— 钱去哪了 + 全年最低点
//
// ⚠️ 诊断的严重程度**同时用符号和颜色**（`✗ ! ✓`）。理由与报表判错标记完全一样（R6）：
//    这张卡是要打印发下去的，而黑白纸上颜色不存在，`print-color-adjust` 又拦不住
//    用户的「背景图形」勾选框。少了符号，发下去的就是一张看不出轻重的纸。

import { useState } from 'react';

import type { Rules } from '../../engine/rules.ts';
import type { GameState, Seat } from '../../engine/types.ts';
import { formatW } from '../components/money.ts';
import { Rich } from '../components/Rich.tsx';
import { T } from '../i18n/text.ts';
import { playedYears, reviewCard, type BridgeLine, type CashFlowRow, type Finding } from './review-card.ts';

export type ReviewCardProps = {
  readonly game: GameState;
  readonly rules: Rules;
  readonly seat: Seat;
};

/** 金额单元格。负数走 `.neg`，等宽数字靠 `.money` 的字体栈 */
function Amount(props: { readonly fen: number; readonly sign?: boolean }): React.JSX.Element {
  return (
    <td className={props.fen < 0 ? 'money neg' : 'money'}>
      {formatW(props.fen, props.sign === true ? { sign: true } : undefined)}
    </td>
  );
}

function Findings(props: { readonly findings: readonly Finding[] }): React.JSX.Element {
  return (
    <ul className="findings">
      {props.findings.map((f) => (
        <li key={f.key} className={`finding ${f.severity}`}>
          <span className="mark" aria-hidden="true">
            {T.review.findings.severityMark[f.severity]}
          </span>
          <span>
            <Rich text={f.text} />
          </span>
        </li>
      ))}
    </ul>
  );
}

function BridgeTable(props: { readonly lines: readonly BridgeLine[] }): React.JSX.Element {
  return (
    <table className="bridge">
      <thead>
        <tr>
          <th>{T.reports.column.item}</th>
          <th className="money">{T.reports.column.amount}</th>
        </tr>
      </thead>
      <tbody>
        {props.lines.map((l) => (
          <tr key={l.key} className={l.kind === 'close' ? 'total' : l.kind === 'subtotal' ? 'subtotal' : undefined}>
            <td className={l.kind === 'add' || l.kind === 'sub' ? 'indent' : undefined}>{l.label}</td>
            <Amount fen={l.fen} sign={l.kind === 'add' || l.kind === 'sub'} />
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CashTable(props: {
  readonly rows: readonly CashFlowRow[];
  readonly openingFen: number;
  readonly inFen: number;
  readonly outFen: number;
  readonly closingFen: number;
}): React.JSX.Element {
  const c = T.review.cash;
  return (
    <table className="bridge">
      <thead>
        <tr>
          <th>{c.column.account}</th>
          <th className="money">{c.column.in}</th>
          <th className="money">{c.column.out}</th>
          <th className="money">{c.column.net}</th>
          <th className="money">{c.column.count}</th>
        </tr>
      </thead>
      <tbody>
        <tr className="subtotal">
          <td>{T.review.promise.openingCash}</td>
          <td className="money" />
          <td className="money" />
          <Amount fen={props.openingFen} />
          <td className="money" />
        </tr>
        {props.rows.map((r) => (
          <tr key={r.account}>
            <td className="indent">{r.account}</td>
            <td className="money">{r.inFen === 0 ? '' : formatW(r.inFen)}</td>
            <td className="money">{r.outFen === 0 ? '' : formatW(r.outFen)}</td>
            <Amount fen={r.netFen} sign />
            <td className="money">{r.count}</td>
          </tr>
        ))}
        <tr className="subtotal">
          <td>{T.common.total}</td>
          <td className="money">{formatW(props.inFen)}</td>
          <td className="money">{formatW(props.outFen)}</td>
          <Amount fen={props.inFen - props.outFen} sign />
          <td className="money" />
        </tr>
        <tr className="total">
          <td>{T.review.result.closingCash}</td>
          <td className="money" />
          <td className="money" />
          <Amount fen={props.closingFen} />
          <td className="money" />
        </tr>
      </tbody>
    </table>
  );
}

export function ReviewCard({ game, rules, seat }: ReviewCardProps): React.JSX.Element {
  const years = playedYears(game, seat.id);
  const latest = years[years.length - 1] ?? game.year;
  const [year, setYear] = useState(latest);

  if (years.length === 0) {
    return (
      <div className="card">
        <div className="empty-state">
          <b>{T.review.title}</b>
          {T.review.noData}
        </div>
      </div>
    );
  }

  // 选中的年份可能因为换队而不存在（各队出局时间不同），退回到该队最后打过的一年
  const shown = years.includes(year) ? year : latest;
  const card = reviewCard(game, seat, shown, rules);
  const r = T.review;

  return (
    <div>
      <div className="row no-print" style={{ marginBottom: '12px' }}>
        <label>
          {r.yearPicker}
          <select value={shown} onChange={(e) => setYear(Number(e.target.value))}>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>
        <span className="badge role">{seat.name}</span>
        <span className={card.closed ? 'badge good' : 'badge anytime'}>{card.closed ? r.closed : r.inProgress}</span>
        <span className="spacer" style={{ flex: 1 }} />
        <button onClick={() => window.print()}>{r.print}</button>
      </div>
      <p className="hint no-print">{r.printHint} · {r.sourceNote}</p>
      {!card.closed && <p className="hint no-print">{r.inProgressHint}</p>}

      <div className="print-root review">
        <h1>{r.heading(seat.name, shown)}</h1>

        {/* ① 先读的是这几句话，不是表 */}
        <div className="card">
          <h3>{r.findings.title}</h3>
          <Findings findings={card.findings} />
        </div>

        {/* ② 押下去 vs 拿回来 */}
        <div className="review-cols">
          <div className="card">
            <h3>{r.promise.title}</h3>
            <table className="compact">
              <tbody>
                <tr>
                  <td>{r.promise.openingCash}</td>
                  <Amount fen={card.openingCashFen} />
                </tr>
                <tr>
                  <td>{r.promise.openingEquity}</td>
                  <Amount fen={card.openingEquityFen} />
                </tr>
                <tr>
                  <td>
                    {r.promise.orders} <span className="hint">{r.promise.ordersCount(card.orders.taken)}</span>
                  </td>
                  <Amount fen={card.orders.takenFen} />
                </tr>
                <tr>
                  <td>{r.promise.ad}</td>
                  <Amount fen={card.adSpendFen} />
                </tr>
                <tr>
                  <td>{r.promise.longLoan}</td>
                  <Amount fen={card.longLoanTakenFen} />
                </tr>
              </tbody>
            </table>
            <p className="hint">
              <Rich text={r.promise.note} />
            </p>
          </div>

          <div className="card">
            <h3>{r.result.title}</h3>
            <table className="compact">
              <tbody>
                <tr>
                  <td>{r.result.closingCash}</td>
                  <Amount fen={card.closingCashFen} />
                </tr>
                <tr>
                  <td>{r.result.closingEquity}</td>
                  <Amount fen={card.closingEquityFen} />
                </tr>
                <tr>
                  <td>
                    {r.result.delivered}{' '}
                    <span className="hint">{r.promise.ordersCount(card.orders.delivered)}</span>
                  </td>
                  <Amount fen={card.orders.deliveredFen} />
                </tr>
                <tr className={card.orders.missed > 0 ? 'cell-wrong-row' : undefined}>
                  <td>
                    {r.result.missed} <span className="hint">{r.promise.ordersCount(card.orders.missed)}</span>
                  </td>
                  <Amount fen={-card.orders.missedFen} />
                </tr>
                <tr className="total">
                  <td>{r.result.netProfit}</td>
                  <Amount fen={card.netProfitFen} sign />
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* ③ 利润桥 */}
        <div className="card print-page">
          <h2>{r.bridge.title}</h2>
          <p className="hint">{r.bridge.note}</p>
          <BridgeTable lines={card.profit} />
        </div>

        {/* ④ 现金桥 */}
        <div className="card">
          <h2>{r.cash.title}</h2>
          <p className="hint">{r.cash.note}</p>
          <CashTable
            rows={card.cash}
            openingFen={card.openingCashFen}
            inFen={card.cashInFen}
            outFen={card.cashOutFen}
            closingFen={card.closingCashFen}
          />
          {card.lowPoint !== null && (
            <div className="lowpoint">
              <div className="row">
                <b>{r.cash.lowPoint}</b>
                <span className={card.lowPoint.cashFen < 0 ? 'money-text neg' : 'money-text'}>
                  {formatW(card.lowPoint.cashFen)}
                </span>
                <span className="hint">{r.cash.lowPointAt(card.lowPoint.when)}</span>
              </div>
              <div className="hint">{card.lowPoint.note}</div>
              <div className="hint">{r.cash.lowPointNote}</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
