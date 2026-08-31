// 差分不变性 —— M7 验收标准第 1 条
//
// 07 号文档的原话：
//
//     对任意两个**仅在其他席位密封信息上不同**的状态 s1、s2，
//     serialize(buildObservation(s1, seat)) === serialize(buildObservation(s2, seat))
//     逐字节相等（这比「检查输出里有没有那个数字」强，能排除通过派生量的间接泄漏）。
//
// `test/redact.test.ts` 已经用**手写**的几组改动验过这条（M2 验收第 6 条）。
// 这个文件是它的属性版，多出来的价值只有一条，但那一条是决定性的：
//
// ---------------------------------------------------------------------------
// ★ 要改的字段不是手写的，是**从席位对象上现取的**
//
//     const keys = Object.keys(seat).filter((k) => !PUBLIC.has(k));
//
// 手写清单的问题在 M4 已经付过一次学费：`selfViewOf` 逐字段抄 `Seat`，
// 加字段时忘了抄，编译期一声不吭。密封这一侧犯同样的错代价更大 ——
// 漏抄只是少显示一个数，**漏遮就是别队的现金裸着**，而且没有任何现象。
//
// 现在的判据反过来了：`Seat` 上每多一个字段，它**默认属于密封信息**，
// 除非有人明确把它写进下面的 `PUBLIC`。加字段而不做决定 → 这条测试红。
//
// ---------------------------------------------------------------------------
// 三件事一起钉住，缺一条这套测试就是自欺
//
//   ① 别队的密封字段改了 → 我这一帧逐字节不变            （不泄漏）
//   ② 别队的公开字段改了 → 我这一帧**必须**变            （遮罩不是「什么都不给」）
//   ③ 自己的字段改了 → 我这一帧**必须**变，除非在 NARROWED 里（窄视图是有意的，不是漏的）
//
// 只有 ① 的话，`redactFor` 返回 `{}` 也能全绿。
//
// ---------------------------------------------------------------------------
// 两个出站口都要验
//
// `viewFor`（真人客户端那一份，含科目流水）与 `redactFor`（机器人 / LLM 适配器
// 那一份）是同一次遮蔽计算的两种形状。M7 只点名了后者，但前者更宽，
// 漏点必然先出现在宽的那一份上，所以两个都过同一条属性。
//
// 状态用两份：开局那一份（很多东西是空的）和 RuleBot 真打两年之后那一份
// （产线、订单、贷款、广告投放表全是满的）。只用开局那份的话，
// 「别队的产线列表」这类字段压根没被扰动过。

import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';

import { STEPS_PER_YEAR } from '../flow.ts';
import { redactFor, viewFor } from '../redact.ts';
import { RULES } from '../rules.ts';
import { playGame } from '../runner.ts';
import { createRuleBot } from '../seats/rule-bot.ts';
import { DEV_SESSION, withOverrides } from '../session.ts';
import { canonicalize } from '../snapshot.ts';
import { createInitialState } from '../state.ts';
import type { GameState, LedgerEvent, Seat } from '../types.ts';

const NAMES = ['甲', '乙', '丙'] as const;
const sealed = withOverrides(DEV_SESSION, { seed: 'diff', teamCount: NAMES.length, disclosure: 'ranksOnly' });
const open = withOverrides(sealed, { disclosure: 'full' });

const VIEWER = 'S1';
const RIVAL = 'S2';

/**
 * 密封档下别队**允许**被看见的字段。
 *
 * 只有这三个：席位号（要能指名道姓地说「第二队」）、队名（记分牌上就写着）、
 * 破没破产（04 §退出机制是公开事件，全班都知道谁出局了）。
 * 别的一律不许影响到我这一帧的任何一个字节 —— 包括派生量。
 */
const PUBLIC: ReadonlySet<string> = new Set(['id', 'name', 'bankrupt']);

/**
 * `Observation` **有意**比 `Seat` 窄，窄掉的就是这四个。
 *
 * 不是漏的，是没有用：前两个由「市场开拓与 ISO 只能第 4 季投、每年每市场 1 期」
 * 这条规则自动限住，机器人的战术层根本不需要看；后两个是结账机制的内部游标。
 * `ClientView`（真人那一份）给的是完整的 `Seat`，所以这一栏只对 `redactFor` 成立。
 *
 * ⚠️ 这张表是**双向**钉死的：少一个（新加的字段没被投影出来）会红，
 *    多一个（这里写了但其实看得见）也会红。
 *
 * 待办（M7 之后再看）：`lossCarryForwardFen` 影响所得税，
 * 让模型看见它做年度规划会更准。不在这一轮改 —— 那是引擎改动。
 */
const NARROWED: ReadonlySet<string> = new Set([
  'marketLastInvestYear',
  'isoLastInvestYear',
  'lossCarryForwardFen',
  'booksClosedYear',
]);

// ============================================================================
// 两份状态
// ============================================================================

function fresh(): GameState {
  return createInitialState(RULES, sealed, [...NAMES]);
}

/** RuleBot 真打两年之后的样子：产线、订单、贷款、投放表都是满的 */
const furnished: GameState = playGame(
  RULES,
  withOverrides(sealed, { devChecks: false }),
  NAMES.map((n) => createRuleBot(n)),
  [...NAMES],
  STEPS_PER_YEAR * 2,
).state;

const STATES: readonly (readonly [string, () => GameState])[] = [
  ['开局', fresh],
  ['打了两年', () => furnished],
];

// ============================================================================
// 扰动 —— 不认识字段类型也能把它改成「另一个值」
// ============================================================================

/**
 * 改别队的字段：可以放开手改。
 *
 * 不需要改成引擎意义上合法的值 —— 这条属性只关心「别队的比特有没有渗过来」，
 * 而遮蔽函数在密封档下压根不读别队的这些字段。真实性由 `redact.test.ts` 那几组
 * 手写的合法改动负责，这里负责的是**覆盖面**。空数组也要塞东西进去：
 * 「别队本来一条产线都没有，忽然有了三条」正是要验的那一类变化。
 */
function perturbAlien(value: unknown, salt: number): unknown {
  if (Array.isArray(value) && value.length === 0) return [{ leaked: salt }];
  return bump(value, salt);
}

/** 保形：不改结构，只把叶子换掉。`strings` 决定动不动字符串 */
function shaped(value: unknown, salt: number, strings: boolean): unknown {
  if (typeof value === 'number') return value + salt + 1;
  if (typeof value === 'boolean') return !value;
  if (typeof value === 'string') return strings ? `${value}~${salt}` : value;
  if (Array.isArray(value)) {
    return value.length === 0 ? value : [shaped(value[0], salt, strings), ...value.slice(1)];
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = { ...(value as Record<string, unknown>) };
    for (const k of Object.keys(out)) out[k] = shaped(out[k], salt, strings);
    return out;
  }
  return value;
}

const bump = (value: unknown, salt: number): unknown => shaped(value, salt, true);

/**
 * 改**自己**的字段：只动数字和布尔，字符串一概不碰。
 *
 * 自己那一份会真的被 `balanceSheet()` 读，而 `Seat` 里的字符串几乎全是规则表的键
 * （`line.type`、`order.product`、`loan.kind`）—— 改成 `'large~7'` 之后
 * `rules.factories['large~7']` 是 undefined，当场抛。
 * 而钱和状态全在数字与布尔上，反向这一侧不缺覆盖。
 */
const bumpNumeric = (value: unknown, salt: number): unknown => shaped(value, salt, false);

function seatOf(state: GameState, id: string): Seat {
  const s = state.seats.find((x) => x.id === id);
  if (s === undefined) throw new Error(`找不到席位 ${id}`);
  return s;
}

function mutate(
  state: GameState,
  id: string,
  keys: readonly string[],
  salt: number,
  how: (v: unknown, salt: number) => unknown,
): GameState {
  const target = seatOf(state, id) as unknown as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const k of keys) patch[k] = how(target[k], salt);
  return { ...state, seats: state.seats.map((s) => (s.id === id ? ({ ...s, ...patch } as Seat) : s)) };
}

/** 席位上所有**密封**字段。从对象上现取，不手写 —— 见文件头 */
const SEALED_KEYS: readonly string[] = Object.keys(seatOf(fresh(), RIVAL)).filter((k) => !PUBLIC.has(k));

// ============================================================================
// ① 不泄漏
// ============================================================================

test('密封字段清单是从 Seat 对象上现取的，且 PUBLIC 之外没有第三类', () => {
  const all = Object.keys(seatOf(fresh(), RIVAL));
  assert.ok(SEALED_KEYS.length >= 20, `只取到 ${SEALED_KEYS.length} 个密封字段，取法多半坏了`);
  assert.deepEqual([...all].sort(), [...SEALED_KEYS, ...PUBLIC].sort());
});

for (const [label, make] of STATES) {
  test(`差分不变性（${label}）：别队任意一组密封字段被改，我的观测逐字节不变`, () => {
    fc.assert(
      fc.property(
        fc.subarray(SEALED_KEYS as string[], { minLength: 1 }),
        fc.integer({ min: 1, max: 9999 }),
        (keys, salt) => {
          const a = make();
          const b = mutate(a, RIVAL, keys, salt, perturbAlien);
          const why = `改了别队的 ${keys.join('/')} 之后我这一帧变了`;
          assert.equal(
            canonicalize(redactFor(VIEWER, a, RULES, sealed)),
            canonicalize(redactFor(VIEWER, b, RULES, sealed)),
            `redactFor：${why}`,
          );
          // 真人那一份更宽（含科目流水），漏点会先出现在它上面
          assert.equal(
            canonicalize(viewFor(VIEWER, a, RULES, sealed)),
            canonicalize(viewFor(VIEWER, b, RULES, sealed)),
            `viewFor：${why}`,
          );
        },
      ),
      { numRuns: 200 },
    );
  });
}

test('差分不变性：别队的科目流水多出几十条，我的视图仍逐字节不变', () => {
  // 流水里带金额和科目，是最直接的一条泄漏通道。
  // `viewFor` 按 seatId 过滤，`redactFor` 干脆不给流水 —— 两条路都要验。
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 1, max: 9999 }), (n, salt) => {
      const a = furnished;
      const mine = a.log.filter((e) => e.seatId === RIVAL);
      const sample = mine[0] ?? a.log[0];
      if (sample === undefined) return;
      const noise: readonly LedgerEvent[] = Array.from({ length: n }, (_, i) => ({
        ...sample,
        seq: 1_000_000 + i,
        seatId: RIVAL,
        amountFen: salt * (i + 1),
      }));
      const b: GameState = { ...a, log: [...a.log, ...noise] };
      assert.equal(canonicalize(viewFor(VIEWER, a, RULES, sealed)), canonicalize(viewFor(VIEWER, b, RULES, sealed)));
      assert.equal(canonicalize(redactFor(VIEWER, a, RULES, sealed)), canonicalize(redactFor(VIEWER, b, RULES, sealed)));
    }),
    { numRuns: 100 },
  );
});

// ============================================================================
// ② 遮罩不是「什么都不给」
// ============================================================================

test('反向：别队的公开字段（队名 / 破产）改了，我这一帧**必须**跟着变', () => {
  for (const key of ['name', 'bankrupt']) {
    const a = fresh();
    const b = mutate(a, RIVAL, [key], 1, bump);
    assert.notEqual(
      canonicalize(redactFor(VIEWER, a, RULES, sealed)),
      canonicalize(redactFor(VIEWER, b, RULES, sealed)),
      `别队的 ${key} 是公开的，改了我却看不出来 —— 记分牌就成了摆设`,
    );
  }
});

test('反向：讲评档（full）下，别队的金额**应该**看得见 —— 否则讲评没得讲', () => {
  const a = fresh();
  const b = mutate(a, RIVAL, ['cashFen'], 500, bump);
  assert.notEqual(
    canonicalize(redactFor(VIEWER, a, RULES, open)),
    canonicalize(redactFor(VIEWER, b, RULES, open)),
  );
});

// ============================================================================
// ③ 窄视图是有意的，不是漏的
// ============================================================================

test('反向：自己的每一个密封字段，要么在 Observation 里看得见，要么在 NARROWED 里', () => {
  const a = furnished;
  const missed: string[] = [];
  const stale: string[] = [];

  for (const key of SEALED_KEYS) {
    const b = mutate(a, VIEWER, [key], 7, bumpNumeric);
    const changedObs =
      canonicalize(redactFor(VIEWER, a, RULES, sealed)) !== canonicalize(redactFor(VIEWER, b, RULES, sealed));
    const changedRaw = canonicalize(seatOf(b, VIEWER)) !== canonicalize(seatOf(a, VIEWER));
    if (!changedRaw) continue; // 保形扰动没能改动它（比如仍然是空数组），这一轮不作数

    if (!changedObs && !NARROWED.has(key)) missed.push(key);
    if (changedObs && NARROWED.has(key)) stale.push(key);
  }

  assert.deepEqual(
    missed,
    [],
    `这些字段在 Observation 里看不见，又没登记进 NARROWED —— 是漏投影还是有意省掉？两者都要写下来`,
  );
  assert.deepEqual(stale, [], 'NARROWED 里这些字段其实看得见，清单该删了');
});

test('反向：真人那一份（ClientView）里，自己的每一个字段都看得见 —— 它给的是完整的 Seat', () => {
  const a = furnished;
  for (const key of SEALED_KEYS) {
    const b = mutate(a, VIEWER, [key], 7, bumpNumeric);
    if (canonicalize(seatOf(b, VIEWER)) === canonicalize(seatOf(a, VIEWER))) continue;
    assert.notEqual(
      canonicalize(viewFor(VIEWER, a, RULES, sealed)),
      canonicalize(viewFor(VIEWER, b, RULES, sealed)),
      `自己的 ${key} 改了，界面却拿不到 —— M4 丢掉 LedgerEvent.subject 就是这么丢的`,
    );
  }
});
