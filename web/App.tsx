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
import { ownersEquity, balanceSheet } from '../engine/ledger.ts';
import { RULES, type Rules } from '../engine/rules.ts';
import { DEV_SESSION, withOverrides, type Disclosure, type ReportMode, type Session } from '../engine/session.ts';
import type { Action, GameState, Seat } from '../engine/types.ts';
import { FEN_PER_W } from '../engine/money.ts';
import { DEFAULT_ANIMATION, type AnimationSettings } from './board/animate.ts';
import { Money } from './components/Money.tsx';
import { formatW } from './components/money.ts';
import { DISCLOSURE_NAMES, REPORT_MODE_HINTS, REPORT_MODE_NAMES, T } from './i18n/text.ts';
import { InstructorConsole } from './instructor/Console.tsx';
import { Meeting } from './meeting/Meeting.tsx';
import { modeAfterProbe, probeRoom } from './net/client.ts';
import { HostConsole } from './net/Host.tsx';
import { Join } from './net/Join.tsx';
import { Projector } from './net/Projector.tsx';
import { Online } from './net/Online.tsx';
import { Reports } from './reports/Reports.tsx';
import { ReviewCard } from './reports/ReviewCard.tsx';
import { TourLauncher, TourRoot } from './tour/Tour.tsx';
import type { SeatSummary } from '../server/protocol.ts';
import {
  canUndo,
  createHotSeat,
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

/**
 * 顶栏。
 *
 * ⚠️ 原来这里写的是「1 年 · Q1 · **第 0 步**」和「**第 8 / 606 步**」——
 *    那是引擎的流程表坐标。学生的脑子里没有 606 步，只有「第几年第几季」。
 *    步号换成了一条年度进度条：走到哪儿一眼看得出来，具体第几步不关他的事。
 *
 * 「尚可贷」也拿掉了：它是一个只有在借钱那一步才需要的数，
 * 而那一步的卡片上本来就写着。顶栏只留三个**任何时候都想知道**的数。
 */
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
          : T.hud.quarterOf(g.quarter);
  const done = positionIndex(g);
  const total = totalSteps(hs.rules);
  return (
    <div className="hud">
      <span className="brand">{T.app.title}</span>
      <span className="seat-name">{seat.name}</span>
      <span className="clock">{T.hud.whenOf(g.year, where)}</span>
      <span className="progress" title={T.hud.progressTitle}>
        <span className="progress-fill" style={{ width: `${Math.round((done * 100) / total)}%` }} />
      </span>
      <span className="spacer" />
      {/* 三个数包在一起，是为了新手引导能一次框住它们（web/tour/steps.ts 的 hud-money）。
          `display: contents` 量出来是 0×0，所以这里是一个真的 flex 容器，
          `.hud-stats` 复刻了顶栏的间距，看起来和拆开时一模一样 */}
      <span className="hud-stats" data-tour="hud-money">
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

/**
 * 页签。
 *
 * 原来有六个：`融资 | 财务报表 | 复盘卡 | 盘面 | 讲师控台 | M4 第 1 天：这 3 周该不该花`。
 * 最后那个是**内部决策验证页**（09 号文档自己写着「已完成使命」），它一直挂在
 * 学生的屏幕上。`盘面` 并进了「经营」——  它现在是主屏的常驻右栏，
 * 藏在一个要主动点开的页签里等于 M4 那三周白做。
 */
type Tab = 'play' | 'reports' | 'review' | 'instructor';

/**
 * 模式选择。
 *
 * 页面上有服务端（`GET /api/room` 答得出来）就先给联机进场页，否则直接进单机。
 * 讲师令牌走 URL 的 `?host=` —— 服务端启动时在控制台打印一次，
 * 老师从终端复制一次网址就够了，不用在界面上输一串 32 位十六进制。
 */
type Mode =
  | { readonly kind: 'probing' }
  | { readonly kind: 'offline' }
  | { readonly kind: 'join' }
  /** ★ 讲师控台，**不占席位**。原来要坐进一支队伍才进得去，见 Host.tsx 的 HostConsole */
  | { readonly kind: 'console'; readonly code: string }
  | { readonly kind: 'online'; readonly seatId: string; readonly seatToken: string };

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
  const [animation, setAnimation] = useState<AnimationSettings>(DEFAULT_ANIMATION);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // 「探测到什么」与「据此给哪一屏」拆成两个纯函数放在 `net/client.ts` ——
      // 判据本身才是会出错的地方（404 ≠ 没有服务端），而埋在 useEffect 里的判据
      // 只有真起一台服务器加一个浏览器才碰得到。见那两个函数的注释
      const probe = await probeRoom();
      if (cancelled) return;
      if (probe.kind === 'room') setSeats(probe.seats);
      setMode({ kind: modeAfterProbe(probe, hostRequested) });
    })();
    return () => {
      cancelled = true;
    };
  }, [hostRequested]);

  if (mode.kind === 'probing') return <div className="app" />;
  if (mode.kind === 'join') {
    return (
      <div className="app">
        <Join
          seats={seats}
          hostRequested={hostRequested}
          onJoined={(seatId, seatToken) => setMode({ kind: 'online', seatId, seatToken })}
          onHost={(token) => setHostToken(token)}
          onConsole={(code) => setMode({ kind: 'console', code })}
          onOffline={() => setMode({ kind: 'offline' })}
        />
      </div>
    );
  }
  if (mode.kind === 'console') {
    return (
      <HostConsole
        hostToken={hostToken}
        code={mode.code}
        animation={animation}
        onAnimation={setAnimation}
        onBack={() => setMode({ kind: 'join' })}
      />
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
  const [tab, setTab] = useState<Tab>('play');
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
            <p className="hint">{T.meeting.openHint}</p>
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

  return (
    <div className="app">
      <Hud hs={hs} seat={seat} />

      <div className="tabs no-print" data-tour="tabs">
        {(['play', 'reports', 'review', 'instructor'] as const).map((t) => (
          <button key={t} aria-selected={tab === t} onClick={() => setTab(t)}>
            {t === 'play'
              ? T.tabs.play
              : t === 'reports'
                ? T.tabs.reports
                : t === 'review'
                  ? T.tabs.review
                  : T.tabs.instructor}
          </button>
        ))}
        <span className="spacer" style={{ flex: 1 }} />
        <div className="seatbar" style={{ padding: '4px 0' }} data-tour="seatbar">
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
        {/* 引导入口。⚠️ 只有按钮能待在这一行 —— 遮罩必须挂在 .app 直接子级，
            否则它里面的按钮会吃到 `.tabs button` 的样式（web/tour/Tour.tsx 头部） */}
        <TourLauncher />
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

        {tab === 'play' && <Wizard hs={hs} setHs={setHs} />}
        {tab === 'reports' && <Reports game={hs.game} rules={hs.rules} seat={seat} mode={hs.session.reportMode} />}
        {tab === 'review' && <ReviewCard game={hs.game} rules={hs.rules} seat={seat} />}
        {tab === 'instructor' && <InstructorConsole hs={hs} setHs={setHs} />}

        {hs.lastEvents.length > 0 && tab === 'play' && (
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

      {/* ★ 引导遮罩挂在这里 —— `.app` 的直接子级。
          `position: fixed` 只把元素移出布局流，没有把它移出选择器作用域 */}
      <TourRoot shell="hotseat" paused={false} />
    </div>
  );
}
