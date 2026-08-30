// web/tour/geometry.ts —— 引导遮罩的几何
//
// 这个文件里没有一行 DOM。原因不是洁癖：**引导最容易坏的地方恰恰是几何** ——
// 气泡跑到视口外面去、洞比目标小半格、挡板把要点的按钮也挡住了。
// 这三种坏法在浏览器里要靠人眼在特定窗口尺寸下才撞得见，而在这里它们是三条断言。
//
// 所以 `Tour.tsx` 只做两件事：量（`getBoundingClientRect`）和画。
// 「量出来之后放哪儿」全部在本文件，`web/test/tour.test.ts` 拿它当纯函数测。
//
// ---------------------------------------------------------------------------
// 坐标系
//
// 全部是**视口坐标**（`getBoundingClientRect` 的原生坐标系），左上角为原点，
// 单位 CSS 像素。洞、气泡、挡板都用 `position: fixed` 画，所以不需要加滚动偏移 ——
// 加了反而错。这是引导类组件最常见的一个 off-by-scrollY。

export type Rect = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type Size = {
  readonly width: number;
  readonly height: number;
};

/** 气泡贴在洞的哪一边。`center` 只用于没有锚点的那几屏（开场、收尾） */
export type Placement = 'below' | 'above' | 'right' | 'left' | 'center';

export type Placed = {
  readonly placement: Placement;
  readonly x: number;
  readonly y: number;
};

/** 洞比目标本身大一圈，不然高亮框会压着按钮的边 */
export const HOLE_PAD = 6;
/** 洞与气泡之间的空隙 */
export const BUBBLE_GAP = 12;
/** 任何东西离视口边缘的最小距离 */
export const EDGE = 12;

/** `hi < lo`（气泡比视口还宽）时取 `lo` —— 宁可右边被裁，也不要左边先跑出去 */
export function clamp(v: number, lo: number, hi: number): number {
  if (hi < lo) return lo;
  return Math.min(Math.max(v, lo), hi);
}

/** 两个矩形的重叠面积。0 = 不重叠 */
export function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w <= 0 || h <= 0 ? 0 : w * h;
}

/**
 * 目标矩形 → 洞。外扩 `pad`，再夹进视口。
 *
 * 夹进视口这一下是必需的：目标可能一半在视口外（长表格里的一行），
 * 而洞如果跟着跑出去，`box-shadow` 撑出来的遮罩就会在那一侧露出一条没压暗的边。
 */
export function holeOf(target: Rect, vp: Size, pad: number = HOLE_PAD): Rect {
  const left = Math.max(0, target.x - pad);
  const top = Math.max(0, target.y - pad);
  const right = Math.min(vp.width, target.x + target.width + pad);
  const bottom = Math.min(vp.height, target.y + target.height + pad);
  return {
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

/** 目标是不是（部分）在视口外 —— 是就先滚过去再量 */
export function offscreen(target: Rect, vp: Size, margin: number = EDGE): boolean {
  return (
    target.y < margin
    || target.x < margin
    || target.y + target.height > vp.height - margin
    || target.x + target.width > vp.width - margin
  );
}

/**
 * 气泡放哪儿。
 *
 * 顺序是**下 → 上 → 右 → 左**：视线从目标往下走是最自然的，
 * 而顶栏那几个数（现金 / 权益）恰好只有「下」放得开。
 * 四边都塞不下时不放弃，改成「挑空间最大的那边，然后夹进视口」——
 * 这时气泡会盖住一部分洞，但**看得见的半张气泡好过跑到屏幕外的整张**。
 */
export function placeBubble(
  hole: Rect | null,
  bubble: Size,
  vp: Size,
  gap: number = BUBBLE_GAP,
  edge: number = EDGE,
): Placed {
  if (hole === null) {
    return {
      placement: 'center',
      x: clamp((vp.width - bubble.width) / 2, edge, vp.width - bubble.width - edge),
      y: clamp((vp.height - bubble.height) / 2, edge, vp.height - bubble.height - edge),
    };
  }

  const space: { readonly [K in Exclude<Placement, 'center'>]: number } = {
    below: vp.height - (hole.y + hole.height) - gap - edge,
    above: hole.y - gap - edge,
    right: vp.width - (hole.x + hole.width) - gap - edge,
    left: hole.x - gap - edge,
  };
  const need = (side: Exclude<Placement, 'center'>): number =>
    side === 'below' || side === 'above' ? bubble.height : bubble.width;

  const order = ['below', 'above', 'right', 'left'] as const;
  let chosen: Exclude<Placement, 'center'> | null = null;
  for (const side of order) {
    if (space[side] >= need(side)) {
      chosen = side;
      break;
    }
  }
  if (chosen === null) {
    // 都放不下 —— 挑「差得最少」的那一边
    chosen = order.reduce((best, side) => (space[side] - need(side) > space[best] - need(best) ? side : best));
  }

  const xLo = edge;
  const xHi = vp.width - bubble.width - edge;
  const yLo = edge;
  const yHi = vp.height - bubble.height - edge;

  if (chosen === 'below' || chosen === 'above') {
    const y = chosen === 'below' ? hole.y + hole.height + gap : hole.y - gap - bubble.height;
    return {
      placement: chosen,
      x: clamp(hole.x + hole.width / 2 - bubble.width / 2, xLo, xHi),
      y: clamp(y, yLo, yHi),
    };
  }
  const x = chosen === 'right' ? hole.x + hole.width + gap : hole.x - gap - bubble.width;
  return {
    placement: chosen,
    x: clamp(x, xLo, xHi),
    y: clamp(hole.y + hole.height / 2 - bubble.height / 2, yLo, yHi),
  };
}

/**
 * 「视口减去洞」= 至多四块挡板。
 *
 * ⚠️ 这是全文件唯一一处需要解释**为什么不用一整块**的地方。
 *
 * 遮罩（看得见的那层暗色）是**一个** div 靠 `box-shadow: 0 0 0 9999px` 撑出来的，
 * 它 `pointer-events: none` —— 一块拼的，不会在动画时露缝。
 *
 * 但「洞外面点不动」是另一件事，它需要真的有东西挡着。
 * 如果拿一整块 `inset: 0` 去挡，那**洞里的目标也一起被挡住了** ——
 * 于是 `click` 那种「必须点那个按钮才能过」的步永远过不去。
 * 所以挡板必须是「视口减去洞」这个形状，也就是上下左右四块。
 *
 * 拼接的缝在这里无所谓：挡板是全透明的，缝里漏过去的是一两个像素的点击，
 * 而遮罩那层始终是完整的一块。**看得见的东西不拼，看不见的东西才拼。**
 */
export function blockers(hole: Rect | null, vp: Size): readonly Rect[] {
  const full: Rect = { x: 0, y: 0, width: vp.width, height: vp.height };
  if (hole === null) return [full];

  const h = holeOf(hole, vp, 0); // 再夹一次，允许调用方传进来没夹过的矩形
  if (h.width <= 0 || h.height <= 0) return [full];

  const out: Rect[] = [
    { x: 0, y: 0, width: vp.width, height: h.y },
    { x: 0, y: h.y + h.height, width: vp.width, height: vp.height - (h.y + h.height) },
    { x: 0, y: h.y, width: h.x, height: h.height },
    { x: h.x + h.width, y: h.y, width: vp.width - (h.x + h.width), height: h.height },
  ];
  return out.filter((r) => r.width > 0 && r.height > 0);
}
