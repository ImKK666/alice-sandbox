// web/tour/useAnchorRect.ts —— 量一个锚点在视口里的位置
//
// 引导和「指给我看」都要这一件事：给一个选择器，持续告诉我它现在在屏幕的哪儿。
// 抽出来是因为**测量的坑不该踩两遍** —— 下面这四个来源，少听一个就会出现
// 「气泡还停在原地，目标已经走了」：
//
//   · resize            窗口变化（教室里投影切分辨率是常事）
//   · scroll（捕获阶段） 页面滚动，也包括内部滚动容器
//   · ResizeObserver    卡片展开、队列多一行这类不触发上面两个的变化
//   · 低频兜底          别的元素把它挤下去了 —— 三者都不发事件
//
// 全部走 rAF 节流，并且量出来和上一次一样就不 setState：空转不重渲。

import { useEffect, useState } from 'react';

import { holeOf, offscreen, type Rect, type Size } from './geometry.ts';

export type Measured = {
  /** 锚点在视口里的矩形，已外扩并夹进视口。`null` = 没有锚点，或者锚点不在场 */
  readonly hole: Rect | null;
  /** 视口尺寸。`width === 0` = 还没量过，调用方据此决定「先别画」 */
  readonly viewport: Size;
};

const UNMEASURED: Measured = { hole: null, viewport: { width: 0, height: 0 } };

function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function find(selector: string | null): Element | null {
  if (selector === null || typeof document === 'undefined') return null;
  return document.querySelector(selector);
}

function boxOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}

/**
 * @param selector `null` = 这一屏不指任何东西（气泡居中）
 * @param active   `false` = 不量、不监听（引导没在走、或者被冻结暂停了）
 */
export function useAnchorRect(selector: string | null, active: boolean): Measured {
  const [measured, setMeasured] = useState<Measured>(UNMEASURED);

  useEffect(() => {
    if (!active || typeof window === 'undefined') {
      setMeasured(UNMEASURED);
      return;
    }
    let raf = 0;
    const measure = (): void => {
      const viewport: Size = { width: window.innerWidth, height: window.innerHeight };
      const el = find(selector);
      const hole = el === null ? null : holeOf(boxOf(el), viewport);
      setMeasured((prev) =>
        prev.viewport.width === viewport.width
        && prev.viewport.height === viewport.height
        && sameRect(prev.hole, hole)
          ? prev
          : { hole, viewport },
      );
    };
    const schedule = (): void => {
      if (raf !== 0) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    };

    measure();

    // 目标在视口外就先滚过去。**不用等滚动停** —— 滚动本身会触发 scroll → 重新量
    const el = find(selector);
    if (el !== null && offscreen(boxOf(el), { width: window.innerWidth, height: window.innerHeight })) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }

    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    if (ro !== null) {
      ro.observe(document.body);
      if (el !== null) ro.observe(el);
    }
    const beat = setInterval(schedule, 400);

    return () => {
      if (raf !== 0) cancelAnimationFrame(raf);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      if (ro !== null) ro.disconnect();
      clearInterval(beat);
    };
  }, [selector, active]);

  return measured;
}

/** `data-tour="name"` → 选择器。两处（引导、指给我看）用的是同一种锚点 */
export function anchorSelector(name: string): string {
  return `[data-tour="${name}"]`;
}

/** 第 n 张决策卡（1 起）。「指给我看」用这个 */
export function cardSelector(index: number): string {
  return `[data-tour-card="${index}"]`;
}
