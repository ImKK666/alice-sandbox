// tools/llm-probe.mjs —— 对着你自己的网关，把每一种拼法都试一遍
//
//     node tools/llm-probe.mjs
//     node tools/llm-probe.mjs --model gemini-2.5-flash
//     node tools/llm-probe.mjs --base https://别的网关 --key sk-xxx
//
// 不用重新输 key：默认从 `data/llm.json` 读（讲师控台存的那份）。
//
// ---------------------------------------------------------------------------
// 为什么要有这个东西
//
// 控台上的「自检」只告诉你通没通。真正卡住的时候你需要知道的是**网关到底回了什么** ——
// 404 是「这个网关不转发列模型那个接口」，401 是「key 的放法不对」，
// 而一段 HTML 是「你把浏览器用的地址填进来了」。这三种的修法完全不同。
//
// ⚠️ 它**会真的发网络请求**，所以不在 `ci.sh` 里（M7 验收第 5 条：`node --test`
//    一个请求都不许发）。这是一个人拿着手动跑的排障工具。
//
// ⚠️ 屏幕上不打印 key，只打印末四位。

import { readFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const arg = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

// ---------------------------------------------------------------- 读配置

let stored = {};
try {
  stored = JSON.parse(readFileSync(arg('--data') ?? 'data/llm.json', 'utf8'));
} catch {
  stored = {};
}
const settings = stored.settings ?? {};
const baseUrl = (arg('--base') ?? settings.baseUrl ?? '').replace(/\/+$/, '');
const apiKey = arg('--key') ?? stored.apiKey ?? process.env.GEMINI_API_KEY ?? '';
const model = arg('--model') ?? settings.model ?? 'gemini-2.5-flash';
const timeoutMs = Number(arg('--timeout') ?? settings.timeoutMs ?? 20000);

if (baseUrl === '' || apiKey === '') {
  console.error('没有网关地址或 key。先在讲师控台里填一次，或者用 --base / --key 传进来。');
  process.exit(1);
}

const tail = apiKey.length >= 4 ? apiKey.slice(-4) : '';
console.log(`网关   ${baseUrl}`);
console.log(`key    末四位 ${tail}（长度 ${apiKey.length}）`);
console.log(`模型   ${model}`);
console.log(`超时   ${timeoutMs} 毫秒`);
console.log('');

// ---------------------------------------------------------------- 试的矩阵
//
// 三个维度乘起来。真机上出问题的从来不是「代码写错了」，
// 而是「这个网关跟我猜的不是同一种」，所以只能全试一遍看谁活。

/** ① 前缀：baseUrl 后面还要不要接 /v1beta */
const prefixes =
  baseUrl.endsWith('/v1beta') || baseUrl.endsWith('/v1')
    ? [{ name: '（你的地址里已经带了版本段，直接接）', path: '' }]
    : [
        { name: '{base}/v1beta/…', path: '/v1beta' },
        { name: '{base}/v1/…（有些网关只开 v1）', path: '/v1' },
        { name: '{base}/…（网关自己补版本段）', path: '' },
      ];

/** ② key 放哪 */
const placements = [
  { name: 'x-goog-api-key 请求头', headers: { 'x-goog-api-key': apiKey }, query: '' },
  { name: '?key= 查询串', headers: {}, query: `key=${encodeURIComponent(apiKey)}` },
  { name: 'Authorization: Bearer', headers: { authorization: `Bearer ${apiKey}` }, query: '' },
];

/** ③ 打哪个接口 */
const endpoints = [
  {
    name: '列模型 ListModels（自检用它填下拉）',
    method: 'GET',
    path: '/models',
    body: undefined,
  },
  {
    name: `真正生成 generateContent（${model}）`,
    method: 'POST',
    path: `/models/${encodeURIComponent(model)}:generateContent`,
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
      generationConfig: { maxOutputTokens: 8 },
    }),
  },
];

const hide = (s) => (apiKey === '' ? s : s.split(apiKey).join(`…${tail}`));

async function once(prefix, placement, endpoint) {
  let url = `${baseUrl}${prefix.path}${endpoint.path}`;
  if (placement.query !== '') url += `?${placement.query}`;
  const headers = { 'content-type': 'application/json', ...placement.headers };
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: endpoint.method,
      headers,
      ...(endpoint.body === undefined ? {} : { body: endpoint.body }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    return { status: res.status, text, ms: Date.now() - started, type: res.headers.get('content-type') ?? '' };
  } catch (err) {
    return { status: 0, text: String(err?.message ?? err), ms: Date.now() - started, type: '' };
  }
}

/** 把回文压成一行人话 */
function digest(r) {
  if (r.status === 0) return `连不上：${r.text.slice(0, 120)}`;
  if (r.type.includes('text/html')) return 'HTML —— 这不是 API 地址，多半填成了网页地址';
  try {
    const b = JSON.parse(r.text);
    if (Array.isArray(b.models)) {
      const usable = b.models.filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'));
      return `${b.models.length} 个模型，其中 ${usable.length} 个能生成：${usable
        .slice(0, 6)
        .map((m) => (m.name ?? '').replace(/^models\//, ''))
        .join(' ')}`;
    }
    if (Array.isArray(b.data)) {
      return `★ 这是 **OpenAI 兼容**的回文（models[].data），不是 Gemini 原生的。${b.data.length} 个模型`;
    }
    if (b.candidates !== undefined) {
      const t = b.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
      return `生成成功：「${t.trim().slice(0, 40)}」`;
    }
    if (b.error !== undefined) {
      return `${b.error.status ?? ''} ${b.error.message ?? ''}`.trim().slice(0, 160);
    }
    return r.text.slice(0, 160);
  } catch {
    return r.text.slice(0, 160);
  }
}

// ---------------------------------------------------------------- 跑

const wins = [];
for (const endpoint of endpoints) {
  console.log(`── ${endpoint.name} ${'─'.repeat(Math.max(0, 56 - endpoint.name.length))}`);
  for (const prefix of prefixes) {
    for (const placement of placements) {
      const r = await once(prefix, placement, endpoint);
      const mark = r.status === 200 ? '✅' : r.status === 0 ? '💥' : '  ';
      const label = `${prefix.name} + ${placement.name}`;
      console.log(`${mark} ${String(r.status).padStart(3)} ${String(r.ms).padStart(5)}ms  ${label}`);
      console.log(`        ${hide(digest(r))}`);
      if (r.status === 200) wins.push({ endpoint: endpoint.name, prefix, placement });
    }
  }
  console.log('');
}

// ---------------------------------------------------------------- 结论

if (wins.length === 0) {
  console.log('❌ 一种都不通。按上面的状态码看：');
  console.log('   401 / 403  → key 不对，或者这个网关要的是另一种放法');
  console.log('   404        → 路径拼错了，或者这个网关不转发这个接口');
  console.log('   HTML       → 填的是网页地址不是 API 地址');
  console.log('   连不上      → 网关地址打不开，或者要走代理');
  process.exit(1);
}

console.log('✅ 通了的组合：');
for (const w of wins) console.log(`   ${w.endpoint} ← ${w.prefix.name} + ${w.placement.name}`);
const gen = wins.find((w) => w.endpoint.startsWith('真正生成'));
const list = wins.find((w) => w.endpoint.startsWith('列模型'));
console.log('');
if (gen !== undefined && list === undefined) {
  console.log('★ 生成能用、列模型不能用 —— 这很常见：很多代理网关只转发 generateContent。');
  console.log('  控台里**手填模型名**就能用，自检那一步已经改成「列不出来就直接试生成」。');
}
if (gen === undefined) {
  console.log('⚠️ 列模型通了但生成不通 —— 多半是模型名不对。用上面列出来的那几个试：');
  console.log('  node tools/llm-probe.mjs --model <上面某一个>');
}
