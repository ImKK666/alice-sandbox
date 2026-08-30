// web/instructor/Console.tsx —— 讲师控台
//
// 06 号文档识别出的模式：D5（信息公开度）和 D7（报表归属）都选了「讲师可控」，
// **讲师控台的本质就是这份局配置的编辑器**。所以这里没有新概念，只有 session 的几个开关。
//
// 上帝模式（D10 R10）是这一块里最重要的一个按钮：
// 07 号文档说它「写它大概 4 小时，不写它第一堂课就会出事，事后补要 40 小时」。
// 它在 M2 就已经是正规引擎 action 了，这里只是把入口露出来。

import { useState } from 'react';

import { ownersEquity } from '../../engine/ledger.ts';
import type { Disclosure, ReportMode } from '../../engine/session.ts';
import { formatW } from '../components/money.ts';
import { toCsv, download, type CsvRow } from '../export/csv.ts';
import { DISCLOSURE_NAMES, REPORT_MODE_HINTS, REPORT_MODE_NAMES, T } from '../i18n/text.ts';
import { setAnimation, setDisclosure, setReportMode, submitNow, type HotSeat } from '../state/hotseat.ts';

const REPORT_MODES: readonly ReportMode[] = ['auto', 'keyFields', 'manual'];
const DISCLOSURES: readonly Disclosure[] = ['ownOnly', 'ranksOnly', 'full'];

export function InstructorConsole(props: {
  readonly hs: HotSeat;
  readonly setHs: (next: HotSeat) => void;
}): React.JSX.Element {
  const { hs, setHs } = props;
  const [seatId, setSeatId] = useState(hs.game.seats[0]?.id ?? '');
  const [amount, setAmount] = useState('0');
  const [reason, setReason] = useState('');

  const exportGrades = (): void => {
    const rows: CsvRow[] = [
      [T.common.seat, T.hud.cash, T.hud.equity, T.hud.assets, T.hud.liabilities, T.hud.bankrupt],
    ];
    for (const s of hs.game.seats) {
      rows.push([
        s.name,
        formatW(s.cashFen, { grouping: false }),
        formatW(ownersEquity(s), { grouping: false }),
        '',
        '',
        s.bankrupt ? T.common.yes : T.common.no,
      ]);
    }
    download(T.instructor.gradesFileName(hs.game.year), toCsv(rows));
  };

  return (
    <div className="stack">
      <div className="card">
        <h3>{T.instructor.reportMode}</h3>
        <div className="row">
          {REPORT_MODES.map((m) => (
            <button key={m} aria-pressed={hs.session.reportMode === m} className={hs.session.reportMode === m ? 'primary' : ''} onClick={() => setHs(setReportMode(hs, m))}>
              {REPORT_MODE_NAMES[m]}
            </button>
          ))}
        </div>
        <p className="hint">{REPORT_MODE_HINTS[hs.session.reportMode]}</p>
      </div>

      <div className="card">
        <h3>{T.instructor.disclosure}</h3>
        <div className="row">
          {DISCLOSURES.map((d) => (
            <button key={d} aria-pressed={hs.session.disclosure === d} className={hs.session.disclosure === d ? 'primary' : ''} onClick={() => setHs(setDisclosure(hs, d))}>
              {DISCLOSURE_NAMES[d]}
            </button>
          ))}
        </div>
        <p className="hint">{T.meeting.sealedHint}</p>
      </div>

      <div className="card">
        <h3>{T.board.animation}</h3>
        <div className="row">
          <button
            aria-pressed={hs.animation.enabled}
            className={hs.animation.enabled ? 'primary' : ''}
            onClick={() => setHs(setAnimation(hs, { ...hs.animation, enabled: !hs.animation.enabled }))}
          >
            {hs.animation.enabled ? T.board.animationOff : T.board.animationOn}
          </button>
          {([1, 2, 4] as const).map((sp) => (
            <button
              key={sp}
              disabled={!hs.animation.enabled}
              aria-pressed={hs.animation.speed === sp}
              className={hs.animation.speed === sp ? 'primary' : ''}
              onClick={() => setHs(setAnimation(hs, { ...hs.animation, speed: sp }))}
            >
              {sp}× {T.board.speed}
            </button>
          ))}
        </div>
        <p className="hint">{T.board.animationHint}</p>
      </div>

      <div className="card">
        <h3>{T.instructor.adjust}</h3>
        <p className="note">{T.instructor.adjustHint}</p>
        <div className="row">
          <label>
            {T.instructor.adjustSeat}
            <select value={seatId} onChange={(e) => setSeatId(e.target.value)}>
              {hs.game.seats.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {T.instructor.adjustAmount}
            <input className="money" type="number" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
        </div>
        <div className="row">
          <label style={{ flex: 1 }}>
            {T.instructor.adjustReason}
            <input style={{ flex: 1, minWidth: '260px' }} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button
            className="danger"
            disabled={reason.trim() === ''}
            onClick={() =>
              setHs(
                submitNow(
                  hs,
                  { type: 'instructorAdjust', seatId, step: hs.game.step, amount: Math.trunc(Number(amount)), note: reason },
                  T.instructor.adjust,
                ),
              )
            }
          >
            {T.instructor.adjustSubmit}
          </button>
        </div>
        {reason.trim() === '' && <p className="hint">{T.instructor.reasonRequired}</p>}
      </div>

      <div className="card">
        <h3>{T.instructor.exportGrades}</h3>
        <p className="hint">{T.reports.exportHint}</p>
        <button onClick={exportGrades}>{T.instructor.exportGrades}</button>
      </div>

      <div className="card">
        <h3>
          {T.instructor.log} · {T.instructor.logCount(hs.game.log.length)}
        </h3>
        <ul className="events">
          {hs.game.log.slice(-120).reverse().map((e) => (
            <li key={e.seq} className={e.cause === 'instructor' ? 'cause-instructor' : undefined}>
              <span className="amt">
                {e.year}-{e.phase === 'quarter' ? `Q${e.quarter}` : e.phase}-{e.step}
              </span>{' '}
              <b>{hs.game.seats.find((s) => s.id === e.seatId)?.name ?? e.seatId}</b> {e.account}{' '}
              <span className="amt">{e.cashDeltaFen === 0 ? '' : formatW(e.cashDeltaFen, { sign: true })}</span> {e.note}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
