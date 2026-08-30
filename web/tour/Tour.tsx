// web/tour/Tour.tsx —— 新手引导：压暗全屏、把一块「挖」出来、旁边一个气泡
//
// ┌────────────────────────────────────────────────────────────────────┐
// │ 铁律：**引导不替学生做任何一件游戏里的事。**                        │
// │                                                                    │
// │ 它不发 Action、不动排队、不提交组，一个 setState 都不往游戏里发。   │
// │ 它只做两件事：量一个盒子（getBoundingClientRect），画一层遮罩。     │
// │ 替他填过的数，他下一季照样不会填 —— 那就白引导了。                  │
// │ 这条由 `ci.sh` 第 ⑩ 条的 import 规则守着，不靠自觉。                │
// └────────────────────────────────────────────────────────────────────┘
//
// ---------------------------------------------------------------------------
// 挖洞怎么做：**一个 div，一条 box-shadow**
//
//     box-shadow: 0 0 0 9999px var(--tour-scrim);
//
// 一行同时给到：整块遮罩、矩形高亮框、圆角、平滑移动。四个 div 拼一圈会在洞移动时
// 露出亮缝；`clip-path` 在 Safari 上过渡会抖，而教室环境就是 macOS。
//
// 「洞外面点不动」是另一件事：遮罩那层必须 `pointer-events: none`（否则洞里的按钮
// 点不到，`click` 步就死锁），所以挡点击的是 `geometry.blockers()` 切出来的四块透明板。
// **看得见的东西不拼，看不见的东西才拼。**
//
// ---------------------------------------------------------------------------
// ⚠️ 气泡为什么要「量完才显示」—— 这是第一版真踩到的 bug
//
// 第一版把气泡的高度放在 state 里，用 `useEffect` 量完再纠正。于是每换一屏都有
// **一帧是按上一屏的高度摆的**：`placeBubble` 拿 190 去夹，而这一屏实际有 260 高，
// 底下那一行按钮就被顶到视口外面 —— 学生看到的是「下一步按钮不见了，
// 鼠标晃到那儿才冒出来」（晃鼠标只是碰巧触发了一次重绘）。
//
// 现在的做法把这一类可能性整个堵掉，三条一起：
//
//   ① 气泡按 `key={index}` 每屏重挂，量之前 `visibility: hidden` ——
//      **屏幕上永远不会出现一帧摆错位置的气泡**
//   ② 量在 `useLayoutEffect` 里（浏览器绘制之前），不是 `useEffect`
//   ③ CSS 兜底：`max-height` + 按钮行 `position: sticky; bottom: 0` ——
//      万一气泡真比视口还高（超小窗口 + 长文案），按钮也压不出去
//
// 一条不够：① 管首帧、② 管时序、③ 管极端尺寸，三种成因各一条。
//
// ---------------------------------------------------------------------------
// ⚠️ 层级：引导必须**低于**冻结遮罩
//
// `.frozen-overlay` 是 `z-index: 9999`，讲师一点「全局冻结」它盖满全班的屏幕。
// 引导的三层是 500/501/502 —— 老师冻结讲解时，学生看到的必须是「讲师正在讲解」。
// 反过来，冻结期间引导**自动暂停**（`paused`），解冻后从原来那一步接着走。

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { Rich } from '../components/Rich.tsx';
import { TOUR_TEXT, TOUR_UI, type TourCopy } from '../i18n/tour.ts';
import { onTourRequested } from './bus.ts';
import { blockers, placeBubble, type Rect, type Size } from './geometry.ts';
import { stepsFor, type TourShell, type TourStep } from './steps.ts';
import { anchorSelector, useAnchorRect } from './useAnchorRect.ts';

/** SSR 里没有布局可言，`useLayoutEffect` 会警告 —— 退回 `useEffect`，反正也不绘制 */
const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * 「看过了」记在浏览器里。
 *
 * ⚠️ 机房的还原卡下课就把 localStorage 抹掉，所以这个记号**不可靠**，
 *    它只负责「同一台机器同一节课里别再弹第二次」。
 *    真正的入口是那个常驻的〔新手引导〕按钮，以及右栏的「现在做什么」。
 *    Safari 无痕模式下写 localStorage 会抛异常，所以两处都包起来。
 */
const SEEN_KEY = 'sandbox.tour.seen.v1';

function alreadySeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === '1';
  } catch {
    // 读不到就当看过了 —— 宁可不弹，也不要每次刷新都糊学生一脸
    return true;
  }
}

function markSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, '1');
  } catch {
    /* 无痕模式写不进去。那就每次进来都弹一次，不是错误 */
  }
}

function rectStyle(r: Rect): React.CSSProperties {
  return { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` };
}

/** 方向键在输入框里是移光标，不是翻页 */
function editing(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest('input, select, textarea') !== null;
}

// ============================================================================
// 气泡
// ============================================================================

export type TourBubbleProps = {
  readonly copy: TourCopy;
  readonly hole: Rect | null;
  readonly viewport: Size;
  /** `null` = 单独一屏的高亮（「指给我看」），不显示进度和翻页 */
  readonly progress: { readonly index: number; readonly total: number } | null;
  readonly kind: TourStep['kind'];
  readonly canNext: boolean;
  readonly nextLabel: string;
  readonly onNext: (() => void) | null;
  readonly onBack: (() => void) | null;
  readonly onClose: () => void;
  readonly closeLabel: string;
};

/**
 * ★ 一定要按 `key={index}` 挂 —— 每换一屏都要一个**没量过**的新实例。
 *
 * 沿用上一屏的尺寸去摆位，就是「下一步按钮不见了」那个 bug 的成因。
 */
export function TourBubble(props: TourBubbleProps): React.JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);
  /** `null` = 还没量过。这一帧不显示 —— 摆错位置的一帧比晚一帧坏得多 */
  const [size, setSize] = useState<Size | null>(null);

  useIsoLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const r = el.getBoundingClientRect();
    setSize((prev) =>
      prev !== null && Math.abs(prev.width - r.width) < 0.5 && Math.abs(prev.height - r.height) < 0.5
        ? prev
        : { width: r.width, height: r.height },
    );
  });

  // 量之前先按一个估值摆，同时 visibility: hidden —— 布局要真的发生，才量得到高度
  const placed = placeBubble(props.hole, size ?? { width: 340, height: 200 }, props.viewport);

  return (
    <div
      ref={ref}
      className="tour-bubble"
      role="dialog"
      aria-label={TOUR_UI.label}
      tabIndex={-1}
      data-placement={placed.placement}
      style={{
        left: `${placed.x}px`,
        top: `${placed.y}px`,
        ...(size === null ? { visibility: 'hidden' as const } : {}),
      }}
    >
      <div className="tour-head">
        {props.progress !== null && (
          <span className="tour-no">{TOUR_UI.progress(props.progress.index + 1, props.progress.total)}</span>
        )}
        <h4>{props.copy.title}</h4>
      </div>
      <p className="tour-body">
        <Rich text={props.copy.body} />
      </p>

      {props.kind === 'click' && <p className="tour-act">{TOUR_UI.clickHint}</p>}
      {props.kind === 'input' && !props.canNext && <p className="tour-act">{TOUR_UI.inputHint}</p>}

      <div className="tour-buttons">
        <button className="small" onClick={props.onClose}>
          {props.closeLabel}
        </button>
        <span className="spacer" style={{ flex: 1 }} />
        {props.onBack !== null && (
          <button className="small" onClick={props.onBack}>
            {TOUR_UI.back}
          </button>
        )}
        {/* `click` 步没有「下一步」—— 使用者要的就是「必须点那个元素才能过」 */}
        {props.onNext !== null && props.kind !== 'click' && (
          <button className="primary" disabled={!props.canNext} onClick={props.onNext}>
            {props.nextLabel}
          </button>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// 一屏（遮罩 + 洞 + 气泡）
// ============================================================================

export type TourOverlayProps = {
  readonly copy: TourCopy;
  readonly kind: TourStep['kind'];
  readonly hole: Rect | null;
  readonly viewport: Size;
  readonly progress: { readonly index: number; readonly total: number } | null;
  readonly canNext: boolean;
  readonly nextLabel: string;
  readonly onNext: (() => void) | null;
  readonly onBack: (() => void) | null;
  readonly onClose: () => void;
  readonly closeLabel: string;
};

/**
 * 三层：挡板 → 遮罩+洞 → 气泡。
 *
 * **没有状态、不碰全局** —— 它拿到的是已经量好的数字。拆出来是为了让
 * `render-smoke` 能拿一组假坐标直接渲，不用先造一个真的浏览器。
 */
export function TourOverlay(props: TourOverlayProps): React.JSX.Element {
  return (
    <div className="tour no-print" aria-label={TOUR_UI.label}>
      {/* 挡板：视口减去洞。全透明，只负责「洞外面点不动」 */}
      {blockers(props.hole, props.viewport).map((r) => (
        <div key={`${r.x},${r.y},${r.width},${r.height}`} className="tour-block" style={rectStyle(r)} />
      ))}

      {/* 遮罩 + 高亮框。一个 div，一条 box-shadow，pointer-events: none */}
      {props.hole === null ? (
        <div className="tour-scrim" aria-hidden="true" />
      ) : (
        <div className="tour-hole" style={rectStyle(props.hole)} aria-hidden="true" />
      )}

      <TourBubble
        key={props.progress === null ? 'one' : props.progress.index}
        copy={props.copy}
        kind={props.kind}
        hole={props.hole}
        viewport={props.viewport}
        progress={props.progress}
        canNext={props.canNext}
        nextLabel={props.nextLabel}
        onNext={props.onNext}
        onBack={props.onBack}
        onClose={props.onClose}
        closeLabel={props.closeLabel}
      />
    </div>
  );
}

// ============================================================================
// 「指给我看」—— 单独高亮一块，一屏就结束
// ============================================================================

export type SpotlightProps = {
  /** CSS 选择器。用 `useAnchorRect.ts` 里那两个构造器拼，别手写 */
  readonly selector: string;
  readonly copy: TourCopy;
  readonly onClose: () => void;
};

/**
 * 右栏「现在做什么」里每一条后面那个〔指给我看〕点出来的东西。
 *
 * 与整套引导共用同一层遮罩与同一套几何 —— 学生看到的是同一种视觉语言，
 * 而不是「引导一种高亮、提示又一种高亮」。
 */
export function Spotlight(props: SpotlightProps): React.JSX.Element | null {
  const { hole, viewport } = useAnchorRect(props.selector, true);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        props.onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);

  if (viewport.width === 0) return null;
  return (
    <TourOverlay
      copy={props.copy}
      kind="look"
      hole={hole}
      viewport={viewport}
      progress={null}
      canNext
      nextLabel={TOUR_UI.gotIt}
      onNext={props.onClose}
      onBack={null}
      onClose={props.onClose}
      closeLabel={TOUR_UI.gotIt}
    />
  );
}

// ============================================================================
// 驱动
// ============================================================================

export type TourHostProps = {
  readonly shell: TourShell;
  /** 冻结中。引导暂停但**不丢进度**，解冻后接着走 */
  readonly paused: boolean;
};

/**
 * 常驻入口 + 引导本体。两套外壳各挂一个，一行。
 *
 * 渲染出来永远至少有一个〔新手引导〕按钮 —— 它同时是最后一步的锚点，
 * 也是「还原卡把 localStorage 抹了之后学生还找得回引导」的那条路。
 */
export function TourHost(props: TourHostProps): React.JSX.Element {
  const [plan, setPlan] = useState<readonly TourStep[]>([]);
  /** `null` = 没在走 */
  const [index, setIndex] = useState<number | null>(null);
  /** 这一步要求的动作（点 / 填）做过了没有 */
  const [acted, setActed] = useState(false);

  const step = index === null ? undefined : plan[index];
  const canNext = step === undefined ? false : step.kind === 'look' || acted;
  const live = index !== null && step !== undefined && !props.paused;
  const selector = step === undefined || step.anchor === null ? null : anchorSelector(step.anchor);
  const { hole, viewport } = useAnchorRect(selector, live);

  /**
   * 开始。
   *
   * ★ 计划在**这一刻**定下来：把锚点不在场的步整条剔掉。
   *   这一屏正好没有决策卡（整组都是自动步）时，「在这里填一个」无处可指，
   *   而一个指着空气还催你动手的气泡比少一步坏得多。
   *   剔完再数总步数，所以学生看到的 `3 / 9` 始终是真的。
   */
  const start = useCallback((): void => {
    const alive = stepsFor(props.shell).filter(
      (s) => s.anchor === null || document.querySelector(anchorSelector(s.anchor)) !== null,
    );
    if (alive.length === 0) return;
    markSeen();
    setPlan(alive);
    setIndex(0);
    setActed(false);
  }, [props.shell]);

  const close = useCallback((): void => {
    markSeen();
    setIndex(null);
  }, []);

  const next = useCallback((): void => {
    setActed(false);
    setIndex((cur) => {
      if (cur === null) return null;
      return cur + 1 >= plan.length ? null : cur + 1;
    });
  }, [plan.length]);

  const back = useCallback((): void => {
    // 往回翻的那一步，动作早就做过了，别再拦第二次
    setActed(true);
    setIndex((cur) => (cur === null || cur === 0 ? cur : cur - 1));
  }, []);

  // 右栏「现在做什么」里那个〔从头看一遍〕。两个入口，一份引导 —— 见 bus.ts
  useEffect(() => onTourRequested(start), [start]);

  // ------------------------------------------------------------------ 首次自动弹
  useEffect(() => {
    if (props.paused || alreadySeen()) return;
    // 等一拍再开：首屏的锚点还没挂上去的话，计划会把它们全剔掉
    const timer = setTimeout(() => {
      if (!alreadySeen()) start();
    }, 500);
    return () => clearTimeout(timer);
  }, [props.paused, start]);

  // ------------------------------------------------------------- 等他自己动手
  //
  // `click`：锚点子树里点到一个 <button> 才算。点 <select>、点标签都不算 ——
  //          面板里能提交的东西只有 <button>，这条判据因此是准的。
  // `input`：输入或选择过一次就算，**引导不替他填**。
  useEffect(() => {
    if (!live || step === undefined || step.kind === 'look' || selector === null) return;
    const el = document.querySelector(selector);
    if (el === null) return;

    if (step.kind === 'click') {
      const onClick = (e: Event): void => {
        if (e.target instanceof Element && e.target.closest('button') !== null) setActed(true);
      };
      el.addEventListener('click', onClick);
      return () => el.removeEventListener('click', onClick);
    }
    const onEdit = (): void => setActed(true);
    el.addEventListener('input', onEdit);
    el.addEventListener('change', onEdit);
    return () => {
      el.removeEventListener('input', onEdit);
      el.removeEventListener('change', onEdit);
    };
  }, [live, step, selector]);

  // `click` 步点完自动翻页 —— 但先停半秒，让他看见自己那一下干了什么
  useEffect(() => {
    if (!acted || step?.kind !== 'click') return;
    const timer = setTimeout(next, 500);
    return () => clearTimeout(timer);
  }, [acted, step, next]);

  // ------------------------------------------------------------------ 键盘
  useEffect(() => {
    if (!live || index === null || step === undefined || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      if (editing(e.target)) return; // 输入框里方向键是移光标
      if (e.key === 'ArrowRight' && step.kind !== 'click' && canNext) {
        e.preventDefault();
        next();
      }
      if (e.key === 'ArrowLeft' && index > 0) {
        e.preventDefault();
        back();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [live, index, step, canNext, close, next, back]);

  const copy = step === undefined ? undefined : TOUR_TEXT[step.id];

  return (
    <>
      {/* ★ 常驻入口。`.tour-launch` 让它在页签行里认得出来 ——
          第一版是一个灰扑扑的 .small，使用者说「跳过之后想再叫出来」，
          说明它在那一排里根本没被当成一个入口 */}
      <button
        className="small tour-launch no-print"
        data-tour="tour-replay"
        title={TOUR_UI.launchTitle}
        onClick={start}
      >
        {TOUR_UI.icon} {TOUR_UI.launch}
      </button>
      {live && index !== null && step !== undefined && copy !== undefined && viewport.width > 0 && (
        <TourOverlay
          copy={copy}
          kind={step.kind}
          hole={hole}
          viewport={viewport}
          progress={{ index, total: plan.length }}
          canNext={canNext}
          nextLabel={index + 1 >= plan.length ? TOUR_UI.done : TOUR_UI.next}
          onNext={next}
          onBack={index > 0 ? back : null}
          onClose={close}
          closeLabel={TOUR_UI.skip}
        />
      )}
    </>
  );
}
