#!/usr/bin/env node
// tools/show-prompt.mjs —— 把「说给模型听的话」原样打出来
//
//     node tools/show-prompt.mjs                     第 1 年年初的规划调用
//     node tools/show-prompt.mjs --year 4            让机器人先真打到第 4 年
//     node tools/show-prompt.mjs --bid               订货会试探轮
//     node tools/show-prompt.mjs --bid --formal      订货会正式轮（带热度反馈）
//     node tools/show-prompt.mjs --persona cautious  换一种性格看看
//
// ---------------------------------------------------------------------------
// 为什么值得有这么一个东西
//
// 使用者的原话是**「调整一下 llm 的提示词，感觉现在不够强大」**。
// 而「调 prompt」这件事没有反馈回路是调不动的：改一句话之后，你想看的是
// **模型实际收到的那一整条**长什么样 —— 包括规则底稿被规则参数填成了什么、
// 替它算好的那几个数在这个局面下是多少、订货会那一段读起来通不通顺。
//
// 在此之前想看这些只能临时加一行 console.log 再删掉。加过三次就该做成工具。
//
// ⚠️ **一个网络请求都不发。** 它调的是 `server/llm/seat.ts` 里那两个纯函数
//    （`planPrompt` / `bidPrompt`），而那正是 `askPlan` / `askBid` 真正用的同一份 ——
//    所以这里打出来的，逐字节就是发出去的那一条。各自现拼一份的工具比没有更坏。
//
// 局面是**让规则机器人真打出来的**，不是手捏的：手捏的局面永远是干净的
// （没有在建工程、没有欠单、没有在途原料），而那恰恰是最不需要看的局面。

import { RULES } from '../engine/rules.ts';
import { redactFor } from '../engine/redact.ts';
import { playGame } from '../engine/runner.ts';
import { createRuleBot } from '../engine/seats/rule-bot.ts';
import { DEV_SESSION, withOverrides } from '../engine/session.ts';
import { STEPS_PER_YEAR } from '../engine/flow.ts';
import { bidPrompt, planPrompt } from '../server/llm/seat.ts';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 ? (argv[i + 1] ?? fallback) : fallback;
};
const has = (name) => argv.includes(name);

const teams = Number(arg('--teams', '3'));
const year = Math.max(1, Math.min(RULES.global.years, Number(arg('--year', '1'))));
const persona = arg('--persona', 'balanced');
const seatId = arg('--seat', 'S1');

const names = Array.from({ length: teams }, (_, i) => `T${i + 1}`);
const session = withOverrides(DEV_SESSION, {
  seed: arg('--seed', 'prompt'),
  teamCount: teams,
  devChecks: false,
  disclosure: 'ranksOnly',
});

// 跑到目标年份的年初。第 1 年就是开局状态，不用跑
const bots = names.map((n) => createRuleBot(n));
const state =
  year === 1
    ? playGame(RULES, session, bots, names, 0).state
    : playGame(RULES, session, bots, names, (year - 1) * STEPS_PER_YEAR).state;

const obs = redactFor(seatId, state, RULES, session);
const plan = bots[0].planYear(obs, RULES);

const prompt = has('--bid')
  ? bidPrompt(
      RULES,
      persona,
      obs,
      plan,
      // 正式轮才有热度。这里给一份**造出来的**热度，只为看这一段排版
      has('--formal')
        ? {
            wouldWin: 0,
            heat: [
              { market: 'local', product: 'P1', contenders: 3, unsold: 0 },
              { market: 'local', product: 'P2', contenders: 1, unsold: 2 },
              { market: 'regional', product: 'P2', contenders: 2, unsold: 1 },
            ],
          }
        : null,
    )
  : planPrompt(RULES, persona, obs);

const rule = (label) => `\n${'═'.repeat(20)} ${label} ${'═'.repeat(20)}`;
console.log(
  `局面：第 ${obs.year} 年 · ${obs.phase} · Q${obs.quarter} · 席位 ${seatId} · ${teams} 队 · 性格 ${persona}`
    + `　（${has('--bid') ? (has('--formal') ? '订货会正式轮' : '订货会试探轮') : '年度规划'}）`,
);
console.log(rule('SYSTEM'));
console.log(prompt.system);
console.log(rule('USER'));
console.log(prompt.user);
console.log(
  `\n──── system ${prompt.system.length} 字符 · user ${prompt.user.length} 字符 · `
    + `合计约 ${Math.round((prompt.system.length + prompt.user.length) / 1.6)} token（中文粗估）`,
);
