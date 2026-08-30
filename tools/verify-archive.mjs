#!/usr/bin/env node
// tools/verify-archive.mjs —— 存档恢复演练
//
// 07 §C.5 里那句最重要的话：**「定期真的做一次恢复演练，没验证过的备份等于没有。」**
//
// 所以 `deploy/backup.sh` 打完包不是就完了 —— 它会把刚打的那一份解开，
// 交给这个脚本用**真的引擎**重放一遍。重放不出来就非零退出，cron 会发邮件。
//
// 「只打了包、从没验过」的备份会在你最需要它的那天告诉你它是空的 ——
// 而那一天是「上节课的六支队伍回不来了」。
//
// 用法：node tools/verify-archive.mjs <存档目录>

import { readdirSync, statSync } from 'node:fs';
import { argv, exit, stdout } from 'node:process';
import { join } from 'node:path';

import { checkAll } from '../engine/invariants.ts';
import { RULES } from '../engine/rules.ts';
import { recover } from '../server/persist.ts';

const dir = argv[2];
if (dir === undefined) {
  stdout.write('用法：node tools/verify-archive.mjs <存档目录>\n');
  exit(2);
}

const files = readdirSync(dir).filter((f) => f.endsWith('.jsonl') && statSync(join(dir, f)).isFile());
if (files.length === 0) {
  stdout.write(`✗ ${dir} 里一个存档都没有 —— 备份是空的\n`);
  exit(1);
}

let failed = 0;
for (const file of files.sort()) {
  const path = join(dir, file);
  let report;
  try {
    report = recover(path, RULES);
  } catch (err) {
    stdout.write(`  ✗ ${file} 重放时抛异常：${String(err)}\n`);
    failed++;
    continue;
  }
  if (report === null) {
    stdout.write(`  ✗ ${file} 读不出来（没有 header？）\n`);
    failed++;
    continue;
  }

  // 光「能读出来」不算数 —— 还要**恢复出来的状态本身是自洽的**。
  // 资产 = 负债 + 权益 是 D10 裁定优先级第 1 条「不能凭空生钱」的自动化防线，
  // 拿它来验存档等于顺手确认了「这份账没在备份/恢复的路上被弄坏」
  const broken = checkAll(report.state, RULES);
  if (broken !== null) {
    stdout.write(`  ✗ ${file} 恢复出来的状态不自洽：${broken}\n`);
    failed++;
    continue;
  }

  const s = report.state;
  const cash = s.seats.map((x) => `${x.name} ${x.cashFen / 100}W`).join(' · ');
  stdout.write(
    `  ✓ ${file}  第 ${s.year} 年 ${s.phase} 第 ${s.step} 步 · 重放 ${report.moves.length - report.skipped} 条移动`
      + `${report.truncated > 0 ? ` · 丢弃残行 ${report.truncated}` : ''}\n    ${cash}\n`,
  );
}

if (failed > 0) {
  stdout.write(`✗ 恢复演练未通过：${failed} / ${files.length} 份存档有问题\n`);
  exit(1);
}
stdout.write(`✓ 恢复演练通过（${files.length} 份存档全部重放成功且状态自洽）\n`);
