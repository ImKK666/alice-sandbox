// 向导面板覆盖 —— M3 验收第 2 条的另一半
//
// 「六年 24 季 606 步全部可通过界面操作完成，**无死路**」有两种坏法：
//   ① 流程推不动 —— hotseat.test.ts 已经逐组断言过光标必须前进
//   ② 流程推得动，但某个决策步**界面上根本没有入口** —— 玩家永远做不成那件事
//
// ② 在界面上是看不见的：玩家只会觉得「这局怎么不能建线」，而不会知道是少了一个面板。
// 所以这里拿 steps/*.ts 的 meta 逐条比对面板登记表。
//
// 登记表在 registry.ts（纯 TS）而不是 panels.tsx —— 后者含 JSX，Node 跑不了。
// panels.tsx 那边用 `{ [K in PanelKey]: Panel }` 做编译期约束，多一个少一个都是类型错误，
// 所以「登记表 ≠ 实现」这条缝在编译期就焊死了。

import test from 'node:test';
import assert from 'node:assert/strict';

import type { Rate } from '../../engine/money.ts';
import { RULES, type Rules } from '../../engine/rules.ts';
import { ALL_STEPS, QUARTER, YEAR_END, YEAR_START } from '../../engine/steps/index.ts';
import type { StepMeta } from '../../engine/steps/kit.ts';
import { MEETING_STEPS, PANEL_KEYS } from '../wizard/registry.ts';
import { GUIDE, guideOf, isDecision } from '../i18n/guide.ts';
import { T } from '../i18n/text.ts';
import { TERMS } from '../i18n/terms.ts';
import { TOUR_TEXT, TOUR_UI } from '../i18n/tour.ts';

type Entry = { readonly phase: string; readonly meta: StepMeta };

const ALL: readonly Entry[] = [
  ...YEAR_START.map((m) => ({ phase: 'yearStart', meta: m.meta })),
  ...QUARTER.map((m) => ({ phase: 'quarter', meta: m.meta })),
  ...YEAR_END.map((m) => ({ phase: 'yearEnd', meta: m.meta })),
];

const covered = new Set<string>([...PANEL_KEYS, ...MEETING_STEPS]);

test('每个玩家决策步都有界面入口', () => {
  const missing: string[] = [];
  for (const e of ALL) {
    if (e.meta.auto) continue; // 自动步由引擎执行，界面只播报
    if (e.meta.actions.length === 0) continue; // 纯展示步
    const key = `${e.phase}:${e.meta.step}`;
    if (!covered.has(key)) missing.push(`${key}「${e.meta.name}」`);
  }
  assert.deepEqual(missing, [], `这些决策步在界面上没有入口：${missing.join('、')}`);
});

test('登记表里没有指向不存在的步', () => {
  const real = new Set(ALL.map((e) => `${e.phase}:${e.meta.step}`));
  for (const key of covered) {
    assert.ok(real.has(key), `登记表里的 ${key} 在 steps/ 里不存在`);
  }
});

test('登记表里的每一项都确实接受动作', () => {
  // 给一个不接受任何动作的步配面板 = 玩家点了没反应
  for (const key of PANEL_KEYS) {
    const [phase, step] = key.split(':');
    const e = ALL.find((x) => x.phase === phase && String(x.meta.step) === step);
    assert.ok(e !== undefined, `${key} 找不到对应的步`);
    assert.ok(e.meta.actions.length > 0, `${key}「${e.meta.name}」不接受任何动作，不该有面板`);
  }
});

test('四条「随时进行」的应急通道全部有入口（D6 的抽屉）', () => {
  // 第 9 紧急采购 / 17 出售库存 / 18 厂房贴现 / 19 应收款贴现。
  // 这四步同时也是 D10 点名「最容易被利用的口子」，界面上少一个，
  // 破产三级台阶的第一级就少一条路
  for (const step of [9, 17, 18, 19]) {
    assert.ok(covered.has(`quarter:${step}`), `第 ${step} 步「随时进行」没有界面入口`);
  }
});

test('年初第 3、4 步归订货会流程，不走普通面板', () => {
  // 广告表要在密封的幕布后面填、订单是蛇形轮次制选出来的 —— 都不是普通表单
  assert.ok(!PANEL_KEYS.includes('yearStart:3' as never));
  assert.ok(!PANEL_KEYS.includes('yearStart:4' as never));
  assert.ok(covered.has('yearStart:3'));
  assert.ok(covered.has('yearStart:4'));
});

test('年末 5 步全自动，一个面板都不该有', () => {
  for (const e of ALL) {
    if (e.phase !== 'yearEnd') continue;
    assert.ok(!PANEL_KEYS.includes(`yearEnd:${e.meta.step}` as never), `年末第 ${e.meta.step} 步不该有面板`);
  }
});

// ---------------------------------------------------------------------------
// 每一步都必须有「人话」
// ---------------------------------------------------------------------------
//
// 使用者看完第一版界面之后问的那句「这个前端是给谁看的」，根子在这里：
// 屏幕上说的是引擎的话（步号、`02-核心玩法.md §3.1`、`（D4）`）。
// `guide.ts` 是那句话的解药，而**漏掉一条就等于界面上有一块地方在说引擎的话** ——
// 那种缺失在界面上看起来只是「这张卡的说明短了点」，没人会发现。

test('每一个流程步都有一条人话 —— 决策步给标题和后果，自动步给一句播报', () => {
  const missing: string[] = [];
  const wrongKind: string[] = [];
  for (const s of ALL_STEPS) {
    const g = guideOf(s.meta.phase, s.meta.step);
    if (g === undefined) {
      missing.push(`${s.meta.phase}:${s.meta.step} ${s.meta.name}`);
      continue;
    }
    // 「玩家要动手吗」有两个来源，缺一不可：
    //   · 有面板 —— 界面上有输入框（含 quarter:4 这种 auto 但要确认金额的步）
    //   · meta.auto === false —— 引擎说这一步等玩家（含 yearStart:3 广告投放，
    //     它没有普通面板，因为整段流程由订货会那一屏承担）
    // 两者取或。少考虑一边，这条测试就会把对的东西判成错的
    const hasPanel = PANEL_KEYS.includes(`${s.meta.phase}:${s.meta.step}` as (typeof PANEL_KEYS)[number]);
    const playerActs = hasPanel || !s.meta.auto;
    if (playerActs !== isDecision(g)) {
      wrongKind.push(
        `${s.meta.phase}:${s.meta.step} ${s.meta.name}（要玩家动手=${playerActs}，写成了${isDecision(g) ? '决策' : '播报'}）`,
      );
    }
  }
  assert.deepEqual(missing, [], `这些步在界面上还在说引擎的话：\n  ${missing.join('\n  ')}`);
  assert.deepEqual(wrongKind, [], `人话的种类和面板对不上：\n  ${wrongKind.join('\n  ')}`);
});

test('人话里不许出现文档引用、决策记录编号或步号 —— 那正是要清掉的东西', () => {
  // 规则依据没有被删，它移到了每张卡的「为什么」折叠里（读的是 meta.doc / meta.source）。
  // 这条守的是：**别再漂回正文里来。**
  const banned = [/\.md/, /§/, /（D\d/, /\(D\d/, /\bS\d{3}\b/, /第 \d+ 步/];
  const bad: string[] = [];
  for (const [key, g] of Object.entries(GUIDE)) {
    // ★ 展开的「详细规则」也算人话 —— 它原来点开是 `02-核心玩法.md §五 · S030`，
    //   使用者说「点开又是给你看的，不是给玩家学员看的了」。这条守的就是别漂回去
    const text = isDecision(g) ? `${g.title} ${g.why} ${g.detail(RULES)}` : g.did;
    for (const re of banned) {
      if (re.test(text)) bad.push(`${key}：命中 ${String(re)}`);
    }
  }
  assert.deepEqual(bad, [], `人话里混进了开发者的话：\n  ${bad.join('\n  ')}`);
});

// ---------------------------------------------------------------------------
// 详细规则：说这条规则怎么算，而且数字必须来自规则表
// ---------------------------------------------------------------------------

/**
 * 把规则表里所有**数字**换掉，字符串和布尔量原样保留。
 *
 * 只动数字，是为了让下面那条测试测的确实是「数字有没有从配置里取」——
 * 顺手把标签也改掉的话，只印了产线名的说明也会「通过」。
 */
function scrambleNumbers<T>(node: T): T {
  if (typeof node === 'number') return (node * 3 + 1) as unknown as T;
  if (Array.isArray(node)) return node.map(scrambleNumbers) as unknown as T;
  if (node !== null && typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    // 利率是 {num, den}，得整体换成一个**不等值**的分数：×3/×2 保证约分后不同
    if (Object.keys(obj).length === 2 && typeof obj.num === 'number' && typeof obj.den === 'number') {
      return { num: obj.num * 2 + 1, den: obj.den * 2 } as unknown as T;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) out[k] = scrambleNumbers(v);
    return out as T;
  }
  return node;
}

test('每一个决策步都有「详细规则」，而且真的说了点什么', () => {
  const missing: string[] = [];
  for (const s of ALL_STEPS) {
    const g = guideOf(s.meta.phase, s.meta.step);
    if (g === undefined || !isDecision(g)) continue;
    const text = g.detail(RULES);
    if (text.trim().length < 60) missing.push(`${s.meta.phase}:${s.meta.step} ${s.meta.name}（太短）`);
    // 每行以「· 」起头，`.detail` 那条 CSS 靠 pre-line 分行
    if (!text.startsWith('· ')) missing.push(`${s.meta.phase}:${s.meta.step}（不是逐条的）`);
  }
  assert.deepEqual(missing, [], `这些步的详细规则没写好：\n  ${missing.join('\n  ')}`);
});

test('详细规则会跟着规则表变（粗筛：整段一个数都不引用的直接抓出来）', () => {
  const alt = scrambleNumbers(RULES);
  const frozen: string[] = [];
  for (const s of ALL_STEPS) {
    const g = guideOf(s.meta.phase, s.meta.step);
    if (g === undefined || !isDecision(g)) continue;
    const real = g.detail(RULES);
    if (!/\d/.test(real)) continue; // 纯文字的说明没有数可对，跳过
    if (g.detail(alt) === real) frozen.push(`${s.meta.phase}:${s.meta.step} ${s.meta.name}`);
  }
  assert.deepEqual(frozen, [], `这些步的详细规则一个配置里的数都没引用：\n  ${frozen.join('\n  ')}`);
});

/**
 * ★ 逐条指名：每一步点一个**这一步非说不可的数**，只改那一个，文字必须跟着变。
 *
 * 上面那条粗筛不够 —— 一段里只要还有别的数是活的，整段就"变了"，
 * 于是把利率写死成「年息 5%」照样能过。**这是这条测试自己被注入假违规抓出来的。**
 *
 * 写死的代价是实打实的：讲师控台把起借额从 10W 改成 1W，卡上那行字还写着 10W，
 * **并且不会报错** —— 学生照着算，算完发现对不上账。
 */
const RATE: Rate = { num: 2, den: 7 };
const ODD_FEN = 12_345;
const ODD_N = 7;

const NAMED: readonly { readonly key: string; readonly what: string; readonly patch: (r: Rules) => Rules }[] = [
  { key: 'yearStart:3', what: '广告解锁年份', patch: (r) => ({ ...r, markets: { ...r.markets, local: { ...r.markets.local, adUnlockYear: ODD_N } } }) },
  { key: 'yearStart:8', what: '长贷利率', patch: (r) => ({ ...r, loans: { ...r.loans, longTermRate: RATE } }) },
  { key: 'quarter:3', what: '短贷利率', patch: (r) => ({ ...r, loans: { ...r.loans, shortTermRate: RATE } }) },
  { key: 'quarter:5', what: '原料提前期', patch: (r) => ({ ...r, materials: { ...r.materials, R1: { ...r.materials.R1, leadTimeQuarters: ODD_N } } }) },
  { key: 'quarter:6', what: '厂房买价', patch: (r) => ({ ...r, factories: { ...r.factories, large: { ...r.factories.large, buyPriceFen: ODD_FEN } } }) },
  { key: 'quarter:8', what: '自动线购置费', patch: (r) => ({ ...r, lines: { ...r.lines, automatic: { ...r.lines.automatic, purchaseCostFen: ODD_FEN } } }) },
  { key: 'quarter:9', what: '紧急采购倍数', patch: (r) => ({ ...r, emergencyPurchase: { ...r.emergencyPurchase, priceMultiplier: ODD_N } }) },
  { key: 'quarter:10', what: '每线批量', patch: (r) => ({ ...r, lineRules: { ...r.lineRules, batchSizePerLine: ODD_N } }) },
  { key: 'quarter:12', what: '违约罚率', patch: (r) => ({ ...r, penalties: { ...r.penalties, orderDefaultRate: RATE } }) },
  { key: 'quarter:13', what: 'P3 研发期数', patch: (r) => ({ ...r, products: { ...r.products, P3: { ...r.products.P3, devQuarters: ODD_N } } }) },
  { key: 'quarter:14', what: '卖厂房的应收期数', patch: (r) => ({ ...r, liquidation: { ...r.liquidation, factorySaleReceivableTerms: ODD_N } }) },
  { key: 'quarter:15', what: 'ISO 每期费用', patch: (r) => ({ ...r, iso: { ...r.iso, costPerPhaseFen: ODD_FEN } }) },
  { key: 'quarter:17', what: '原料回收单价', patch: (r) => ({ ...r, liquidation: { ...r.liquidation, sellMaterialUnitPriceFen: ODD_FEN } }) },
  { key: 'quarter:18', what: '厂房贴现率', patch: (r) => ({ ...r, liquidation: { ...r.liquidation, factoryDiscountRate: RATE } }) },
  { key: 'quarter:19', what: '应收贴现率', patch: (r) => ({ ...r, receivables: { ...r.receivables, discountRate: RATE } }) },
];

test('★ 详细规则里点名的那几个数，一个都不许写死', () => {
  const frozen: string[] = [];
  for (const { key, what, patch } of NAMED) {
    const parts = key.split(':');
    const g = guideOf(parts[0] ?? '', Number(parts[1]));
    assert.ok(g !== undefined && isDecision(g), `${key} 不是决策步，这张表写错了`);
    if (g.detail(patch(RULES)) === g.detail(RULES)) frozen.push(`${key} 的「${what}」`);
  }
  assert.deepEqual(frozen, [], `这些数字被写死在文案里了：\n  ${frozen.join('\n  ')}`);
});

test('这张点名表盖住了每一个决策步 —— 漏一个就等于那一步没被查', () => {
  const named = new Set(NAMED.map((n) => n.key));
  const uncovered: string[] = [];
  for (const s of ALL_STEPS) {
    const g = guideOf(s.meta.phase, s.meta.step);
    if (g === undefined || !isDecision(g)) continue;
    const key = `${s.meta.phase}:${s.meta.step}`;
    // quarter:4 是纯文字说明（讲「下单时不付、到货才付」这件事），没有数可点
    if (key === 'quarter:4') continue;
    if (!named.has(key)) uncovered.push(`${key} ${s.meta.name}`);
  }
  assert.deepEqual(uncovered, [], `这些决策步没进点名表：\n  ${uncovered.join('\n  ')}`);
});

test('术语解释不用术语解释术语 —— 那是最常见的失败方式', () => {
  // 学生没学过会计（08 号文档第 5 题已答）。一条解释里如果又出现另一个没解释过的
  // 会计词，等于没解释。这里只挡最硬的那几个：解释自己时不能用自己
  const bad: string[] = [];
  for (const [term, text] of Object.entries(TERMS)) {
    if (text.includes(term)) bad.push(`「${term}」的解释里又用了「${term}」`);
  }
  assert.deepEqual(bad, []);
  // 每条都要真的说了点什么，不能是占位
  for (const [term, text] of Object.entries(TERMS)) {
    assert.ok(text.length >= 15, `「${term}」的解释太短，等于没解释`);
  }
});

test('★ 学生看得到的文案里，一个文档引用 / 幻灯片号 / 决策记录编号都不许有', () => {
  // 使用者看完第一版界面之后问的那句「这个前端是给谁看的」，
  // 直接来源就是屏幕上那些 `02-核心玩法.md §3.1`、`（D4）`、`S197`。
  // 清一遍容易，**难的是不让它漂回来** —— 所以做成一条测试。
  //
  // 规则依据没有被删：它在每张决策卡的「为什么」折叠里，读的是 meta.doc / meta.source，
  // 那是引擎的字段，不经过文案表。这条守的是**文案表**这一侧。
  //
  // ★ 新手引导的文案表（第十轮）也走这一条。它是**学生看到的第一屏字**，
  //   最没有资格说开发者的话 —— 所以它进的是同一张黑名单，不是新写一份。
  const BAN: readonly (readonly [RegExp, string])[] = [
    [/S\d{3}/, '幻灯片号'],
    [/§/, '文档小节号'],
    [/\.md/, '文档文件名'],
    [/[（(]D\d/, '决策记录编号'],
    [/image\d/, '素材图编号'],
    [/View Transitions/, '浏览器 API 名'],
    [/M\d 验收/, '里程碑验收条款'],
    [/RuleBot/, '内部实现名'],
  ];
  const hits: string[] = [];
  const walk = (node: unknown, path: string): void => {
    if (typeof node === 'string') {
      for (const [re, what] of BAN) {
        if (re.test(node)) hits.push(`${path}（${what}）：${node.slice(0, 60)}`);
      }
      return;
    }
    if (typeof node === 'function') {
      // 带数字的句子写成函数，调一次拿到成品再查
      try {
        const out = (node as (...a: unknown[]) => unknown)(1, 2, 3, 4, 5);
        if (typeof out === 'string') walk(out, `${path}()`);
      } catch {
        /* 参数形状对不上就跳过 —— 这条测试不负责调用约定 */
      }
      return;
    }
    if (node !== null && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) walk(v, path === '' ? k : `${path}.${k}`);
    }
  };
  walk(T, '');
  walk(TOUR_TEXT, 'TOUR_TEXT');
  walk(TOUR_UI, 'TOUR_UI');
  assert.deepEqual(hits, [], `文案表里还有开发者的话：\n  ${hits.join('\n  ')}`);
});
