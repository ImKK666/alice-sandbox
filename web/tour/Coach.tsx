// web/tour/Coach.tsx —— 「现在做什么」：常驻的新手指引
//
// 使用者的第三句话：
//
//   > 「跳过后随时唤出新手引导，或者新手指引，可以指引现在下一步要做啥、可以做啥，
//   >   就像是游戏的新手指引那种意思。」
//
// 一遍走完的引导（`Tour.tsx`）教的是**这一屏怎么用**，走完就没了。
// 而「我现在到底该点哪个」是**每一季都会重新问一次**的问题 ——
// 这一块就是那个常驻的答案，位置固定在右栏最上面。
//
// ┌────────────────────────────────────────────────────────────────────┐
// │ ⚠️ 它只重述**屏幕上已经有的东西**：这一组有哪几件事、哪几件记下了。 │
// │                                                                    │
// │ 它**绝不**说「你现在应该先借钱」。那需要判断局势，而判断局势要规则， │
// │ 界面里一旦有了第二份规则实现，两份必然发散（`web/README.md` 头一条）。│
// │ 指引只指路，不替你拿主意 —— 这也是它能同时在单机和联机下成立的原因。 │
// └────────────────────────────────────────────────────────────────────┘
//
// 「指给我看」复用引导那一层遮罩（`Spotlight`），不是另做一种高亮 ——
// 学生看到的应当是同一种视觉语言，否则「框起来」这件事本身又要重新学一遍。

import { useState } from 'react';

import { Rich } from '../components/Rich.tsx';
import { COACH, TOUR_UI } from '../i18n/tour.ts';
import { requestSpotlight, requestTour } from './bus.ts';
import { cardSelector } from './useAnchorRect.ts';

/** 一件要定的事。**全部由调用方算好** —— 这一层不认识引擎 */
export type CoachTask = {
  /** 第几张卡（1 起），与卡片上那个圆圈序号、与 `data-tour-card` 三者同一个数 */
  readonly index: number;
  /** 人话标题（来自 `i18n/guide.ts`） */
  readonly title: string;
  /** 「不做会怎样」那一段。〔指给我看〕的气泡正文就是它 */
  readonly why: string;
  /** 已经进「本季已定」了 */
  readonly done: boolean;
  /** 「随时进行」的应急通道 */
  readonly anytime: boolean;
};

export type CoachProps = {
  /** 「第 1 年 · 第 1 季 · 融资」这一行，由外面拼好 */
  readonly where: string;
  readonly tasks: readonly CoachTask[];
  readonly queued: number;
  readonly submitted: boolean;
  /** 「随时进行」那个角标的字。取自主文案表，不在这里再写一遍 */
  readonly anytimeLabel: string;
};

export function Coach(props: CoachProps): React.JSX.Element {
  const [open, setOpen] = useState(true);
  const total = props.tasks.length;

  /**
   * 〔指给我看〕**只发一个请求，遮罩不在这里画**。
   *
   * 画遮罩的 `TourRoot` 挂在 `.app` 的直接子级 —— 因为这一块自己在 `.play-side` 里，
   * 而任何祖先上的 `.某容器 button { … }` 都会顺手把遮罩里的按钮改样式。
   * 引导第一版就是这么把〔下一步〕改成白字透明底的（见 Tour.tsx 头部）。
   */
  const spotlight = (t: CoachTask): void =>
    requestSpotlight({ selector: cardSelector(t.index), copy: { title: t.title, body: t.why } });

  return (
    <div className="card side-card coach" data-tour="coach">
      <div className="row">
        <h4 style={{ margin: 0, flex: 1 }}>{COACH.title}</h4>
        <button className="small" onClick={() => setOpen(!open)}>
          {open ? COACH.toggleHide : COACH.toggleShow}
        </button>
      </div>

      {open && (
        <>
          <p className="coach-where">{props.where}</p>

          {props.submitted ? (
            <p className="coach-lead">{COACH.submitted}</p>
          ) : total === 0 ? (
            <p className="coach-lead">{COACH.nothing}</p>
          ) : (
            <p className="coach-lead">
              <Rich text={total === 1 ? COACH.leadOne : COACH.lead(total)} />
            </p>
          )}

          {total > 0 && (
            <ul className="coach-list">
              {props.tasks.map((t) => (
                <li key={t.index} className={t.done ? 'done' : undefined}>
                  {/* 记号同时用符号和颜色 —— 投影仪偏色、打印无色，只靠颜色会丢信息 */}
                  <span className="coach-mark" aria-hidden="true">
                    {t.done ? COACH.markDone : COACH.markTodo}
                  </span>
                  <span className="coach-what">
                    {t.index}. {t.title}
                    {t.anytime && <span className="badge anytime">{props.anytimeLabel}</span>}
                  </span>
                  <button className="small" title={COACH.showTitle} onClick={() => spotlight(t)}>
                    {COACH.show}
                  </button>
                </li>
              ))}
            </ul>
          )}

          {total > 0 && !props.submitted && (
            <p className="hint">
              {props.queued === 0 ? COACH.queuedNone : COACH.queued(props.queued)} · {COACH.goOnHint}
            </p>
          )}
          {total > 0 && !props.submitted && (
            <p className="hint">
              <Rich text={COACH.footer} />
            </p>
          )}

          {/* ★ 第二个引导入口。第一个在页签行上，两个都通到同一份引导（见 bus.ts） */}
          <button className="small tour-launch" title={COACH.replayTitle} onClick={requestTour}>
            {TOUR_UI.replayIcon} {COACH.replay}
          </button>
        </>
      )}
    </div>
  );
}
