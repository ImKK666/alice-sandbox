// tools/check-tracked.mjs —— 源码不许被 .gitignore 悄悄吃掉
//
// ┌────────────────────────────────────────────────────────────────────┐
// │ 真事：`.gitignore` 里有一行 `data/`（本意是忽略运行期的事件日志），   │
// │ 而 git 的裸目录模式在**任意层级**上匹配 —— 于是                      │
// │   docs/data/rules.config.json     整个数值层                        │
// │   docs/data/demo-year1.golden.json golden 回归重放的那一份           │
// │ 一起被忽略掉了，而且悄无声息：本地什么都好，                          │
// │ **换一台机器 clone 下来连 `./ci.sh` 都跑不起来。**                   │
// │ 一直到部署上服务器、构建报「找不到 rules.config.json」才暴露。        │
// └────────────────────────────────────────────────────────────────────┘
//
// 判据写成「**这些目录下不许有被忽略的文件**」，而不是「rules.config.json 要在」：
// 后者只挡住这一次，前者挡住这一类 —— 明天有人加一个 `assets/` 或者
// `cache/` 到 .gitignore，同样会在别处误伤，而这条会当场红。
//
// 不在 git 仓库里（比如部署到服务器上的那一份）就跳过 —— 那时无从判断，
// 而且也不需要判断。

import { execFileSync } from 'node:child_process';

/** 这些目录下的东西都是**源码或资产**，一个都不该被忽略 */
const SOURCE_DIRS = ['engine', 'server', 'web', 'tools', 'deploy', 'docs'];

/** 这些是真正的产物，忽略它们是对的 */
const ALLOWED = [
  /^dist\//,
  /^dist-classroom\//,
  /^node_modules\//,
  /(^|\/)\.DS_Store$/,
  /\.log$/,
  /\.jsonl$/,
];

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

try {
  git('rev-parse', '--git-dir');
} catch {
  console.log('✓ 不在 git 仓库里，跳过「源码有没有被忽略」这一条');
  process.exit(0);
}

// `--ignored=matching` 才会逐个文件列出来；`--ignored` 只给目录名。
//
// ⚠️ **必须加 `-z`。** 不加的话 git 会把非 ASCII 路径**加引号并转义成八进制**
//    （`"docs/data/\346\226\260..."`），而这个仓库里中文文件名很常见 ——
//    于是「以 docs/ 开头」这个判断对它们全部失效，检查器看着全绿。
//    这条自检自己就被这一点骗过一次。`-z` 用 NUL 分隔、不转义、不加引号。
const out = git('status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=all');
const ignored = out
  .split('\0')
  .filter((entry) => entry.startsWith('!! '))
  .map((entry) => entry.slice(3))
  .filter((path) => path !== '');

const bad = ignored.filter((path) => {
  if (ALLOWED.some((re) => re.test(path))) return false;
  return SOURCE_DIRS.some((dir) => path === dir || path.startsWith(`${dir}/`));
});

if (bad.length > 0) {
  console.error('✗ 这些文件在源码目录里，却被 .gitignore 忽略了：');
  for (const path of bad.slice(0, 30)) console.error(`    ${path}`);
  if (bad.length > 30) console.error(`    …… 还有 ${bad.length - 30} 个`);
  console.error('');
  console.error('  换一台机器 clone 下来就没有它们 —— 而本地一切正常，所以这类问题一路藏到部署那天。');
  console.error('  多半是 .gitignore 里写了不带前导斜杠的目录名（`data/` 会在任意层级匹配，`/data/` 才只匹配根目录）。');
  process.exit(1);
}

console.log(`✓ 源码目录里没有被忽略的文件（扫了 ${SOURCE_DIRS.join(' / ')}）`);
