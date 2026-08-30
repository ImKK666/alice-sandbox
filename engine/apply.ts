// engine/apply.ts —— ★唯一入口
//
//     apply(state, action, rules, session) → ApplyResult
//
// 两条硬约定：
//   ① **失败时返回的 state 必须 === 传入的 state（引用相等）** —— M1 验收标准第 6 条。
//      所以整个过程先在局部变量里推演，全部成功才提交；任何一步失败就原样把入参丢回去。
//   ② 每一步之后校验现金守恒（不变量②），dev 模式再校验资产=负债+权益（不变量①）。
//
// D4 的「进组时自动步立即按序执行」在这里落地为：
//
//     动作声明自己属于第几步 → 引擎把光标从当前位置一路推到那一步的**前一格**，
//     沿途的自动步逐个执行并播报 → 然后才执行这个动作。
//
// 于是 02 号文档点名的三个顺序陷阱全部自动保住，玩家不可能「先下料单再看到付款」
// 或「先交货再更新应收」——因为付款和更新应收是自动步，走到那里就已经发生了。

import { normalize, positionAt, positionIndex, STEPS_PER_YEAR, type Position } from './flow.ts';
import { checkAll, checkCashConservation, deepFreeze } from './invariants.ts';
import type { Rules } from './rules.ts';
import type { Session } from './session.ts';
import { stepModule, stepsAccepting } from './steps/index.ts';
import type { StepContext } from './steps/kit.ts';
import type { Action, ApplyResult, GameState, LedgerEvent, RuleViolation, Seat } from './types.ts';

/** 内部推演结果 */
type Draft = { state: GameState; events: LedgerEvent[] };

function violation(code: string, message: string, step: number, seatId: string): RuleViolation {
  return { code, message, step, seatId };
}

/**
 * 把动作定位到「第几年、哪个阶段、第几步」。
 *
 * 不能只按步号找 —— 步号 1~5 在年初、季度、年末三个阶段都存在，只看数字会配错阶段。
 * 所以用「步号 + 该步是否接受这个动作类型」双条件，从当前位置**向前**找第一个匹配。
 * 「向前」含当前位置本身，这样同一步的多条指令（如 Q4 两笔原料入库）可以连着提交。
 */
function locate(state: GameState, action: Action, totalYears: number): number | null {
  const accepted = stepsAccepting(action.type);
  if (accepted.length === 0) return null;

  const from = positionIndex(state);

  // 同一个序号有两种表示（做完年初第 8 步 == Q1 第 0 步），两种都要认：
  //   · state 自己的规约位置 —— 认出「同一步的第二条指令」（如 Q4 的两笔原料入库）
  //   · positionAt(from)     —— 认出「阶段最后一步」，此时 state 已经规约进下一阶段了
  //
  // 少了第二条会出一个很隐蔽的多席位 bug：甲队在年初第 8 步借完款，光标规约成 Q1 第 0 步，
  // 乙队再提交同一步就找不到了，于是被推到**下一年**的第 8 步 ——
  // 六个席位依次错开六年。runner 里那条「光标绝不能跑过头」的断言就是为它加的。
  for (const a of accepted) {
    if (a.phase === state.phase && a.step === state.step) return from;
  }

  const limit = from + STEPS_PER_YEAR * 2;
  for (let i = from; i <= limit; i++) {
    const p = positionAt(i);
    if (p.year > totalYears) return null;
    for (const a of accepted) {
      if (a.phase === p.phase && a.step === p.step) return i;
    }
  }
  return null;
}

/**
 * 在指定位置执行一步。actingSeatId 为 null 表示全体席位都走自动流程。
 *
 * @param keepCursor 执行完不推进光标。只给「随时进行」的四步用（见 applyAnytime）
 */
function runStepAt(
  draft: Draft,
  index: number,
  actingSeatId: string | null,
  action: Action | null,
  rules: Rules,
  session: Session,
  onlyActingSeat: boolean,
  keepCursor = false,
): { ok: true; draft: Draft } | { ok: false; reason: RuleViolation } {
  const pos = keepCursor
    ? { year: draft.state.year, quarter: draft.state.quarter, phase: draft.state.phase, step: index }
    : positionAt(index);
  const module = stepModule(pos.phase, pos.step);
  if (module === null) {
    return { ok: false, reason: violation('NO_SUCH_STEP', `${pos.phase} 阶段没有第 ${pos.step} 步`, pos.step, actingSeatId ?? '') };
  }

  let state = draft.state;
  // 只收集**本步**新产生的事件；完整历史留在 state.log 里，末尾再拼接。
  // （早期版本在这里写成 log: events，等于每步都把历史抹掉，
  //   费用区与日志的不变量③一上来就抓住了它。）
  const fresh: LedgerEvent[] = [];
  const seats: Seat[] = [...state.seats];
  let rngState = state.rngState;
  let nextEntityId = state.nextEntityId;
  let seq = state.eventSeq;

  for (let s = 0; s < seats.length; s++) {
    const seat = seats[s];
    if (seat === undefined) continue;
    const isActing = seat.id === actingSeatId;
    if (onlyActingSeat && !isActing) continue;
    if (seat.bankrupt) continue;

    const ctx: StepContext = {
      rules,
      session,
      state: { ...state, seats },
      year: pos.year,
      quarter: pos.quarter,
      phase: pos.phase,
      step: pos.step,
      rngState,
      nextEntityId,
    };

    const outcome = module.run(seat, isActing ? action : null, ctx);
    if (!outcome.ok) {
      return { ok: false, reason: violation(outcome.code, outcome.message, pos.step, seat.id) };
    }

    // 不变量②：本步事件的现金合计必须等于本步的实际现金变动
    const drift = checkCashConservation(seat.cashFen, outcome.seat.cashFen, outcome.events);
    if (drift !== null) {
      return {
        ok: false,
        reason: violation('CASH_NOT_CONSERVED', `${pos.phase} 第 ${pos.step} 步「${module.meta.name}」：${drift}`, pos.step, seat.id),
      };
    }

    for (const e of outcome.events) {
      seq += 1;
      // ⚠️ 用展开而不是逐字段抄。
      //
      // 早期版本在这里一个字段一个字段地列，后来给事件加 `subject`（这一笔具体涉及哪个
      // 产品/原料/线位）时忘了加一行 —— 于是**步函数正确地填了，日志里却全是空的**，
      // 编译期没有任何提示，一路到界面才发现动画飞错了格子。
      // 展开保证「StepEvent 上有的，LedgerEvent 上就有」，加字段不用改这里。
      fresh.push({
        ...e,
        seq,
        year: pos.year,
        quarter: pos.quarter,
        phase: pos.phase,
        step: pos.step,
        seatId: seat.id,
      });
    }

    seats[s] = outcome.seat;
    rngState = outcome.rngState;
    nextEntityId = outcome.nextEntityId;
  }

  // 位置的语义是「已完成多少步」，所以做完第 index 步之后位置**就是** index，不是 index+1。
  // 规约只是把「阶段最后一步做完」写成「下一阶段第 0 步」，序号不变。
  const advanced: Position = keepCursor
    ? { year: state.year, quarter: state.quarter, phase: state.phase, step: state.step }
    : normalize(pos, rules.global.years);
  state = {
    ...state,
    seats,
    rngState,
    nextEntityId,
    eventSeq: seq,
    log: [...state.log, ...fresh],
    year: advanced.year,
    quarter: advanced.quarter,
    phase: advanced.phase,
    step: advanced.step,
  };

  if (session.devChecks) {
    const broken = checkAll(state, rules);
    if (broken !== null) {
      return {
        ok: false,
        reason: violation('INVARIANT_BROKEN', `${pos.phase} 第 ${pos.step} 步「${module.meta.name}」之后：${broken}`, pos.step, actingSeatId ?? ''),
      };
    }
  }

  return { ok: true, draft: { state, events: [...draft.events, ...fresh] } };
}

/** 把光标推进到 targetIndex（含），沿途的自动步逐个执行 */
function walkTo(
  draft: Draft,
  targetIndex: number,
  rules: Rules,
  session: Session,
): { ok: true; draft: Draft } | { ok: false; reason: RuleViolation } {
  let current = draft;
  let guard = 0;
  while (positionIndex(current.state) < targetIndex) {
    if (++guard > STEPS_PER_YEAR * (rules.global.years + 1)) {
      return { ok: false, reason: violation('FLOW_STUCK', '流程推进陷入死循环', current.state.step, '') };
    }
    if (current.state.phase === 'finished') break;
    const next = positionIndex(current.state) + 1;
    const r = runStepAt(current, next, null, null, rules, session, false);
    if (!r.ok) return r;
    current = r.draft;
  }
  return { ok: true, draft: current };
}

/**
 * 提交一个动作。
 *
 * 成功：{ok:true, state, events}，events 是**本次调用**新产生的全部事件（含沿途自动步）
 * 失败：{ok:false, state, reason}，且 state === 传入的 state
 */
export function apply(state: GameState, action: Action, rules: Rules, session: Session): ApplyResult {
  const seat = state.seats.find((s) => s.id === action.seatId);
  if (seat === undefined) {
    return { ok: false, state, reason: violation('NO_SUCH_SEAT', `找不到席位 ${action.seatId}`, action.step, action.seatId) };
  }
  if (state.phase === 'finished') {
    return { ok: false, state, reason: violation('GAME_FINISHED', '本局已经结束', action.step, action.seatId) };
  }

  // 讲师上帝模式（D10 R10）：它是正规引擎 action，不是后门 ——
  // 走同一条 apply、产生 cause:'instructor' 的 LedgerEvent、进日志进快照、可回放可导出
  if (action.type === 'instructorAdjust') {
    return instructorAdjust(state, action, rules, session);
  }

  // 「随时进行」的四步（第 9 紧急采购 / 17 出售库存 / 18 厂房贴现 / 19 应收款贴现）
  //
  // 本季内**任何时点**都就地执行，光标一步不动 —— 无论光标在这一步之前还是之后。
  // 早期版本只在「光标已经越过它」时才就地执行，结果是：现金断裂发生在第 5 步时，
  // 清算提交的第 17 步动作走了正常推进，**把光标从第 5 步一路拖到第 17 步**，
  // 中间十几步的决策机会全被吞掉。这类 bug 不会报错，只会让机器人看起来很笨。
  //
  // step >= 1 是必要的：第 1 步「季初盘点」才记下本季期初余额，
  // 在它之前动现金会让第 22 步的对账 (1)+(20)−(21) 对不上。
  const anytime = anytimeStepFor(action, rules);
  if (anytime !== null && state.phase === 'quarter' && state.step >= 1) {
    return applyAnytime(state, action, anytime, rules, session);
  }

  const target = locate(state, action, rules.global.years);
  if (target === null) {
    return {
      ok: false,
      state,
      reason: violation('ACTION_NOT_APPLICABLE', `动作 ${action.type} 在剩下的流程里找不到对应的步`, action.step, action.seatId),
    };
  }

  const pos = positionAt(target);
  if (action.step !== 0 && action.step !== pos.step) {
    return {
      ok: false,
      state,
      reason: violation('STEP_MISMATCH', `动作 ${action.type} 声明的是第 ${action.step} 步，引擎定位到的是第 ${pos.step} 步`, action.step, action.seatId),
    };
  }

  const startedAt = positionIndex(state);
  const alreadyThere = startedAt === target;

  let draft: Draft = { state, events: [] };
  const walked = walkTo(draft, target - 1, rules, session);
  if (!walked.ok) return { ok: false, state, reason: walked.reason };
  draft = walked.draft;

  // 第一次走到这一步 → 全体席位一起执行（自动步对所有人生效）
  // 同一步的第二条指令 → 只重跑提交者，别人这一步已经做过了
  const executed = runStepAt(draft, target, action.seatId, action, rules, session, alreadyThere);
  if (!executed.ok) return { ok: false, state, reason: executed.reason };

  const finalState = session.devChecks ? deepFreeze(executed.draft.state) : executed.draft.state;
  return { ok: true, state: finalState, events: executed.draft.events };
}

/**
 * 这个动作属不属于「随时进行」的四步？属于就返回步号，否则 null。
 *
 * ⚖️ 裁定（D10 点名的待裁空白之一：「随时进行」的精确时点）：
 *    **第 9 / 17 / 18 / 19 步在本季内可以随时提交，且不推进流程光标。**
 *
 *    依据是 D6 的原话：四条应急通道「做成**随时可拉开的抽屉**（规则原文就写着"随时进行"）」，
 *    以及 image13 备注栏对这四步写的就是「随时进行」。
 *
 *    D10 问过「同一季能不能先卖库存、再用这笔钱付加工费」—— 按本裁定是能的。
 *    这不构成套利：产成品出售只回收料钱（加工费亏掉）、原料按成本价、厂房与应收都要付 10% 贴息，
 *    每一条通道都是净亏，卖了再买回来只会更穷。真正要防的「凭空生钱」由不变量①每步守着。
 */
function anytimeStepFor(action: Action, rules: Rules): number | null {
  const accepted = stepsAccepting(action.type);
  for (const a of accepted) {
    if (a.phase !== 'quarter') continue;
    if (rules.processFlow.quarterlyAnytimeSteps.includes(a.step)) return a.step;
  }
  return null;
}

/** 就地执行一个「随时进行」的步：不走推进、不动光标，事件仍记在本季 */
function applyAnytime(
  state: GameState,
  action: Action,
  step: number,
  rules: Rules,
  session: Session,
): ApplyResult {
  const executed = runStepAt({ state, events: [] }, step, action.seatId, action, rules, session, true, true);
  if (!executed.ok) return { ok: false, state, reason: executed.reason };
  const finalState = session.devChecks ? deepFreeze(executed.draft.state) : executed.draft.state;
  return { ok: true, state: finalState, events: executed.draft.events };
}

/** 只推进流程、不提交动作。用于「本季没别的要做了，走到季末」 */
export function advanceTo(state: GameState, targetIndex: number, rules: Rules, session: Session): ApplyResult {
  const walked = walkTo({ state, events: [] }, targetIndex, rules, session);
  if (!walked.ok) return { ok: false, state, reason: walked.reason };
  const finalState = session.devChecks ? deepFreeze(walked.draft.state) : walked.draft.state;
  return { ok: true, state: finalState, events: walked.draft.events };
}

/** 一路走到整局结束（六年 606 步全部走完） */
export function advanceToEnd(state: GameState, rules: Rules, session: Session): ApplyResult {
  return advanceTo(state, STEPS_PER_YEAR * rules.global.years, rules, session);
}

/**
 * 讲师修正（上帝模式）。
 *
 * 07 号文档 R10：课堂头号故障模式是「一支队伍点错了、或引擎判错了，全班在等」——
 * 实体沙盘的答案是裁判说「这步不算」手一挥就完了，而 D6 定的是「跨季不可逆」，即没有答案。
 * 任何「直接改状态」的后门都会同时打破事件日志完整性（D7）、撤销栈一致性（D6）、
 * 回放可复现性（D9）、以及资产=负债+权益属性测试的前提。
 *
 * 所以它从第一天就是正规 action：改的是现金，配平的是费用区「其他」，
 * 事件带 cause:'instructor' 和理由，学生端可见（C.6：课堂权威靠透明维持）。
 */
function instructorAdjust(state: GameState, action: Action, rules: Rules, session: Session): ApplyResult {
  if (!session.instructorOverrideEnabled) {
    return { ok: false, state, reason: violation('INSTRUCTOR_DISABLED', '本局未开放讲师修正', action.step, action.seatId) };
  }
  const amountW = action.amount;
  if (amountW === undefined || !Number.isSafeInteger(amountW)) {
    return { ok: false, state, reason: violation('BAD_ARGUMENT', '讲师修正必须给出整数 W 的金额', action.step, action.seatId) };
  }
  const reason = action.note;
  if (reason === undefined || reason.length === 0) {
    return { ok: false, state, reason: violation('REASON_REQUIRED', '讲师修正必须填写理由（会展示给受影响的队伍）', action.step, action.seatId) };
  }

  const amountFen = amountW * 100;
  const seats = state.seats.map((s) =>
    s.id === action.seatId
      ? {
          ...s,
          cashFen: s.cashFen + amountFen,
          // 配平到费用区「其他」：修正是一笔损益，不是凭空的资产
          expenseZoneFen: { ...s.expenseZoneFen, 其他: s.expenseZoneFen.其他 - amountFen },
        }
      : s,
  );

  const seq = state.eventSeq + 1;
  const events: LedgerEvent[] = [
    {
      seq,
      year: state.year,
      quarter: state.quarter,
      phase: state.phase,
      step: state.step,
      seatId: action.seatId,
      account: '其他',
      amountFen: -amountFen,
      cashDeltaFen: amountFen,
      cause: 'instructor',
      note: `讲师修正：现金 ${amountW >= 0 ? '+' : ''}${amountW}W —— ${reason}`,
    },
  ];

  const next: GameState = { ...state, seats, eventSeq: seq, log: [...state.log, ...events] };
  if (session.devChecks) {
    const broken = checkAll(next, rules);
    if (broken !== null) {
      return { ok: false, state, reason: violation('INVARIANT_BROKEN', `讲师修正之后：${broken}`, action.step, action.seatId) };
    }
  }
  return { ok: true, state: session.devChecks ? deepFreeze(next) : next, events };
}
