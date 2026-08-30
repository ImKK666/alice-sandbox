// web/wizard/Wizard.tsx —— 主屏：「这一季你要定几件事」
//
// 这一屏被整个重做过一次。原来它长这样：
//
//     第 1 / 6 组  融资  [总裁][财务总监]
//     进组时自动执行
//       1  季初盘点(产品下线/生产线完工)  [自动][总裁]  02-核心玩法.md §3.1
//          这些步是「必须发生的事」不是「要不要做」的选择…（D4）
//     本组决策
//       3  申请短期贷款  [财务总监]  02-核心玩法.md §五 / 04 §2-10
//          [请选择] [金额（W）] [加入排队]
//
// 使用者看完之后问了一句：**「这个前端是给谁看的？」**
// 答案是：给我自己。屏幕上一半的字是引擎的坐标系（步号、组号、文档引用、
// 决策记录编号），另一半是实现词汇（「进组时自动执行」「加入排队」）。
// 而「申请短期贷款」下面直接就是输入框 —— **没有一个字说为什么现在要考虑借钱。**
//
// 那一版在 M3 是对的：它让我能验证 606 步每一步都有入口。但那是脚手架。
//
// ---------------------------------------------------------------------------
// 现在的结构
//
//   左边：这一季你要定的 N 件事。每件事一句人话 + 一句后果 + 表单
//   右边：你的公司（盘面常驻）· 系统替你做了什么 · 本季已定
//
// 三个关键改动，每个都对着上面那段里的一行：
//
//   ① **步号、组号、文档引用、角色标签全部不再出现在学生面前。**
//      规则依据没有删，它收进了每张卡的「为什么」折叠里，默认关 ——
//      上会计课时那些出处是有用的，只是不该默认糊在脸上。
//   ② **自动步不再是卡片，变成右栏的播报。** 学生要的是「发生了什么」，
//      不是一张空白表单外加一句解释它为什么空白。
//   ③ **盘面从页签变成常驻右栏。** M4 花三周做的筹码动画，
//      原来藏在一个要主动点开的页签里 —— 等于没做。
//
// 面板本身（`panels.tsx`）**没有重写**：那些输入控件是对的，
// 换掉的是它们外面那一圈说明。

import { useState } from 'react';

import type { StepGroup } from '../../engine/groups.ts';
import type { StepMeta } from '../../engine/steps/kit.ts';
import type { Action, Seat } from '../../engine/types.ts';
import { Board } from '../board/Board.tsx';
import { Rich } from '../components/Rich.tsx';
import { guideOf, isDecision } from '../i18n/guide.ts';
import { T } from '../i18n/text.ts';
import { withTransition } from '../board/animate.ts';
import { Coach, type CoachTask } from '../tour/Coach.tsx';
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
  /**
   * 规则依据默认收着，这个开关让它全部展开。
   *
   * 上会计课时「这条规则出自 S030」是有用的；对一个第一次坐下来的学生，
   * 它只是屏幕上多出来的一行看不懂的字。所以是开关，不是删除。
   */
  readonly showRuleSources?: boolean;
};

// ============================================================================
// 一件要定的事
// ============================================================================

function Decision(props: {
  readonly index: number;
  readonly meta: StepMeta;
  readonly seat: Seat;
  readonly hs: HotSeat;
  readonly showWhy: boolean;
  readonly onAdd: (action: Omit<Action, 'seatId' | 'step'>, label: string) => void;
}): React.JSX.Element {
  const { meta, seat, hs } = props;
  const [why, setWhy] = useState(false);
  const Panel = panelFor(meta.phase, meta.step);
  const guide = guideOf(meta.phase, meta.step);
  const isAnytime = meta.phase === 'quarter' && hs.rules.processFlow.quarterlyAnytimeSteps.includes(meta.step);

  // 人话优先。万一哪个步漏了 guide（测试会红），退回流程表上的步名，不至于开天窗
  const title = guide !== undefined && isDecision(guide) ? guide.title : meta.name;

  // `data-tour-card` 是右栏「现在做什么」里〔指给我看〕的落点，按序号取。
  // 与 `data-tour` 分成两套属性：那一套是**固定的**十几个锚点，有 grep 测试逐个对；
  // 这一套是**按数量长出来的**，对不上表，混在一起会让那条测试没法写
  return (
    <section className="decision" data-tour-card={props.index}>
      <header>
        <span className="n">{props.index}</span>
        <h3>{title}</h3>
        {isAnytime && <span className="badge anytime">{T.steps.anytimeBadge}</span>}
      </header>

      {/* ★ 新手引导指的是**第一张卡**的这两块。锚点用 data-tour 不用类名 ——
          类名会跟着改版漂移，而漂移之后引导只会安静地指着空气（web/tour/steps.ts） */}
      {guide !== undefined && isDecision(guide) && (
        <p className="say" data-tour={props.index === 1 ? 'decision-why' : undefined}>
          <Rich text={guide.why} />
        </p>
      )}

      <div className="decision-body" data-tour={props.index === 1 ? 'decision-form' : undefined}>
        {Panel === null ? (
          <div className="empty-state">{T.wizard.noDecisions}</div>
        ) : (
          <Panel seat={seat} rules={hs.rules} step={meta.step} add={props.onAdd} />
        )}
      </div>

      {/* ⚠️ 这个折叠原来写的是「这条规则出自哪里？」，点开是
          `文档：02-核心玩法.md §五 · 出处：S030`。使用者的原话：
          **「点开又是给你看的，不是给玩家学员看的了。」**

          现在点开的是**这条规则怎么算**（`guide.detail`，全部参数从 rules 里取）。
          文档出处没有删，它退到讲师控台那个全班开关后面 ——
          上会计课要引 PPT 页码时打开，默认不出现在学生面前。 */}
      {guide !== undefined && isDecision(guide) && (
        <>
          {why && (
            <div className="detail">
              <Rich text={guide.detail(hs.rules)} />
            </div>
          )}
          <button className="linky" onClick={() => setWhy(!why)}>
            {why ? T.wizard.hideRule : T.wizard.showRule}
          </button>
        </>
      )}
      {props.showWhy && (
        <p className="source">
          {T.steps.doc}：{meta.doc} · {T.steps.source}：{meta.source}
        </p>
      )}
    </section>
  );
}

// ============================================================================
// 右栏
// ============================================================================

/** 系统替你做了什么。原来这是一排空白的「自动步」卡片，学生只能看到它们是空的 */
function AutoLog(props: { readonly steps: readonly StepMeta[] }): React.JSX.Element | null {
  if (props.steps.length === 0) return null;
  return (
    <div className="card side-card" data-tour="auto-log">
      <h4>{T.wizard.autoRan}</h4>
      <ul className="did">
        {props.steps.map((m) => {
          const g = guideOf(m.phase, m.step);
          return (
            <li key={m.step}>
              <Rich text={g !== undefined && !isDecision(g) ? g.did : m.name} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 本季已定。**不显示现金预测** —— 理由见文件末尾那段注释 */
function Decided(props: {
  readonly hs: HotSeat;
  readonly setHs: (next: HotSeat) => void;
  readonly locked: boolean;
}): React.JSX.Element {
  const { hs } = props;
  return (
    <div className="card side-card" data-tour="decided">
      <h4>
        {T.wizard.decided} {hs.queue.length > 0 && <span className="badge">{hs.queue.length}</span>}
      </h4>
      {hs.queue.length === 0 ? (
        <div className="empty-state">{T.wizard.decidedNone}</div>
      ) : (
        <>
          <ul className="queue">
            {hs.queue.map((q) => (
              <li key={q.id}>
                <span className="what">{q.label}</span>
                {!props.locked && (
                  <button className="small" onClick={() => props.setHs(dequeue(hs, q.id))}>
                    {T.wizard.remove}
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p className="hint">{T.wizard.settleNote}</p>
          {!props.locked && (
            <button className="small" onClick={() => props.setHs(clearQueue(hs))}>
              {T.wizard.clearPending}
            </button>
          )}
        </>
      )}
    </div>
  );
}

// ============================================================================
// 主屏
// ============================================================================

export function Wizard({ hs, setHs, onSubmitGroup, onSkipGroup, submitted, submitLabel, showRuleSources }: WizardProps): React.JSX.Element {
  // 盘面放大。右栏那块只有 380px 宽，94 个格子挤在里面只够看个大概 ——
  // 想数清楚哪一格有几枚筹码时，点一下让它占满整行
  const [bigBoard, setBigBoard] = useState(false);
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

  const locked = submitted === true;
  const decisions = group.decisionSteps;
  const heading =
    focus.kind === 'quarter'
      ? T.wizard.thisQuarter(decisions.length)
      : focus.kind === 'yearStart'
        ? T.wizard.thisYearStart(decisions.length)
        : T.wizard.thisYearEnd;
  const where =
    focus.kind === 'quarter' ? T.hud.quarterOf(hs.game.quarter) : focus.kind === 'yearStart' ? T.hud.yearStart : T.hud.yearEnd;

  /**
   * 喂给右栏「现在做什么」的那张清单。
   *
   * **一个规则判断都没有**：标题来自人话层、「定了没有」来自本地排队里有没有这一步。
   * 指引只重述屏幕上已有的东西 —— 它一旦开始说「你现在应该先借钱」，
   * 界面就有了第二份规则实现（`web/README.md` 头一条）。
   */
  const tasks: readonly CoachTask[] = decisions.map((m, i) => ({
    index: i + 1,
    title: (() => {
      const g = guideOf(m.phase, m.step);
      return g !== undefined && isDecision(g) ? g.title : m.name;
    })(),
    why: (() => {
      const g = guideOf(m.phase, m.step);
      return g !== undefined && isDecision(g) ? g.why : '';
    })(),
    done: hs.queue.some((q) => q.action.step === m.step),
    anytime: m.phase === 'quarter' && hs.rules.processFlow.quarterlyAnytimeSteps.includes(m.step),
  }));

  const goOn = (): void => {
    if (onSubmitGroup !== undefined) return onSubmitGroup(group);
    void withTransition(() => setHs(submitGroup(hs, group)), hs.animation);
  };
  const skip = (): void => {
    if (onSkipGroup !== undefined) return onSkipGroup(group);
    void withTransition(() => setHs(skipGroup(hs, group)), hs.animation);
  };

  const board = (
    <div className={bigBoard ? 'card side-card side-board wide' : 'card side-card side-board'} data-tour="board">
      <div className="row">
        <h4 style={{ margin: 0 }}>{T.wizard.yourCompany}</h4>
        <span className="spacer" style={{ flex: 1 }} />
        <button className="small" onClick={() => setBigBoard(!bigBoard)}>
          {bigBoard ? T.wizard.boardSmall : T.wizard.boardBig}
        </button>
      </div>
      <Board seat={seat} rules={hs.rules} game={hs.game} animation={hs.animation} lastEvents={hs.lastEvents} />
    </div>
  );

  return (
    <div className={bigBoard ? 'play board-first' : 'play'}>
      {bigBoard && board}
      <div className="play-main">
        <div className="play-head" data-tour="decisions">
          <h2>{heading}</h2>
          <span className="chip">{group.title}</span>
        </div>

        {decisions.length === 0 ? (
          <div className="empty-state">
            <b>{T.wizard.nothingToDecide}</b>
            {T.wizard.nothingToDecideHint}
          </div>
        ) : (
          <div className="decisions">
            {decisions.map((m, i) => (
              <Decision
                key={m.step}
                index={i + 1}
                meta={m}
                seat={seat}
                hs={hs}
                showWhy={showRuleSources === true}
                onAdd={(a, l) => add(a, l, m.step)}
              />
            ))}
          </div>
        )}

        <div className="go-on" data-tour="go-on">
          <button className="primary big" disabled={locked} onClick={goOn}>
            {submitLabel ?? T.wizard.goOn}
          </button>
          {hs.queue.length === 0 && !locked && decisions.length > 0 && (
            <button onClick={skip}>{T.wizard.goOnEmpty}</button>
          )}
          <span className="hint">{locked ? T.wizard.waitingOthers : T.wizard.goOnHint}</span>
        </div>
      </div>

      <aside className="play-side">
        {/* ★ 「现在做什么」放在右栏第一位。它回答的是每一季都会重新问一次的那句
            「我现在到底该点哪个」—— 那是学生停下来的地方，不是盘面 */}
        <Coach
          where={`${T.hud.whenOf(hs.game.year, where)} · ${group.title}`}
          tasks={tasks}
          queued={hs.queue.length}
          submitted={locked}
          anytimeLabel={T.steps.anytimeBadge}
        />
        {/* 盘面常驻。M4 那三周的筹码动画在这里才真正被看见 */}
        {!bigBoard && board}
        <AutoLog steps={group.autoSteps} />
        <Decided hs={hs} setHs={setHs} locked={locked} />
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ⚠️ 为什么这一屏上**没有**「定完之后：现金 70 → 58W」
//
// 重做的草图里画了这一行，它确实是学生最想要的一个数。但要算出它，界面就得
// 知道「借 20W 短贷会让现金变多少」——**那是把规则在界面里再实现一遍**，
// 而 `web/README.md` 头一条就是「界面不做任何规则判断」。
//
// 更硬的一条：联机下客户端**拿不到 `apply()`**（`ci.sh` 第 ⑧ 条按 import 规则扫），
// 所以这个预测在单机能做、联机做不了。一个在两个模式下表现不一样的数字，
// 比没有这个数字更坏 —— 学生会记住其中一个，然后在另一个里被坑。
//
// 现在给的是诚实的那一半：**本季已定**清单（每一项是什么），
// 加一句「这些在本季结束时一起结算」。真正的数字由引擎在结算时给出，
// 而右栏的盘面会把它演出来。
//
// 想把预测做出来的话，正确的做法是让**引擎**算：加一个纯函数
// `preview(state, actions, rules) → { cashFen }`，两端都调它。
// 那是引擎的加法，不是界面的，不在这一轮里。
// ---------------------------------------------------------------------------
