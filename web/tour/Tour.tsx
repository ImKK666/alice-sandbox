// web/tour/Tour.tsx —— 新手引导：压暗全屏、把一块「挖」出来、旁边一个气泡
//
// ┌────────────────────────────────────────────────────────────────────┐
// │ 铁律：**引导不替学生做任何一件游戏里的事。**                        │
// │                                                                    │
// │ 它不发 Action、不动排队、不提交组，一个 setState 都不往游戏里发。   │
// │ 它只做两件事：量一个盒子（getBoundingClientRect），画一层遮罩。     │
// │ 替他填过的数，他下一季照样不会填 —— 那就白引导了。                  │
// └────────────────────────────────────────────────────────────────────┘
//
// ---------------------------------------------------------------------------
// 挖洞怎么做：**一个 div，一条 box-shadow**
//
//     box-shadow: 0 0 0 9999px var(--tour-scrim);
//
// 这一行同时给到四件事：整块遮罩、矩形高亮框、圆角、平滑移动。
// 另外两种常见写法都试过，都不行：
//
//   · **四个 div 拼一圈** —— 洞在两步之间移动时，四块各自过渡，接缝处会露出
//     一条没压暗的亮缝。缝只有一两像素，但它在投影仪上非常显眼。
//   · **clip-path: polygon(…) 打洞** —— Safari 上过渡 clip-path 会抖，
//     而这个项目的教室环境就是 macOS（学生用的是 Safari）。
//
// ---------------------------------------------------------------------------
// 「点得到 / 点不到」是另一件事，别和遮罩混在一起
//
// 遮罩那个 div 是 `pointer-events: none` —— 洞里的按钮照常能点，这是 `click` 步
// 「必须点那个按钮才能过」成立的前提。
// 而「洞**外面**点不动」要靠真的有东西挡着，那就是 `geometry.blockers()` 算出来的
// 上下左右四块透明板。看得见的东西不拼（遮罩是一整块），看不见的东西才拼。
//
// ---------------------------------------------------------------------------
// ⚠️ 层级：引导必须**低于**冻结遮罩
//
// `.frozen-overlay` 是 `z-index: 9999`，讲师一点「全局冻结」它盖满全班的屏幕。
// 引导的三层是 500/501/502 —— 老师冻结讲解时，学生看到的必须是「讲师正在讲解」，
// 不能是一个引导气泡。反过来，冻结期间引导**自动暂停**（`paused`），
// 解冻后从原来那一步接着走，不重头来。

import { useCallback, useEffect, useRef, useState } from 'react';

import { Rich } from '../components/Rich.tsx';
import { TOUR_TEXT, TOUR_UI } from '../i18n/tour.ts';
import { blockers, holeOf, offscreen, placeBubble, type Rect, type Size } from './geometry.ts';
import { stepsFor, type TourShell, type TourStep } from './steps.ts';

/**
 * 「看过了」记在浏览器里。
 *
 * ⚠️ 机房的还原卡下课就把 localStorage 抹掉，所以这个记号**不可靠**，
 *    它只负责「同一台机器同一节课里别再弹第二次」。
 *    真正的入口是那个常驻的〔新手引导〕按钮 —— 见 `Launcher`。
 *    Safari 的无痕模式下写 localStorage 会抛异常，所以两处都得包起来。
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

/** 锚点解析。同一个名字挂了多处时取文档序第一个 —— 那正好是「第一张决策卡」 */
function anchorEl(name: string | null): Element | null {
  if (name === null || typeof document === 'undefined') return null;
  return document.querySelector(`[data-tour="${name}"]`);
}

function boxOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}

function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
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
// 一屏
// ============================================================================

export type TourOverlayProps = {
  readonly step: TourStep;
  /** 0 起 */
  readonly index: number;
  readonly total: number;
  /** 已经量好、夹进视口的洞。`null` = 这一屏不挖洞（气泡居中） */
  readonly hole: Rect | null;
  readonly viewport: Size;
  /** 「下一步」能不能点。`click` 步不显示这个按钮，此值无意义 */
  readonly canNext: boolean;
  readonly onNext: () => void;
  readonly onBack: () => void;
  readonly onClose: () => void;
};

/**
 * 遮罩 + 洞 + 气泡。**没有状态、不碰全局** —— 它拿到的是已经量好的数字。
 *
 * 拆出来的理由和 `review-card.ts` 一样：这样 `render-smoke` 能拿一组假坐标
 * 把它直接渲出来，而不用先造一个真的浏览器。
 */
export function TourOverlay(props: TourOverlayProps): React.JSX.Element | null {
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  // 气泡多高要渲出来才知道。先按一个估值放，量到真值再纠正 ——
  // CSS 上有 160ms 的过渡，所以这一下纠正看起来是「气泡滑到位」，不是跳
  const [bubble, setBubble] = useState<Size>({ width: 340, height: 190 });

  useEffect(() => {
    const el = bubbleRef.current;
    if (el === null) return;
    const r = el.getBoundingClientRect();
    setBubble((prev) =>
      Math.abs(prev.width - r.width) < 1 && Math.abs(prev.height - r.height) < 1
        ? prev
        : { width: r.width, height: r.height },
    );
  });

  useEffect(() => {
    bubbleRef.current?.focus({ preventScroll: true });
  }, [props.index]);

  const copy = TOUR_TEXT[props.step.id];
  // 步骤表里有、文案表里没有 —— `web/test/tour.test.ts` 会先红，这里只是不开天窗
  if (copy === undefined) return null;

  const placed = placeBubble(props.hole, bubble, props.viewport);
  const last = props.index + 1 >= props.total;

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

      <div
        ref={bubbleRef}
        className="tour-bubble"
        role="dialog"
        aria-label={TOUR_UI.label}
        tabIndex={-1}
        data-placement={placed.placement}
        style={{ left: `${placed.x}px`, top: `${placed.y}px` }}
      >
        <div className="tour-head">
          <span className="tour-no">{TOUR_UI.progress(props.index + 1, props.total)}</span>
          <h4>{copy.title}</h4>
        </div>
        <p className="tour-body">
          <Rich text={copy.body} />
        </p>

        {props.step.kind === 'click' && <p className="tour-act">{TOUR_UI.clickHint}</p>}
        {props.step.kind === 'input' && !props.canNext && <p className="tour-act">{TOUR_UI.inputHint}</p>}

        <div className="tour-buttons">
          <button className="small" onClick={props.onClose}>
            {TOUR_UI.skip}
          </button>
          <span className="spacer" style={{ flex: 1 }} />
          {props.index > 0 && (
            <button className="small" onClick={props.onBack}>
              {TOUR_UI.back}
            </button>
          )}
          {/* `click` 步没有「下一步」—— 使用者要的就是「必须点那个元素才能过」 */}
          {props.step.kind !== 'click' && (
            <button className="primary" disabled={!props.canNext} onClick={props.onNext}>
              {last ? TOUR_UI.done : TOUR_UI.next}
            </button>
          )}
        </div>
      </div>
    </div>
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
  const [hole, setHole] = useState<Rect | null>(null);
  const [viewport, setViewport] = useState<Size>({ width: 0, height: 0 });

  const step = index === null ? undefined : plan[index];
  const canNext = step === undefined ? false : step.kind === 'look' || acted;

  /**
   * 开始。
   *
   * ★ 计划在**这一刻**定下来：把锚点不在场的步整条剔掉。
   *   这一屏正好没有决策卡（整组都是自动步）时，「在这里填一个」无处可指，
   *   而一个指着空气还催你动手的气泡比少一步坏得多。
   *   剔完再数总步数，所以学生看到的 `3 / 9` 始终是真的。
   */
  const start = useCallback((): void => {
    const live = stepsFor(props.shell).filter((s) => s.anchor === null || anchorEl(s.anchor) !== null);
    if (live.length === 0) return;
    markSeen();
    setPlan(live);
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

  // ------------------------------------------------------------------ 首次自动弹
  useEffect(() => {
    if (props.paused || alreadySeen()) return;
    // 等一拍再开：首屏的锚点还没挂上去的话，计划会把它们全剔掉
    const timer = setTimeout(() => {
      if (!alreadySeen()) start();
    }, 500);
    return () => clearTimeout(timer);
  }, [props.paused, start]);

  // ------------------------------------------------------------------ 量
  //
  // 三个来源都要听，缺一个就会出现「气泡还停在原地，目标已经走了」：
  //   · resize —— 窗口变化（教室里投影切换分辨率是常事）
  //   · scroll（捕获阶段）—— 页面滚动，也包括内部滚动容器
  //   · ResizeObserver —— 卡片展开、队列多一行这类不触发上面两个的变化
  // 再加一个低频兜底：DOM 位移（别的元素撑高了）三者都不发事件。
  // 全部走 rAF 节流，并且量出来和上一次一样就不 setState —— 空转不重渲。
  useEffect(() => {
    if (index === null || props.paused) return;
    const cur = plan[index];
    if (cur === undefined || typeof window === 'undefined') return;

    let raf = 0;
    const measure = (): void => {
      const vp: Size = { width: window.innerWidth, height: window.innerHeight };
      setViewport((prev) => (prev.width === vp.width && prev.height === vp.height ? prev : vp));
      const el = anchorEl(cur.anchor);
      const next = el === null ? null : holeOf(boxOf(el), vp);
      setHole((prev) => (sameRect(prev, next) ? prev : next));
    };
    const schedule = (): void => {
      if (raf !== 0) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    };

    measure();

    // 目标在视口外就先滚过去。不必「等滚动停」——  滚动本身会触发 scroll → 重新量
    const el = anchorEl(cur.anchor);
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
    const beat = setInterval(schedule, 500);

    return () => {
      if (raf !== 0) cancelAnimationFrame(raf);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      if (ro !== null) ro.disconnect();
      clearInterval(beat);
    };
  }, [index, plan, props.paused]);

  // ------------------------------------------------------------- 等他自己动手
  //
  // `click`：锚点子树里点到一个 <button> 才算。点 <select>、点标签都不算 ——
  //          面板里能提交的东西只有 <button>，这条判据因此是准的。
  // `input`：输入或选择过一次就算，**引导不替他填**。
  useEffect(() => {
    if (index === null || props.paused) return;
    const cur = plan[index];
    if (cur === undefined || cur.kind === 'look') return;
    const el = anchorEl(cur.anchor);
    if (el === null) return;

    if (cur.kind === 'click') {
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
  }, [index, plan, props.paused]);

  // `click` 步点完自动翻页 —— 但先停半秒，让他看见自己那一下干了什么
  useEffect(() => {
    if (index === null || !acted) return;
    if (plan[index]?.kind !== 'click') return;
    const timer = setTimeout(next, 500);
    return () => clearTimeout(timer);
  }, [acted, index, plan, next]);

  // ------------------------------------------------------------------ 键盘
  useEffect(() => {
    if (index === null || props.paused || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      if (editing(e.target)) return; // 输入框里方向键是移光标
      const cur = plan[index];
      if (cur === undefined) return;
      if (e.key === 'ArrowRight' && cur.kind !== 'click' && canNext) {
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
  }, [index, plan, props.paused, canNext, close, next, back]);

  const running = index !== null && step !== undefined && !props.paused && viewport.width > 0;

  return (
    <>
      <button className="small no-print" data-tour="tour-replay" title={TOUR_UI.launchTitle} onClick={start}>
        {TOUR_UI.launch}
      </button>
      {running && step !== undefined && index !== null && (
        <TourOverlay
          step={step}
          index={index}
          total={plan.length}
          hole={hole}
          viewport={viewport}
          canNext={canNext}
          onNext={next}
          onBack={back}
          onClose={close}
        />
      )}
    </>
  );
}
