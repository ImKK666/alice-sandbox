// web/reports/Reports.tsx —— 三张报表 + 科目流水 + D7 三档遮罩
//
// D7：三档只是同一份科目流水的不同遮罩，引擎只实现一份数据。所以这里也只有一个组件，
// 三档的差别只在「哪些行是 <input>、哪些行直接显示」。
//
// ⚠️ 判错标记同时有**颜色和符号**（`✗ 差 3W`）—— R6，M3 验收第 3 条。
//    只靠颜色会在三种情况下失效：色盲、黑白打印机、以及
//    `print-color-adjust` 默认 economy 且用户的「背景图形」勾选框优先级高于 CSS。

import { useState } from 'react';

import { drillDown } from '../../engine/ledger.ts';
import type { Rules } from '../../engine/rules.ts';
import type { ReportMode } from '../../engine/session.ts';
import type { GameState, Seat } from '../../engine/types.ts';
import { formatW } from '../components/money.ts';
import { toCsv, download, type CsvRow } from '../export/csv.ts';
import { T } from '../i18n/text.ts';
import {
  balanceSheetReport,
  incomeStatementReport,
  isEditable,
  judge,
  overheadReport,
  wrongCount,
  type Report,
  type ReportRow,
} from './model.ts';
import { MoneyInput } from '../components/MoneyInput.tsx';

export type ReportsProps = {
  readonly game: GameState;
  readonly rules: Rules;
  readonly seat: Seat;
  readonly mode: ReportMode;
};

type Entries = Record<string, number | null>;

function Mark(props: { readonly entered: number | null; readonly correctFen: number; readonly revealed: boolean }): React.JSX.Element {
  if (!props.revealed) return <span className="mark">{T.reports.emptyMark}</span>;
  const v = judge(props.entered, props.correctFen);
  if (v.kind === 'ok') return <span className="mark ok">{T.reports.correctMark}</span>;
  if (v.kind === 'empty') {
    return (
      <span className="mark wrong">
        {T.reports.wrongMark} {T.common.empty}
      </span>
    );
  }
  // 符号 + 方向 + 差额，三样都给。少任何一样，黑白打印下就读不出来
  return (
    <span className="mark wrong">
      {T.reports.wrongMark} {T.reports.diff(formatW(v.diffFen, { sign: true }))}
    </span>
  );
}

function ReportTable(props: {
  readonly report: Report;
  readonly mode: ReportMode;
  readonly entries: Entries;
  readonly setEntries: (e: Entries) => void;
  readonly revealed: boolean;
  readonly onDrill: (account: string, label: string) => void;
}): React.JSX.Element {
  const { report, mode, entries, revealed } = props;
  const graded = mode !== 'auto';
  return (
    <table>
      <thead>
        <tr>
          <th>{T.reports.column.item}</th>
          {graded && <th className="money">{T.reports.column.yours}</th>}
          <th className="money">{graded && !revealed ? T.reports.column.answer : T.reports.column.amount}</th>
          {graded && <th>{T.reports.column.mark}</th>}
        </tr>
      </thead>
      <tbody>
        {report.rows.map((row: ReportRow) => {
          const editable = isEditable(row, mode);
          const hideAnswer = graded && editable && !revealed;
          return (
            <tr key={row.key} className={row.kind === 'section' ? 'section' : row.kind === 'total' ? 'total' : undefined}>
              <td style={{ paddingLeft: `${8 + (row.indent ?? 0) * 16}px` }}>
                {row.account === undefined || row.kind === 'section' ? (
                  row.label
                ) : (
                  <button className="small" onClick={() => props.onDrill(row.account ?? '', row.label)}>
                    {row.label}
                  </button>
                )}
              </td>
              {graded && (
                <td className="money">
                  {editable ? (
                    <MoneyInput
                      valueFen={entries[row.key] ?? null}
                      onChange={(fen) => props.setEntries({ ...entries, [row.key]: fen })}
                      ariaLabel={row.label}
                      width={80}
                    />
                  ) : (
                    ''
                  )}
                </td>
              )}
              <td className={row.fen < 0 ? 'money neg' : 'money'}>
                {row.kind === 'section' ? '' : hideAnswer ? T.reports.emptyMark : formatW(row.fen)}
              </td>
              {graded && (
                <td>{editable ? <Mark entered={entries[row.key] ?? null} correctFen={row.fen} revealed={revealed} /> : ''}</td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function Reports({ game, rules, seat, mode }: ReportsProps): React.JSX.Element {
  const [year, setYear] = useState(game.year);
  const [entries, setEntries] = useState<Entries>({});
  const [revealed, setRevealed] = useState(false);
  const [drill, setDrill] = useState<{ readonly account: string; readonly label: string } | null>(null);

  const reports: readonly Report[] = [
    balanceSheetReport(seat, rules),
    incomeStatementReport(game, seat.id, year, rules),
    overheadReport(game, seat.id, year, rules),
  ];
  const wrong = reports.reduce((n, r) => n + wrongCount(r, mode, entries), 0);

  const exportCsv = (): void => {
    const rows: CsvRow[] = [];
    rows.push([T.app.title, seat.name, T.labels.yearNo(year)]);
    for (const r of reports) {
      rows.push([]);
      rows.push([r.title]);
      rows.push([T.reports.column.item, T.reports.column.amount]);
      for (const row of r.rows) {
        if (row.kind === 'section') rows.push([row.label, '']);
        else rows.push([row.label, formatW(row.fen, { grouping: false })]);
      }
    }
    download(T.reports.csvFileName(seat.name, year), toCsv(rows));
  };

  const events = drill === null ? [] : drillDown(game, seat.id, year, drill.account);

  return (
    <div>
      <div className="row no-print" style={{ marginBottom: '12px' }}>
        <label>
          {T.reports.yearPicker}
          <select value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {Array.from({ length: rules.global.years }, (_, i) => i + 1).map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>
        <span className="badge role">{seat.name}</span>
        {mode !== 'auto' && (
          <>
            <button className="primary" onClick={() => setRevealed(true)}>
              {T.reports.check}
            </button>
            {revealed && (
              <>
                <button onClick={() => setRevealed(false)}>{T.reports.checkAgain}</button>
                <span className={wrong === 0 ? 'badge good' : 'badge bad'}>
                  {wrong === 0 ? T.reports.allCorrect : T.reports.wrongCount(wrong)}
                </span>
              </>
            )}
          </>
        )}
        <span className="spacer" style={{ flex: 1 }} />
        <button onClick={() => window.print()}>{T.reports.print}</button>
        <button onClick={exportCsv}>{T.reports.exportCsv}</button>
      </div>
      <p className="hint no-print">{T.reports.printHint}</p>
      <p className="hint no-print">{T.reports.drillHint}</p>

      <div className="print-root">
        {reports.map((r) => (
          <div key={r.id} className="card print-page">
            <h2>
              {r.title} · {seat.name} · {T.labels.yearNo(year)}
            </h2>
            <ReportTable
              report={r}
              mode={mode}
              entries={entries}
              setEntries={setEntries}
              revealed={revealed || mode === 'auto'}
              onDrill={(account, label) => setDrill({ account, label })}
            />
          </div>
        ))}
      </div>

      {drill !== null && (
        <div className="card no-print">
          <div className="row">
            <h3>
              {T.reports.ledger} · {drill.label}
            </h3>
            <button className="small" onClick={() => setDrill(null)}>
              {T.reports.collapse}
            </button>
          </div>
          {events.length === 0 ? (
            <div className="empty-state">{T.reports.noEvents}</div>
          ) : (
            <table className="compact">
              <thead>
                <tr>
                  <th className="money">{T.reports.column.seq}</th>
                  <th>{T.reports.column.when}</th>
                  <th className="money">{T.reports.column.amount}</th>
                  <th className="money">{T.reports.column.cash}</th>
                  <th>{T.reports.column.note}</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.seq} className={e.cause === 'instructor' ? 'cause-instructor' : undefined}>
                    <td className="money">{e.seq}</td>
                    <td>
                      {e.year}-{e.phase === 'quarter' ? `Q${e.quarter}` : e.phase === 'yearStart' ? T.hud.yearStart : T.hud.yearEnd}-
                      {e.step}
                    </td>
                    <td className="money">{formatW(e.amountFen)}</td>
                    <td className={e.cashDeltaFen < 0 ? 'money neg' : 'money'}>
                      {e.cashDeltaFen === 0 ? '' : formatW(e.cashDeltaFen, { sign: true })}
                    </td>
                    <td>{e.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
