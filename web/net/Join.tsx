// web/net/Join.tsx —— 进场页（学生）+ 讲师登录
//
// 07 §持久化与认证：**进场页必须永远显示「我是谁 / 换个身份」。**
// 理由不是 UX 洁癖，是机房的两个事实：
//   · 还原卡会抹掉 localStorage —— 记住的身份下节课就没了
//   · 机房常用共享账号 —— 上一节课那个人的身份还留在这台机器上
//
// 所以「这台机器是谁」这件事，浏览器里那份只是**省一次输入**，权威在服务端的席位表。
//
// ---------------------------------------------------------------------------
// 讲师那一半（07 §C.4）
//
// D13 把服务放上公网之后，域名谁都能打开 —— 所以建房必须是讲师专属的。
// 门槛是**一个密码**（服务端从环境变量读，不进代码库）+ 长效 cookie：
// Alice 老师登一次记住一学期。没有账号系统、没有注册、没有找回密码 ——
// 每多一层，课前十分钟就多一件会出错的事。

import { useEffect, useState } from 'react';

import { Rich } from '../components/Rich.tsx';
import { T } from '../i18n/text.ts';
import type { JoinErrorCode, RoomListEntry, SeatSummary, SoloInfo } from '../../server/protocol.ts';
import { SOLO_MIN_TEAMS } from '../../server/protocol.ts';
import { createRoom, hostLogin, joinRoom, listRooms, soloInfo, startSolo } from './client.ts';
import { LlmPanel } from './LlmPanel.tsx';

/** 席位上限。与服务端 `S.seats.defaults` 的长度一致 —— 那边也按同一个数夹 */
const MAX_TEAMS = 6;

export type JoinProps = {
  /** 服务端已知的席位表（进场前也能读，`GET /api/room`）；空数组就只让填名字 */
  readonly seats: readonly SeatSummary[];
  /** URL 上带了 `?host` —— 直接显示讲师登录 */
  readonly hostRequested: boolean;
  readonly onJoined: (seatId: string, seatToken: string) => void;
  readonly onHost: (token: string) => void;
  /** 讲师点「进入控台」—— 不用占席位就能放行学生、冻结、转托管 */
  readonly onConsole?: (code: string) => void;
  readonly onOffline: () => void;
};

/** 这一屏现在有三条岔路。`?host` 直接落在讲师那条 */
type Screen = 'student' | 'host' | 'solo';

export function Join(props: JoinProps): React.JSX.Element {
  const [screen, setScreen] = useState<Screen>(props.hostRequested ? 'host' : 'student');
  return (
    <div className="main">
      <div className="card" style={{ maxWidth: '620px', margin: '40px auto' }}>
        <h1>{T.app.title}</h1>
        {screen === 'host' && (
          <HostLogin
            onDone={props.onHost}
            onBack={() => setScreen('student')}
            {...(props.onConsole === undefined ? {} : { onConsole: props.onConsole })}
          />
        )}
        {screen === 'solo' && <SoloStart onJoined={props.onJoined} onBack={() => setScreen('student')} />}
        {screen === 'student' && (
          <StudentJoin {...props} onHostMode={() => setScreen('host')} onSoloMode={() => setScreen('solo')} />
        )}
      </div>
    </div>
  );
}

// ============================================================================
// 单人对战 AI
// ============================================================================

/**
 * 第三种玩法的入口。
 *
 * 它做的事少得出奇：填两个数、点一下、拿到 seatToken 直接进 `<Online>`。
 * 之所以这么少，是因为**服务端一次请求就把一整局配好了**
 * （建房 → 落座 → 其余席位转托管并各定一个性格 → 开局），
 * 而不是让界面按顺序敲三个端点 —— 那样中间任何一步失败都会留下一个半开的房间，
 * 而这个模式里没有讲师在旁边收拾它。
 *
 * ⚠️ 界面上**没有种子输入框**，而且不是忘了做：订单池按种子派生，
 *    能自己填种子就能把课堂那一局的订单池在线下预演二十遍。
 */
export function SoloStart(props: {
  readonly onJoined: (seatId: string, seatToken: string) => void;
  readonly onBack: () => void;
}): React.JSX.Element {
  const [teams, setTeams] = useState(3);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<keyof typeof T.net.solo.errors | null>(null);
  /**
   * ★ 「对手是谁在下」必须在**点开局之前**问清楚。
   *
   * 这一段原来写成「拿开局的响应来显示」，而拿到响应的下一行就 `onJoined()`
   * 跳进游戏了 —— 那句话在屏幕上**一帧都没出现过**。诚实告知写了等于没写。
   */
  const [info, setInfo] = useState<SoloInfo | null>(null);
  useEffect(() => {
    let cancelled = false;
    void soloInfo().then((got) => {
      if (!cancelled) setInfo(got);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const go = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const res = await startSolo(teams, name);
    setBusy(false);
    if (!res.ok) {
      setError(res.code);
      return;
    }
    props.onJoined(res.seatId, res.seatToken);
  };

  return (
    <>
      <h3>{T.net.solo.title}</h3>
      <p className="hint">{T.net.solo.hint}</p>
      <div className="stack">
        <div className="row">
          <label>
            {T.net.solo.teams}
            <input
              type="number"
              className="money"
              style={{ width: '60px' }}
              min={SOLO_MIN_TEAMS}
              max={MAX_TEAMS}
              value={teams}
              onChange={(e) =>
                setTeams(Math.max(SOLO_MIN_TEAMS, Math.min(MAX_TEAMS, Math.trunc(Number(e.target.value)))))
              }
            />
          </label>
          <span className="hint">{T.net.solo.teamsHint(SOLO_MIN_TEAMS, MAX_TEAMS)}</span>
        </div>

        <div className="row">
          <label>
            {T.net.solo.name}
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <span className="hint">{T.net.solo.nameHint}</span>
        </div>

        {info !== null && (
          <div className="empty-state">
            <Rich text={info.ai === 'llm' ? T.net.solo.aiLlm : T.net.solo.aiRule} />
          </div>
        )}
        {error !== null && (
          <div className="errors">
            <p>{T.net.solo.errors[error]}</p>
          </div>
        )}

        <div className="row">
          <button className="primary" onClick={() => void go()} disabled={busy || info?.enabled === false}>
            {busy ? T.net.solo.starting : T.net.solo.start}
          </button>
          <button onClick={props.onBack}>{T.common.back}</button>
        </div>
        <p className="hint">{T.net.solo.whyOnline}</p>
      </div>
    </>
  );
}

// ============================================================================
// 学生
// ============================================================================

function StudentJoin(
  props: JoinProps & { readonly onHostMode: () => void; readonly onSoloMode: () => void },
): React.JSX.Element {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [seatId, setSeatId] = useState('');
  const [error, setError] = useState<JoinErrorCode | null>(null);
  /** 等号。非 null = 申请已提交、正在等讲师放行 */
  const [waitId, setWaitId] = useState<string | null>(null);
  const onJoined = props.onJoined;

  const enter = async (id?: string): Promise<void> => {
    setError(null);
    const res = await joinRoom(code, name, seatId === '' ? undefined : seatId, id);
    if (res.ok) {
      setWaitId(null);
      onJoined(res.seatId, res.seatToken);
      return;
    }
    setError(res.code);
    // 等讲师放行：默认开着「审批入队」，这是挡「冒充别队」那一条
    setWaitId(res.code === 'AWAITING_APPROVAL' ? (res.waitId ?? null) : null);
  };

  /**
   * 等放行时每两秒问一次「好了没有」。
   *
   * 放行只能这样传回来：讲师点的那一下发生在**他的**机器上，而学生这台机器
   * 既没有 SSE 连接（连接要 seatToken，而 seatToken 正是他在等的东西），
   * 也没有别的下行通道。M6 缺的就是这一段轮询 —— 于是默认配置下，
   * 学生按了「进入」就永远停在「等讲师放行」那行字上。
   *
   * ⚠️ 复查必须带 waitId，否则每两秒就在讲师的名单上多排一次队。
   */
  useEffect(() => {
    if (waitId === null) return;
    const timer = setInterval(() => void enter(waitId), 2000);
    return () => clearInterval(timer);
    // eslint 会想把 enter 也列进来，但它每次渲染都是新函数，列进来等于每帧重建定时器
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitId]);

  return (
    <>
      <h3>{T.net.title}</h3>
      <div className="stack">
        <div className="row">
          <label>
            {T.net.roomCode}
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              style={{ width: '140px', letterSpacing: '2px', textTransform: 'uppercase' }}
            />
          </label>
          <span className="hint">{T.net.roomCodeHint}</span>
        </div>

        <div className="row">
          <label>
            {T.net.myName}
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <span className="hint">{T.net.myNameHint}</span>
        </div>

        {props.seats.length > 0 && (
          <div className="row">
            <label>
              {T.net.seat}
              <select value={seatId} onChange={(e) => setSeatId(e.target.value)}>
                <option value="">{T.net.anySeat}</option>
                {props.seats.map((s) => (
                  <option key={s.seatId} value={s.seatId} disabled={s.online}>
                    {s.name}
                    {s.online ? ` · ${T.net.seatOnline}` : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}

        {/* 等放行本身不是错误，所以那一屏不走红框 —— 红框会让学生以为自己填错了 */}
        {error !== null && waitId === null && (
          <div className="errors">
            <p>{T.net.joinErrors[error]}</p>
          </div>
        )}
        {waitId !== null && (
          <div className="empty-state">
            <b>{T.net.waiting}</b>
            {T.net.waitingHint}
          </div>
        )}

        <div className="row">
          <button className="primary" onClick={() => void enter()} disabled={code === '' || waitId !== null}>
            {T.net.enter}
          </button>
          <span className="spacer" style={{ flex: 1 }} />
          <button onClick={props.onHostMode}>{T.net.login}</button>
        </div>

        {/* ★ 另外两种玩法：都是「没有房间码也能玩」的那一档，所以摆在一起、摆在下面。
            上面那一排是「我来上课」，这一排是「我自己玩」—— 学生一眼分得出自己属于哪一类 */}
        <hr />
        <div className="row">
          <button onClick={props.onSoloMode}>{T.net.solo.button}</button>
          <button onClick={props.onOffline}>{T.net.offline}</button>
        </div>
        <p className="hint">{T.net.modeHint}</p>
      </div>
    </>
  );
}

// ============================================================================
// 讲师
// ============================================================================

function HostLogin(props: {
  readonly onDone: (token: string) => void;
  readonly onBack: () => void;
  readonly onConsole?: (code: string) => void;
}): React.JSX.Element {
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [failed, setFailed] = useState(false);
  const [rooms, setRooms] = useState<readonly RoomListEntry[]>([]);

  const login = async (): Promise<void> => {
    const res = await hostLogin(password);
    if (!res.ok || res.token === undefined) {
      setFailed(true);
      return;
    }
    setFailed(false);
    setToken(res.token);
    setRooms(await listRooms(res.token));
    props.onDone(res.token);
  };

  if (token === '') {
    return (
      <>
        <h3>{T.net.login}</h3>
        <div className="stack">
          <div className="row">
            <label>
              {T.net.password}
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
          </div>
          <p className="hint">{T.net.passwordHint}</p>
          {failed && <div className="errors">{T.net.loginFailed}</div>}
          <div className="row">
            <button className="primary" onClick={() => void login()} disabled={password === ''}>
              {T.net.enter}
            </button>
            <button onClick={props.onBack}>{T.common.back}</button>
          </div>
        </div>
      </>
    );
  }

  return (
    <HostRooms
      token={token}
      rooms={rooms}
      onRefresh={async (t) => setRooms(await listRooms(t))}
      {...(props.onConsole === undefined ? {} : { onConsole: props.onConsole })}
    />
  );
}

/**
 * 建房 / 复活 / 列表。这是Alice 老师每节课的第一屏。
 *
 * ⚠️ **AI 设置也在这一屏**，不是只在房间里的讲师页。
 *
 * 使用者的原话是「老师后台设置好 key 之后就不用其他设置了」——
 * 而这是他登录之后看到的第一个东西，也是唯一一个不需要先占一个席位就到得了的地方。
 * 原来 `<LlmPanel>` 只挂在 `Host.tsx`（房间里的讲师标签页）上，
 * 于是「配一次 key」这件事要求老师先坐进一个学生席位 —— 那说不通。
 *
 * 而且 LLM 的设置本来就是**整台服务器一份**（一个 key、一份预算、一份统计），
 * 与「哪个房间」无关。挂在房间里反倒是把它放小了。
 */
export function HostRooms(props: {
  readonly token: string;
  readonly rooms: readonly RoomListEntry[];
  readonly onRefresh: (token: string) => Promise<void>;
  /** 点「进入控台」。不给就不显示那个按钮（渲染冒烟用） */
  readonly onConsole?: (code: string) => void;
}): React.JSX.Element {
  const [teams, setTeams] = useState(6);
  const [seed, setSeed] = useState<string>(T.setup.defaultSeed);
  const [startYear, setStartYear] = useState(1);
  const [resumeCode, setResumeCode] = useState('');
  const [made, setMade] = useState('');

  const open = async (): Promise<void> => {
    const res = await createRoom(props.token, {
      teams,
      seed,
      startYear,
      ...(resumeCode === '' ? {} : { resumeCode }),
    });
    if (res.ok && res.code !== undefined) {
      setMade(res.code);
      await props.onRefresh(props.token);
    }
  };

  return (
    <>
      <h3>{T.net.createRoom}</h3>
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
              value={teams}
              onChange={(e) => setTeams(Math.max(1, Math.min(6, Math.trunc(Number(e.target.value)))))}
            />
          </label>
          <label>
            {T.setup.seed}
            <input value={seed} onChange={(e) => setSeed(e.target.value)} />
          </label>
        </div>

        <div className="row">
          <label>
            {T.net.startYear}
            <input
              type="number"
              className="money"
              style={{ width: '60px' }}
              min={1}
              max={6}
              value={startYear}
              onChange={(e) => setStartYear(Math.max(1, Math.min(6, Math.trunc(Number(e.target.value)))))}
            />
          </label>
          <span className="hint"><Rich text={T.net.startYearHint} /></span>
        </div>

        <div className="row">
          <label>
            {T.net.resumeRoom}
            <input
              value={resumeCode}
              onChange={(e) => setResumeCode(e.target.value)}
              style={{ width: '140px', textTransform: 'uppercase' }}
            />
          </label>
          <span className="hint">{T.net.resumeHint}</span>
        </div>

        <div className="row">
          <button className="primary" onClick={() => void open()}>
            {T.net.createRoom}
          </button>
        </div>

        {made !== '' && (
          <div className="card">
            <h2>
              {T.net.roomCode} <b style={{ letterSpacing: '4px' }}>{made}</b>
            </h2>
            <p className="hint">{T.net.projectorHint}</p>
            <div className="row">
              <button className="primary" onClick={() => props.onConsole?.(made)}>
                {T.net.host.enterConsole}
              </button>
              <a href={`/projector?code=${made}`} target="_blank" rel="noreferrer">
                {T.net.projectorTitle}
              </a>
            </div>
          </div>
        )}

        {/* ★ 每节课的第一步就是放行学生，而它在控台里。
            原来这一屏没有任何通往控台的路 —— 老师只能先占一个学生席位。 */}
        {props.rooms.length > 0 && <p className="hint">{T.net.host.enterConsoleHint}</p>}
        {props.rooms.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>{T.net.roomCode}</th>
                <th>{T.hud.year}</th>
                <th>{T.net.seatOnline}</th>
                <th>{T.net.archive}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {props.rooms.map((r) => (
                <tr key={r.code}>
                  <td>{r.code}</td>
                  <td>
                    {r.year} · Q{r.quarter}
                  </td>
                  <td>
                    {r.online} / {r.seats}
                  </td>
                  <td>{r.canArchive ? T.common.yes : T.common.no}</td>
                  <td>
                    {props.onConsole !== undefined && (
                      <button className="primary small" onClick={() => props.onConsole?.(r.code)}>
                        {T.net.host.enterConsole}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* AI 设置：整台服务器一份，配一次就不用再管 */}
      <LlmPanel hostToken={props.token} />
    </>
  );
}

/** 「换个身份」—— 永远显示在角落里 */
export function WhoAmI(props: { readonly name: string; readonly onChange: () => void }): React.JSX.Element {
  return (
    <span className="hint">
      {props.name}
      <button className="small" onClick={props.onChange} title={T.net.changeHint}>
        {T.net.changeIdentity}
      </button>
    </span>
  );
}
