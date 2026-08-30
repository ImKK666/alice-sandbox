// web/board/Spike.tsx —— M4 第 1 天的验证 spike
//
// 07 号文档把这一天称为「全项目投入产出比最高的一天」，理由是：
//
//   D8 说盘面的价值是「让每个规则动作可见」，但 D4 已定「自动步钉在进组时立即执行」——
//   也就是说**筹码是自己动的**，学生看的是过场动画，不是自己的手。
//   而实体沙盘的教学机制核心恰恰是「学生自己的手把筹码挪过去」：
//   挪的时候他必须先想清楚从哪个格挪到哪个格，**那一刻才发生学习**。
//   这个机制正是数字化时第一个丢掉的东西。
//
// 所以在花那 3 周之前，先把两种表达并排放出来，拿给一个**没做过这个项目的人**看，
// 问他一句话：
//
//     「右边这个，比左边那行字，多教会了你什么？」
//
//   答案是「没有」→ 盘面就停在现在这样（静态格位 + 数字 + 高亮，已完成），约 20h
//   答案是「有」  → 按 07 号方案做 animate.ts + 事件→格位对照表，约 100h
//
// ⚠️ 这个问题**我回答不了** —— 我知道答案，所以我不是那个「没做过这个项目的人」。
//    这一页的产出不是代码，是一个可以拿去问人的东西。

import { useRef, useState } from 'react';

import { T } from '../i18n/text.ts';
import { EXPENSE } from '../../engine/structure.ts';
import { cellById, centerOf, expenseCellId } from './board-layout.ts';

/** 演的这一笔：从现金库付 5W 租金 —— 07 号文档指定的那个例子，不换 */
const FROM = 'cash';
const TO = expenseCellId(EXPENSE.rent);
const AMOUNT_W = 5;
const CASH_BEFORE_W = 70;
const CASH_AFTER_W = 65;

export function Spike(): React.JSX.Element {
  const surface = useRef<HTMLDivElement | null>(null);
  const chip = useRef<HTMLDivElement | null>(null);
  const [textPlayed, setTextPlayed] = useState(false);
  const [cashW, setCashW] = useState(CASH_BEFORE_W);
  const [rentW, setRentW] = useState(0);
  const [busy, setBusy] = useState(false);

  const from = cellById(FROM);
  const to = cellById(TO);

  const reset = (): void => {
    setCashW(CASH_BEFORE_W);
    setRentW(0);
    setTextPlayed(false);
  };

  /**
   * 筹码飞行。用 WAAPI 的 `element.animate()`，不引任何动画库 ——
   * 07 号文档排除 GSAP 的理由是「它的决定性优势『渲染器无关』的前提是盘面在 Canvas 里，
   * 盘面既然是 DOM，优势归零」，何况它的许可含竞品限制条款。
   *
   * **铁律：动画只演状态之间的差，绝不改状态。**
   * 这里的 setState 是在动画**结束后**才发生的 —— 真正做的时候，
   * 状态由 apply() 改，动画只负责把 A 到 B 的差演出来。
   */
  const play = (): void => {
    if (busy || from === null || to === null) return;
    const box = surface.current?.getBoundingClientRect();
    const el = chip.current;
    if (box === undefined || el === null) return;

    setBusy(true);
    reset();

    const a = centerOf(from);
    const b = centerOf(to);
    const dx = ((b.x - a.x) / 100) * box.width;
    const dy = ((b.y - a.y) / 100) * box.height;

    el.style.left = `${a.x}%`;
    el.style.top = `${a.y}%`;
    el.style.opacity = '1';

    const anim = el.animate(
      [
        { transform: 'translate(-50%, -50%) scale(1)', offset: 0 },
        { transform: `translate(calc(-50% + ${dx * 0.5}px), calc(-50% + ${dy * 0.5 - 40}px)) scale(1.25)`, offset: 0.55 },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(1)`, offset: 1 },
      ],
      { duration: 900, easing: 'cubic-bezier(.34,.8,.3,1)', fill: 'forwards' },
    );

    anim.finished
      .then(() => {
        setCashW(CASH_AFTER_W);
        setRentW(AMOUNT_W);
        el.style.opacity = '0';
        setBusy(false);
      })
      .catch(() => {
        // 动画被打断（页面切走 / 浏览器不支持）—— 直接落到终态，不报错。
        // M4 验收第 5 条：不生效时降级为瞬间切换而非报错
        setCashW(CASH_AFTER_W);
        setRentW(AMOUNT_W);
        setBusy(false);
      });
  };

  return (
    <div className="stack">
      <div className="card">
        <h2>{T.spike.title}</h2>
        <p className="note">{T.spike.why}</p>
        <div className="row">
          <button className="primary" onClick={play} disabled={busy}>
            {T.spike.play}
          </button>
          <button
            onClick={() => {
              reset();
              setTextPlayed(true);
            }}
          >
            {T.spike.playText}
          </button>
          <button onClick={reset}>{T.spike.reset}</button>
        </div>
      </div>

      <div className="spike-grid">
        {/* ------------------------------------------------ 表达 A：一行字 */}
        <div className="card">
          <h3>{T.spike.optionA}</h3>
          <p className="hint">{T.spike.optionAHint}</p>
          <div className="spike-text">
            {textPlayed || cashW !== CASH_BEFORE_W ? (
              <span className="money-text">{T.spike.line(AMOUNT_W, CASH_BEFORE_W, CASH_AFTER_W)}</span>
            ) : (
              <span className="hint">{T.spike.waiting}</span>
            )}
          </div>
        </div>

        {/* ------------------------------------------------ 表达 B：筹码飞过去 */}
        <div className="card">
          <h3>{T.spike.optionB}</h3>
          <p className="hint">{T.spike.optionBHint}</p>
          <div className="spike-surface" ref={surface}>
            {from !== null && (
              <div
                className="bcell k-cash filled"
                style={{ left: `${from.x}%`, top: `${from.y}%`, width: `${from.w}%`, height: `${from.h}%` }}
              >
                <span className="bcell-label">{from.label}</span>
                <span className="bcell-value money-text">{cashW}</span>
              </div>
            )}
            {to !== null && (
              <div
                className={rentW > 0 ? 'bcell k-expense filled lit' : 'bcell k-expense empty'}
                style={{ left: `${to.x}%`, top: `${to.y}%`, width: `${to.w}%`, height: `${to.h}%` }}
              >
                <span className="bcell-label">{to.label}</span>
                {rentW > 0 && <span className="bcell-value money-text">{rentW}</span>}
              </div>
            )}
            <div ref={chip} className="flying-chip" style={{ opacity: 0 }}>
              {AMOUNT_W}
            </div>
            {rentW > 0 && <div className="float-label">{T.spike.floatLabel(AMOUNT_W)}</div>}
          </div>
        </div>
      </div>

      <div className="card">
        <h3>{T.spike.question}</h3>
        <p className="note">{T.spike.questionHint}</p>
        <table className="compact">
          <thead>
            <tr>
              <th>{T.spike.answer}</th>
              <th>{T.spike.thenWhat}</th>
              <th className="money">{T.spike.cost}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>{T.spike.answerNo}</td>
              <td>{T.spike.branchNo}</td>
              <td className="money">{T.spike.hours(20)}</td>
            </tr>
            <tr>
              <td>{T.spike.answerYes}</td>
              <td>{T.spike.branchYes}</td>
              <td className="money">{T.spike.hours(100)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
