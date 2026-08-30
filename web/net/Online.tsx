// web/net/Online.tsx —— 联机课堂的外壳
//
// 与单机热座的 App 是**同一批组件**：向导 / 报表 / 盘面全部原样复用，
// 差别只有三处，每一处都对应 M5 的一条交付：
//
//   ① 提交走 POST，不在本机跑引擎（验收第 1 条「无失步」）
//   ② 多一道冻结遮罩（验收第 5 条）
//   ③ 订货会是**联机**的：密封投放屏障 + 回合令牌 + 硬倒计时（07 §R4）
//
// 席位条上多了「在线 / 掉线 / 托管 / 已交」四个状态 —— 全班同步推进时，
// 「还在等谁」是老师每三十秒要看一眼的东西。

import { useEffect, useMemo, useRef, useState } from 'react';

import { balanceSheet, ownersEquity } from '../../engine/ledger.ts';
import { positionIndex } from '../../engine/flow.ts';
import type { Rules } from '../../engine/rules.ts';
import type { Session } from '../../engine/session.ts';
import type { StepGroup } from '../../engine/groups.ts';
import type { AnimationSettings } from '../board/animate.ts';
import { Money } from '../components/Money.tsx';
import { formatW } from '../components/money.ts';
import { MoneyInput } from '../components/MoneyInput.tsx';
import { T, MARKET_NAMES, PRODUCT_NAMES } from '../i18n/text.ts';
import { Reports } from '../reports/Reports.tsx';
import { ReviewCard } from '../reports/ReviewCard.tsx';
import { TourLauncher, TourRoot } from '../tour/Tour.tsx';
import { Wizard } from '../wizard/Wizard.tsx';
import { draftPick, hostCommand, openStream, standingsUrl, submitAds, submitQueue, type NetStatus } from './client.ts';
import {
  applyFrame,
  asHotSeat,
  clearLocal,
  dequeueLocal,
  emptyOnline,
  enqueueLocal,
  isReady,
  setAnimation,
  waitingFor,
  type Online as OnlineState,
} from './store.ts';
import { HostPanel } from './Host.tsx';

export type OnlineProps = {
  readonly seatId: string;
  readonly seatToken: string;
  readonly hostToken: string;
  readonly rules: Rules;
  readonly session: Session;
  readonly onLeave: () => void;
};

/**
 * 复盘卡在联机下同样可用：它只读**自己的**科目流水（`ClientView.log` 本来就只有自己的），
 * 所以不需要服务端多下发一个字节，也不会泄漏别队的任何东西。
 */
type Tab = 'play' | 'reports' | 'review' | 'host';

export function Online(props: OnlineProps): React.JSX.Element {
  const [online, setOnline] = useState<OnlineState>(() => emptyOnline(props.seatId, props.seatToken, props.hostToken));
  const [status, setStatus] = useState<NetStatus>('connecting');
  const [tab, setTab] = useState<Tab>('play');
  const stateRef = useRef(online);
  stateRef.current = online;

  useEffect(() => {
    const stream = openStream(
      props.seatToken,
      (frame) => setOnline((prev) => applyFrame(prev, frame)),
      (s) => setStatus(s),
    );
    return () => stream.close();
  }, [props.seatToken]);

  const hs = useMemo(() => asHotSeat(online, props.rules, props.session), [online, props.rules, props.session]);
  const room = online.room;

  if (hs === null || room === null) {
    // 错误态要说「接下来怎么办」，不能只说「连不上」（M8 的空状态/错误态文案）。
    // 课堂上「连不上服务器」这五个字会让老师停在那里等 —— 而正确动作是刷新，
    // 再不行就退回单机热座，那是 07 号文档给的那张保险，得有人告诉他还有这张牌
    return (
      <div className="main">
        <div className="card" style={{ maxWidth: '520px', margin: '80px auto' }}>
          <h3>{T.net.status[status]}</h3>
          {status === 'lost' && (
            <>
              <p className="hint">{T.net.lostHint}</p>
              <div className="row">
                <button className="primary" onClick={() => location.reload()}>
                  {T.net.retry}
                </button>
                <button onClick={props.onLeave}>{T.net.changeIdentity}</button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  const seat = hs.game.seats.find((s) => s.id === props.seatId);
  if (seat === undefined) return <div className="card">{T.errors.noSeat}</div>;

  const send = async (group: StepGroup): Promise<void> => {
    void group;
    const key = room.group?.key;
    if (key === undefined) return;
    await submitQueue(
      props.seatToken,
      key,
      online.queue.map((q) => ({ id: q.id, label: q.label, action: q.action })),
    );
  };

  const bs = balanceSheet(seat, props.rules);
  const waiting = waitingFor(online);
  const ready = isReady(online);

  return (
    <div className="app">
      <div className="hud">
        <span className="brand">{T.app.title}</span>
        <span className="seat-name">{seat.name}</span>
        <span className="clock">
          {T.hud.whenOf(room.year, room.roomPhase === 'draft' ? T.meeting.title : T.hud.quarterOf(room.quarter))}
        </span>
        <span className="progress" title={T.hud.progressTitle}>
          <span
            className="progress-fill"
            style={{ width: `${Math.round((positionIndex(hs.game) * 100) / (101 * room.totalYears))}%` }}
          />
        </span>
        <span className="spacer" />
        {/* 与单机顶栏同一个包法、同一个锚点 —— 引导两套外壳共用一条步骤表 */}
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
              <Money fen={bs.totalAssetsFen} />
            </span>
          </span>
        </span>
        <span className={status === 'live' ? 'badge role' : 'badge anytime'}>{T.net.status[status]}</span>
        <button className="small" onClick={props.onLeave}>
          {T.net.changeIdentity}
        </button>
      </div>

      {room.frozen && <FrozenOverlay />}

      <div className="tabs no-print" data-tour="tabs">
        {(
          ['play', 'reports', 'review', ...(props.hostToken === '' ? [] : (['host'] as const))] as readonly Tab[]
        ).map((t) => (
          <button key={t} aria-selected={tab === t} onClick={() => setTab(t)}>
            {t === 'play'
              ? T.tabs.play
              : t === 'reports'
                ? T.tabs.reports
                : t === 'review'
                  ? T.tabs.review
                  : T.net.host.title}
          </button>
        ))}
        <span className="spacer" style={{ flex: 1 }} />
        <SeatBar room={room} me={props.seatId} />
        {/* 只有按钮能待在页签行里 —— 遮罩在下面（web/tour/Tour.tsx 头部那段「⚠️⚠️」） */}
        <TourLauncher />
      </div>

      <div className="main">
        {room.groupRemainingMs !== null && !room.frozen && (
          <p className="hint">{T.net.groupRemaining(Math.ceil(room.groupRemainingMs / 1000))}</p>
        )}
        {ready && <p className="hint">{waiting.length > 0 ? T.net.waitingFor(waiting) : T.net.allSubmitted}</p>}

        {hs.rejections.length > 0 && (
          <div className="errors no-print" style={{ marginBottom: '12px' }}>
            <h4>{T.errors.rejected}</h4>
            <ul>
              {hs.rejections.map((r, i) => (
                <li key={i}>
                  <b>{room.seats.find((s) => s.seatId === r.seatId)?.name ?? r.seatId}</b> · {r.label} ——{' '}
                  {T.errors.reasonPrefix}
                  {r.reason.message}
                </li>
              ))}
            </ul>
          </div>
        )}

        {online.draft !== null ? (
          <DraftPanel
            online={online}
            seatToken={props.seatToken}
            roomCode={room.code}
            rules={props.rules}
            onChange={(next) => setOnline(next)}
          />
        ) : (
          <>
            {tab === 'play' && (
              <Wizard
                hs={hs}
                setHs={(next) => {
                  // 向导只会改「本地排队」这一件事 —— 状态是服务端的
                  const added = next.queue.filter((q) => !online.queue.some((o) => o.id === q.id));
                  const removed = online.queue.filter((o) => !next.queue.some((q) => q.id === o.id));
                  let cur = online;
                  for (const r of removed) cur = dequeueLocal(cur, r.id);
                  for (const a of added) cur = enqueueLocal(cur, a.action, a.label);
                  if (next.queue.length === 0 && online.queue.length > 0 && removed.length === 0) cur = clearLocal(cur);
                  setOnline(cur);
                }}
                onSubmitGroup={(g) => void send(g)}
                onSkipGroup={(g) => void send(g)}
                submitted={ready}
                submitLabel={ready ? T.net.submitted : T.net.submitGroup}
              />
            )}
            {tab === 'reports' && (
              <Reports game={hs.game} rules={props.rules} seat={seat} mode={props.session.reportMode} />
            )}
            {tab === 'review' && <ReviewCard game={hs.game} rules={props.rules} seat={seat} />}
            {tab === 'host' && (
              <HostPanel
                hostToken={props.hostToken}
                room={room}
                animation={online.animation}
                onAnimation={(a: AnimationSettings) => setOnline(setAnimation(stateRef.current, a))}
              />
            )}
          </>
        )}
      </div>

      {/* ★ 引导遮罩挂在 `.app` 直接子级。
          ⚠️ 冻结时它自动收起：`.frozen-overlay` 是 z-index 9999，引导是 500 段 ——
          老师冻结全班讲解的那一刻，学生该看到的是「讲师正在讲解」。
          `paused` 只是收起来，进度留着，解冻后从原来那一步接着走 */}
      <TourRoot shell="online" paused={room.frozen} />
    </div>
  );
}

/**
 * 冻结遮罩。
 *
 * M5 验收第 5 条要的是「点下后 30 个客户端在 1 秒内显示『讲师正在讲解』」——
 * 服务端在收到冻结命令的同一次请求里就广播了，所以延迟等于一次 SSE 推送。
 */
function FrozenOverlay(): React.JSX.Element {
  return (
    <div className="frozen-overlay no-print">
      <div>
        <h1>{T.net.frozenOverlay}</h1>
        <p>{T.net.frozenHint}</p>
      </div>
    </div>
  );
}

function SeatBar(props: { readonly room: NonNullable<OnlineState['room']>; readonly me: string }): React.JSX.Element {
  return (
    <div className="seatbar" style={{ padding: '4px 0' }} data-tour="seatbar">
      {props.room.seats.map((s) => (
        <span key={s.seatId} className={s.bankrupt ? 'badge bankrupt' : 'badge role'} aria-pressed={s.seatId === props.me}>
          {s.name}
          {s.controller === 'bot' ? ` · ${T.net.seatBot}` : s.online ? '' : ` · ${T.net.seatOffline}`}
          {s.ready ? ` · ${T.net.seatReady}` : ''}
        </span>
      ))}
    </div>
  );
}

// ============================================================================
// 订货会（联机）
// ============================================================================

/**
 * D5 的两轮密封投标，联机版。
 *
 * 与 M3 单机版的关键区别：**密封是真的**。单机那道幕布只挡眼睛不挡数据（R-23），
 * 这里别队的投放金额从来没有离开过服务端进程 —— `DraftView.ranking[].adFen`
 * 只有自己那一行有数字。
 */
function DraftPanel(props: {
  readonly online: OnlineState;
  readonly seatToken: string;
  readonly roomCode: string;
  readonly rules: Rules;
  readonly onChange: (next: OnlineState) => void;
}): React.JSX.Element {
  const d = props.online.draft;
  const [amountFen, setAmountFen] = useState(0);
  const [market, setMarket] = useState<keyof typeof MARKET_NAMES>('local');
  const [product, setProduct] = useState<keyof typeof PRODUCT_NAMES>('P1');
  if (d === null) return <div />;

  const myTurn = d.turnSeatId === props.online.seatId;
  const turnName =
    props.online.room?.seats.find((s) => s.seatId === d.turnSeatId)?.name ?? d.turnSeatId ?? '';

  if (d.needAds) {
    return (
      <div className="card" style={{ maxWidth: '640px', margin: '0 auto' }}>
        <h2>
          {T.meeting.title} · {d.round === 'trial' ? T.meeting.round1 : T.meeting.round2}
        </h2>
        <p className="hint">{T.meeting.sealedHint}</p>
        <div className="row">
          <select value={market} onChange={(e) => setMarket(e.target.value as typeof market)}>
            {Object.entries(MARKET_NAMES).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <select value={product} onChange={(e) => setProduct(e.target.value as typeof product)}>
            {Object.keys(PRODUCT_NAMES).map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          <MoneyInput valueFen={amountFen} onChange={(v) => setAmountFen(v ?? 0)} />
          <button
            className="primary"
            onClick={() => void submitAds(props.seatToken, d.round, [{ market, product, amountFen }])}
          >
            {T.meeting.submitAds}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="card">
      <h2>
        {T.meeting.title} · {d.round === 'trial' ? T.meeting.round1 : T.meeting.round2} ·{' '}
        {d.cellIndex + 1} {T.common.of} {d.cellCount}
      </h2>
      {d.cell !== null && (
        <p>
          {MARKET_NAMES[d.cell.market]} · {d.cell.product} ·{' '}
          <b className="money-text">{formatW(d.cell.unitPriceFen)}</b>
        </p>
      )}
      <p className="hint">
        {myTurn ? T.net.yourTurn : T.net.otherTurn(turnName)}
        {d.turnRemainingMs !== null && ` · ${T.net.turnRemaining(Math.ceil(d.turnRemainingMs / 1000))}`}
      </p>

      <table>
        <thead>
          <tr>
            <th>{T.meeting.rank}</th>
            <th>{T.common.seat}</th>
            <th className="money">{T.meeting.adTable}</th>
          </tr>
        </thead>
        <tbody>
          {d.ranking.map((r) => (
            <tr key={r.seatId}>
              <td>{r.rank}</td>
              <td>{props.online.room?.seats.find((s) => s.seatId === r.seatId)?.name ?? r.seatId}</td>
              {/* ★ 密封：别队一律 null，界面上显示为「已封」 */}
              <td className="money">{r.adFen === null ? T.meeting.sealed : formatW(r.adFen)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="stack">
        {d.remaining.map((o) => (
          <div key={o.id} className="row">
            <span>
              {o.product} × {o.qty} · <b className="money-text">{formatW(o.totalPriceFen)}</b> ·{' '}
              {T.panels.paymentTerm(o.paymentTermQuarters)} · Q{o.deliveryDeadlineQuarter}
              {o.isoRequired !== null ? ` · ${o.isoRequired}` : ''}
            </span>
            <button disabled={!myTurn} onClick={() => void draftPick(props.seatToken, o.id)}>
              {T.common.confirm}
            </button>
          </div>
        ))}
      </div>

      <div className="row">
        <button disabled={!myTurn} onClick={() => void draftPick(props.seatToken, null)}>
          {T.meeting.passCellButton}
        </button>
        {props.online.hostToken !== '' && (
          <button onClick={() => void hostCommand(props.online.hostToken, props.roomCode, { kind: 'draftAutoFinish' })}>
            {T.net.host.autoFinishDraft}
          </button>
        )}
        <span className="spacer" style={{ flex: 1 }} />
        <a href={standingsUrl(props.online.hostToken, props.roomCode)} className="hint">
          {props.online.hostToken === '' ? '' : T.net.host.exportCsv}
        </a>
      </div>

      {d.heat.length > 0 && (
        <>
          <h4>{T.meeting.trialResult}</h4>
          <p className="hint">{T.meeting.trialResultHint}</p>
          <table>
            <thead>
              <tr>
                <th>{T.meeting.cell}</th>
                <th>{T.meeting.contendersHeader}</th>
                <th>{T.meeting.unsoldHeader}</th>
              </tr>
            </thead>
            <tbody>
              {d.heat.map((h, i) => (
                <tr key={i}>
                  <td>
                    {MARKET_NAMES[h.market]} · {h.product}
                  </td>
                  <td>{h.contenders}</td>
                  <td>{h.unsold}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
