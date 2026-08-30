// web/wizard/Wizard.tsx —— D4 的六阶段向导
//
// 组的成员资格来自 `engine/groups.ts`，而它又来自各步文件的 `meta.group` ——
// **界面里没有第二份分组表**。加一个步、改一个分组，只要动 meta，这里自动跟上。

import { QUARTER_GROUP_COUNT, type StepGroup } from '../../engine/groups.ts';
import type { StepMeta } from '../../engine/steps/kit.ts';
import type { Action, Seat } from '../../engine/types.ts';
import { T } from '../i18n/text.ts';
import { withTransition } from '../board/animate.ts';
import { clearQueue, dequeue, enqueue, focusOf, skipGroup, submitGroup, type HotSeat } from '../state/hotseat.ts';
import { panelFor } from './panels.tsx';

export type WizardProps = {
  readonly hs: HotSeat;
  readonly setHs: (next: HotSeat) => void;
  /**
   * 提交本组。
   *
   * 单机热座下它就是 `submitGroup()`（在本机跑引擎）；**联机下它是一个 POST** ——
   * 客户端一行状态都不算，等服务端把确认的视图推回来。
   * 这个接缝是 M5 验收第 1 条「无失步」在界面上的落点：向导只管收集意图，
   * 「谁来执行」由外面决定。不给就走单机路径。
   */
  readonly onSubmitGroup?: (group: StepGroup) => void;
  readonly onSkipGroup?: (group: StepGroup) => void;
  /** 联机下「我已经交了，在等别队」——  交了之后不该还能再点一次 */
  readonly submitted?: boolean;
  readonly submitLabel?: string;
};

function StepCard(props: {
  readonly meta: StepMeta;
  readonly seat: Seat;
  readonly hs: HotSeat;
  readonly onAdd: (action: Omit<Action, 'seatId' | 'step'>, label: string) => void;
}): React.JSX.Element {
  const { meta, seat, hs } = props;
  const Panel = panelFor(meta.phase, meta.step);
  const isAnytime = meta.phase === 'quarter' && hs.rules.processFlow.quarterlyAnytimeSteps.includes(meta.step);

  return (
    <section className={meta.auto ? 'step auto' : 'step'}>
      <header>
        <span className="no">{meta.step}</span>
        <span className="name">{meta.name}</span>
        {meta.auto && <span className="badge auto">{T.steps.autoBadge}</span>}
        {isAnytime && <span className="badge anytime">{T.steps.anytimeBadge}</span>}
        <span className="spacer" />
        <span className="badge role">{meta.role}</span>
        <span className="hint">{meta.doc}</span>
      </header>
      <div className="body">
        {Panel === null ? (
          <p className="hint">{meta.auto ? T.wizard.autoNote : T.wizard.noDecisions}</p>
        ) : (
          <Panel seat={seat} rules={hs.rules} step={meta.step} add={props.onAdd} />
        )}
      </div>
    </section>
  );
}

export function Wizard({ hs, setHs, onSubmitGroup, onSkipGroup, submitted, submitLabel }: WizardProps): React.JSX.Element {
  const focus = focusOf(hs.game);
  if (focus.kind === 'finished') {
    return (
      <div className="card">
        <h2>{T.hud.finished}</h2>
      </div>
    );
  }

  const group: StepGroup = focus.group;
  const seat = hs.game.seats.find((s) => s.id === hs.activeSeatId);
  if (seat === undefined) return <div className="card">{T.errors.noSeat}</div>;

  const add = (action: Omit<Action, 'seatId' | 'step'>, label: string, step: number): void => {
    setHs(enqueue(hs, { ...action, seatId: hs.activeSeatId, step } as Action, label));
  };

  return (
    <div className="cols">
      <div>
        <div className="group-head">
          {focus.kind === 'quarter' && <span className="n">{T.wizard.groupOf(group.group, QUARTER_GROUP_COUNT)}</span>}
          <h2>{group.title}</h2>
          {group.roles.map((r) => (
            <span key={r} className="badge role">
              {r}
            </span>
          ))}
        </div>

        {group.autoSteps.length > 0 && (
          <div className="card">
            <h3>{T.wizard.autoRan}</h3>
            <p className="hint">{T.wizard.autoNote}</p>
            <div className="steplist">
              {group.autoSteps.map((m) => (
                <StepCard key={m.step} meta={m} seat={seat} hs={hs} onAdd={(a, l) => add(a, l, m.step)} />
              ))}
            </div>
          </div>
        )}

        <div className="card">
          <h3>{T.wizard.decisions}</h3>
          {group.decisionSteps.length === 0 ? (
            <div className="empty-state">{T.wizard.noDecisions}</div>
          ) : (
            <div className="steplist">
              {group.decisionSteps.map((m) => (
                <StepCard key={m.step} meta={m} seat={seat} hs={hs} onAdd={(a, l) => add(a, l, m.step)} />
              ))}
            </div>
          )}
        </div>
      </div>

      <aside className="queue-panel">
        <div className="card">
          <h3>
            {T.wizard.pending} · {T.wizard.pendingCount(hs.queue.length)}
          </h3>
          {hs.queue.length === 0 ? (
            <p className="hint">{T.common.empty}</p>
          ) : (
            <ul className="queue">
              {hs.queue.map((q) => (
                <li key={q.id}>
                  <span className="who">{hs.game.seats.find((s) => s.id === q.seatId)?.name ?? q.seatId}</span>
                  <span className="what">{q.label}</span>
                  <button className="small" onClick={() => setHs(dequeue(hs, q.id))}>
                    {T.wizard.remove}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="hint">{T.wizard.submitGroupHint}</p>
          <div className="row">
            {/* 包一层 View Transitions：盘面与报表上的数字会交叉淡入淡出，
                而不是「啪」地跳一下。**状态由 submitGroup 改，过渡只演它的差** ——
                不支持 / 关了动画时 withTransition 直接调用回调，行为完全一致。 */}
            <button
              className="primary"
              disabled={submitted === true}
              onClick={() =>
                void withTransition(
                  () => (onSubmitGroup === undefined ? setHs(submitGroup(hs, group)) : onSubmitGroup(group)),
                  hs.animation,
                )
              }
            >
              {submitLabel ?? T.wizard.submitGroup}
            </button>
            {hs.queue.length > 0 ? (
              <button onClick={() => setHs(clearQueue(hs))}>{T.wizard.clearPending}</button>
            ) : (
              <button
                disabled={submitted === true}
                onClick={() =>
                  void withTransition(
                    () => (onSkipGroup === undefined ? setHs(skipGroup(hs, group)) : onSkipGroup(group)),
                    hs.animation,
                  )
                }
              >
                {T.wizard.skipGroup}
              </button>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
