// web/board/Board.tsx —— 盘面
//
// 94 个 CSS 绝对定位的 DOM 格，坐标来自 `board-layout.ts`。零依赖，不用 canvas。
//
// 为什么是 DOM 不是 Konva/PixiJS（07 §盘面渲染）：
// **这张盘面的 94 个格位坐标六年里一个像素都不会变** —— 这不是场景图问题，是绝对定位问题。
// 用 DOM 白得打印、文字可选中、Ctrl+F、DevTools 逐元素检查、无障碍、中文断行走浏览器排版引擎、
// 以及「对显卡零要求」（机房老机器不会白屏）。
//
// ---------------------------------------------------------------------------
// 动画在这里的位置
//
// 盘面**不持有状态**：它拿到一个席位和一串事件，把事件演成筹码飞行。
// 演完之后盘面上的数字仍然是从 `seat` 算出来的 —— 动画一帧都没改过它。
// 这就是 M4 验收第 3 条（「播到一半强制 kill + snap，状态逐字节相同」）成立的原因：
// 不是靠小心，是靠这一层根本没有能改状态的东西。

import { useEffect, useRef, useState } from 'react';

import { eventsOf, balanceSheet, ownersEquity } from '../../engine/ledger.ts';
import type { Rules } from '../../engine/rules.ts';
import type { LedgerEvent, Seat } from '../../engine/types.ts';
import { formatW } from '../components/money.ts';
import { T } from '../i18n/text.ts';
import type { GameState } from '../../engine/types.ts';
import { durationOf, playFlights, supportsViewTransitions, type AnimationSettings, type FlightRun } from './animate.ts';
import { BOARD_CELLS, ZONES, type BoardCell } from './board-layout.ts';
import { valueOf, isCard, isBarrel, lineAtSlot } from './board-values.ts';
import { Barrel, Chips, FlipCard } from './pieces.tsx';
import { flightsOf, litCellsOf, type Flight } from './routes.ts';

export type BoardProps = {
  readonly seat: Seat;
  readonly rules: Rules;
  readonly game: GameState;
  readonly animation: AnimationSettings;
  /** 最近一批事件。切到盘面页时可以回放它 */
  readonly lastEvents: readonly LedgerEvent[];
};

function Cell(props: {
  readonly cell: BoardCell;
  readonly seat: Seat;
  readonly rules: Rules;
  readonly year: number;
  readonly quarter: number;
  readonly lit: boolean;
}): React.JSX.Element {
  const { cell } = props;
  const v = valueOf(cell, props.seat, props.rules, props.year, props.quarter);
  const cls = ['bcell', `k-${cell.kind}`, v.filled ? 'filled' : 'empty', isCard(cell) ? 'card-cell' : '', props.lit ? 'lit' : '']
    .filter((s) => s !== '')
    .join(' ');

  return (
    <div
      className={cls}
      id={`cell-${cell.id}`}
      style={{ left: `${cell.x}%`, top: `${cell.y}%`, width: `${cell.w}%`, height: `${cell.h}%` }}
      title={cell.label}
    >
      <span className="bcell-label">{cell.label}</span>
      {/* 三种实体件各管一类格：资格牌翻面、贷款放桶、其余堆筹码 */}
      {isCard(cell) ? (
        <FlipCard faceUp={v.filled} label={cell.label} value={v.primary} />
      ) : isBarrel(cell) ? (
        v.filled && <Barrel amount={v.primary} count={v.chips} />
      ) : (
        <>
          {v.primary !== '' && (
            <span className="bcell-value">
              {v.primary}
              {v.secondary !== '' && <em>{v.secondary}</em>}
            </span>
          )}
          <Chips n={v.chips} />
        </>
      )}
    </div>
  );
}

export function Board({ seat, rules, game, animation, lastEvents }: BoardProps): React.JSX.Element {
  const surface = useRef<HTMLDivElement | null>(null);
  const chip = useRef<HTMLDivElement | null>(null);
  const run = useRef<FlightRun | null>(null);

  const [lit, setLit] = useState<readonly string[]>([]);
  const [caption, setCaption] = useState('');
  const [playing, setPlaying] = useState(false);
  const [replayYear, setReplayYear] = useState(game.year);

  // 线 id → 盘面第几格。事件里只有线 id，盘面按厂房分格，中间这一层由席位状态给
  const resolveSlot = (lineId: number): number | null => {
    for (let slot = 1; slot <= 10; slot++) {
      if (lineAtSlot(seat, slot)?.id === lineId) return slot;
    }
    return null;
  };

  const stop = (): void => {
    run.current?.kill();
    run.current = null;
    setPlaying(false);
    setLit([]);
    setCaption('');
  };

  // 组件卸载 / 切队伍时把动画停掉。不停的话它会继续往一个已经不在页面上的元素上写样式
  useEffect(() => () => run.current?.kill(), []);

  const play = (events: readonly LedgerEvent[]): void => {
    const s = surface.current;
    const c = chip.current;
    if (s === null || c === null) return;
    run.current?.kill();

    const flights = flightsOf(events, resolveSlot);
    if (flights.length === 0 || !animation.enabled) {
      // 关掉动画后一切照常，只是不演 —— 动画是纯增强（M4 验收第 4 条）
      setLit(litCellsOf(events, resolveSlot));
      setCaption('');
      return;
    }

    setPlaying(true);
    const handle = playFlights(flights, { surface: s, chip: c }, animation, (f: Flight) => {
      setLit(f.from === null ? [] : [f.from.id, ...(f.to === null ? [] : [f.to.id])]);
      setCaption(f.note);
    });
    run.current = handle;
    void handle.done.then(() => {
      setPlaying(false);
      setLit([]);
      setCaption('');
    });
  };

  const b = balanceSheet(seat, rules);
  const yearEvents = eventsOf(game, seat.id, replayYear);
  const yearFlights = flightsOf(yearEvents, resolveSlot);
  const yearSeconds = Math.round(durationOf(yearFlights, animation) / 100) / 10;

  return (
    <div>
      <div className="row no-print" style={{ marginBottom: '8px' }}>
        <span className="badge role">{seat.name}</span>
        <span className="hint">
          {T.hud.cash} <b className="money-text">{formatW(seat.cashFen)}</b> · {T.hud.equity}{' '}
          <b className="money-text">{formatW(ownersEquity(seat))}</b> · {T.hud.assets}{' '}
          <b className="money-text">{formatW(b.totalAssetsFen)}</b>
        </span>
        <span style={{ flex: 1 }} />
        <button disabled={playing || lastEvents.length === 0} onClick={() => play(lastEvents)}>
          {T.board.playLast(lastEvents.length)}
        </button>
        <label>
          {T.reports.yearPicker}
          <select value={replayYear} onChange={(e) => setReplayYear(Number(e.target.value))}>
            {Array.from({ length: rules.global.years }, (_, i) => i + 1).map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>
        <button disabled={playing || yearEvents.length === 0} onClick={() => play(yearEvents)}>
          {T.board.playYear(yearFlights.length, yearSeconds)}
        </button>
        {playing && (
          <button className="danger" onClick={stop}>
            {T.board.skip}
          </button>
        )}
      </div>

      <div className="board-surface" ref={surface}>
        {ZONES.map((z) => (
          <div key={z.zone} className="bzone" style={{ left: `${z.x}%`, top: `${z.y}%`, width: `${z.w}%`, height: `${z.h}%` }}>
            <span className="bzone-title">{z.zone}</span>
          </div>
        ))}
        {BOARD_CELLS.map((c) => (
          <Cell key={c.id} cell={c} seat={seat} rules={rules} year={game.year} quarter={game.quarter} lit={lit.includes(c.id)} />
        ))}
        {/* 那一枚通用筹码。整张盘只有一枚 —— 飞行是顺序播的，不需要第二枚 */}
        <div ref={chip} className="flying-chip" style={{ opacity: 0 }} />
        {caption !== '' && <div className="board-caption">{caption}</div>}
      </div>

      <p className="hint">{T.board.isomorphicNote}</p>
      <p className="hint">{T.board.expenseZoneNote}</p>
      {!supportsViewTransitions() && <p className="hint">{T.board.noViewTransitions}</p>}
    </div>
  );
}
