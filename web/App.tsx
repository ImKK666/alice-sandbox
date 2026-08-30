// web/App.tsx —— 界面外壳
//
// **两个模式，一套组件**（M5）：
//
//   · 单机热座（M3 交付）：引擎直接跑在浏览器里，零服务端、零网络、零认证。
//   · 联机课堂（M5 交付）：客户端**不算状态**，只渲染服务端确认的视图。
//
// 两条路径共用向导 / 报表 / 盘面 / 面板 —— 差别只在「提交之后由谁执行」。
// 单机那条**原样保留**，它就是 07 号文档说的「网络挂了退回单机热座」这张课堂保险：
// 服务器挂了、机房断网了，老师仍然能在自己那台笔记本上把课上完。

import { useEffect, useState } from 'react';

import { advanceTo } from '../engine/apply.ts';
import { positionIndex } from '../engine/flow.ts';
import { ownersEquity, balanceSheet, availableCredit } from '../engine/ledger.ts';
import { RULES, type Rules } from '../engine/rules.ts';
import { DEV_SESSION, withOverrides, type Disclosure, type ReportMode, type Session } from '../engine/session.ts';
import type { Action, GameState, Seat } from '../engine/types.ts';
import { FEN_PER_W } from '../engine/money.ts';
import { Board } from './board/Board.tsx';
import { Spike } from './board/Spike.tsx';
import { Money } from './components/Money.tsx';
import { formatW } from './components/money.ts';
import { DISCLOSURE_NAMES, REPORT_MODE_HINTS, REPORT_MODE_NAMES, T } from './i18n/text.ts';
import { InstructorConsole } from './instructor/Console.tsx';
import { Meeting } from './meeting/Meeting.tsx';
import { Join } from './net/Join.tsx';
import { Projector } from './net/Projector.tsx';
import { Online } from './net/Online.tsx';
import { Reports } from './reports/Reports.tsx';
import { ReviewCard } from './reports/ReviewCard.tsx';
import type { SeatSummary } from '../server/protocol.ts';
import {
  advancePhase,
  canUndo,
  createHotSeat,
  focusOf,
  setActiveSeat,
  submitNow,
  totalSteps,
  undoLast,
  type HotSeat,
} from './state/hotseat.ts';
import { Wizard } from './wizard/Wizard.tsx';

const DEFAULT_NAMES = T.setup.defaultSeatNames;

// ============================================================================
// 开局设置
// ============================================================================

function Setup(props: { readonly onStart: (session: Session, names: readonly string[]) => void }): React.JSX.Element {
  const [teamCount, setTeamCount] = useState(2);
  const [seed, setSeed] = useState<string>(T.setup.defaultSeed);
  const [reportMode, setReportMode] = useState<ReportMode>('auto');
  const [disclosure, setDisclosure] = useState<Disclosure>('ranksOnly');
  const [strict, setStrict] = useState(true);
  const [loanMinW, setLoanMinW] = useState(10);

  return (
    <div className="main">
      <div className="card" style={{ maxWidth: '720px', margin: '40px auto' }}>
        <h1>{T.app.title}</h1>
        <p className="hint">
          {T.app.subtitle} · {T.app.engineNote}
        </p>
        <p className="hint">{T.setup.yearsNote(RULES.global.years)}</p>
        <hr />
        <h3>{T.setup.heading}</h3>
        <div className="stack">
          <div className="row">
            <label>
              {T.setup.teamCount}
              <input
                type="number"
                className="money"
                style={{ width: '60px' }}
                min={1}
                max={6}
                value={teamCount}
                onChange={(e) => setTeamCount(Math.max(1, Math.min(6, Math.trunc(Number(e.target.value)))))}
              />
            </label>
            <span className="hint">{T.setup.teamCountHint}</span>
          </div>
          <div className="row">
            <label>
              {T.setup.seed}
              <input value={seed} onChange={(e) => setSeed(e.target.value)} />
            </label>
            <span className="hint">{T.setup.seedHint}</span>
          </div>
          <div className="row">
            <label>
              {T.setup.reportMode}
              <select value={reportMode} onChange={(e) => setReportMode(e.target.value as ReportMode)}>
                {(['auto', 'keyFields', 'manual'] as const).map((m) => (
                  <option key={m} value={m}>
                    {REPORT_MODE_NAMES[m]}
                  </option>
                ))}
              </select>
            </label>
            <span className="hint">{REPORT_MODE_HINTS[reportMode]}</span>
          </div>
          <div className="row">
            <label>
              {T.setup.disclosure}
              <select value={disclosure} onChange={(e) => setDisclosure(e.target.value as Disclosure)}>
                {(['ownOnly', 'ranksOnly', 'full'] as const).map((d) => (
                  <option key={d} value={d}>
                    {DISCLOSURE_NAMES[d]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row">
            <label>
              <input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} />
              {T.setup.strict}
            </label>
            <span className="hint">{T.setup.strictHint}</span>
          </div>
          <div className="row">
            <label>
              {T.setup.loanMin}
              <input
                type="number"
                className="money"
                style={{ width: '60px' }}
                value={loanMinW}
                onChange={(e) => setLoanMinW(Math.trunc(Number(e.target.value)))}
              />
            </label>
            <span className="hint">{T.setup.loanMinHint}</span>
          </div>
          <button
            className="primary"
            onClick={() =>
              props.onStart(
                withOverrides(DEV_SESSION, {
                  seed,
                  teamCount,
                  reportMode,
                  disclosure,
                  strictLeasedChangeover: strict,
                  loanMinAmountFen: loanMinW * FEN_PER_W,
                  // 界面上每一步都要即时校验，dev 检查必须开着 ——
                  // 实测整局仅 0.044 ms，代价可以忽略
                  devChecks: true,
                }),
                DEFAULT_NAMES.slice(0, teamCount),
              )
            }
          >
            {T.setup.start}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// HUD
// ============================================================================

function Hud(props: { readonly hs: HotSeat; readonly seat: Seat }): React.JSX.Element {
  const { hs, seat } = props;
  const g = hs.game;
  const b = balanceSheet(seat, hs.rules);
  const where =
    g.phase === 'finished'
      ? T.hud.finished
      : g.phase === 'yearStart'
        ? T.hud.yearStart
        : g.phase === 'yearEnd'
          ? T.hud.yearEnd
          : `Q${g.quarter}`;
  return (
    <div className="hud">
      <span className="brand">{T.app.title}</span>
      <span className="clock">
        {g.year} {T.hud.year} · {where} · {T.hud.step(g.step)}
      </span>
      <span className="hint">{T.hud.progress(positionIndex(g), totalSteps(hs.rules))}</span>
      <span className="spacer" />
      <span className="stat">
        <span className="k">{T.hud.cash}</span>
        <span className="v">
          <Money fen={seat.cashFen} />
        </span>
      </span>
      <span className="stat">
        <span className="k">{T.hud.equity}</span>
        <span className="v">
          <Money fen={ownersEquity(seat)} />
        </span>
      </span>
      <span className="stat">
        <span className="k">{T.hud.assets}</span>
        <span className="v">
          <Money fen={b.totalAssetsFen} />
        </span>
      </span>
      <span className="stat">
        <span className="k">{T.hud.credit}</span>
        <span className="v">
          <Money fen={availableCredit(seat, seat.priorYearEquityFen, hs.rules)} />
        </span>
      </span>
    </div>
  );
}

// ============================================================================
// 终局
// ============================================================================

function FinalScreen(props: {
  readonly game: GameState;
  readonly rules: Rules;
  readonly seat: Seat;
  readonly onSeat: (seatId: string) => void;
}): React.JSX.Element {
  const ranked = [...props.game.seats].sort((a, b) => ownersEquity(b) - ownersEquity(a));
  return (
    <div className="main">
      <div className="card">
        <h1>{T.hud.finished}</h1>
        <table>
          <thead>
            <tr>
              <th>{T.meeting.rank}</th>
              <th>{T.common.seat}</th>
              <th className="money">{T.hud.equity}</th>
              <th className="money">{T.hud.cash}</th>
              <th>{T.hud.bankrupt}</th>
            </tr>
          </thead>
          <tbody>
            {ranked.map((s, i) => (
              <tr key={s.id}>
                <td>{i + 1}</td>
                <td>{s.name}</td>
                <td className={ownersEquity(s) < 0 ? 'money neg' : 'money'}>{formatW(ownersEquity(s))}</td>
                <td className={s.cashFen < 0 ? 'money neg' : 'money'}>{formatW(s.cashFen)}</td>
                <td>{s.bankrupt ? T.hud.bankrupt : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 终局这一屏原来是个死胡同：名次一出，学生只知道自己第几名，不知道为什么。
          而这恰恰是复盘课开始的那一刻 —— 所以把复盘卡直接摆在名次下面，
          并留一排队名按钮，让老师能当场翻到任意一队讲评 */}
      <div className="card no-print">
        <div className="row">
          <h3 style={{ margin: 0 }}>{T.review.title}</h3>
          <div className="seatbar">
            {props.game.seats.map((s) => (
              <button key={s.id} aria-pressed={s.id === props.seat.id} onClick={() => props.onSeat(s.id)}>
                {s.name}
              </button>
            ))}
          </div>
        </div>
      </div>
      <ReviewCard game={props.game} rules={props.rules} seat={props.seat} />
    </div>
  );
}

// ============================================================================
// 主界面
// ============================================================================

type Tab = 'wizard' | 'reports' | 'review' | 'board' | 'instructor' | 'spike';

/**
 * 模式选择。
 *
 * 页面上有服务端（`GET /api/room` 答得出来）就先给联机进场页，否则直接进单机。
 * 讲师令牌走 URL 的 `?host=` —— 服务端启动时在控制台打印一次，
 * 老师从终端复制一次网址就够了，不用在界面上输一串 32 位十六进制。
 */
type Mode = { readonly kind: 'probing' } | { readonly kind: 'offline' } | { readonly kind: 'join' } | {
  readonly kind: 'online';
  readonly seatId: string;
  readonly seatToken: string;
};

/**
 * 顶层分路。
 *
 * ⚠️ 分路必须在**组件外层**做，不能写成 `Classroom` 里的一个提前 return ——
 *    那样 hooks 会跟在 return 后面，React 的 hook 顺序规则当场破掉。
 *    这里把它拆成两个组件，各自的 hooks 各自完整。
 */
export function App(): React.JSX.Element {
  const search = typeof location === 'undefined' ? new URLSearchParams() : new URLSearchParams(location.search);
  const path = typeof location === 'undefined' ? '/' : location.pathname;

  // 投影屏是**独立 URL**（07 §C.6）：只读、大字、无控件。
  // 分开的理由不是排版 —— 操作台上有上帝模式按钮和各队隐私数据，投出去等于摆给全班看
  if (path.startsWith('/projector')) {
    return (
      <div className="app">
        <Projector code={search.get('code') ?? ''} />
      </div>
    );
  }
  return <Classroom hostRequested={search.get('host') !== null} />;
}

function Classroom({ hostRequested }: { readonly hostRequested: boolean }): React.JSX.Element {
  const [mode, setMode] = useState<Mode>({ kind: 'probing' });
  const [seats, setSeats] = useState<readonly SeatSummary[]>([]);
  const [hostToken, setHostToken] = useState('');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/room');
        if (!res.ok) throw new Error('no server');
        const body = (await res.json()) as { room: { seats: readonly SeatSummary[] } };
        if (cancelled) return;
        setSeats(body.room.seats);
        setMode({ kind: 'join' });
      } catch {
        // 没有服务端（`npm run dev` 直接开页面）—— 那就是单机热座，这是正常路径不是错误
        if (!cancelled) setMode({ kind: 'offline' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (mode.kind === 'probing') return <div className="app" />;
  if (mode.kind === 'join') {
    return (
      <div className="app">
        <Join
          seats={seats}
          hostRequested={hostRequested}
          onJoined={(seatId, seatToken) => setMode({ kind: 'online', seatId, seatToken })}
          onHost={(token) => setHostToken(token)}
          onOffline={() => setMode({ kind: 'offline' })}
        />
      </div>
    );
  }
  if (mode.kind === 'online') {
    return (
      <Online
        seatId={mode.seatId}
        seatToken={mode.seatToken}
        hostToken={hostToken}
        rules={RULES}
        session={DEV_SESSION}
        onLeave={() => setMode({ kind: 'join' })}
      />
    );
  }
  return <HotSeatApp />;
}

/**
 * 单机热座（M3/M4 交付，原样保留）。
 *
 * 导出是为了让 `tools/render-smoke.mjs` 能直接渲它 —— `App` 本身首屏是
 * 「探测有没有服务端」，在 SSR 里探测跑不了，渲出来是一个空 div，
 * 那样开局设置页就没人测了。
 */
export function HotSeatApp(): React.JSX.Element {
  const [hs, setHs] = useState<HotSeat | null>(null);
  const [tab, setTab] = useState<Tab>('wizard');
  /** 已经开过订货会的年份。0 = 还没开过 */
  const [meetingDoneYear, setMeetingDoneYear] = useState(0);
  const [meetingOpen, setMeetingOpen] = useState(false);

  if (hs === null) {
    return (
      <div className="app">
        <Setup
          onStart={(session, names) => {
            setHs(createHotSeat(RULES, session, names));
            setMeetingDoneYear(0);
          }}
        />
      </div>
    );
  }

  const seat = hs.game.seats.find((s) => s.id === hs.activeSeatId) ?? hs.game.seats[0];
  if (seat === undefined) return <div>{T.errors.noSeat}</div>;

  if (hs.game.phase === 'finished') {
    return (
      <div className="app">
        <Hud hs={hs} seat={seat} />
        <FinalScreen
          game={hs.game}
          rules={hs.rules}
          seat={seat}
          onSeat={(seatId) => setHs(setActiveSeat(hs, seatId))}
        />
      </div>
    );
  }

  // ---------------------------------------------------------------- 订货会闸门
  //
  // 年初第 2 步「新年度规划会议」之后、第 3 步「广告投放」之前开订货会 ——
  // 与无头的 runner.ts 完全同一个时点（那边是 `pos.step === 2`）。
  // 第一年没有订货会：两张赠单直接给，广告费投放表也是从第二年才有（image18）。
  const needsMeeting =
    hs.game.phase === 'yearStart' &&
    meetingDoneYear < hs.game.year &&
    (hs.game.year >= 2 || !hs.rules.orderMeeting.year1HasNoOrderMeeting);

  if (needsMeeting && !meetingOpen) {
    return (
      <div className="app">
        <Hud hs={hs} seat={seat} />
        <div className="main">
          <div className="card" style={{ maxWidth: '720px', margin: '40px auto' }}>
            <h2>
              {T.labels.yearNo(hs.game.year)} · {T.hud.yearStart}
            </h2>
            <p className="hint">{T.wizard.autoNote}</p>
            <button
              className="primary"
              onClick={() => {
                // 先把光标推到第 2 步（跑掉年初第 1、2 两个自动步），再开会 ——
                // 与无头的 runner.ts 同一个时点
                if (hs.game.step < 2) {
                  const warmed = advanceTo(hs.game, positionIndex(hs.game) + (2 - hs.game.step), hs.rules, hs.session);
                  if (warmed.ok) setHs({ ...hs, game: warmed.state, lastEvents: warmed.events });
                }
                setMeetingOpen(true);
              }}
            >
              {T.meeting.yearOf(hs.game.year)}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (needsMeeting && meetingOpen) {
    return (
      <div className="app">
        <Hud hs={hs} seat={seat} />
        <div className="main">
          <Meeting
            game={hs.game}
            rules={hs.rules}
            session={hs.session}
            onDone={(result) => {
              let next = hs;
              // 第 3 步：正式轮的广告投放（真扣款）
              for (const entry of result.ads) {
                if (entry.ads.length === 0) continue;
                const action: Action = { type: 'payAdvertising', seatId: entry.seatId, step: 3, ads: entry.ads };
                next = submitNow(next, action, T.actions.payAdvertising ?? '');
              }
              // 第 4 步：登记选到的订单
              for (const entry of result.awards) {
                if (entry.orders.length === 0) continue;
                const action: Action = { type: 'registerOrders', seatId: entry.seatId, step: 4, orders: entry.orders };
                next = submitNow(next, action, T.actions.registerOrders ?? '');
              }
              setHs(next);
              setMeetingDoneYear(hs.game.year);
              setMeetingOpen(false);
            }}
          />
        </div>
      </div>
    );
  }

  const focus = focusOf(hs.game);

  return (
    <div className="app">
      <Hud hs={hs} seat={seat} />

      <div className="tabs no-print">
        {(['wizard', 'reports', 'review', 'board', 'instructor', 'spike'] as const).map((t) => (
          <button key={t} aria-selected={tab === t} onClick={() => setTab(t)}>
            {t === 'wizard'
              ? focus.kind === 'quarter'
                ? focus.group.title
                : focus.kind === 'yearStart'
                  ? T.hud.yearStart
                  : T.hud.yearEnd
              : t === 'reports'
                ? T.reports.title
                : t === 'review'
                  ? T.review.title
                  : t === 'board'
                    ? T.board.title
                    : t === 'spike'
                      ? T.spike.title
                      : T.instructor.title}
          </button>
        ))}
        <span className="spacer" style={{ flex: 1 }} />
        <div className="seatbar" style={{ padding: '4px 0' }}>
          {hs.game.seats.map((s) => (
            <button
              key={s.id}
              aria-pressed={s.id === hs.activeSeatId}
              className={s.bankrupt ? 'bankrupt' : ''}
              onClick={() => setHs(setActiveSeat(hs, s.id))}
            >
              {s.name}
            </button>
          ))}
        </div>
        <button className="small" disabled={!canUndo(hs)} onClick={() => setHs(undoLast(hs))}>
          {T.wizard.undo}
        </button>
      </div>

      <div className="main">
        {hs.rejections.length > 0 && (
          <div className="errors no-print" style={{ marginBottom: '12px' }}>
            <h4>{T.errors.rejected}</h4>
            <ul>
              {hs.rejections.map((r, i) => (
                <li key={i}>
                  <b>{hs.game.seats.find((s) => s.id === r.seatId)?.name ?? r.seatId}</b> · {r.label} —— {T.errors.reasonPrefix}
                  {r.reason.message}
                </li>
              ))}
            </ul>
          </div>
        )}

        {tab === 'wizard' && (
          <>
            {(focus.kind === 'yearStart' || focus.kind === 'yearEnd') && (
              <div className="card no-print">
                <div className="row">
                  <h3 style={{ margin: 0 }}>{focus.group.title}</h3>
                  <span className="spacer" style={{ flex: 1 }} />
                  <button className="primary" onClick={() => setHs(advancePhase(hs))}>
                    {focus.kind === 'yearStart' ? T.wizard.submitGroup : T.common.next}
                  </button>
                </div>
              </div>
            )}
            <Wizard hs={hs} setHs={setHs} />
          </>
        )}
        {tab === 'reports' && <Reports game={hs.game} rules={hs.rules} seat={seat} mode={hs.session.reportMode} />}
        {tab === 'review' && <ReviewCard game={hs.game} rules={hs.rules} seat={seat} />}
        {tab === 'board' && (
          <Board seat={seat} rules={hs.rules} game={hs.game} animation={hs.animation} lastEvents={hs.lastEvents} />
        )}
        {tab === 'instructor' && <InstructorConsole hs={hs} setHs={setHs} />}
        {tab === 'spike' && <Spike />}

        {hs.lastEvents.length > 0 && tab === 'wizard' && (
          <div className="card no-print">
            <h3>{T.instructor.log}</h3>
            <ul className="events">
              {hs.lastEvents.slice(-40).reverse().map((e) => (
                <li key={e.seq} className={e.cause === 'instructor' ? 'cause-instructor' : undefined}>
                  <b>{hs.game.seats.find((s) => s.id === e.seatId)?.name ?? e.seatId}</b> {e.account}{' '}
                  <span className="amt">{e.cashDeltaFen === 0 ? '' : formatW(e.cashDeltaFen, { sign: true })}</span> {e.note}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
