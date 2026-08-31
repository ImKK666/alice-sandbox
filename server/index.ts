#!/usr/bin/env node
// server/index.ts —— 开课入口
//
// 用法：
//   node server/index.ts                          生产形态：只有讲师能建房
//   node server/index.ts --room 6                 起来就开一个 6 队的房间（省事）
//   node server/index.ts --resume --code ABC123   房间码复活，接着上次课打
//   node server/index.ts --port 8080 --data ./data --secure
//   node server/index.ts --solo 0                 关掉「单人对战 AI」（默认同时最多 24 局）
//
// 讲师密码走环境变量 `SANDBOX_HOST_PASSWORD`（**不进代码库**）。
// 没配就随机生成一个并在启动时打印一次 —— 不给默认密码，
// 「admin/123456」这种默认值在公网上等于没有门。
//
// D13 定的是**直接公网部署**：服务端跑在用户已有的服务器上，域名与备案均已具备。
// 所以这里没有二维码、没有网卡 IP 枚举、没有 `开课.bat` ——
// 那些是局域网自托管方案的东西，D13 已整段作废。Alice 老师的入口是一个网址。
//
// ⚠️ 本文件与 `engine/cli.ts` 一样是**入口点不是内核**：读命令行、往终端打印。

import { argv, env, exit, stdout } from 'node:process';

import { RULES } from '../engine/rules.ts';
import { serve } from './hub.ts';
import { PASSWORD_ENV } from './auth.ts';
import { S } from './text.ts';

function arg(name: string): string | null {
  const i = argv.indexOf(name);
  if (i < 0) return null;
  return argv[i + 1] ?? '';
}

const has = (name: string): boolean => argv.includes(name);
const line = (text: string): void => void stdout.write(`${text}\n`);

const portText = arg('--port') ?? env['PORT'] ?? '8080';
const port = Number(portText);
if (!Number.isSafeInteger(port) || port < 0) {
  line(S.ops.badPort(portText));
  exit(1);
}

const teams = Number(arg('--room') ?? arg('--teams') ?? '0');
const seed = arg('--seed') ?? 'classroom';
const code = arg('--code');
const openRoom = teams > 0 || code !== null || has('--resume');

const hub = await serve({
  port,
  staticRoot: arg('--static') ?? 'dist',
  dataDir: arg('--data') ?? 'data',
  resume: has('--resume'),
  secureCookies: has('--secure'),
  ...(code === null ? {} : { code }),
  session: { seed, ...(teams > 0 ? { teamCount: teams } : {}) },
  ...(openRoom ? { seatNames: Array.from({ length: teams > 0 ? teams : 6 }, (_, i) => `${i + 1}`) } : {}),
  requireJoinApproval: !has('--open'),
  turnTimeoutMs: Number(arg('--turn-seconds') ?? '20') * 1000,
  groupTimeoutMs: Number(arg('--group-seconds') ?? '0') * 1000,
  // 单人对战 AI：谁都能开，所以要有个数封住。`--solo 0` = 这台服务器不开放这个模式
  soloMax: Number(arg('--solo') ?? '24'),
});

const base = arg('--url') ?? hub.url();
const generated = hub.auth().generatedPassword();

line('');
line(`  ${S.banner.title}`);
line(`  ${'─'.repeat(46)}`);
line(`  ${S.banner.listening(base)}`);
if (openRoom) {
  line(`  ${S.banner.roomCode(hub.code())}`);
  line(`  ${S.banner.projector(`${base}/projector?code=${hub.code()}`)}`);
}
line(`  ${S.banner.studentHint}`);
line('');
if (generated === null) {
  line(`  ${S.banner.passwordFromEnv(PASSWORD_ENV)}`);
} else {
  line(`  ${S.banner.password(generated)}`);
  line(`  ${S.banner.passwordHint(PASSWORD_ENV)}`);
}
line(`  ${S.banner.hostUrl(`${base}/?host=1`)}`);
line(`  ${S.banner.hostWarning}`);
line('');
line(`  ${RULES.global.years} ${S.banner.yearsWord} · seed=${seed}`);
line(`  ${S.banner.healthHint(`${base}/health`)}`);
line(`  ${S.banner.stopHint}`);
line('');
