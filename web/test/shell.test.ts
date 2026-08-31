// 外壳：开局那一次探测该给哪一屏，以及样式表本身的语法
//
// 两条都是**交付之后使用者一打开就撞上**的问题，而 `ci.sh` 当时全绿。
// 它们的共同点：错在「构建/运行都不报错，只是行为不对」这一格里。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { modeAfterProbe, type Probe } from '../net/client.ts';

// ============================================================================
// ① `?host=1` 必须永远给讲师登录
// ============================================================================
//
// 真 bug：`npm run serve` 起来时服务器上一个房间都没有（房间是讲师登录之后建的），
// `/api/room` 于是答 404。原来的写法把 404 当成「没有服务端」直接掉回单机热座，
// 连 `?host` 都不看 —— Alice 老师照着启动横幅打开 `http://…:8080/?host=1`，
// 看到的是**单机热座的开局设置页**。要建房得先登录，要登录得先有房：一个死结。
//
// 判据抽成纯函数就是为了这张表：原来那段逻辑埋在 `useEffect` 里，
// 只有真起一台服务器加一个浏览器才碰得到。

const ROOM: Probe = { kind: 'room', seats: [] };
const NO_ROOM: Probe = { kind: 'noRoom' };
const NO_SERVER: Probe = { kind: 'noServer' };

test('★ 网址上写着 ?host 就一定给讲师登录 —— 哪怕一个房间都还没建', () => {
  assert.equal(modeAfterProbe(NO_ROOM, true), 'join', '这一格错过一次：老师看到的是单机热座');
  assert.equal(modeAfterProbe(ROOM, true), 'join');
});

test('★ 连不上服务端时，?host 仍然给讲师登录 —— 给他单机页只会让他以为服务没起', () => {
  assert.equal(modeAfterProbe(NO_SERVER, true), 'join');
});

test('没有 ?host 时：有服务端就进场页（有没有房间都算），真连不上才是单机热座', () => {
  assert.equal(modeAfterProbe(ROOM, false), 'join');
  assert.equal(modeAfterProbe(NO_ROOM, false), 'join', '404 是「还没建房」，不是「没有服务端」');
  assert.equal(modeAfterProbe(NO_SERVER, false), 'offline', '`npm run dev` 直接开页面是正常路径');
});

// ============================================================================
// ② 样式表里不许有「没有选择器的花括号」
// ============================================================================

const CSS = readFileSync(fileURLToPath(new URL('../styles.css', import.meta.url)), 'utf8');

/** 抹掉注释和字符串，剩下的才好按花括号切 */
function bare(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''");
}

test('★ 每个 { 前面都要有选择器 —— 掉了选择器的声明块，构建只警告不报错', () => {
  // 真 bug：前端重做时删掉了 M4 那个验证 spike 的页面，`.spike-text` / `.spike-surface`
  // 两个选择器跟着走了，**声明留在原地**。于是 `vite build` 每次都吐两条
  // css-syntax-error 警告，而**构建照样成功、退出码照样是 0** ——
  // 那两条警告在输出里躺了好几轮没人管。
  //
  // 判据是「花括号前面那一段有没有东西」，不是「有没有 .spike-」：
  // 后者只挡住这一次，前者挡住这一类。
  const src = bare(CSS);
  const bad: string[] = [];
  let cursor = 0;
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '{') {
      if (depth === 0) {
        const selector = src.slice(cursor, i).trim();
        if (selector === '') bad.push(`第 ${src.slice(0, i).split('\n').length} 行`);
      }
      depth += 1;
    } else if (c === '}') {
      depth = Math.max(0, depth - 1);
      if (depth === 0) cursor = i + 1;
    }
  }
  assert.deepEqual(bad, [], '这些花括号前面没有选择器 —— 多半是删规则时只删了选择器那一行');
});

test('花括号是配平的 —— 多一个少一个都会让后面所有规则静默失效', () => {
  const src = bare(CSS);
  let depth = 0;
  for (const c of src) {
    if (c === '{') depth += 1;
    else if (c === '}') depth -= 1;
    assert.ok(depth >= 0, '出现了多余的 }');
  }
  assert.equal(depth, 0, `少了 ${depth} 个 }`);
});

// ============================================================================
// ③ 讲师控台必须有一条不占席位的路
// ============================================================================
//
// 真机上撞出来的：老师建完房停在那一屏，学生停在「等讲师放行」，
// 而屏幕上**根本没有任何地方能同意**。默认配置就是审批入队开着的，
// 所以这是每节课的第一步 —— 而它当时是断的。
//
// 判据用「控台需要什么」而不是「按钮在不在」：只要它只吃 RoomInfo，
// 就一定能靠轮询 `/api/room` 拿到，也就一定不需要 seatToken。

test('★ 讲师控台只吃 RoomInfo —— 所以它不需要席位令牌', async () => {
  const src = readFileSync(fileURLToPath(new URL('../net/Host.tsx', import.meta.url)), 'utf8');
  assert.ok(src.includes('export function HostConsole'), '控台要有一个独立入口组件');
  // 它靠轮询公开的房间状态活着，不碰 SSE（SSE 要 seatToken，那就又得占席位了）
  assert.ok(src.includes('fetchRoomInfo'), '控台该轮询 /api/room');
  assert.ok(!src.includes('openStream'), '控台一旦接 SSE 就又需要席位令牌了');
});

// 「建房那一屏有没有进控台的入口」这一条不在这里 ——
// 源码里搜一个变量名太弱（改个名就绕过去了）。它落在 `tools/render-smoke.mjs`：
// **把那一屏真渲出来，在 HTML 里找那个按钮的文案**。
