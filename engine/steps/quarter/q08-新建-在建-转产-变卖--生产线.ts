// 季度第 8 步：新建 / 在建 / 转产 / 变卖 —— 生产线
//
// image58 的四种线：
//   | 线型       | 购置费 | 安装 | 生产周期 | 转产费 | 维护费/年 | 残值 |
//   | 超级手工线 |  5W   | 无   |   2Q    | 不能转 |    1W    |  1W  |
//   | 自动线     | 10W   | 2Q   |   1Q    |  2W   |    2W    |  2W  |
//   | 柔性线     | 15W   | 3Q   |   1Q    | 免费  |    2W    |  3W  |
//   | 租赁线     |  0W   | 无   |   1Q    |  2W   |    6W    | −6W  |
//
// **新建**：标识牌背面朝上放到线位，购置费按安装周期分期均摊，每期的钱放在生产线上方（S049）。
//          示范局验证：同季新建自动线 + 柔性线合计 −10W = 5W + 5W。
// **转产**：改标识牌，付转产费，**不占用生产时间**（当季付费当季即可按新产品投产）。
//          柔性线的核心价值就在这 —— 15W 买的是零成本切换产品的能力。
// **变卖**：按残值变现。租赁线残值 −6W，即撤线要**倒付** 6W（04 §2-9 读法 A）。
import { addCash, addExpense, cashOnly, fail, idle, lineSubject, nonCash, ok, payExpense, type StepContext, type StepMeta } from '../kit.ts';
import { fenToW } from '../../money.ts';
import type { Action, Line, Seat } from '../../types.ts';

export const meta: StepMeta = {
  step: 8,
  name: '新建/在建/转产/变卖--生产线',
  phase: 'quarter',
  group: 2,
  role: '生产总监',
  auto: false,
  actions: ['buildLine', 'changeoverLine', 'sellLine'],
  doc: '02-核心玩法.md §3.4',
  source: 'image58 / S049 / S102 vs S104',
};

/** 还有空位的厂房。大厂房 6 条、小厂房 4 条；全局还有 10 个线位的上限 */
function findFactoryWithRoom(seat: Seat, ctx: StepContext): number | null {
  if (seat.lines.length >= ctx.rules.maxLineSlots) return null;
  for (const f of seat.factories) {
    const used = seat.lines.filter((l) => l.factoryId === f.id).length;
    if (used < ctx.rules.factories[f.type].lineCapacity) return f.id;
  }
  return null;
}

export function run(seat: Seat, action: Action | null, ctx: StepContext) {
  if (action === null) return idle(ctx, seat);

  if (action.type === 'buildLine') return build(seat, action, ctx);
  if (action.type === 'changeoverLine') return changeover(seat, action, ctx);
  return sell(seat, action, ctx);
}

// ---------------------------------------------------------------- 新建 / 在建

function build(seat: Seat, action: Action, ctx: StepContext) {
  const type = action.lineType;
  if (type === undefined) return fail('BAD_ARGUMENT', '必须指定产线类型');
  const rule = ctx.rules.lines[type];

  // 已经在建的同型线优先续付下一期；没有就新开一条
  const existing =
    action.lineId !== undefined
      ? seat.lines.find((l) => l.id === action.lineId)
      : seat.lines.find((l) => l.type === type && !l.built && l.installPaidPhases < l.installTotalPhases);

  if (existing !== undefined) {
    const phase = existing.installPaidPhases + 1;
    const mismatch = checkInstallmentLabel(action.installment, phase, existing.installTotalPhases);
    if (mismatch !== null) return mismatch;

    const pay = rule.installmentPerQuarterFen;
    const updated: Line = { ...existing, installPaidPhases: phase, costFen: existing.costFen + pay };
    const next: Seat = {
      ...addCash(seat, -pay),
      lines: seat.lines.map((l) => (l.id === existing.id ? updated : l)),
    };
    return ok(ctx, next, [
      cashOnly('在建工程', pay, -pay, `${rule.label}第 ${phase}/${existing.installTotalPhases} 期安装费 ${fenToW(pay)}W`, 'player', lineSubject(existing.id)),
    ]);
  }

  const factoryId = findFactoryWithRoom(seat, ctx);
  if (factoryId === null) {
    return fail('NO_LINE_SLOT', '没有空余线位：厂房容量或 10 个线位的上限已满，请先买/租厂房');
  }

  const totalPhases = rule.installTotalPhases;
  const pay = totalPhases > 0 ? rule.installmentPerQuarterFen : 0;
  const mismatch = checkInstallmentLabel(action.installment, 1, totalPhases);
  if (mismatch !== null) return mismatch;

  // 无安装期的线（手工线付清即用、租赁线免费）当季就翻正面，可立即投产
  const builtNow = rule.installQuarters === 0;
  const line: Line = {
    id: ctx.nextEntityId,
    type,
    factoryId,
    product: action.product ?? null,
    installPaidPhases: totalPhases > 0 ? 1 : 0,
    installTotalPhases: totalPhases,
    built: builtNow,
    builtYear: builtNow ? ctx.year : 0,
    costFen: pay,
    accumDepFen: 0,
    inProgress: null,
  };

  const next: Seat = { ...addCash(seat, -pay), lines: [...seat.lines, line] };
  const events =
    pay === 0
      ? []
      : builtNow
        ? [cashOnly('生产线', pay, -pay, `新建${rule.label} ${fenToW(pay)}W，当季可用`, 'player', lineSubject(line.id))]
        : [cashOnly('在建工程', pay, -pay, `新建${rule.label}第 1/${totalPhases} 期安装费 ${fenToW(pay)}W`, 'player', lineSubject(line.id))];

  return ok(ctx, next, events, { nextEntityId: ctx.nextEntityId + 1 });
}

/** golden 里写的是 "1/2" 这样的标签，只用来校验期数对不对得上 */
function checkInstallmentLabel(label: string | undefined, phase: number, total: number) {
  if (label === undefined) return null;
  const expected = `${phase}/${total}`;
  if (label !== expected) {
    return fail('INSTALLMENT_MISMATCH', `安装期数对不上：指令写 ${label}，引擎算出的是 ${expected}`);
  }
  return null;
}

// -------------------------------------------------------------------- 转产

function changeover(seat: Seat, action: Action, ctx: StepContext) {
  const target =
    action.lineId !== undefined
      ? seat.lines.find((l) => l.id === action.lineId)
      : seat.lines.find((l) => l.type === action.lineType && l.inProgress === null);
  if (target === undefined) return fail('LINE_NOT_FOUND', '找不到可转产的产线');

  const rule = ctx.rules.lines[target.type];
  if (!rule.canChangeover || rule.changeoverCostFen === null) {
    return fail('CANNOT_CHANGEOVER', `${rule.label}不能转产（image58）`);
  }
  const to = action.to ?? action.product;
  if (to === undefined) return fail('BAD_ARGUMENT', '转产必须指定目标产品');
  if (action.from !== undefined && target.product !== null && target.product !== action.from) {
    return fail('CHANGEOVER_FROM_MISMATCH', `产线当前标识是 ${target.product}，不是指令写的 ${action.from}`);
  }
  if (target.inProgress !== null) {
    return fail('LINE_BUSY', '产线上还有在制品，下线后才能转产');
  }

  // ⚖️ T8② 严格 / 宽松档。05 §2.2③ 查实：示范局 Q3 租赁线由 P1 改产 P2，
  //    按 image58 该收 2W 转产费，但源文件没收（Q3 产线支出记的是 7W 而非 9W）。
  //    这是全套核对里**唯一**没有对平的地方。引擎默认严格（照收），
  //    golden 回归跑宽松档以复现 PPT 原值 53W。
  const lenientLeased = target.type === 'leased' && !ctx.session.strictLeasedChangeover;
  const cost = lenientLeased ? 0 : rule.changeoverCostFen;

  const updated: Line = { ...target, product: to };
  let next: Seat = { ...seat, lines: seat.lines.map((l) => (l.id === target.id ? updated : l)) };

  if (cost === 0) {
    const why = lenientLeased
      ? `宽松档：按 PPT 示范局原样不收租赁线转产费（严格档应收 ${fenToW(rule.changeoverCostFen)}W，见 05 §2.2③）`
      : `${rule.label}转产免费`;
    return ok(ctx, next, [nonCash('转产费', 0, `${target.product ?? '空'} → ${to}，${why}`, 'player', lineSubject(target.id))]);
  }

  next = addExpense(addCash(next, -cost), '转产费', cost);
  return ok(ctx, next, [
    payExpense('转产费', cost, `${rule.label} ${target.product ?? '空'} → ${to}，转产费 ${fenToW(cost)}W`, 'player', lineSubject(target.id)),
  ]);
}

// -------------------------------------------------------------------- 变卖

function sell(seat: Seat, action: Action, ctx: StepContext) {
  const target =
    action.lineId !== undefined
      ? seat.lines.find((l) => l.id === action.lineId)
      : seat.lines.find((l) => l.type === action.lineType);
  if (target === undefined) return fail('LINE_NOT_FOUND', '找不到要变卖的产线');
  if (target.inProgress !== null) return fail('LINE_BUSY', '产线上还有在制品，下线后才能变卖');

  const rule = ctx.rules.lines[target.type];
  const salvage = rule.salvageFen;

  // ⚖️ 裁定（D10 已知待裁空白之一：「在建工程中途停付，已付的挂哪」）：
  //    **未完工的线也可以变卖，按残值收回，已投入的在建工程全额转为处置损失。**
  //
  //    账面价值要分三种情况，少算任何一种都会凭空生钱：
  //      · 自有 + 已完工 —— 原值 − 累计折旧，挂在〈生产线〉
  //      · 自有 + 未完工 —— 已付的安装费全额，挂在〈在建工程〉  ← 早期版本漏了这一支
  //      · 租赁线       —— 不是自有资产，账面恒为 0
  //
  //    漏掉第二支的后果：自动线付 5W 第 1 期后立刻变卖，账面按 0 算、按残值收回 2W，
  //    于是 5W 的在建工程凭空蒸发而没有记成损失 —— 资产=负债+权益当场不平。
  //    这个 bug 是属性测试随机灌动作时抓出来的，正是 D10 裁定优先级第 1 条要防的东西。
  //    修好之后无论哪条线、哪个阶段变卖都是净亏（自动线 5→2、柔性线 5→3、手工线 5→1），
  //    不存在无风险套利。
  const bookValue = !rule.isOwnedAsset ? 0 : target.built ? target.costFen - target.accumDepFen : target.costFen;
  const account = !rule.isOwnedAsset ? '其他' : target.built ? '生产线' : '在建工程';

  // 残值与账面价值的差额是处置损益，计入费用区「其他」。
  // 租赁线残值为负（撤线倒付 6W），这里会自然算成一笔纯支出 —— D6 点名的
  // 「租赁线撤线倒付 6W，可能越卖越穷」正是这条在清算梯度里的表现。
  const lossFen = bookValue - salvage;
  let next: Seat = { ...addCash(seat, salvage), lines: seat.lines.filter((l) => l.id !== target.id) };

  const events = [
    cashOnly(
      account,
      -bookValue,
      salvage,
      salvage >= 0
        ? `变卖${rule.label}${target.built ? '' : '（在建）'}，按残值收回 ${fenToW(salvage)}W`
        : `撤${rule.label}，倒付 ${fenToW(-salvage)}W（04 §2-9 读法 A）`,
      'player',
      lineSubject(target.id),
    ),
  ];
  if (lossFen !== 0) {
    next = addExpense(next, '其他', lossFen);
    events.push(nonCash('其他', lossFen, `处置${rule.label}的损益 ${fenToW(lossFen)}W`, 'player'));
  }
  return ok(ctx, next, events);
}
