#!/usr/bin/env node
// engine/cli.ts —— 无头运行入口
//
// ⚠️ **本文件是引擎层「禁止 import node: 模块」这条纪律的唯一豁免**。
//    它是入口点不是内核：读命令行、读文件、往终端打印。
//    引擎的其余部分（types / money / rng / rules / apply / steps / ledger / replay）
//    一个 node: 都不 import，所以同一份代码在浏览器里也能跑。ci.sh 的 grep 会排除本文件。
//
// 用法：
//   node engine/cli.ts --replay docs/data/demo-year1.golden.json
//   node engine/cli.ts --replay <file> --strict     以严格档跑（租赁线转产照收 2W）
//   node engine/cli.ts --trace                      打印逐条指令的现金轨迹
//   node engine/cli.ts --smoke                      快进一整局，检查不变量（开课前冒烟用）

import { readFileSync } from 'node:fs';
import { argv, exit, stdout } from 'node:process';

import { advanceToEnd } from './apply.ts';
import { balanceSheet, incomeStatement } from './ledger.ts';
import { fenToW, setStrictMoneyChecks } from './money.ts';
import { replayGolden, type GoldenFile } from './replay.ts';
import { playGame } from './runner.ts';
import { createRuleBot } from './seats/rule-bot.ts';
import { RULES } from './rules.ts';
import { GOLDEN_SESSION, withOverrides } from './session.ts';
import { createInitialState } from './state.ts';
import { canonicalize } from './snapshot.ts';

function arg(name: string): string | null {
  const i = argv.indexOf(name);
  if (i < 0) return null;
  return argv[i + 1] ?? '';
}

function has(name: string): boolean {
  return argv.includes(name);
}

function line(text: string): void {
  stdout.write(`${text}\n`);
}

function runReplay(path: string): number {
  const golden = JSON.parse(readFileSync(path, 'utf8')) as GoldenFile;
  const session = withOverrides(GOLDEN_SESSION, {
    strictLeasedChangeover: has('--strict'),
    seed: arg('--seed') ?? GOLDEN_SESSION.seed,
  });

  const report = replayGolden(golden, RULES, session);

  if (has('--trace')) {
    line('── 指令轨迹 ──────────────────────────────────────────────');
    for (const t of report.trace) line(t);
    line('');
  }

  line('── 逐条核对 ──────────────────────────────────────────────');
  for (const c of report.checks) {
    const mark = c.ok ? '✅' : '❌';
    line(`${mark} ${c.label.padEnd(28, ' ')} 期望 ${String(c.expected).padStart(6, ' ')}W   实得 ${fenToW(c.actual).padStart(6, ' ')}W`);
  }

  const seat = report.state.seats[0];
  if (seat !== undefined) {
    const is = incomeStatement(report.state, seat.id, 1, RULES);
    const bs = balanceSheet(seat, RULES);
    line('');
    line('── 第一年利润表 ──────────────────────────────────────────');
    line(`  销售收入        ${fenToW(is.salesRevenueFen).padStart(6, ' ')}`);
    line(`− 直接成本        ${fenToW(is.directCostFen).padStart(6, ' ')}`);
    line(`= 毛利            ${fenToW(is.grossProfitFen).padStart(6, ' ')}`);
    line(`− 综合费用        ${fenToW(is.overheadFen).padStart(6, ' ')}`);
    line(`= 折旧前利润      ${fenToW(is.profitBeforeDepreciationFen).padStart(6, ' ')}`);
    line(`− 折旧            ${fenToW(is.depreciationFen).padStart(6, ' ')}`);
    line(`= 支付利息前利润  ${fenToW(is.profitBeforeInterestFen).padStart(6, ' ')}`);
    line(`− 财务费用        ${fenToW(is.financialExpenseFen).padStart(6, ' ')}`);
    line(`= 税前利润        ${fenToW(is.profitBeforeTaxFen).padStart(6, ' ')}`);
    line(`− 所得税          ${fenToW(is.incomeTaxFen).padStart(6, ' ')}`);
    line(`= 年度净利润      ${fenToW(is.netProfitFen).padStart(6, ' ')}`);
    line('');
    line(`资产 ${fenToW(bs.totalAssetsFen)} = 负债 ${fenToW(bs.liabilitiesTotalFen)} + 权益 ${fenToW(bs.ownersEquityTotalFen)}`);
  }

  line('');
  if (report.failures.length === 0) {
    line(`✅ 全部 ${report.checks.length} 条核对通过，示范局第一年逐笔对平。`);
    return 0;
  }
  line(`❌ ${report.failures.length} 条不符：`);
  for (const f of report.failures) line(`   · ${f}`);
  return 1;
}

/** 冒烟：从开局一路快进到整局结束，全程 dev 检查。开课前跑一次挡事故（07 号文档 T9） */
function runSmoke(): number {
  const session = withOverrides(GOLDEN_SESSION, { seed: arg('--seed') ?? 'smoke', devChecks: true });
  const start = createInitialState(RULES, session, ['冒烟']);
  const result = advanceToEnd(start, RULES, session);
  if (!result.ok) {
    line(`❌ 冒烟失败：${result.reason.code} — ${result.reason.message}`);
    return 1;
  }
  const seat = result.state.seats[0];
  const bs = seat === undefined ? null : balanceSheet(seat, RULES);
  line(
    `✅ 快进 ${RULES.global.years} 年 ${result.state.log.length} 条事件，` +
      `不变量全程成立；期末现金 ${seat === undefined ? '?' : fenToW(seat.cashFen)}W、` +
      `权益 ${bs === null ? '?' : fenToW(bs.ownersEquityTotalFen)}W`,
  );
  line(`状态指纹 ${canonicalize(result.state).length} 字节`);
  return 0;
}

/**
 * 批量跑局 —— D3 验收标准第 3 条要的那个能力，也是调数值的主要工具。
 *
 * 输出破产率 / 年末权益中位数 / 订单命中率。这三个数就是数值平衡的仪表盘：
 * 破产率太高说明成本侧太重或产能爬坡太慢，命中率太低说明接单与产能不匹配。
 */
function runBatch(count: number): number {
  setStrictMoneyChecks(false);
  const teams = Number(arg('--teams') ?? '6');
  const years = RULES.global.years;
  const baseSeed = arg('--seed') ?? '1';
  const names = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛'].slice(0, teams);

  const equities: number[] = [];
  let bankrupt = 0;
  let delivered = 0;
  let won = 0;
  let defaulted = 0;
  let companies = 0;

  const started = Date.now();
  for (let i = 0; i < count; i++) {
    const session = withOverrides(GOLDEN_SESSION, {
      seed: `${baseSeed}:${i}`,
      teamCount: teams,
      // 批量跑局关掉逐步不变量自检换速度；正确性由测试套件保证
      devChecks: false,
      strictLeasedChangeover: true,
    });
    const result = playGame(RULES, session, names.map((n) => createRuleBot(n)), names);
    for (const s of result.stats) {
      equities.push(s.finalEquityFen);
      if (s.bankrupt) bankrupt += 1;
      delivered += s.ordersDelivered;
      won += s.ordersWon;
      defaulted += s.ordersDefaulted;
      companies += 1;
    }
  }

  equities.sort((a, b) => a - b);
  const median = equities[Math.floor(equities.length / 2)] ?? 0;
  const pct = (n: number, d: number): string => (d === 0 ? '—' : `${Math.round((n / d) * 100)}%`);

  line(`── 批量模拟：${count} 局 × ${teams} 队 × ${years} 年 ──────────────`);
  line(`  公司数        ${companies}`);
  line(`  破产率        ${pct(bankrupt, companies)}  (${bankrupt} 家)`);
  line(`  年末权益中位  ${fenToW(median)}W    最差 ${fenToW(equities[0] ?? 0)}W · 最好 ${fenToW(equities[equities.length - 1] ?? 0)}W`);
  line(`  订单命中率    ${pct(delivered, won)}  (交付 ${delivered} / 接单 ${won}，违约 ${defaulted})`);
  line(`  耗时          ${Date.now() - started} ms`);
  return 0;
}

function main(): number {
  if (has('--no-strict-money')) setStrictMoneyChecks(false);

  const replayPath = arg('--replay');
  if (replayPath !== null && replayPath !== '') return runReplay(replayPath);
  if (has('--smoke')) return runSmoke();
  const batch = arg('--batch');
  if (batch !== null && batch !== '') return runBatch(Number(batch));

  line('Alice · 大冒险 · 引擎无头入口');
  line('');
  line('  --replay <file>   重放 golden 指令流并逐条核对');
  line('  --strict          严格档（租赁线转产照收 2W，年末权益 51 而非 53）');
  line('  --trace           打印逐条指令的现金轨迹');
  line('  --smoke           快进整局，检查不变量');
  line('  --batch <n>       批量跑 n 局，输出破产率/权益中位数/订单命中率');
  line('  --teams <n>       批量模拟的队数（默认 6）');
  line('  --seed <s>        指定随机种子');
  return 0;
}

exit(main());
