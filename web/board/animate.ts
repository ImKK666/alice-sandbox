// web/board/animate.ts —— 动画
//
// ┌────────────────────────────────────────────────────────────────────┐
// │ 铁律：**动画只演状态之间的差，绝不改状态。**                        │
// │                                                                    │
// │ 本文件不 import apply、不 import 任何 reducer，一个 setState 都不发。│
// │ 它拿到的是「已经算完的 before / after」和「已经发生的事件」，        │
// │ 唯一的产出是像素。M4 验收第 3 条要求：动画播到一半强制 kill + snap， │
// │ 规范化状态与不播动画时**逐字节相同** —— 只要这条纪律不破，它必然成立。│
// └────────────────────────────────────────────────────────────────────┘
//
// 两套 API，各管一半（07 §动画）：
//
//   · **View Transitions** 管「状态差」：`document.startViewTransition(() => setState(B))`。
//     D5/D8 把引擎定成不可变状态 + 纯函数转换，所以动画需求的精确表述是
//     「给定状态 A 和 B，把两者的差演出来」—— 这字面上就是这个 API 的设计目的。
//   · **WAAPI `element.animate()`** 管那一个通用组件：一枚带金额的筹码从格 A 飞到格 B。
//
// 都不引库。排除 GSAP 的理由（07 §动画）：它的决定性优势「渲染器无关」的前提是盘面在
// Canvas 里，盘面既然是 DOM，优势归零；而它的许可是 Webflow 授予的专有许可、
// 含竞品限制条款且 Webflow 可自行终止。
//
// ---------------------------------------------------------------------------
// 降级（M4 验收第 5 条）
//
// View Transitions 于 2025-10 成为 Baseline（Chrome 111+/Edge 111+/Safari 18+/Firefox 144+），
// 低于本项目定的 Chromium 114 基线，所以在已接受的浏览器底线上可用。
// 但机房的机器什么都可能有，**不生效时必须降级为瞬间切换而非报错**：
// 下面每一个入口都先探测再用，探测不到就直接执行回调。

import type { Flight } from './routes.ts';

/** 讲师控台的动画开关（局配置的一部分，和报表档位、公开度同一类东西） */
export type AnimationSettings = {
  readonly enabled: boolean;
  /** 倍速：1 / 2 / 4。讲师赶时间就调快 */
  readonly speed: number;
};

export const DEFAULT_ANIMATION: AnimationSettings = { enabled: true, speed: 1 };

/** 一次飞行的基准时长（毫秒）。一季 22 步全演一遍要 ≤ 20 秒（M4 验收第 6 条），见下 */
const FLIGHT_MS = 620;
const GAP_MS = 90;

/**
 * 一批飞行全演完要多久。界面据此决定「要不要提示讲师跳过」。
 *
 * M4 验收第 6 条：**一季 22 步全演一遍 ≤ 20 秒**。
 * 一季的事件数实测在 10~25 条量级，(620+90)×25 ÷ 1 = 17.8 秒，1× 速就已经在预算内；
 * 4× 速是 4.4 秒。
 */
export function durationOf(flights: readonly Flight[], settings: AnimationSettings): number {
  if (!settings.enabled || flights.length === 0) return 0;
  return Math.round(((FLIGHT_MS + GAP_MS) * flights.length) / settings.speed);
}

// ============================================================================
// View Transitions
// ============================================================================

type ViewTransitionCapableDocument = Document & {
  startViewTransition?: (cb: () => void) => { finished: Promise<void> };
};

export function supportsViewTransitions(): boolean {
  if (typeof document === 'undefined') return false;
  return typeof (document as ViewTransitionCapableDocument).startViewTransition === 'function';
}

/**
 * 把一次状态切换包进过渡里。
 *
 * `commit` 就是普通的 setState —— **状态由它改，动画只负责把差演出来**。
 * 不支持 / 关了动画时直接调用 commit，行为完全一致，只是没有过场。
 */
export async function withTransition(commit: () => void, settings: AnimationSettings): Promise<void> {
  if (!settings.enabled || !supportsViewTransitions()) {
    commit();
    return;
  }
  const doc = document as ViewTransitionCapableDocument;
  const start = doc.startViewTransition;
  if (start === undefined) {
    commit();
    return;
  }
  try {
    await start.call(doc, commit).finished;
  } catch {
    // 过渡被打断（页面切走、用户点了跳过）—— 状态已经在 commit 里改完了，这里什么都不用补
  }
}

// ============================================================================
// 筹码飞行
// ============================================================================

/** 一次飞行的运行句柄。`kill()` 立刻停下并落到终态 —— 讲师点「跳过」时用 */
export type FlightRun = {
  readonly done: Promise<void>;
  kill(): void;
};

export type FlightTargets = {
  /** 盘面容器。飞行坐标是相对它算的 */
  readonly surface: HTMLElement;
  /** 那一枚可复用的筹码元素 */
  readonly chip: HTMLElement;
};

function centerInSurface(surface: HTMLElement, cellId: string): { x: number; y: number } | null {
  const el = surface.querySelector<HTMLElement>(`#cell-${CSS.escape(cellId)}`);
  if (el === null) return null;
  const box = surface.getBoundingClientRect();
  const cell = el.getBoundingClientRect();
  return { x: cell.left - box.left + cell.width / 2, y: cell.top - box.top + cell.height / 2 };
}

/**
 * 演一串飞行。
 *
 * 顺序播放：`for (const f of flights) await fly(f)` —— 07 号文档给的就是这个形状。
 * 每一枚筹码从起点飞到终点，中途抬高一点（`-40px`）让轨迹是弧线而不是直线，
 * 因为直线看起来像「瞬移」，弧线才读得出「被搬过去了」。
 */
export function playFlights(
  flights: readonly Flight[],
  targets: FlightTargets,
  settings: AnimationSettings,
  onEach?: (flight: Flight, index: number) => void,
): FlightRun {
  let killed = false;
  let current: Animation | null = null;

  const kill = (): void => {
    killed = true;
    if (current !== null) {
      current.finish();
      current = null;
    }
  };

  const done = (async () => {
    if (!settings.enabled) return;
    const { surface, chip } = targets;
    const duration = FLIGHT_MS / settings.speed;

    for (let i = 0; i < flights.length; i++) {
      if (killed) break;
      const f = flights[i];
      if (f === undefined) continue;
      onEach?.(f, i);

      const a = f.from === null ? null : centerInSurface(surface, f.from.id);
      const b = f.to === null ? null : centerInSurface(surface, f.to.id);
      // 一端在盘外（注资、收缴银行）：从盘面边缘飞进来 / 飞出去
      const start = a ?? { x: surface.clientWidth / 2, y: -30 };
      const end = b ?? { x: surface.clientWidth / 2, y: surface.clientHeight + 30 };

      chip.textContent = f.amountFen === 0 ? '' : String(Math.round(f.amountFen / 100));
      chip.dataset['cause'] = f.cause;
      chip.style.opacity = '1';
      chip.style.left = '0px';
      chip.style.top = '0px';

      const anim = chip.animate(
        [
          { transform: `translate(${start.x}px, ${start.y}px) translate(-50%, -50%) scale(0.8)`, opacity: 0.2, offset: 0 },
          { transform: `translate(${start.x}px, ${start.y}px) translate(-50%, -50%) scale(1)`, opacity: 1, offset: 0.12 },
          {
            transform: `translate(${(start.x + end.x) / 2}px, ${(start.y + end.y) / 2 - 40}px) translate(-50%, -50%) scale(1.2)`,
            opacity: 1,
            offset: 0.6,
          },
          { transform: `translate(${end.x}px, ${end.y}px) translate(-50%, -50%) scale(1)`, opacity: 1, offset: 0.9 },
          { transform: `translate(${end.x}px, ${end.y}px) translate(-50%, -50%) scale(0.8)`, opacity: 0, offset: 1 },
        ],
        { duration, easing: 'cubic-bezier(.34,.75,.32,1)', fill: 'forwards' },
      );
      current = anim;
      try {
        await anim.finished;
      } catch {
        // 被 kill/finish 打断 —— 正常路径，继续下一枚
      }
      current = null;
      if (killed) break;
      await sleep(GAP_MS / settings.speed);
    }

    targets.chip.style.opacity = '0';
  })();

  return { done, kill };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    // setTimeout 而不是 Date.now 轮询 —— 引擎那条「禁系统时间」的纪律只管引擎，
    // 但这里同样没有理由去读时钟
    setTimeout(resolve, ms);
  });
}
