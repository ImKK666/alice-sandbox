// web/tour/steps.ts —— 引导走哪几步、指哪一块
//
// 纯数据，没有 JSX、没有中文、不碰 DOM。文案在 `web/i18n/tour.ts`，按 `id` 对上。
//
// ---------------------------------------------------------------------------
// 为什么锚点是 `data-tour="…"` 而不是 CSS 类名
//
// 类名是**样式**的名字，它会跟着改版走：`.decision .say` 哪天改成 `.decision-note`，
// 样式表里改一处就完事，而引导会安静地指着空气 —— 高亮框套在一个 0×0 的矩形上，
// 没有报错、没有警告，只有课堂上一个学生举手说「老师这个框是空的」。
//
// `data-tour` 是**引导**的名字，改它的人只可能是为了引导才去改它。
// 而且它是可机检的：`web/test/tour.test.ts` 会把下面每一个 anchor 拿去
// `web/**/*.tsx` 里 grep，找不到就红；反过来源码里挂了没人用的锚点也红。
//
// ---------------------------------------------------------------------------
// 三种步（使用者点名要的就是这三种）
//
//   look   只介绍。点「下一步」继续
//   click  **必须点亮着那一块里的按钮**才能过。「下一步」不显示
//   input  提示在这里填。「下一步」先灰着，等他自己动过手才亮 ——
//          ⚠️ 引导**不替他填**。替他填了他下一季照样不会填
//
// ---------------------------------------------------------------------------
// 锚点不在场怎么办
//
// 引导**开始时**把不在场的锚点整步剔掉（见 `Tour.tsx` 的 `plan`），不是跳过不显示。
// 理由：这一屏正好没有决策卡（整组都是自动步）时，「在这里填一个」那两步无处可指，
// 而一个指着空气还写着「轮到你动手了」的气泡，比没有这一步坏得多。
// 剔掉之后总步数跟着变小，学生看到的 `3 / 9` 始终是真的。

export type TourStepKind = 'look' | 'click' | 'input';

/** 两套外壳：单机热座（`App.tsx`）与联机课堂（`net/Online.tsx`） */
export type TourShell = 'hotseat' | 'online';

export type TourStep = {
  /** 文案键，对应 `TOUR_TEXT` 里的一条 */
  readonly id: string;
  /** `data-tour` 的值。`null` = 没有锚点，气泡居中、不挖洞（开场那一屏） */
  readonly anchor: string | null;
  readonly kind: TourStepKind;
  /** 只在这套外壳里走。缺省 = 两套都走 */
  readonly only?: TourShell;
};

export const TOUR_STEPS: readonly TourStep[] = [
  { id: 'welcome', anchor: null, kind: 'look' },
  { id: 'hud', anchor: 'hud-money', kind: 'look' },
  { id: 'board', anchor: 'board', kind: 'look' },
  // 单机是「轮流坐庄」、联机是「等全班」—— 同一排按钮，两套外壳下要说的是两件事
  { id: 'seatsHotSeat', anchor: 'seatbar', kind: 'look', only: 'hotseat' },
  { id: 'seatsOnline', anchor: 'seatbar', kind: 'look', only: 'online' },
  { id: 'decisions', anchor: 'decisions', kind: 'look' },
  { id: 'why', anchor: 'decision-why', kind: 'look' },
  { id: 'fill', anchor: 'decision-form', kind: 'input' },
  { id: 'queue', anchor: 'decision-form', kind: 'click' },
  { id: 'decided', anchor: 'decided', kind: 'look' },
  { id: 'auto', anchor: 'auto-log', kind: 'look' },
  { id: 'goon', anchor: 'go-on', kind: 'look' },
  { id: 'tabs', anchor: 'tabs', kind: 'look' },
  // 收尾两屏是一对：先告诉他「以后忘了看哪儿」，再告诉他「引导本身怎么再叫出来」
  { id: 'coach', anchor: 'coach', kind: 'look' },
  { id: 'again', anchor: 'tour-replay', kind: 'look' },
];

export function stepsFor(shell: TourShell): readonly TourStep[] {
  return TOUR_STEPS.filter((s) => s.only === undefined || s.only === shell);
}

/** 源码里应该出现的全部锚点名（测试拿它去 grep） */
export const TOUR_ANCHORS: readonly string[] = [
  ...new Set(TOUR_STEPS.map((s) => s.anchor).filter((a): a is string => a !== null)),
];
