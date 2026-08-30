// server/clock.ts —— ★服务端唯一读系统时钟的地方
//
// ┌────────────────────────────────────────────────────────────────────────┐
// │ 引擎禁 `Date.now()` 是为了可复现（07 §确定性）。                        │
// │ 服务端**必须**读时钟 —— 订货会每次挑单有硬倒计时。                      │
// │ 但读的地方只准有一个，理由不是洁癖，是 **M5 验收第 5 条**：             │
// │                                                                        │
// │   「点下全局冻结后所有服务端倒计时停止；**解冻后倒计时从冻结点续算，    │
// │     无人超时**」                                                       │
// │                                                                        │
// │ 如果每个倒计时各读各的 `Date.now()`，那么冻结就只能实现成                │
// │ 「每处判一下 if (frozen) return」—— 而那是一个会漏的实现：              │
// │ 漏掉一处，那一处的倒计时在讲师讲解的三分钟里照常走完，学生被判超时，     │
// │ 而**现象是「我明明没超时」，最难在课堂上现场诊断**。                     │
// │                                                                        │
// │ 所以冻结在这里实现成**时钟暂停**：`now()` 返回的是「累计未冻结时长」。   │
// │ 于是「所有倒计时停止」和「从冻结点续算」都不是某段代码做到的，          │
// │ 而是**没有任何代码能不做到** —— 时间本身没有走。                        │
// └────────────────────────────────────────────────────────────────────────┘
//
// 另一条顺带的好处：倒计时因此**不是定时器，是一个被轮询的虚拟时间断言**。
// 没有 setTimeout 要在冻结时取消、解冻时重排，也没有定时器泄漏；
// 测试里换一个手动时钟就能把「等 20 秒」变成一次函数调用，一毫秒都不用真等。

/** 虚拟单调时钟。除本文件外，服务端任何地方都不许读系统时间 */
export type Clock = {
  /** 虚拟单调毫秒：只累计**未冻结**的时间 */
  now(): number;
  freeze(): void;
  thaw(): void;
  frozen(): boolean;
  /**
   * 真实墙上时间（毫秒）。**只给日志/存档文件名与运维展示用**，
   * 绝不参与任何判定 —— 一旦参与，冻结就漏了。
   */
  wall(): number;
};

/** 生产用：走系统时钟 */
export function systemClock(): Clock {
  return makeClock(() => Date.now());
}

/**
 * 测试用：手动推进。**不读系统时钟**，所以倒计时相关的测试是确定的，
 * 也不会因为跑测试的机器慢一点就随机变红。
 */
export type ManualClock = Clock & { advance(ms: number): void };

export function manualClock(startWall = 0): ManualClock {
  let wall = startWall;
  const c = makeClock(() => wall);
  return {
    ...c,
    advance(ms: number): void {
      wall += ms;
    },
  };
}

function makeClock(readWall: () => number): Clock {
  // 累计的「已经过去的虚拟时间」。冻结时把这一段结算进来，之后 base 不再增长
  let accumulated = 0;
  let lastResume = readWall();
  let isFrozen = false;

  const now = (): number => (isFrozen ? accumulated : accumulated + (readWall() - lastResume));

  return {
    now,
    freeze(): void {
      if (isFrozen) return;
      accumulated = now();
      isFrozen = true;
    },
    thaw(): void {
      if (!isFrozen) return;
      lastResume = readWall();
      isFrozen = false;
    },
    frozen(): boolean {
      return isFrozen;
    },
    wall: readWall,
  };
}

/**
 * 一个倒计时。
 *
 * 存的是**虚拟时间上的截止点**，判定只靠 `clock.now()` 比大小 ——
 * 所以它自动继承了「冻结即暂停、解冻即续算」。
 */
export type Deadline = {
  /** 虚拟时间截止点（毫秒） */
  readonly atVirtualMs: number;
};

export function deadlineIn(clock: Clock, ms: number): Deadline {
  return { atVirtualMs: clock.now() + ms };
}

export function expired(clock: Clock, deadline: Deadline | null): boolean {
  if (deadline === null) return false;
  return clock.now() >= deadline.atVirtualMs;
}

/**
 * 还剩多少毫秒。
 *
 * ⚠️ 下发给客户端的是**剩余毫秒**，不是绝对时间戳。
 *    07 §R3 原文写的是「客户端只渲染 deadline 时间戳」，这里有意偏离一步，
 *    理由有两条，都在课堂上会真的发生：
 *
 *    ① 机房机器的系统时钟不可信。差几分钟很常见（有的还原卡每次开机重置）。
 *       下发绝对时间戳，那台机器的倒计时可能一开始就是负的 ——
 *       而它显示「已超时」的时候服务端明明还没判超时，学生会以为系统坏了。
 *    ② 冻结把时间变成了虚拟时间，虚拟时间根本没有对应的墙上时刻。
 *
 *    判定权本来就只在服务端（这一点与 07 完全一致）；客户端那条倒计时是**装饰**，
 *    它跑快了跑慢了都不影响谁被判超时。
 */
export function remainingMs(clock: Clock, deadline: Deadline | null): number | null {
  if (deadline === null) return null;
  return Math.max(0, deadline.atVirtualMs - clock.now());
}
