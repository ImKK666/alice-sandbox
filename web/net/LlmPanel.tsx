// web/net/LlmPanel.tsx —— 讲师控台里**唯一一处** LLM 设置
//
// 使用者的原话：**「老师后台设置好 key 之后就不用其他设置了，设置都在老师控制台，
// 单独设置 LLM，包括 LLM 接入哪些环节。」**
//
// 所以这一屏的排版顺序 = 他实际的操作顺序，不是字段的逻辑分类：
//
//   ① 填三样：网关地址 · API Key · 模型
//   ② 点自检 —— **模型是自检之后从下拉里选的**，不是让他去猜模型名
//   ③ 四个环节开关（默认全开）
//   ④ 其余设置折叠起来，有默认值，一般不用动
//   ⑤ 这一局用得怎么样：命中率 / 兜底率 / 已用调用
//
// ---------------------------------------------------------------------------
// ⚠️ key 是单向的
//
// 服务端从来不回传 apiKey，界面上也就没有「读出来改一个字符」这条路。
// 输入框永远是空的，留空 = 不改动；已经存过的显示末四位，供他确认存的是哪一把。
// 这不是麻烦，是**让「密钥泄漏」在这条链路上没有发生的余地** ——
// 与 M5 用 import 规则守「无失步」是同一招。

import { useEffect, useState } from 'react';

import { Rich } from '../components/Rich.tsx';
import { T } from '../i18n/text.ts';
import type {
  LlmCheckResult,
  LlmFeature,
  LlmSeatDecision,
  LlmSettingsView,
  LlmStats,
} from '../../server/protocol.ts';
import { llmCheck, llmState, llmUpdate } from './client.ts';

export type LlmPanelProps = {
  readonly hostToken: string;
};

const FEATURES: readonly LlmFeature[] = ['seat', 'review', 'advisor', 'debrief'];

/** M7 验收第 4 条的那条线。低于它，学生面对的其实是规则机器人 */
const HIT_FLOOR = 70;

/** `plan:3` / `bid:3:formal` → 说人话 */
function whenText(tag: string): string {
  const L = T.net.host.llm;
  const [kind, year, round] = tag.split(':');
  const y = Number(year);
  if (kind === 'plan') return L.decisionPlan(y);
  return L.decisionBid(y, round === 'formal');
}

function placementText(p: string | null): string {
  const L = T.net.host.llm;
  if (p === 'query') return L.placementQuery;
  if (p === 'bearer') return L.placementBearer;
  return L.placementHeader;
}

function sourceText(source: string): { readonly label: string; readonly cls: string } {
  const L = T.net.host.llm;
  if (source === 'llm') return { label: L.sourceLlm, cls: 'badge good' };
  if (source === 'llm_repaired') return { label: L.sourceRepaired, cls: 'badge' };
  return { label: L.sourceFallback, cls: 'badge bad' };
}

/**
 * AI 席位做过的决定。
 *
 * 这一块是 D9 那句「AI 的决策理由可以记录并展示给学生，比黑盒规则 AI 更可解释」
 * 的落点 —— 老师能直接念出「这家 AI 为什么在第三年押国内市场」。
 * 但**只在讲师这一屏**：里面是各队的主推产品和广告预算，那是 D5 密封的东西。
 */
export function Decisions({ rows }: { readonly rows: readonly LlmSeatDecision[] }): React.JSX.Element {
  const L = T.net.host.llm;
  if (rows.length === 0) return <p className="hint">{L.decisionsNone}</p>;
  return (
    <table className="compact">
      <thead>
        <tr>
          <th>{L.decisionSeat}</th>
          <th>{L.decisionWhen}</th>
          <th>{L.decisionSource}</th>
          <th>{L.decisionReason}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((d, i) => {
          const src = sourceText(d.source);
          return (
            <tr key={`${d.seatId}-${d.tag}-${i}`}>
              <td>{d.name}</td>
              <td>{whenText(d.tag)}</td>
              <td>
                <span className={src.cls}>{src.label}</span> {d.latencyMs}ms
              </td>
              <td>{d.reason}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function featureText(f: LlmFeature): { readonly name: string; readonly hint: string } {
  const L = T.net.host.llm;
  if (f === 'seat') return { name: L.featureSeat, hint: L.featureSeatHint };
  if (f === 'review') return { name: L.featureReview, hint: L.featureReviewHint };
  if (f === 'advisor') return { name: L.featureAdvisor, hint: L.featureAdvisorHint };
  return { name: L.featureDebrief, hint: L.featureDebriefHint };
}

/** 命中率那几个数。**AI 变笨是隐形的** —— 不摆出来没人会发现（M7 验收第 4 条） */
function Stats({ stats }: { readonly stats: LlmStats }): React.JSX.Element {
  const L = T.net.host.llm;
  if (stats.calls === 0) return <p className="hint">{L.statNone}</p>;
  return (
    <table className="compact">
      <tbody>
        <tr>
          <td>{L.statCalls}</td>
          <td className="money">{stats.calls}</td>
        </tr>
        <tr>
          <td>{L.statOk}</td>
          <td className="money">{stats.ok}</td>
        </tr>
        <tr>
          <td>{L.statRepaired}</td>
          <td className="money">{stats.repaired}</td>
        </tr>
        <tr className={stats.fallback > stats.ok ? 'cell-wrong-row' : undefined}>
          <td>{L.statFallback}</td>
          <td className="money">{stats.fallback}</td>
        </tr>
        {stats.lastOutcome !== '' && (
          <tr>
            <td>{L.statLast}</td>
            <td>
              {stats.lastOutcome} · {stats.lastLatencyMs}ms {stats.lastDetail}
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

export function LlmPanel({ hostToken }: LlmPanelProps): React.JSX.Element {
  const L = T.net.host.llm;
  const [view, setView] = useState<LlmSettingsView | null>(null);
  const [stats, setStats] = useState<LlmStats | null>(null);
  const [key, setKey] = useState('');
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<LlmCheckResult | null>(null);
  const [saved, setSaved] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [decisions, setDecisions] = useState<readonly LlmSeatDecision[]>([]);
  const [hit, setHit] = useState(0);
  /**
   * ★ 正在输入、还没提交的那两个框。`null` = 没在编辑，显示服务端那份。
   *
   * ⚠️ 没有它就是一个很难受的 bug：网关地址和模型名是**失焦才提交**的，
   *    而下面那个 10 秒轮询每次都把整份 `settings` 写回 `view` ——
   *    于是「边输入边消失，隔几秒输入框就重置」。
   *
   *    根子上的规矩是：**异步回来的数据不许写进正在编辑的输入框**。
   *    分成「服务端那份」和「我正在改的那份」两个状态，
   *    刷新多频繁都伤不到手底下这一格。
   */
  const [edit, setEdit] = useState<{ readonly baseUrl: string | null; readonly model: string | null }>({
    baseUrl: null,
    model: null,
  });

  useEffect(() => {
    let alive = true;
    // 首屏要全量（设置 + 统计 + 决策表）
    void (async () => {
      const s = await llmState(hostToken);
      if (s === null || !alive) return;
      setView(s.settings);
      setStats(s.stats);
      setDecisions(s.decisions);
      setHit(s.hitRate);
    })();

    // ★ 之后**只刷会自己变的那部分**：统计和 AI 的决策表。
    //   设置只有这一屏改得动，定时去取一遍没有任何收益，
    //   却会把讲师手底下正在输入的那一格冲掉。
    const refresh = async (): Promise<void> => {
      const s = await llmState(hostToken);
      if (s === null || !alive) return;
      setStats(s.stats);
      setDecisions(s.decisions);
      setHit(s.hitRate);
    };
    // AI 席位每年才做几个决定，10 秒一次够了
    const timer = setInterval(() => void refresh(), 10_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [hostToken]);

  if (view === null) return <div className="card">{T.net.host.llm.section}</div>;

  /** 存了就返回 true。返回值是给编辑缓冲用的：**没存进去就别把手输的那份擦掉** */
  const apply = async (patch: Parameters<typeof llmUpdate>[1]): Promise<boolean> => {
    const s = await llmUpdate(hostToken, patch);
    if (s === null) return false;
    setView(s.settings);
    setStats(s.stats);
    setDecisions(s.decisions);
    setHit(s.hitRate);
    setSaved(true);
    return true;
  };

  /** 失焦提交：**存成了才清编辑缓冲**，否则输入框会闪回旧值而东西并没存上 */
  const commit = (field: 'baseUrl' | 'model'): void => {
    const next = edit[field];
    if (next === null) return;
    void apply({ [field]: next }).then((okSaved) => {
      if (okSaved) setEdit((e) => ({ ...e, [field]: null }));
    });
  };

  const runCheck = async (): Promise<void> => {
    setChecking(true);
    setCheck(null);
    // ★ 手头没提交的一并存了。讲师填完三样直接点自检是最自然的顺序，
    //   而「先点一下别处让它失焦」是我们的实现细节，不该让他记住。
    //   （光靠 onBlur 也不行：浏览器的 blur 与 click 是两件事，谁先落地不好保证）
    const pending: Parameters<typeof llmUpdate>[1] = {
      ...(edit.baseUrl === null ? {} : { baseUrl: edit.baseUrl }),
      ...(edit.model === null ? {} : { model: edit.model }),
      ...(key === '' ? {} : { apiKey: key }),
    };
    if (Object.keys(pending).length > 0 && (await apply(pending))) {
      setEdit({ baseUrl: null, model: null });
      setKey('');
    }
    const res = await llmCheck(hostToken);
    setChecking(false);
    if (res === null) return;
    setCheck(res);
    setView(res.settings);
    setStats(res.stats);
    setDecisions(res.decisions);
    setHit(res.hitRate);
  };

  const usable = (check?.models ?? []).filter((m) => m.usable);

  return (
    <div className="card llm-panel">
      <h3>
        {L.section}{' '}
        <span className={view.ready ? 'badge good' : 'badge'}>{view.ready ? L.saved : L.notConfigured}</span>
      </h3>
      <p className="hint">{L.sectionHint}</p>

      {/* ① 三样要填的 */}
      <div className="stack">
        <div className="row">
          <label>
            {L.baseUrl}
            <input
              style={{ width: '320px' }}
              value={edit.baseUrl ?? view.baseUrl}
              onChange={(e) => setEdit({ ...edit, baseUrl: e.target.value })}
              onBlur={() => commit('baseUrl')}
            />
          </label>
          <span className="hint">{L.baseUrlHint}</span>
        </div>

        <div className="row">
          <label>
            {L.apiKey}
            {/* ★ 永远是空的。服务端不回传，这里也就没什么可回填 */}
            <input type="password" style={{ width: '320px' }} value={key} onChange={(e) => setKey(e.target.value)} />
          </label>
          <span className="hint">{view.hasKey ? L.apiKeyKept(view.keyTail) : L.apiKeyNone}</span>
          {/* 存成了才清空输入框 —— 没存上却清掉，等于让讲师以为存好了 */}
          <button
            className="small"
            disabled={key === ''}
            onClick={() => void apply({ apiKey: key }).then((okSaved) => { if (okSaved) setKey(''); })}
          >
            {L.save}
          </button>
        </div>
        <p className="hint">{L.apiKeyHint}</p>

        {/* ② 自检 —— 模型从这里选出来 */}
        <div className="row">
          <button className="primary" disabled={checking} onClick={() => void runCheck()}>
            {checking ? L.checking : L.check}
          </button>
          {check !== null && check.ok && (
            <span className="badge good">{L.checkOk(check.latencyMs, placementText(check.worked))}</span>
          )}
          {check !== null && !check.ok && <span className="badge bad">{L.checkFail}</span>}
        </div>
        {/* ★ 只有生成通、列模型不通：这是代理网关最常见的形态，要说清楚它**不是故障** */}
        {check !== null && check.ok && check.verified === 'generate' && (
          <p className="hint"><Rich text={L.checkGenerateOnly} /></p>
        )}
        {check !== null && !check.ok && (
          <div className="errors">
            <p>{L.checkFailHint}</p>
            {view.model === '' && <p>{L.checkNeedModel}</p>}
            <p className="hint">{check.detail}</p>
            <p className="hint">{L.probeHint}</p>
          </div>
        )}

        <div className="row">
          <label>
            {L.model}
            {usable.length > 0 ? (
              <select value={view.model} onChange={(e) => void apply({ model: e.target.value })}>
                <option value="">{T.fields.choose}</option>
                {usable.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id}
                  </option>
                ))}
              </select>
            ) : (
              <input
                style={{ width: '240px' }}
                value={edit.model ?? view.model}
                onChange={(e) => setEdit({ ...edit, model: e.target.value })}
                onBlur={() => commit('model')}
              />
            )}
          </label>
          <span className="hint">{usable.length > 0 ? L.modelsFound(usable.length) : L.modelPick}</span>
        </div>
      </div>

      {/* ③ ★ 接入哪些环节 —— 使用者点名要的那一块 */}
      <h4 style={{ marginTop: '14px' }}>{L.features}</h4>
      <p className="hint">{L.featuresHint}</p>
      <div className="stack">
        {FEATURES.map((f) => {
          const t = featureText(f);
          return (
            <div className="row" key={f}>
              <label>
                <input
                  type="checkbox"
                  checked={view.features[f]}
                  onChange={(e) => void apply({ features: { ...view.features, [f]: e.target.checked } })}
                />
                {t.name}
              </label>
              <span className="hint">{t.hint}</span>
            </div>
          );
        })}
      </div>

      {/* ④ 其余设置：折叠。有默认值，一般不用动 */}
      <button className="linky" onClick={() => setAdvanced(!advanced)}>
        {L.advanced}
      </button>
      {advanced && (
        <div className="stack">
          <div className="row">
            <label>
              {L.persona}
              <select value={view.persona} onChange={(e) => void apply({ persona: e.target.value as 'balanced' })}>
                <option value="cautious">{L.personaCautious}</option>
                <option value="balanced">{L.personaBalanced}</option>
                <option value="aggressive">{L.personaAggressive}</option>
              </select>
            </label>
            <span className="hint">{L.personaHint}</span>
          </div>
          <div className="row">
            <label>
              {L.temperature}
              <select
                value={view.temperatureTenths}
                onChange={(e) => void apply({ temperatureTenths: Number(e.target.value) })}
              >
                {[0, 3, 7, 10].map((t) => (
                  <option key={t} value={t}>
                    {t / 10}
                  </option>
                ))}
              </select>
            </label>
            <span className="hint">{L.temperatureHint}</span>
          </div>
          <div className="row">
            <label>
              {L.thinking}
              <select
                value={view.thinkingBudget}
                onChange={(e) => void apply({ thinkingBudget: Number(e.target.value) })}
              >
                <option value={-1}>{L.thinkingAuto}</option>
                <option value={512}>{L.thinkingLow}</option>
                <option value={0}>{L.thinkingOff}</option>
              </select>
            </label>
            <span className="hint"><Rich text={L.thinkingHint} /></span>
          </div>
          {/* ★ 静默时限：使用者点名要的那一条。摆在总时限**前面**，
              因为它才是平时会动的那个 */}
          <div className="row">
            <label>
              {L.stall}
              <input
                type="number"
                className="money"
                style={{ width: '70px' }}
                value={Math.round(view.stallMs / 1000)}
                onChange={(e) => void apply({ stallMs: Math.max(1, Math.trunc(Number(e.target.value))) * 1000 })}
              />
            </label>
            <span className="hint"><Rich text={L.stallHint} /></span>
          </div>
          <div className="row">
            <label>
              {L.timeout}
              <input
                type="number"
                className="money"
                style={{ width: '70px' }}
                value={Math.round(view.timeoutMs / 1000)}
                onChange={(e) => void apply({ timeoutMs: Math.max(0, Math.trunc(Number(e.target.value))) * 1000 })}
              />
            </label>
            <span className="hint">{L.timeoutHint}</span>
          </div>
          <div className="row">
            <label>
              {L.maxCalls}
              <input
                type="number"
                className="money"
                style={{ width: '80px' }}
                value={view.maxCallsPerGame}
                onChange={(e) => void apply({ maxCallsPerGame: Math.max(0, Math.trunc(Number(e.target.value))) })}
              />
            </label>
            <span className="hint">{L.maxCallsHint}</span>
          </div>
          <div className="row">
            <label>
              {L.advisorPerMinute}
              <input
                type="number"
                className="money"
                style={{ width: '70px' }}
                value={view.advisorPerMinute}
                onChange={(e) => void apply({ advisorPerMinute: Math.max(0, Math.trunc(Number(e.target.value))) })}
              />
            </label>
          </div>
        </div>
      )}

      {/* ⑤ 用得怎么样 */}
      <h4 style={{ marginTop: '14px' }}>{L.stats}</h4>
      <p className="hint">{L.statsHint}</p>
      {stats !== null && <Stats stats={stats} />}

      {/* ⑥ AI 席位做了什么 —— 只有讲师看得到 */}
      <h4 style={{ marginTop: '14px' }}>
        {L.decisions}{' '}
        {decisions.length > 0 && (
          <span className={hit >= HIT_FLOOR ? 'badge good' : 'badge bad'}>{L.hit(hit)}</span>
        )}
      </h4>
      <p className="hint">{L.decisionsHint}</p>
      {decisions.length > 0 && hit < HIT_FLOOR && <p className="errors">{L.hitLow}</p>}
      <Decisions rows={decisions} />

      {saved && <p className="hint">{L.saved}</p>}
    </div>
  );
}
