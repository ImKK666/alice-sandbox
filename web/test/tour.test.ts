// 新手引导 —— 几何、锚点、文案三条缝
//
// 引导这类东西有一个讨厌的性质：**它坏掉的时候不报错。**
// 三种坏法，各对应下面一组测试：
//
//   ① 几何算错 —— 气泡跑到视口外、挡板把要点的按钮也挡了。
//      在浏览器里要凑到特定窗口尺寸才撞得见，在这里是几条断言
//   ② 锚点漂移 —— `data-tour="decision-form"` 被谁改名了，
//      于是高亮框套在一个 0×0 的矩形上。**没有报错、没有警告**
//   ③ 步骤表与文案表对不上 —— 中间开一屏天窗，或者写完的文案没挂上去
//
// ①③ 是纯数据，直接跑。② 靠读源码 grep：`node --test` 跑不了 .tsx，
// 但 `data-tour="…"` 是纯文本，读文件就够了 —— 这与 `board-layout.test.ts`
// 拿坐标表对文档是同一路数。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { COACH, TOUR_TEXT, TOUR_UI } from '../i18n/tour.ts';
import {
  listenerCount,
  onSpotlightRequested,
  onTourRequested,
  requestSpotlight,
  requestTour,
  type SpotlightRequest,
} from '../tour/bus.ts';
import { anchorSelector, cardSelector } from '../tour/useAnchorRect.ts';
import {
  blockers,
  clamp,
  holeOf,
  offscreen,
  overlapArea,
  placeBubble,
  EDGE,
  type Rect,
  type Size,
} from '../tour/geometry.ts';
import { stepsFor, TOUR_ANCHORS, TOUR_STEPS } from '../tour/steps.ts';

const VP: Size = { width: 1440, height: 900 };

// ============================================================================
// ① 几何
// ============================================================================

test('clamp：气泡比视口还宽时取下界，不是随便返回一个数', () => {
  assert.equal(clamp(50, 0, 100), 50);
  assert.equal(clamp(-5, 0, 100), 0);
  assert.equal(clamp(500, 0, 100), 100);
  // hi < lo —— 宁可右边被裁，也不要左边先跑出去
  assert.equal(clamp(0, 12, 4), 12);
});

test('洞：外扩一圈，再夹进视口', () => {
  const h = holeOf({ x: 100, y: 200, width: 300, height: 40 }, VP, 6);
  assert.deepEqual(h, { x: 94, y: 194, width: 312, height: 52 });

  // 贴着左上角的目标，外扩之后不许出现负坐标 ——
  // 出现了的话 box-shadow 撑出来的遮罩会在那一侧露一条没压暗的边
  const corner = holeOf({ x: 2, y: 1, width: 50, height: 20 }, VP, 6);
  assert.equal(corner.x, 0);
  assert.equal(corner.y, 0);

  // 一半在视口外的目标（长表格里的一行），洞被夹住
  const wide = holeOf({ x: 1400, y: 880, width: 300, height: 100 }, VP, 6);
  assert.ok(wide.x + wide.width <= VP.width);
  assert.ok(wide.y + wide.height <= VP.height);
});

test('offscreen：目标露在视口外就该先滚过去', () => {
  assert.equal(offscreen({ x: 100, y: 100, width: 200, height: 50 }, VP), false);
  assert.equal(offscreen({ x: 100, y: -30, width: 200, height: 50 }, VP), true);
  assert.equal(offscreen({ x: 100, y: 880, width: 200, height: 50 }, VP), true);
});

test('气泡：优先放下方；下方放不下换上方', () => {
  const bubble: Size = { width: 340, height: 200 };

  // 顶栏那几个数：下方空得很
  const below = placeBubble({ x: 1000, y: 8, width: 300, height: 40 }, bubble, VP);
  assert.equal(below.placement, 'below');
  assert.ok(below.y > 48);

  // 贴着底边的东西：下方放不下
  const above = placeBubble({ x: 200, y: 820, width: 300, height: 60 }, bubble, VP);
  assert.equal(above.placement, 'above');
  assert.ok(above.y + bubble.height < 820);
});

test('气泡：上下都放不下时换左右', () => {
  const bubble: Size = { width: 300, height: 200 };
  // 一根从上贯到下的窄条（右栏盘面就是这个形状）
  const side = placeBubble({ x: 1000, y: 4, width: 380, height: 890 }, bubble, VP);
  assert.equal(side.placement, 'left');
  assert.ok(side.x + bubble.width < 1000);
});

test('气泡：没有锚点就居中', () => {
  const p = placeBubble(null, { width: 340, height: 200 }, VP);
  assert.equal(p.placement, 'center');
  assert.equal(p.x, (VP.width - 340) / 2);
  assert.equal(p.y, (VP.height - 200) / 2);
});

test('★ 气泡永远不许跑出视口 —— 洞摆在任何位置都不许', () => {
  const bubble: Size = { width: 340, height: 220 };
  const bad: string[] = [];
  for (const vp of [VP, { width: 1280, height: 720 }, { width: 1440, height: 620 }]) {
    for (let x = -50; x <= vp.width + 50; x += 97) {
      for (let y = -50; y <= vp.height + 50; y += 61) {
        for (const size of [
          { width: 40, height: 24 },
          { width: 380, height: 700 },
          { width: 900, height: 60 },
        ]) {
          const hole = holeOf({ x, y, ...size }, vp);
          const p = placeBubble(hole, bubble, vp);
          if (p.x < EDGE - 0.001 || p.y < EDGE - 0.001) bad.push(`左上越界 ${p.placement} @${x},${y}`);
          if (p.x + bubble.width > vp.width - EDGE + 0.001) bad.push(`右越界 ${p.placement} @${x},${y}`);
          if (p.y + bubble.height > vp.height - EDGE + 0.001) bad.push(`下越界 ${p.placement} @${x},${y}`);
        }
      }
    }
  }
  assert.deepEqual(bad.slice(0, 5), [], `气泡跑出视口了（共 ${bad.length} 处）`);
});

test('★ 挡板：正好是「视口减去洞」—— 一块不漏，也不许压到洞上', () => {
  const cases: readonly Rect[] = [
    { x: 100, y: 100, width: 300, height: 60 },
    { x: 0, y: 0, width: 200, height: 40 },
    { x: 1200, y: 800, width: 240, height: 100 },
    { x: 0, y: 0, width: VP.width, height: VP.height },
  ];
  for (const target of cases) {
    const hole = holeOf(target, VP, 0);
    const parts = blockers(hole, VP);

    // ① 一块都不许压到洞上 —— 压到了，「必须点那个按钮」的步就永远过不去
    for (const p of parts) {
      assert.equal(overlapArea(p, hole), 0, `挡板压到洞上了：${JSON.stringify(p)}`);
    }
    // ② 两两不重叠（重叠不至于出错，但说明算重了）
    for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) {
        const a = parts[i];
        const b = parts[j];
        assert.ok(a !== undefined && b !== undefined);
        assert.equal(overlapArea(a, b), 0);
      }
    }
    // ③ 面积对上：挡板总面积 + 洞 = 整个视口。少一块 = 有一片区域点得动
    const total = parts.reduce((sum, p) => sum + p.width * p.height, 0);
    assert.equal(total + hole.width * hole.height, VP.width * VP.height);
  }
});

test('挡板：没有洞的那一屏，整块视口都挡住', () => {
  const parts = blockers(null, VP);
  assert.equal(parts.length, 1);
  assert.deepEqual(parts[0], { x: 0, y: 0, width: VP.width, height: VP.height });
});

// ============================================================================
// ② 锚点
// ============================================================================

function tsxFiles(dir: string): readonly string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...tsxFiles(full));
    else if (entry.endsWith('.tsx')) out.push(full);
  }
  return out;
}

/**
 * 源码里挂着的全部 `data-tour`。两种写法都要认：
 *
 *     data-tour="board"
 *     data-tour={props.index === 1 ? 'decision-form' : undefined}
 *
 * 后者是「只给第一张卡挂锚点」的写法，漏掉它这条测试就等于没测。
 *
 * ⚠️ `Tour.tsx` 里那句 `querySelector(`[data-tour="${name}"]`)` 也会被这个正则扫到，
 *    捕获出来是字面的 `${name}`。所以只收**长得像锚点名**的（小写连字符），
 *    而「锚点名必须长这样」本身是下面一条独立的断言 —— 不然这道过滤会顺手
 *    把真的拼错的锚点也滤掉。
 */
const ANCHOR_SHAPE = /^[a-z][a-z0-9-]*$/;

function anchorsInSource(): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const take = (name: string | undefined, file: string): void => {
    if (name !== undefined && ANCHOR_SHAPE.test(name)) found.set(name, file);
  };
  for (const file of tsxFiles('web')) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/data-tour\s*=\s*(?:"([^"]*)"|\{([^}]*)\})/g)) {
      if (m[1] !== undefined) {
        take(m[1], file);
        continue;
      }
      for (const q of (m[2] ?? '').matchAll(/'([^']*)'/g)) take(q[1], file);
    }
  }
  return found;
}

test('锚点名一律小写连字符 —— 上面那道过滤靠这条才不会掩盖拼错', () => {
  for (const a of TOUR_ANCHORS) {
    assert.match(a, ANCHOR_SHAPE, `锚点名 ${a} 不合规`);
  }
});

test('★ 引导指的每一个锚点，源码里都真的挂着', () => {
  // 这是这一轮最容易安静坏掉的地方：类名改了、组件重写了，
  // 引导只会把高亮框套在一个 0×0 的矩形上 —— 没有报错，只有课堂上举手的那只手
  const source = anchorsInSource();
  const missing = TOUR_ANCHORS.filter((a) => !source.has(a));
  assert.deepEqual(missing, [], `这些锚点在 web/**/*.tsx 里找不到：${missing.join('、')}`);
});

test('源码里没有没人用的死锚点', () => {
  // 反向：挂了却没有任何一步指它，说明步骤删了但锚点忘了摘
  const referenced = new Set(TOUR_ANCHORS);
  const dead = [...anchorsInSource().entries()].filter(([name]) => !referenced.has(name));
  assert.deepEqual(
    dead.map(([name, file]) => `${name}（${file}）`),
    [],
  );
});

// ============================================================================
// ③ 步骤表 ↔ 文案表
// ============================================================================

test('★ 每一步都有文案，每一条文案都挂在某一步上', () => {
  const ids = new Set(TOUR_STEPS.map((s) => s.id));
  const noCopy = TOUR_STEPS.filter((s) => TOUR_TEXT[s.id] === undefined).map((s) => s.id);
  const noStep = Object.keys(TOUR_TEXT).filter((k) => !ids.has(k));
  assert.deepEqual(noCopy, [], `这些步没有文案，引导中间会开天窗：${noCopy.join('、')}`);
  assert.deepEqual(noStep, [], `这些文案没挂到任何一步上：${noStep.join('、')}`);
});

test('文案不是占位：标题短、正文说得出一件事', () => {
  for (const [id, copy] of Object.entries(TOUR_TEXT)) {
    assert.ok(copy.title.length >= 4 && copy.title.length <= 24, `「${id}」的标题长度不对：${copy.title}`);
    assert.ok(copy.body.length >= 20, `「${id}」的正文太短，等于没说`);
    // `**` 必须成对，否则 <Rich> 会把最后半句留在正文里（那是它的容错，不是我们想要的）
    assert.equal((copy.body.match(/\*\*/g) ?? []).length % 2, 0, `「${id}」的 ** 没配对`);
  }
});

test('两套外壳各自走得通，且席位条那一步各说各的', () => {
  const hot = stepsFor('hotseat');
  const online = stepsFor('online');
  assert.ok(hot.length >= 8);
  assert.equal(hot.length, online.length, '两套外壳的步数应当一样多');

  const ids = (steps: readonly { readonly id: string }[]): readonly string[] => steps.map((s) => s.id);
  assert.ok(ids(hot).includes('seatsHotSeat'));
  assert.ok(!ids(hot).includes('seatsOnline'));
  assert.ok(ids(online).includes('seatsOnline'));
  assert.ok(!ids(online).includes('seatsHotSeat'));
});

test('三种步都用上了 —— 只介绍不动手的引导，学生会一路点到底什么都不记得', () => {
  const kinds = new Set(TOUR_STEPS.map((s) => s.kind));
  assert.ok(kinds.has('look'));
  assert.ok(kinds.has('click'), '至少要有一步「必须点那个元素才能过」');
  assert.ok(kinds.has('input'), '至少要有一步「让他自己填一个」');
});

test('要动手的步必须有锚点 —— 没有锚点就不知道让他点哪儿', () => {
  for (const s of TOUR_STEPS) {
    if (s.kind === 'look') continue;
    assert.notEqual(s.anchor, null, `${s.id} 是 ${s.kind} 步，却没有锚点`);
  }
});

test('引导自己的按钮文案齐全', () => {
  for (const key of ['launch', 'next', 'back', 'skip', 'done', 'gotIt', 'clickHint', 'inputHint'] as const) {
    assert.ok(String(TOUR_UI[key]).length > 0, `TOUR_UI.${key} 是空的`);
  }
  assert.equal(TOUR_UI.progress(3, 9), '3 / 9');
});

// ============================================================================
// ④ 「现在做什么」与两个入口
// ============================================================================

test('★ 三个发起点通到同一份遮罩 —— 按了没反应是这里最容易出的错', () => {
  // 两个「从头走一遍」的入口和每条后面的〔指给我看〕分处组件树的三条枝，
  // 而画遮罩的那个组件挂在整棵树的根上。把回调一路当 prop 传要穿过四层、
  // 两套外壳各传一遍，**而传错一处的表现是「点了没反应」，没有报错**。
  assert.deepEqual(listenerCount(), { tour: 0, spotlight: 0 });

  let tours = 0;
  const seen: (SpotlightRequest | null)[] = [];
  const offTour = onTourRequested(() => {
    tours += 1;
  });
  const offSpot = onSpotlightRequested((r) => seen.push(r));
  assert.deepEqual(listenerCount(), { tour: 1, spotlight: 1 });

  requestTour();
  assert.equal(tours, 1);
  requestSpotlight({ selector: cardSelector(2), copy: { title: 'x', body: 'y' } });
  requestSpotlight(null);
  assert.deepEqual(seen, [{ selector: '[data-tour-card="2"]', copy: { title: 'x', body: 'y' } }, null]);

  offTour();
  offSpot();
  assert.deepEqual(listenerCount(), { tour: 0, spotlight: 0 });
  // 没有人在听时静默丢掉，不能抛 —— 学生还没进对局就点了不该炸
  assert.doesNotThrow(() => requestTour());
  assert.doesNotThrow(() => requestSpotlight(null));
  assert.equal(tours, 1);
});

test('★ 引导的按钮样式必须压得住任何「容器内所有按钮」的规则', () => {
  // 这是一个**真出过的 bug**，而且是最难自己看出来的那一种：
  //
  //   引导第一版整层挂在 `.tabs` 里，而
  //       .tabs button { border: none; background: none; }   ← (0,1,1)，且在文件后面
  //       button.primary { background: var(--accent); color: #fff; }  ← (0,1,1)，输
  //   于是气泡里的〔下一步〕变成**透明底 + 白字**，在白色页签栏上完全隐形；
  //   鼠标移上去才因为 button:hover:not(:disabled) 是 (0,2,1) 而显形。
  //
  // `position: fixed` 只把元素移出**布局流**，没有把它移出**选择器作用域** ——
  // 这一条很容易忘，因为屏幕上它明明已经飘到别处去了。
  const css = readFileSync('web/styles.css', 'utf8');
  const containers = [...css.matchAll(/^\.([\w-]+)\s+button\s*[,{]/gm)].map((m) => m[1]);
  assert.ok(containers.length > 0, '正则没抓到任何 `.容器 button` 规则，这条测试就是空的');

  // 结构上的修法：遮罩挂在 .app 直接子级。CSS 侧再上一道 (0,2,1) 的锁
  assert.match(css, /\.tour\s+\.tour-buttons\s+button\s*\{/, '气泡按钮没有自己的高特异度样式');
  assert.match(css, /\.tour\s+\.tour-buttons\s+button\.primary\s*\{/, '〔下一步〕没有自己的高特异度样式');
  // 入口按钮确实待在页签行里，所以它必须被 `.tabs .tour-launch` 抢回来
  assert.match(css, /\.tabs\s+\.tour-launch/, '页签行里的引导入口会被 .tabs button 抹掉边框');
});

test('「现在做什么」的每一条文案都在，且一个字都不说规则', () => {
  for (const key of ['title', 'replay', 'show', 'nothing', 'footer', 'goOnHint'] as const) {
    assert.ok(String(COACH[key]).length > 0, `COACH.${key} 是空的`);
  }
  assert.equal(COACH.lead(3).includes('3'), true);
  assert.equal(COACH.queued(2).includes('2'), true);

  // ★ 指引只指路，不替你拿主意。它一旦说「你现在应该先借钱」，
  //   界面就有了第二份规则实现（web/README.md 头一条明令禁止）。
  //   这里挡的是最容易漏进来的那几句祈使句。
  const ADVICE = ['应该先', '建议你', '推荐', '最好先', '不要借', '一定要买'];
  const texts = Object.values(COACH).map((v) => (typeof v === 'function' ? v(3) : String(v)));
  for (const t of texts) {
    for (const a of ADVICE) {
      assert.ok(!t.includes(a), `「现在做什么」里出现了给建议的话：${t}`);
    }
  }
});

test('两套锚点各司其职，而且互不误伤', () => {
  // data-tour       固定的十几个，有对照表，上面两条 grep 测试逐个对
  // data-tour-card  按决策数量长出来的，对不上表 —— 所以用另一个属性名，
  //                 混在一起会让「死锚点」那条测试永远红
  assert.equal(anchorSelector('board'), '[data-tour="board"]');
  assert.equal(cardSelector(2), '[data-tour-card="2"]');
  assert.match(readFileSync('web/wizard/Wizard.tsx', 'utf8'), /data-tour-card=\{/);
  assert.equal(anchorsInSource().has('card'), false, 'data-tour-card 被 data-tour 的扫描误收了');
});

test('引导收尾会介绍「现在做什么」—— 否则学生走完就再也找不到它', () => {
  const ids = TOUR_STEPS.map((s) => s.id);
  assert.ok(ids.includes('coach'), '引导里没有一步介绍常驻的指引面板');
  // 它应当在最后几步：先教会怎么用，再说「以后忘了看哪儿」
  assert.ok(ids.indexOf('coach') >= ids.length - 3);
});
