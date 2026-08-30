// web/net/Host.tsx —— 讲师控台（联机）
//
// 06 号文档识别出的那个模式：**讲师控台的本质是一组模式开关的集合**。
// D5（信息公开度）和 D7（报表归属）都选了「讲师可控」不是巧合 ——
// 所以这里不是一个功能页，是一份局配置的编辑器。
//
// 第一个按钮是**全局冻结**（07 §R3）：教室头号故障模式是「一支队伍点错了、
// 或引擎判错了，全班在等」，实体沙盘的答案是裁判说「这步不算」手一挥就完了。
// 老师的肌肉记忆要训练成「**先点冻结，再开广播**」，所以它必须在最显眼的位置。

import { useState } from 'react';

import type { AnimationSettings } from '../board/animate.ts';
import { MoneyInput } from '../components/MoneyInput.tsx';
import { formatW } from '../components/money.ts';
import { DISCLOSURE_NAMES, REPORT_MODE_NAMES, T } from '../i18n/text.ts';
import type { RoomInfo } from '../../server/protocol.ts';
import { copyText, diagnosticsUrl, hostCommand, standingsUrl } from './client.ts';

export type HostPanelProps = {
  readonly hostToken: string;
  readonly room: RoomInfo;
  readonly animation: AnimationSettings;
  readonly onAnimation: (a: AnimationSettings) => void;
};

export function HostPanel({ hostToken, room, animation, onAnimation }: HostPanelProps): React.JSX.Element {
  const [target, setTarget] = useState(room.seats[0]?.seatId ?? '');
  const [amountFen, setAmountFen] = useState(0);
  const [note, setNote] = useState('');
  const [archived, setArchived] = useState<boolean | null>(null);
  const [copied, setCopied] = useState(false);
  const cmd = (c: Parameters<typeof hostCommand>[1]): void => void hostCommand(hostToken, c);

  return (
    <div className="stack">
      {/* ---------------------------------------------------------- 冻结 */}
      <div className="card">
        <div className="row">
          {room.frozen ? (
            <button className="primary" onClick={() => cmd({ kind: 'thaw' })}>
              {T.net.host.thaw}
            </button>
          ) : (
            <button className="danger" onClick={() => cmd({ kind: 'freeze' })}>
              {T.net.host.freeze}
            </button>
          )}
          <button onClick={() => cmd({ kind: 'forceGroup' })}>{T.net.host.forceGroup}</button>
          <button onClick={() => cmd({ kind: 'start' })}>{T.net.host.start}</button>
          <span className="spacer" style={{ flex: 1 }} />
          <a href={standingsUrl(hostToken)}>{T.net.host.exportCsv}</a>
        </div>
        <div className="row">
          {/* 存档下课。**只有年末结账后才行** —— 停在季度中途，下节课谁都接不回去（07 §R4） */}
          <button
            onClick={() => {
              void hostCommand(hostToken, { kind: 'archive' }).then((r) => setArchived(r.ok));
            }}
          >
            {T.net.archive}
          </button>
          <span className="hint">{archived === true ? T.net.archived : archived === false ? T.net.archiveNotReady : T.net.archiveHint}</span>
        </div>
        <div className="row">
          <a href={diagnosticsUrl(hostToken, room.code)}>{T.net.diagnostics}</a>
          <span className="hint">{T.net.diagnosticsHint}</span>
          <span className="spacer" style={{ flex: 1 }} />
          <button className="small" onClick={() => void copyText(room.code).then(setCopied)}>
            {copied ? T.common.yes : T.net.roomCode}
          </button>
          <a href={`/projector?code=${room.code}`} target="_blank" rel="noreferrer">
            {T.net.projectorTitle}
          </a>
        </div>
        <p className="hint">{T.net.host.tokenHint}</p>
      </div>

      {/* ------------------------------------------------------ 待放行 */}
      {room.pendingJoins > 0 && (
        <div className="card">
          <h3>
            {T.net.host.pending} · {room.pendingJoins}
          </h3>
          <p className="hint">{T.net.changeHint}</p>
        </div>
      )}

      {/* -------------------------------------------------------- 席位 */}
      <div className="card">
        <h3>{T.common.seat}</h3>
        <table>
          <thead>
            <tr>
              <th>{T.common.seat}</th>
              <th>{T.net.seatOnline}</th>
              <th>{T.net.seatReady}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {room.seats.map((s) => (
              <tr key={s.seatId}>
                <td>{s.name}</td>
                <td>
                  {s.controller === 'bot' ? T.net.seatBot : s.online ? T.net.seatOnline : T.net.seatOffline}
                </td>
                <td>{s.ready ? T.net.seatReady : ''}</td>
                <td>
                  <button
                    className="small"
                    onClick={() =>
                      cmd({
                        kind: 'assignSeat',
                        seatId: s.seatId,
                        controller: s.controller === 'bot' ? 'human' : 'bot',
                      })
                    }
                  >
                    {s.controller === 'bot' ? T.net.host.toHuman : T.net.host.toBot}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* ---------------------------------------------------- 上帝模式 */}
      <div className="card">
        <h3>{T.instructor.adjust}</h3>
        <p className="hint">{T.instructor.adjustHint}</p>
        <div className="row">
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            {room.seats.map((s) => (
              <option key={s.seatId} value={s.seatId}>
                {s.name}
              </option>
            ))}
          </select>
          <MoneyInput valueFen={amountFen} onChange={(v) => setAmountFen(v ?? 0)} />
          <input
            value={note}
            placeholder={T.instructor.adjustReason}
            onChange={(e) => setNote(e.target.value)}
            style={{ flex: 1 }}
          />
          <button
            className="danger"
            disabled={note === '' || amountFen === 0}
            onClick={() => {
              // C.6 第 1 条：**二次确认，且确认框里写明「这会改变 X 队的 Y，从 A 变成 B」**。
              // 这是唯一的危险控件 —— 学生端看得见这一笔，所以老师自己更要看清楚
              const name = room.seats.find((s) => s.seatId === target)?.name ?? target;
              const w = Math.round(amountFen / 100);
              if (!confirm(T.net.confirmAdjust(name, formatW(0), formatW(amountFen, { sign: true })))) return;
              cmd({ kind: 'adjust', seatId: target, amountW: w, note });
              setNote('');
              setAmountFen(0);
            }}
          >
            {T.instructor.adjustSubmit}
          </button>
        </div>
      </div>

      {/* ------------------------------------------------------ 局配置 */}
      <div className="card">
        <h3>{T.instructor.title}</h3>
        <div className="stack">
          <div className="row">
            <label>
              {T.setup.disclosure}
              <select onChange={(e) => cmd({ kind: 'setDisclosure', disclosure: e.target.value as 'full' })}>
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
              {T.setup.reportMode}
              <select onChange={(e) => cmd({ kind: 'setReportMode', reportMode: e.target.value as 'auto' })}>
                {(['auto', 'keyFields', 'manual'] as const).map((m) => (
                  <option key={m} value={m}>
                    {REPORT_MODE_NAMES[m]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row">
            {/* D15：默认关。别的老师要分角色上课，开这一个开关即可 —— 表本来就建好了 */}
            <label>
              <input type="checkbox" onChange={(e) => cmd({ kind: 'setRoleAcl', enabled: e.target.checked })} />
              {T.net.host.roleAcl}
            </label>
          </div>
          <div className="row">
            <label>
              <input
                type="checkbox"
                checked={animation.enabled}
                onChange={(e) => onAnimation({ ...animation, enabled: e.target.checked })}
              />
              {T.board.animationOn}
            </label>
            <label>
              {T.board.speed}
              <select
                value={animation.speed}
                onChange={(e) => onAnimation({ ...animation, speed: Number(e.target.value) })}
              >
                {[1, 2, 4].map((s) => (
                  <option key={s} value={s}>
                    {s}×
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}
