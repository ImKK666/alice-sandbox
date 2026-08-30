// web/tour/bus.ts —— 「按了这里，那边动起来」
//
// 引导层有三个发起点，而**遮罩只能有一份**（两份就是两层暗色叠在一起）：
//
//   · 页签行的〔? 新手引导〕按钮            → 从头走一遍
//   · 右栏「现在做什么」的〔↻ 从头看一遍〕  → 从头走一遍
//   · 右栏每一条后面的〔指给我看〕          → 单独框住某一张卡
//
// 三者分处组件树的三条枝，而**画遮罩的那个组件挂在整棵树的根上**（见 Tour.tsx 里
// 那段「为什么必须挂在根上」）。把回调一路当 prop 传要穿过 `App` / `Online` /
// `Wizard` / `Coach` 四层、两套外壳各传一遍 ——
// **而传错一处的表现是「点了没反应」，没有报错。**
//
// 二十行的模块级订阅表更小也更好测。这里没有游戏状态，只有一组回调，
// 所以它不违反「引导改不了状态」那条纪律（`ci.sh` 第 ⑩ 条）。

import type { TourCopy } from '../i18n/tour.ts';

/** 单独框住一块。`null` = 收起 */
export type SpotlightRequest = {
  /** CSS 选择器，用 `useAnchorRect.ts` 里那两个构造器拼 */
  readonly selector: string;
  readonly copy: TourCopy;
};

type TourListener = () => void;
type SpotlightListener = (req: SpotlightRequest | null) => void;

const tourListeners = new Set<TourListener>();
const spotlightListeners = new Set<SpotlightListener>();

/** 请求从头走一遍引导。没有人在听（比如还没进对局）时静默丢掉 */
export function requestTour(): void {
  for (const listen of [...tourListeners]) listen();
}

export function onTourRequested(listener: TourListener): () => void {
  tourListeners.add(listener);
  return () => {
    tourListeners.delete(listener);
  };
}

/** 请求框住某一块；传 `null` 收起 */
export function requestSpotlight(req: SpotlightRequest | null): void {
  for (const listen of [...spotlightListeners]) listen(req);
}

export function onSpotlightRequested(listener: SpotlightListener): () => void {
  spotlightListeners.add(listener);
  return () => {
    spotlightListeners.delete(listener);
  };
}

/** 只给测试用：当前有几个在听。一个都没有 = 入口按了会没反应 */
export function listenerCount(): { readonly tour: number; readonly spotlight: number } {
  return { tour: tourListeners.size, spotlight: spotlightListeners.size };
}
