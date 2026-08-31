// web/net/Host.tsx —— 讲师控台（联机）
//
// 06 号文档识别出的那个模式：**讲师控台的本质是一组模式开关的集合**。
// D5（信息公开度）和 D7（报表归属）都选了「讲师可控」不是巧合 ——
// 所以这里不是一个功能页，是一份局配置的编辑器。
//
// 第一个按钮是**全局冻结**（07 §R3）：教室头号故障模式是「一支队伍点错了、
// 或引擎判错了，全班在等」，实体沙盘的答案是裁判说「这步不算」手一挥就完了。
// 老师的肌肉记忆要训练成「**先点冻结，再开广播**」，所以它必须在最显眼的位置。
//
// ---------------------------------------------------------------------------
// M8 的信息层级重排
//
// 原来是五张权重完全一样的卡，而它们的使用频率差两个数量级：
//
//   每分钟可能按一次   冻结 / 推进本组 / 还在等谁
//   每节课几次         存档、导出成绩、投影链接、诊断包
//   开课前配一次       公开度、报表档位、分角色、动画
//   整节课可能零次     上帝模式 —— 而且**用错了会改学生的账本**
//
// 摊平成五张一样的卡，等于让老师每次都在一堆按钮里找那一个。所以现在是：
// 顶上一条永远在同一位置、同一高度的「现在」条（含「还在等谁」——
// 那本来只出现在向导页，而老师看的是这一页，等于看不到），
// 底下一个用红边框圈出来的危险区。

import { useEffect, useState } from 'react';

import type { AnimationSettings } from '../board/animate.ts';
import { MoneyInput } from '../components/MoneyInput.tsx';
import { formatW } from '../components/money.ts';
import { DISCLOSURE_NAMES, REPORT_MODE_NAMES, T } from '../i18n/text.ts';
import type { HostCommand, PendingJoinInfo, RoomInfo } from '../../server/protocol.ts';
import { copyText, diagnosticsUrl, fetchRoomInfo, hostCommand, standingsUrl } from './client.ts';
import { LlmPanel } from './LlmPanel.tsx';

export type HostPanelProps = {
  readonly hostToken: string;
  readonly room: RoomInfo;
  readonly animation: AnimationSettings;
  readonly onAnimation: (a: AnimationSettings) => void;
};

/**
 * 一条待放行申请。
 *
 * 学生可以指定想坐哪一队，也可以让讲师安排 —— 所以这里给一个下拉，
 * 默认落在他自己选的那队上。**已经有人在线的席位不给选**：放行到那里会把
 * 原来那台机器顶下线，而它不会收到任何解释（服务端也会拒，这里只是提前挡住）。
 */
function PendingRow(props: {
  readonly pending: PendingJoinInfo;
  readonly room: RoomInfo;
  readonly cmd: (c: HostCommand) => void;
}): React.JSX.Element {
  const { pending, room, cmd } = props;
  const free = room.seats.filter((s) => !s.online || s.seatId === pending.seatId);
  const [seatId, setSeatId] = useState(pending.seatId ?? free[0]?.seatId ?? '');
  return (
    <tr>
      <td>
        <b>{pending.name}</b>
      </td>
      <td>
        <select value={seatId} onChange={(e) => setSeatId(e.target.value)}>
          {free.map((s) => (
            <option key={s.seatId} value={s.seatId}>
              {s.name}
            </option>
          ))}
        </select>
      </td>
      <td className="money">{Math.round(pending.waitedMs / 1000)}</td>
      <td>
        {pending.approved ? (
          <span className="badge good">{T.net.host.approved}</span>
        ) : (
          <button
            className="primary small"
            disabled={seatId === ''}
            onClick={() => cmd({ kind: 'approveJoin', waitId: pending.waitId, seatId })}
          >
            {T.net.host.approve}
          </button>
        )}{' '}
        <button className="small danger" onClick={() => cmd({ kind: 'rejectJoin', waitId: pending.waitId })}>
          {T.net.host.reject}
        </button>
      </td>
    </tr>
  );
}

/** 组倒计时。最后 10 秒转红 —— 那是老师该决定「再等等还是推进」的时刻 */
function Countdown({ ms }: { readonly ms: number | null }): React.JSX.Element | null {
  if (ms === null) return null;
  const sec = Math.max(0, Math.ceil(ms / 1000));
  return <span className={sec <= 10 ? 'countdown urgent' : 'countdown'}>{sec}</span>;
}

type HostTab = 'now' | 'ai' | 'config' | 'danger';

type Cmd = (c: HostCommand) => void;

// ============================================================================
// 四块内容，各自导出
// ============================================================================
//
// 拆开不是为了「组件化」，是为了**它们仍然被渲染冒烟盖到**：
// 收进页签之后，一次 `renderToString(<HostPanel>)` 只渲得出当前那一个，
// 另外三块就再也没有任何测试碰过了。拆成四个，`render-smoke.mjs` 一个一个渲。

/** 待放行。**不进页签** —— 学生此刻正卡在「等讲师放行」那一页上 */
export function HostPending(props: {
  readonly room: RoomInfo;
  readonly cmd: Cmd;
}): React.JSX.Element | null {
  const { room, cmd } = props;
  if (room.pendingJoins.length === 0) return null;
  return (
    <div className="card host-pending">
      <h3>
        {T.net.host.pending} · {room.pendingJoins.length}
      </h3>
      <p className="hint">{T.net.host.pendingHint}</p>
      <table>
        <thead>
          <tr>
            <th>{T.net.myName}</th>
            <th>{T.net.seat}</th>
            <th>{T.net.host.waited}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {room.pendingJoins.map((p) => (
            <PendingRow key={p.waitId} pending={p} room={room} cmd={cmd} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 各队状态：谁在线、谁交了、一键转托管 */
export function HostSeats(props: { readonly room: RoomInfo; readonly cmd: Cmd }): React.JSX.Element {
  const { room, cmd } = props;
  return (
    <div className="card">
      <h3>{T.net.host.sectionSeats}</h3>
      {room.seats.length === 0 ? (
        <div className="empty-state">{T.net.host.seatsEmpty}</div>
      ) : (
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
                <td>{s.controller === 'bot' ? T.net.seatBot : s.online ? T.net.seatOnline : T.net.seatOffline}</td>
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
      )}
    </div>
  );
}

/** 课堂用品：房间码、投影、存档、导出、诊断包 */
export function HostTools(props: { readonly hostToken: string; readonly room: RoomInfo }): React.JSX.Element {
  const { hostToken, room } = props;
  const [archived, setArchived] = useState<boolean | null>(null);
  const [copied, setCopied] = useState(false);
  return (
    <div className="card">
      <h3>{T.net.host.sectionTools}</h3>
      <div className="stack">
        <div className="row">
          <button className="small" onClick={() => void copyText(room.code).then(setCopied)}>
            {copied ? T.net.host.copied : T.net.host.copyCode}
          </button>
          <a href={`/projector?code=${room.code}`} target="_blank" rel="noreferrer">
            {T.net.projectorTitle}
          </a>
        </div>
        <div className="row">
          {/* 存档下课。**只有年末结账后才行** —— 停在季度中途，下节课谁都接不回去（07 §R4） */}
          <button
            onClick={() => {
              void hostCommand(hostToken, room.code, { kind: 'archive' }).then((r) => setArchived(r.ok));
            }}
          >
            {T.net.archive}
          </button>
          <a href={standingsUrl(hostToken, room.code)}>{T.net.host.exportCsv}</a>
          <a href={diagnosticsUrl(hostToken, room.code)}>{T.net.diagnostics}</a>
        </div>
        <p className="hint">
          {archived === true ? T.net.archived : archived === false ? T.net.archiveNotReady : T.net.archiveHint}
        </p>
        <p className="hint">{T.net.diagnosticsHint}</p>
        <p className="hint">{T.net.host.tokenHint}</p>
      </div>
    </div>
  );
}

/** 开课前配一次：公开度、报表档位、分角色、动画 */
export function HostConfig(props: {
  readonly cmd: Cmd;
  readonly animation: AnimationSettings;
  readonly onAnimation: (a: AnimationSettings) => void;
}): React.JSX.Element {
  const { cmd, animation, onAnimation } = props;
  return (
    <div className="card">
      <h3>{T.net.host.sectionConfig}</h3>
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
            <select value={animation.speed} onChange={(e) => onAnimation({ ...animation, speed: Number(e.target.value) })}>
              {[1, 2, 4].map((sp) => (
                <option key={sp} value={sp}>
                  {sp}×
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
    </div>
  );
}

/**
 * 危险操作：上帝模式 + 关闭房间。
 *
 * 控台上唯一会改学生账本的东西，所以单独一个页签、红框圈起来。
 * C.6：课堂权威靠透明维持 —— 学生端看得见这一笔，老师自己更要看清楚。
 */
export function HostDanger(props: { readonly room: RoomInfo; readonly cmd: Cmd }): React.JSX.Element {
  const { room, cmd } = props;
  const [target, setTarget] = useState(room.seats[0]?.seatId ?? '');
  const [amountFen, setAmountFen] = useState(0);
  const [note, setNote] = useState('');
  return (
    <div className="card danger-zone">
      <h3>{T.net.host.sectionDanger}</h3>
      <p className="hint">{T.net.host.sectionDangerHint}</p>
      <h4>{T.instructor.adjust}</h4>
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
            // C.6 第 1 条：**二次确认，且确认框里写明「这会改变 X 队的 Y，从 A 变成 B」**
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
      <div className="row">
        <button className="small danger" onClick={() => cmd({ kind: 'closeRoom' })}>
          {T.net.closeRoom}
        </button>
      </div>
    </div>
  );
}

// ============================================================================

/**
 * 讲师控台。
 *
 * ---------------------------------------------------------------------------
 * 排版按**使用频率**分，不按功能分类分
 *
 * 这些控件的使用频率差两个数量级，摊成一列等长的卡片，等于让老师每次都在
 * 一堆按钮里找那一个 —— 而他要找的时候，往往是全班正在等他：
 *
 *   每分钟可能按一次   冻结 / 推进本组 / 还在等谁      → **顶上那一条，永远在同一位置**
 *   每节课几次         放行、转托管、存档、导出        → 「现在」页签，两栏摊开
 *   开课前配一次       公开度、报表档位、分角色、动画  → 「开课前」页签
 *   配一次就不管       AI（大模型）                    → 单独一个页签
 *   整节课可能零次     上帝模式 —— **用错了会改学生的账本** → 「危险」页签，红框
 *
 * 页签而不是继续往下堆：一屏放不下的东西老师是**滚不到**的 ——
 * 全班等着的时候，没人会往下翻两千像素去找「推进本组」。
 *
 * ⚠️ **待放行不进页签。** 它是每节课的第一件事，而且学生正卡在等待页上；
 *    藏进任何一个页签里都等于没有。所以它在顶条正下方，有人等时才出现。
 */
export function HostPanel({ hostToken, room, animation, onAnimation }: HostPanelProps): React.JSX.Element {
  const [tab, setTab] = useState<HostTab>('now');
  // 房间码由这个闭包兜住 —— 每个调用点都记得传，早晚有一个忘了，
  // 而忘了的后果是那一下落在隔壁班身上（见 client.ts 的 hostCommand）
  const cmd: Cmd = (c) => void hostCommand(hostToken, room.code, c);

  // 「还在等谁」。托管席位不算 —— RuleBot 是现推现填的，永远不会让全班等
  const waiting = room.seats.filter((s) => s.controller !== 'bot' && !s.ready && !s.bankrupt).map((s) => s.name);
  const playing = room.roomPhase === 'playing' || room.roomPhase === 'draft';
  const L = T.net.host;
  const TABS: readonly (readonly [HostTab, string])[] = [
    ['now', L.tabNow],
    ['ai', L.tabAi],
    ['config', L.tabConfig],
    ['danger', L.tabDanger],
  ];

  return (
    <div className="stack host-console">
      {/* ═══════════════════════════════════ 现在（每分钟要看的都在这一条上） */}
      <div className={room.frozen ? 'host-bar frozen' : 'host-bar'}>
        {room.frozen ? (
          <button className="primary big" onClick={() => cmd({ kind: 'thaw' })}>
            {L.thaw}
          </button>
        ) : (
          <button className="danger big" onClick={() => cmd({ kind: 'freeze' })}>
            {L.freeze}
          </button>
        )}
        {playing ? (
          <>
            <span className="who">{waiting.length === 0 ? L.nobodyWaiting : L.waitingCount(waiting.length, waiting)}</span>
            <Countdown ms={room.groupRemainingMs} />
            <button onClick={() => cmd({ kind: 'forceGroup' })}>{L.forceGroup}</button>
          </>
        ) : (
          <>
            <span className="who">{L.notPlaying}</span>
            <button className="primary" onClick={() => cmd({ kind: 'start' })}>
              {L.start}
            </button>
          </>
        )}
      </div>

      <HostPending room={room} cmd={cmd} />

      <div className="tabs host-tabs">
        {TABS.map(([id, label]) => (
          // ⚠️ 激活态靠 `aria-selected`，不是 class —— 样式表里那条选择器是
          //    `.tabs button[aria-selected="true"]`。写成 class 的话页签**看不出选中了哪个**，
          //    而且屏幕阅读器也读不出来。全项目三处页签都用这一种写法
          <button key={id} aria-selected={tab === id} onClick={() => setTab(id)}>
            {label}
            {id === 'danger' ? ' ⚠' : ''}
          </button>
        ))}
      </div>

      {tab === 'now' && (
        <div className="host-cols">
          <HostSeats room={room} cmd={cmd} />
          <HostTools hostToken={hostToken} room={room} />
        </div>
      )}
      {tab === 'ai' && <LlmPanel hostToken={hostToken} />}
      {tab === 'config' && <HostConfig cmd={cmd} animation={animation} onAnimation={onAnimation} />}
      {tab === 'danger' && <HostDanger room={room} cmd={cmd} />}
    </div>
  );
}

// ============================================================================
// ★ 不用坐下的讲师控台
// ============================================================================

/**
 * 讲师控台，**独立入口**。
 *
 * 原来 `<HostPanel>` 只挂在联机对局页的一个标签页上，而那个页面要
 * `seatToken` 才进得去 —— 也就是说**老师必须先占掉一支队伍的席位**，
 * 才看得到「放行」「冻结」「转托管」这些东西。
 *
 * 后果是真实发生过的：学生点了进入、停在「等讲师放行」，
 * 而老师停在建房那一屏，**屏幕上根本没有任何地方能同意**。
 * 默认配置就是审批入队开着的，所以这条路是每节课的第一步。
 *
 * 它只需要 `RoomInfo`（几百字节、没有令牌、没有任何一队的金额），
 * 轮询 `/api/room?code=` 就够 —— 不需要 SSE，也就不需要席位。
 *
 * ⚠️ 轮询**只写 `room` 这一个状态**。控台里那几个输入框（上帝模式的金额与理由）
 *    是各自的局部状态，刷新碰不到它们 —— 这条规矩是被「边输入边消失」教会的。
 */
export function HostConsole(props: {
  readonly hostToken: string;
  readonly code: string;
  readonly animation: AnimationSettings;
  readonly onAnimation: (a: AnimationSettings) => void;
  readonly onBack: () => void;
}): React.JSX.Element {
  const [room, setRoom] = useState<RoomInfo | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async (): Promise<void> => {
      const r = await fetchRoomInfo(props.code);
      if (alive && r !== null) setRoom(r);
    };
    void load();
    // 一秒一次：组倒计时、谁还没交、谁在等放行，都是老师盯着看的东西
    const timer = setInterval(() => void load(), 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [props.code]);

  return (
    <div className="app">
      <div className="hud">
        <span className="brand">{T.net.host.title}</span>
        <span className="seat-name">{props.code}</span>
        <span className="spacer" style={{ flex: 1 }} />
        <button onClick={props.onBack}>{T.common.back}</button>
      </div>
      <div className="main">
        {room === null ? (
          <div className="card">
            <div className="empty-state">{T.net.host.loadingRoom}</div>
          </div>
        ) : (
          <HostPanel
            hostToken={props.hostToken}
            room={room}
            animation={props.animation}
            onAnimation={props.onAnimation}
          />
        )}
      </div>
    </div>
  );
}
