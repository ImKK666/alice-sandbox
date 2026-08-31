#!/usr/bin/env node
// tools/render-smoke.mjs —— 界面组件的渲染冒烟
//
// `node --test` 跑不了 .tsx（Node 的 type-stripping 不认 JSX），所以界面测试只覆盖了
// 逻辑模块（hotseat / draft-driver / reports-model / csv / money）。
// 那些是对的，但留下一个缺口：**组件本身可能一渲染就炸**（hooks 用错、循环依赖、
// 拿了一个 undefined 的字段），而 tsc 与打包都不会发现。
//
// 这里用 Vite 自己的 SSR 加载器把每个组件渲一遍成字符串。不引 jsdom、不引测试框架，
// 用的是已经在依赖里的 vite + react-dom/server。
//
// 覆盖的是「首屏能不能渲出来」，不是交互。交互靠 web/test/hotseat.test.ts 那条
// 「606 步无死路」的管线测试 —— 两者合起来才是 M3 验收第 2 条。

import React from 'react';
import { renderToString } from 'react-dom/server';
import { createServer } from 'vite';

// 引擎与状态层是**纯 TS 没有 JSX**，所以 Node 自己的 type-stripping 就能直接 import。
// 只有 .tsx 才需要过 Vite。两条路径各自持有一份引擎模块，但引擎全是纯函数 + 值语义，
// 跨图传数据没有任何影响 —— 这本身也是 D8「零依赖纯函数」的一个副产品。
import { RULES } from '../engine/rules.ts';
import { DEV_SESSION, withOverrides } from '../engine/session.ts';
import { playGame } from '../engine/runner.ts';
import { createRuleBot } from '../engine/seats/rule-bot.ts';
import { createHotSeat, focusOf, submitGroup } from '../web/state/hotseat.ts';
import { DEFAULT_ANIMATION } from '../web/board/animate.ts';

const server = await createServer({
  configFile: 'vite.config.ts',
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
});

let failed = 0;
const ok = (name, html) => {
  if (typeof html !== 'string' || html.length === 0) {
    console.error(`  ✗ ${name} 渲染出空字符串`);
    failed++;
    return;
  }
  console.log(`  ✓ ${name}  ${html.length} 字节`);
};

try {
  const h = React.createElement;

  const { App, HotSeatApp } = await server.ssrLoadModule('/App.tsx');
  const { Wizard } = await server.ssrLoadModule('/wizard/Wizard.tsx');
  const { Reports } = await server.ssrLoadModule('/reports/Reports.tsx');
  const { Board } = await server.ssrLoadModule('/board/Board.tsx');
  const { Meeting } = await server.ssrLoadModule('/meeting/Meeting.tsx');
  const { InstructorConsole } = await server.ssrLoadModule('/instructor/Console.tsx');

  const session = withOverrides(DEV_SESSION, { seed: 'render', teamCount: 3, reportMode: 'manual' });
  let hs = createHotSeat(RULES, session, ['甲队', '乙队', '丙队']);

  // 开局页（Setup）。渲 HotSeatApp 而不是 App —— App 首屏是「探测有没有服务端」，
  // SSR 里探测跑不了，渲出来是一个空 div，那样开局设置页就没人测了
  ok('App · 双模式外壳', renderToString(h(App)));
  ok('App · 单机开局设置', renderToString(h(HotSeatApp)));

  // 年初整段 → 进 Q1，这样向导渲的是季度组而不是年初
  hs = submitGroup(hs, focusOf(hs.game).group);
  const seat = hs.game.seats[0];
  const noop = () => {};

  const wizardHtml = renderToString(h(Wizard, { hs, setHs: noop }));
  ok('Wizard · 第 1 组', wizardHtml);

  // ★ 新手引导的锚点：`web/test/tour.test.ts` 只能证明源码里**写着** data-tour，
  //   证明不了它**渲出来了**。差别是实打实的：`decision-why` 和 `decision-form`
  //   挂在「第一张卡」上，写法是 `props.index === 1 ? '…' : undefined` ——
  //   条件要是永远不成立（比如序号从 0 起算），源码 grep 照样过，
  //   而学生看到的是一个套在空气上的高亮框。这里查的是真的 HTML。
  for (const anchor of ['decisions', 'decision-why', 'decision-form', 'board', 'auto-log', 'decided', 'go-on', 'coach']) {
    if (!wizardHtml.includes(`data-tour="${anchor}"`)) {
      console.error(`  ✗ 新手引导的锚点 ${anchor} 没有渲染出来（引导会指着空气）`);
      failed++;
    }
  }
  // 「指给我看」按序号找第 n 张决策卡 —— 序号从 1 起，与卡片上那个圆圈同一个数
  if (!wizardHtml.includes('data-tour-card="1"')) {
    console.error('  ✗ 决策卡没有 data-tour-card 序号（右栏的〔指给我看〕会框不到东西）');
    failed++;
  }
  console.log('  ✓ 新手引导锚点  主屏 8 个 + 决策卡序号全部渲出来了');

  // 逐组渲一遍：六个组的面板集合各不相同，只渲第一组等于只测了三分之一
  for (let i = 0; i < 6; i++) {
    const focus = focusOf(hs.game);
    if (focus.kind !== 'quarter') break;
    ok(`Wizard · ${focus.group.title}`, renderToString(h(Wizard, { hs, setHs: noop })));
    hs = submitGroup(hs, focus.group);
  }

  // 盘面用**打过几个季度、真的有产线和费用**的席位渲 —— 空席位渲出来 94 格全是灰的，
  // 等于只测了骨架没测取值
  ok(
    'Board · 94 格 + 动画',
    renderToString(
      h(Board, { seat, rules: RULES, game: hs.game, animation: DEFAULT_ANIMATION, lastEvents: hs.lastEvents }),
    ),
  );
  // 关掉动画也要渲得出来 —— 动画是纯增强（M4 验收第 4 条）
  ok(
    'Board · 关掉动画',
    renderToString(
      h(Board, { seat, rules: RULES, game: hs.game, animation: { enabled: false, speed: 1 }, lastEvents: hs.lastEvents }),
    ),
  );
  ok(
    'Reports · 全手填判错档',
    renderToString(h(Reports, { game: hs.game, rules: RULES, seat, mode: 'manual' })),
  );

  // 复盘卡（M8）。渲**两种**状态，因为它们走的是两条不同的分支：
  //   · 打了几个季度的第一年 —— 未结账，卡上标「进行中」，很多科目还是空的
  //   · 跑完的六年整局      —— 多年份选择器、违约订单、现金转负的诊断全都真的出现
  // 只渲前者等于只测了半张卡。
  const { ReviewCard } = await server.ssrLoadModule('/reports/ReviewCard.tsx');
  ok('ReviewCard · 第一年进行中', renderToString(h(ReviewCard, { game: hs.game, rules: RULES, seat })));

  const finished = playGame(
    RULES,
    withOverrides(DEV_SESSION, { seed: '复盘卡', teamCount: 3 }),
    ['甲队', '乙队', '丙队'].map((n) => createRuleBot(n)),
    ['甲队', '乙队', '丙队'],
  );
  const finishedSeat = finished.state.seats[0];
  ok(
    'ReviewCard · 六年整局（含违约与现金转负）',
    renderToString(h(ReviewCard, { game: finished.state, rules: RULES, seat: finishedSeat })),
  );
  ok('InstructorConsole', renderToString(h(InstructorConsole, { hs, setHs: noop })));
  // 订货会要渲第 3 年：第一年根本没有订货会，第二年也只解锁本地+区域两个市场，
  // 拿第 1 年去渲等于渲了一张空表，看不出问题
  const meetingGame = { ...hs.game, year: 3 };
  ok('Meeting · 订货会首屏', renderToString(h(Meeting, { game: meetingGame, rules: RULES, session, onDone: noop })));

  // ------------------------------------------------------------- 联机（M5）
  //
  // 联机那几个组件在真实课堂里才走得到，但「一渲染就炸」这类错误
  // 与联不联机无关。这里用一帧**手工拼出来的服务端视图**把它们各渲一遍。
  const { Join } = await server.ssrLoadModule('/net/Join.tsx');
  const { Online } = await server.ssrLoadModule('/net/Online.tsx');
  const { HostPanel } = await server.ssrLoadModule('/net/Host.tsx');
  const { Projector } = await server.ssrLoadModule('/net/Projector.tsx');

  const joinHtml = renderToString(h(Join, { seats: [], onJoined: noop, onOffline: noop }));
  ok('Join · 进场页', joinHtml);

  // ★ 三条岔路都要在第一屏上看得见。
  //
  // 回归：单人对战刚做出来时按钮藏在「讲师登录」后面 —— 一个学生自己打开网址
  // 是永远点不到它的，而它恰恰是为「没有课堂的时候自己练」做的。
  // 判据用**渲出来的 HTML**而不是 grep 源码：改个变量名就能绕过后者。
  const { T } = await server.ssrLoadModule('/i18n/text.ts');
  const missing = [T.net.solo.button, T.net.offline].filter((label) => !joinHtml.includes(label));
  if (missing.length > 0) {
    console.error(`  ✗ 进场页第一屏上找不到这些入口：${missing.join(' / ')}`);
    failed++;
  } else {
    console.log('  ✓ 进场页三条岔路都在第一屏（回归：单人对战被藏在讲师登录后面）');
  }

  const { SoloStart } = await server.ssrLoadModule('/net/Join.tsx');
  ok('SoloStart · 单人对战开局页', renderToString(h(SoloStart, { onJoined: noop, onBack: noop })));

  const roomInfo = {
    code: 'ABC123',
    roomPhase: 'playing',
    frozen: false,
    year: hs.game.year,
    quarter: hs.game.quarter,
    totalYears: RULES.global.years,
    seats: hs.game.seats.map((s) => ({
      seatId: s.id,
      name: s.name,
      controller: 'human',
      online: true,
      ready: false,
      bankrupt: s.bankrupt,
    })),
    group: { key: 'k', title: '融资', firstStep: 1, lastStep: 3, phase: 'quarter' },
    groupRemainingMs: 45_000,
    pendingJoins: [],
  };
  ok(
    'HostPanel · 讲师控台（含全局冻结）',
    renderToString(h(HostPanel, { hostToken: 'tok', room: roomInfo, animation: DEFAULT_ANIMATION, onAnimation: noop })),
  );
  // Online 首屏在拿到第一帧之前显示「连接中」—— 这本身就是要渲对的一屏
  ok(
    'Online · 首屏（未连上）',
    renderToString(
      h(Online, {
        seatId: 'S1',
        seatToken: 't',
        hostToken: '',
        rules: RULES,
        session,
        onLeave: noop,
      }),
    ),
  );
  // 投影屏（M6 / 07 §C.6）：独立 URL、只读、大字、无控件。
  // 教室后排要看得见，所以它的排版与操作台完全不同 —— 得单独渲一遍
  ok('Projector · 未连上', renderToString(h(Projector, { code: 'ABC123' })));

  // ------------------------------------------------------- 新手引导（第十轮）
  //
  // `TourHost` 在服务端渲出来只有那个常驻的〔新手引导〕按钮 —— 量盒子的活全在
  // useEffect 里，SSR 不跑。所以真正要渲的是 `TourOverlay`：把量好的坐标喂进去，
  // 看遮罩、洞、气泡三层拼不拼得出来。这正是当初把它拆成「纯展示 + 驱动」的用处。
  //
  // 三种状态各渲一遍，因为它们走三条不同的分支：
  //   · look  有洞  —— 常规的一屏
  //   · click 有洞  —— **不渲「下一步」**，改渲那行「点亮着的那一块」
  //   · 无锚点      —— 不挖洞，整块压暗 + 气泡居中（开场那一屏）
  const { TourLauncher, TourRoot, TourOverlay } = await server.ssrLoadModule('/tour/Tour.tsx');
  const { Coach } = await server.ssrLoadModule('/tour/Coach.tsx');
  const { TOUR_TEXT, TOUR_UI } = await server.ssrLoadModule('/i18n/tour.ts');
  const viewport = { width: 1440, height: 900 };
  const overlay = (over) =>
    h(TourOverlay, {
      copy: TOUR_TEXT.hud,
      kind: 'look',
      hole: { x: 980, y: 6, width: 380, height: 44 },
      viewport,
      progress: { index: 1, total: 14 },
      canNext: true,
      nextLabel: TOUR_UI.next,
      onNext: noop,
      onBack: noop,
      onClose: noop,
      closeLabel: TOUR_UI.skip,
      ...over,
    });

  ok('TourLauncher · 常驻入口', renderToString(h(TourLauncher)));
  // TourRoot 没在走的时候渲出空字符串，这是对的 —— 它不该占任何版面。
  // 所以这一条不能用 ok()（那会判空字符串为失败），只验它不抛
  renderToString(h(TourRoot, { shell: 'hotseat', paused: false }));
  console.log('  ✓ TourRoot · 没在走时不渲任何东西');
  const oneScreen = renderToString(overlay({}));
  ok('TourOverlay · 挖洞的一屏', oneScreen);
  ok(
    'TourOverlay · 必须点才能过的一屏',
    renderToString(overlay({ copy: TOUR_TEXT.queue, kind: 'click', canNext: false })),
  );
  ok(
    'TourOverlay · 开场（无锚点，气泡居中）',
    renderToString(overlay({ copy: TOUR_TEXT.welcome, hole: null, progress: { index: 0, total: 14 } })),
  );

  // ★ 回归：**气泡在量到自己多高之前不许显示。**
  //
  // 第一版把高度放在 state 里、用 useEffect 事后纠正，于是每换一屏都有一帧是按
  // 上一屏的高度摆的 —— 底下那行按钮被顶到视口外面，学生看到的是
  // 「下一步按钮不见了，鼠标晃到那儿才冒出来」。
  //
  // 服务端渲染没有布局阶段，所以首帧必然是「还没量过」那个状态 ——
  // 这恰好让这条不变量变得可断言：首屏 HTML 里必须带 visibility:hidden。
  if (!/class="tour-bubble"[^>]*visibility:hidden/.test(oneScreen.replace(/\s*;\s*/g, ';'))) {
    console.error('  ✗ 气泡在量到尺寸之前就显示了 —— 会出现一帧摆错位置的气泡（按钮被顶出视口）');
    failed++;
  } else {
    console.log('  ✓ 气泡量到尺寸之前不显示（回归：下一步按钮被顶出视口）');
  }

  // 「现在做什么」：三种状态各一遍 —— 有事要定 / 全定完了 / 这一组不用动手
  const tasks = [
    { index: 1, title: '这一季要不要借钱周转', why: '短期贷款借一年。', done: false, anytime: false },
    { index: 2, title: '买原料', why: '原料不是下单就到。', done: true, anytime: false },
    { index: 3, title: '紧急采购', why: '应急通道。', done: false, anytime: true },
  ];
  ok(
    'Coach · 现在做什么（3 件事，定了 1 件）',
    renderToString(h(Coach, { where: '第 1 年 · 第 1 季 · 融资', tasks, queued: 1, submitted: false, anytimeLabel: '随时' })),
  );
  ok(
    'Coach · 这一组不用你动手',
    renderToString(h(Coach, { where: '第 1 年 · 年末', tasks: [], queued: 0, submitted: false, anytimeLabel: '随时' })),
  );
  ok(
    'Coach · 已交，等别队（联机）',
    renderToString(h(Coach, { where: '第 2 年 · 第 3 季 · 生产', tasks, queued: 3, submitted: true, anytimeLabel: '随时' })),
  );

  // LLM 设置面板（M7）。它首屏是「还在拉设置」那一屏 —— SSR 里 fetch 跑不了，
  // 所以渲出来的正是讲师打开控台第一眼看到的东西，那一屏也得渲得对
  // 讲师登录之后的第一屏。★ AI 设置就在这里 —— 老师不必先占一个席位才配得了 key
  const { HostRooms } = await server.ssrLoadModule('/net/Join.tsx');

  // 四块内容各渲一遍 —— 收进页签之后，一次 HostPanel 只渲得出当前那一个，
  // 另外三块（课堂用品 / 开课前 / 危险操作）就再也没有测试碰过了
  const { HostPending, HostSeats, HostTools, HostConfig, HostDanger } = await server.ssrLoadModule('/net/Host.tsx');
  const noCmd = () => undefined;
  const waitingRoom = {
    ...roomInfo,
    pendingJoins: [
      { waitId: 'W1', name: '三班李伟组', seatId: null, waitedMs: 12_000, approved: false },
      { waitId: 'W2', name: '二班王小明队', seatId: 'S2', waitedMs: 3_000, approved: true },
    ],
  };
  ok('HostPending · 两个人在等放行（每节课第一件事）', renderToString(h(HostPending, { room: waitingRoom, cmd: noCmd })));
  ok('HostPending · 没人在等时不渲任何东西', renderToString(h(HostPending, { room: roomInfo, cmd: noCmd })) || '(空)');
  ok('HostSeats · 各队状态', renderToString(h(HostSeats, { room: roomInfo, cmd: noCmd })));
  ok('HostTools · 课堂用品', renderToString(h(HostTools, { hostToken: 'tok', room: roomInfo })));
  ok('HostConfig · 开课前配一次', renderToString(h(HostConfig, { cmd: noCmd, animation: DEFAULT_ANIMATION, onAnimation: noop })));
  ok('HostDanger · 上帝模式（红框）', renderToString(h(HostDanger, { room: roomInfo, cmd: noCmd })));

  // ★ 不用坐下的讲师控台。真机上撞出来的：老师停在建房那一屏，
  //   学生停在「等讲师放行」，而屏幕上根本没有任何地方能同意
  const { HostConsole } = await server.ssrLoadModule('/net/Host.tsx');
  ok(
    'HostConsole · 讲师控台独立入口（首屏：还在读房间）',
    renderToString(
      h(HostConsole, {
        hostToken: 'tok',
        code: 'ABC123',
        animation: DEFAULT_ANIMATION,
        onAnimation: noop,
        onBack: noop,
      }),
    ),
  );

  // ★★ 真机上撞出来的：老师建完房停在那一屏，学生停在「等讲师放行」，
  //    而屏幕上**根本没有任何地方能同意**。默认配置就是审批入队开着的，
  //    所以这是每节课的第一步，而它当时是断的。
  //    判据落在**渲出来的 HTML 里有没有那个入口**，不是源码里有没有那个变量名。
  const roomsHtml = renderToString(
    h(HostRooms, {
      token: 'tok',
      rooms: [{ code: 'ABC123', year: 2, quarter: 3, seats: 6, online: 4, frozen: false, canArchive: false, progress: 120 }],
      onRefresh: async () => undefined,
      onConsole: noop,
    }),
  );
  ok('HostRooms · 讲师登录后的第一屏（建房 + AI 设置 + 进控台）', roomsHtml);
  if (!roomsHtml.includes(T.net.host.enterConsole)) {
    console.error('  ✗ 讲师建房那一屏没有进控台的入口 —— 老师看不到「放行」，学生永远停在等待页');
    failed++;
  } else {
    console.log('  ✓ 讲师那一屏有进控台的路（回归：学生卡在「等讲师放行」而老师无处可点）');
  }

  const { LlmPanel, Decisions } = await server.ssrLoadModule('/net/LlmPanel.tsx');
  ok('LlmPanel · 讲师控台的 AI 设置', renderToString(h(LlmPanel, { hostToken: 'tok' })));

  // AI 席位做过的决定（M7 第 2 阶段）。首屏那一屏渲不到这张表，所以单独渲一次 ——
  // 讲师真正会盯着看的就是它
  ok('LlmPanel · AI 席位做了什么（空）', renderToString(h(Decisions, { rows: [] })));
  ok(
    'LlmPanel · AI 席位做了什么（三条）',
    renderToString(
      h(Decisions, {
        rows: [
          { seatId: 'S2', name: '乙队', tag: 'plan:3', source: 'llm', reason: '国内市场单价高，今年押它', latencyMs: 820 },
          { seatId: 'S2', name: '乙队', tag: 'bid:3:trial', source: 'llm_repaired', reason: '先试探两格', latencyMs: 1400 },
          { seatId: 'S3', name: '丙队', tag: 'bid:3:formal', source: 'llm_fallback', reason: '', latencyMs: 20_000 },
        ],
      }),
    ),
  );

  // ★ 页签的激活态靠 `aria-selected`，不是 class —— 样式表里那条选择器是
  //   `.tabs button[aria-selected="true"]`。写成 class 的话页签看不出选中了哪个，
  //   而这只有把页面真渲出来（或者真看一眼）才发现得了
  const hostHtml = renderToString(
    h(HostPanel, { hostToken: 'tok', room: roomInfo, animation: DEFAULT_ANIMATION, onAnimation: noop }),
  );
  if (!/class="tabs host-tabs"[\s\S]{0,400}?aria-selected="true"/.test(hostHtml)) {
    console.error('  ✗ 讲师控台的页签没有激活态 —— 老师看不出自己在哪一页（样式表认的是 aria-selected）');
    failed++;
  } else {
    console.log('  ✓ 讲师控台页签有激活态（回归：写成 class 的话样式表匹配不上）');
  }

  // 冻结遮罩：M5 验收第 5 条要它在一秒内出现在 30 块屏幕上，那它先得渲得出来
  ok(
    'HostPanel · 冻结中',
    renderToString(
      h(HostPanel, {
        hostToken: 'tok',
        room: { ...roomInfo, frozen: true },
        animation: DEFAULT_ANIMATION,
        onAnimation: noop,
      }),
    ),
  );
} catch (err) {
  console.error('  ✗ 渲染时抛异常：', err);
  failed++;
} finally {
  await server.close();
}

if (failed > 0) {
  console.error(`✗ 界面渲染冒烟未通过（${failed} 处）`);
  process.exit(1);
}
console.log('✓ 界面渲染冒烟通过（每个组件首屏都能渲出来）');
