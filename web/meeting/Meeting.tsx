// web/meeting/Meeting.tsx —— 订货会（D5 严格复刻 S182–S192）
//
//     ① 非正式投放广告 → ② 非正式选单（试选）→ ③ 全部收回
//     → ④ 正式投放广告（密封）→ ⑤ 正式选单 → 登记订单
//
// 热座下的「密封」靠一道**幕布**实现：每支队伍填投放表之前先盖一屏黑幕，
// 等上一队离开屏幕、下一队点「我准备好了」才揭开。这是单机上唯一诚实的做法 ——
// 引擎的 redactFor() 在联机时挡住数据，单机时挡不住眼睛，只能挡屏幕。
//
// ⚠️ 第 ③ 步「全部收回」在这里什么都不用做：试选跑的是 draft-driver 的纯状态机，
//    真实的 GameState 从头到尾没被碰过。这是 D5 选「不可变状态」时就预付掉的成本。

import { useState } from 'react';

import { unlockedMarkets } from '../../engine/draft/pool.ts';
import type { Rules } from '../../engine/rules.ts';
import type { Session } from '../../engine/session.ts';
import { PRODUCTS } from '../../engine/structure.ts';
import type { AdSpend, GameState, MarketId, Order, ProductId } from '../../engine/types.ts';
import { MoneyInput } from '../components/MoneyInput.tsx';
import { formatW } from '../components/money.ts';
import { Rich } from '../components/Rich.tsx';
import { MARKET_NAMES, PRODUCT_NAMES, ISO_NAMES, T } from '../i18n/text.ts';
import {
  autoFinish,
  cellUnitPriceFen,
  committedOf,
  currentTurn,
  draftFinished,
  heatOf,
  passCell,
  pick,
  startDraft,
  warningsFor,
  type DraftState,
} from '../state/draft-driver.ts';

export type MeetingProps = {
  readonly game: GameState;
  readonly rules: Rules;
  readonly session: Session;
  /** 两轮都跑完之后：正式轮的投放表与各队选到的订单 */
  readonly onDone: (result: {
    readonly ads: readonly { readonly seatId: string; readonly ads: readonly AdSpend[] }[];
    readonly awards: readonly { readonly seatId: string; readonly orders: readonly Order[] }[];
  }) => void;
};

type SeatAds = { readonly seatId: string; readonly ads: readonly AdSpend[] };

type Stage =
  | { readonly kind: 'intro' }
  | { readonly kind: 'curtain'; readonly round: 'trial' | 'formal'; readonly seatIndex: number }
  | { readonly kind: 'ads'; readonly round: 'trial' | 'formal'; readonly seatIndex: number }
  | { readonly kind: 'draft'; readonly round: 'trial' | 'formal' }
  | { readonly kind: 'trialReview' }
  | { readonly kind: 'formalReview' };

function emptyAds(): Record<string, number | null> {
  return {};
}

function cellKey(market: MarketId, product: ProductId): string {
  return `${market}:${product}`;
}

function toAdSpend(draft: Record<string, number | null>): readonly AdSpend[] {
  const out: AdSpend[] = [];
  for (const [key, fen] of Object.entries(draft)) {
    if (fen === null || fen <= 0) continue;
    const [market, product] = key.split(':');
    if (market === undefined || product === undefined) continue;
    out.push({ market: market as MarketId, product: product as ProductId, amountFen: fen });
  }
  return out;
}

export function Meeting({ game, rules, session, onDone }: MeetingProps): React.JSX.Element {
  const [stage, setStage] = useState<Stage>({ kind: 'intro' });
  const [draftAds, setDraftAds] = useState<Record<string, number | null>>(emptyAds);
  const [trialAds, setTrialAds] = useState<readonly SeatAds[]>([]);
  const [formalAds, setFormalAds] = useState<readonly SeatAds[]>([]);
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [trialResult, setTrialResult] = useState<DraftState | null>(null);

  const markets = unlockedMarkets(game.year, rules);
  const seats = game.seats;

  // ---------------------------------------------------------------- 投放表

  const beginRound = (round: 'trial' | 'formal'): void => {
    setDraftAds(emptyAds());
    setStage({ kind: 'curtain', round, seatIndex: 0 });
  };

  const submitAds = (round: 'trial' | 'formal', seatIndex: number): void => {
    const seat = seats[seatIndex];
    if (seat === undefined) return;
    const entry: SeatAds = { seatId: seat.id, ads: toAdSpend(draftAds) };
    const collected = round === 'trial' ? [...trialAds, entry] : [...formalAds, entry];
    if (round === 'trial') setTrialAds(collected);
    else setFormalAds(collected);
    setDraftAds(emptyAds());

    if (seatIndex + 1 < seats.length) {
      setStage({ kind: 'curtain', round, seatIndex: seatIndex + 1 });
      return;
    }
    setDraft(startDraft(round, game, rules, session, collected));
    setStage({ kind: 'draft', round });
  };

  // ---------------------------------------------------------------- 选单

  const finishDraft = (round: 'trial' | 'formal', final: DraftState): void => {
    if (round === 'trial') {
      setTrialResult(final);
      setStage({ kind: 'trialReview' });
    } else {
      setStage({ kind: 'formalReview' });
    }
    setDraft(final);
  };

  const step = (next: DraftState, round: 'trial' | 'formal'): void => {
    if (draftFinished(next)) finishDraft(round, next);
    else setDraft(next);
  };

  // ---------------------------------------------------------------- 渲染

  if (stage.kind === 'intro') {
    return (
      <div className="meeting card">
        <h2>{T.meeting.yearOf(game.year)}</h2>
        <p className="note"><Rich text={T.meeting.round1Hint} /></p>
        <p className="hint">
          {T.board.marketing}：{markets.map((m) => MARKET_NAMES[m]).join('、')} ·{' '}
          {seats.length} {T.common.seat} × {markets.length * PRODUCTS.length} {T.meeting.cell}
        </p>
        <button className="primary" onClick={() => beginRound('trial')}>
          {T.meeting.round1}
        </button>
      </div>
    );
  }

  if (stage.kind === 'curtain') {
    const seat = seats[stage.seatIndex];
    return (
      <div className="meeting">
        <div className="curtain">
          <h2>{T.meeting.passScreen}</h2>
          <p>
            {T.hud.currentSeat}：<b>{seat?.name ?? ''}</b> · {stage.round === 'trial' ? T.meeting.round1 : T.meeting.round2}
          </p>
          <p className="hint">{T.meeting.passScreenHint}</p>
          <p className="hint">{T.meeting.sealedHint}</p>
          <button className="primary" onClick={() => setStage({ kind: 'ads', round: stage.round, seatIndex: stage.seatIndex })}>
            {T.meeting.ready}
          </button>
        </div>
      </div>
    );
  }

  if (stage.kind === 'ads') {
    const seat = seats[stage.seatIndex];
    if (seat === undefined) return <div />;
    const total = Object.values(draftAds).reduce<number>((a, b) => a + (b ?? 0), 0);
    return (
      <div className="meeting card">
        <h2>
          {stage.round === 'trial' ? T.meeting.round1 : T.meeting.round2} · {seat.name}
        </h2>
        <p className="note">{stage.round === 'trial' ? T.meeting.round1Hint : T.meeting.round2Hint}</p>
        <p className="hint">{T.meeting.adTableHint}</p>
        <table className="adtable">
          <thead>
            <tr>
              <th>{T.fields.market}</th>
              {PRODUCTS.map((p) => (
                <th key={p} className="money">
                  {PRODUCT_NAMES[p]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {markets.map((m) => (
              <tr key={m}>
                <th>
                  {MARKET_NAMES[m]}
                  {!seat.marketAccess.includes(m) && <span className="badge bad">{T.meeting.lockedMarket}</span>}
                </th>
                {PRODUCTS.map((p) => (
                  <td key={p} className="money">
                    <MoneyInput
                      valueFen={draftAds[cellKey(m, p)] ?? null}
                      onChange={(fen) => setDraftAds({ ...draftAds, [cellKey(m, p)]: fen })}
                      ariaLabel={`${MARKET_NAMES[m]} ${PRODUCT_NAMES[p]}`}
                      width={70}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row">
          <span>
            {T.meeting.total}：<b className="money-text">{formatW(total)}W</b>
          </span>
          <button className="primary" onClick={() => submitAds(stage.round, stage.seatIndex)}>
            {T.meeting.submitAds}
          </button>
        </div>
      </div>
    );
  }

  if (stage.kind === 'draft' && draft !== null) {
    const turn = currentTurn(draft);
    if (turn === null) return <div className="card">{T.common.empty}</div>;
    const seat = seats.find((s) => s.id === turn.bidder.seatId);
    const unit = cellUnitPriceFen(draft);
    const committed = committedOf(draft, turn.bidder.seatId);
    return (
      <div className="meeting card">
        <h2>
          {stage.round === 'trial' ? T.meeting.round1 : T.meeting.round2} · {T.meeting.title}
        </h2>
        <div className="row">
          <span className="badge">
            {MARKET_NAMES[turn.cell.market]} × {PRODUCT_NAMES[turn.cell.product]}
          </span>
          <span className="badge role">
            {T.meeting.rank} {turn.rank} · {seat?.name ?? turn.bidder.seatId}
          </span>
          <span className="hint">
            {T.panels.unitPrice} {formatW(unit)}W · {T.labels.committedSoFar(committed)}
          </span>
        </div>
        <div className="cards" style={{ marginTop: '10px' }}>
          {draft.remaining.map((o) => {
            const warn = warningsFor(o, turn.bidder, committed);
            return (
              <button
                key={o.id}
                className={warn.length > 0 ? 'card-order risky' : 'card-order'}
                onClick={() => step(pick(draft, o.id, rules), stage.round)}
              >
                <div className="qty">
                  {o.qty} <span className="meta">{T.units.piece}</span>
                </div>
                <div className="meta">
                  {T.panels.totalPrice} {formatW(o.totalPriceFen)}W
                </div>
                <div className="meta">
                  {T.panels.dueQuarter(o.deliveryDeadlineQuarter)} · {T.panels.paymentTerm(o.paymentTermQuarters)}
                </div>
                {o.isoRequired !== null && <div className="meta">{T.panels.isoRequired(ISO_NAMES[o.isoRequired])}</div>}
                {warn.length > 0 && <div className="meta">⚠ {warn.join(' · ')}</div>}
              </button>
            );
          })}
        </div>
        <div className="row" style={{ marginTop: '12px' }}>
          <button onClick={() => step(passCell(draft, rules), stage.round)}>{T.meeting.passCellButton}</button>
          <button onClick={() => step(autoFinish(draft, rules), stage.round)}>{T.meeting.autoFinish}</button>
          <span className="hint">{T.meeting.tieBreakHint}</span>
        </div>
      </div>
    );
  }

  if (stage.kind === 'trialReview' && trialResult !== null) {
    const heat = heatOf(trialResult);
    return (
      <div className="meeting card">
        <h2>{T.meeting.trialResult}</h2>
        <p className="note">{T.meeting.trialResultHint}</p>
        <table className="compact">
          <thead>
            <tr>
              <th>{T.meeting.cell}</th>
              <th className="money">{T.meeting.contendersHeader}</th>
              <th className="money">{T.meeting.unsoldHeader}</th>
            </tr>
          </thead>
          <tbody>
            {heat.map((h) => (
              <tr key={`${h.cell.market}:${h.cell.product}`} className={h.contenders === 0 ? 'dim' : undefined}>
                <td>
                  {MARKET_NAMES[h.cell.market]} × {PRODUCT_NAMES[h.cell.product]}
                </td>
                <td className="money">{h.contenders}</td>
                <td className="money">{h.unsold}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <h3 style={{ marginTop: '12px' }}>{T.meeting.wouldWinHeader}</h3>
        <ul>
          {seats.map((s) => (
            <li key={s.id}>
              {s.name}：{trialResult.awards.filter((a) => a.seatId === s.id).length}
            </li>
          ))}
        </ul>
        <button className="primary" onClick={() => beginRound('formal')}>
          {T.meeting.round2}
        </button>
      </div>
    );
  }

  if (stage.kind === 'formalReview' && draft !== null) {
    return (
      <div className="meeting card">
        <h2>{T.meeting.formalResult}</h2>
        <table className="compact">
          <thead>
            <tr>
              <th>{T.common.seat}</th>
              <th>{T.meeting.won}</th>
              <th className="money">{T.fields.qty}</th>
              <th className="money">{T.panels.totalPrice}</th>
            </tr>
          </thead>
          <tbody>
            {seats.map((s) => {
              const won = draft.awards.filter((a) => a.seatId === s.id).map((a) => a.order);
              const qty = won.reduce((acc, o) => acc + o.qty, 0);
              const price = won.reduce((acc, o) => acc + o.totalPriceFen, 0);
              return (
                <tr key={s.id}>
                  <td>{s.name}</td>
                  <td>
                    {won.length === 0
                      ? T.meeting.wonNone
                      : won.map((o) => `${MARKET_NAMES[o.market]}${PRODUCT_NAMES[o.product]}×${o.qty}`).join('、')}
                  </td>
                  <td className="money">{qty}</td>
                  <td className="money">{formatW(price)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <button
          className="primary"
          style={{ marginTop: '12px' }}
          onClick={() =>
            onDone({
              ads: formalAds,
              awards: seats.map((s) => ({
                seatId: s.id,
                orders: draft.awards.filter((a) => a.seatId === s.id).map((a) => a.order),
              })),
            })
          }
        >
          {T.meeting.proceed}
        </button>
      </div>
    );
  }

  return <div className="card">{T.common.empty}</div>;
}
