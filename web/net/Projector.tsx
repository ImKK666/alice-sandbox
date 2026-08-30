// web/net/Projector.tsx —— 投影屏
//
// ┌────────────────────────────────────────────────────────────────────────┐
// │ 07 §C.6：**两个视图，不是一个。**                                       │
// │                                                                        │
// │   | 视图   | 在哪              | 内容                        |          │
// │   |--------|-------------------|-----------------------------|          │
// │   | 操作台 | Alice 老师的笔记本屏幕 | 全部控件。**不投影**         |          │
// │   | 投影屏 | 独立 URL          | 只读、大字、无控件           |          │
// │                                                                        │
// │ 分开的理由不是排版：操作台上有**上帝模式按钮**和**各队隐私数据**，       │
// │ 投出去等于把它们摆给全班看。                                            │
// └────────────────────────────────────────────────────────────────────────┘
//
// 因此这一页的取数走 `GET /api/projector` 而不是学生那条 SSE ——
// 它是一份**独立遮蔽**的视图，服务端那边就已经把金额摘掉了：
// 各队权益只在讲师把公开度打到讲评档时才出现，订货会只给热度不给金额。
//
// 界面上一个按钮都没有。教室后排要看得见，所以字号是按「五米外」定的，
// 不是按「一臂之外」定的。

import { useEffect, useState } from 'react';

import { formatW } from '../components/money.ts';
import { MARKET_NAMES, T } from '../i18n/text.ts';
import type { ProjectorView } from '../../server/protocol.ts';

/** 投影屏刷新频率。回合制、低频，一秒一次足够；不用为它开一条 SSE */
const POLL_MS = 1000;

export function Projector({ code }: { readonly code: string }): React.JSX.Element {
  const [view, setView] = useState<ProjectorView | null>(null);
  const [lost, setLost] = useState(false);

  useEffect(() => {
    let stop = false;
    const beat = async (): Promise<void> => {
      try {
        const res = await fetch(`/api/projector?code=${encodeURIComponent(code)}`);
        if (!res.ok) throw new Error('no room');
        if (!stop) {
          setView((await res.json()) as ProjectorView);
          setLost(false);
        }
      } catch {
        if (!stop) setLost(true);
      }
      if (!stop) setTimeout(() => void beat(), POLL_MS);
    };
    void beat();
    return () => {
      stop = true;
    };
  }, [code]);

  if (view === null) {
    return (
      <div className="projector">
        <h1>{lost ? T.net.status.lost : T.net.status.connecting}</h1>
      </div>
    );
  }

  const url = typeof location === 'undefined' ? '' : `${location.origin}`;

  return (
    <div className="projector">
      {/* 冻结时整屏盖住 —— 讲师讲解，全班该看老师 */}
      {view.frozen && (
        <div className="projector-frozen">
          <h1>{T.net.frozenOverlay}</h1>
        </div>
      )}

      <header className="projector-head">
        <div>
          <span className="projector-label">{T.net.roomCode}</span>
          <span className="projector-code">{view.code}</span>
        </div>
        <div className="projector-url">{url}</div>
        <div className="projector-when">
          {T.labels.yearNo(view.year)} · {view.quarter > 0 ? `Q${view.quarter}` : T.hud.yearStart}
          {view.groupTitle !== null && ` · ${view.groupTitle}`}
        </div>
        {view.groupRemainingMs !== null && (
          <div className="projector-clock">{Math.ceil(view.groupRemainingMs / 1000)}</div>
        )}
      </header>

      {view.draft !== null ? (
        <section className="projector-draft">
          <h2>
            {T.meeting.title} · {view.draft.round === 'trial' ? T.meeting.round1 : T.meeting.round2} ·{' '}
            {view.draft.cellIndex + 1} {T.common.of} {view.draft.cellCount}
          </h2>
          {view.draft.turnName !== null && <h1>{T.net.otherTurn(view.draft.turnName)}</h1>}
          {/* 热度**不含任何金额** —— 密封的是金额不是热度 */}
          <div className="projector-heat">
            {view.draft.heat.map((h, i) => (
              <span key={i} className="projector-heat-cell">
                {MARKET_NAMES[h.market]}·{h.product}
                <b>{T.meeting.contenders(h.contenders)}</b>
              </span>
            ))}
          </div>
        </section>
      ) : (
        <section className="projector-seats">
          {view.seats.map((s) => (
            <div key={s.name} className={s.bankrupt ? 'projector-seat out' : 'projector-seat'}>
              <div className="projector-seat-name">{s.name}</div>
              <div className="projector-seat-state">
                {s.controller === 'bot'
                  ? T.net.seatBot
                  : !s.online
                    ? T.net.seatOffline
                    : s.ready
                      ? T.net.seatReady
                      : ''}
              </div>
              {/* 权益只在讲评档（讲师把公开度打到 full）才有值 */}
              {s.equityFen !== null && <div className="projector-seat-equity money-text">{formatW(s.equityFen)}</div>}
            </div>
          ))}
        </section>
      )}

      <footer className="projector-foot">{T.net.projectorHint}</footer>
    </div>
  );
}
