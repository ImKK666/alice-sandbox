// server/http.ts —— 零依赖的 HTTP 小工具
//
// 没有 express、没有 koa、没有任何中间件框架。要处理的端点有九个，
// 其中八个是「读 JSON、调一个纯函数、回 JSON」。为这个装一套框架，
// 换来的是一个要跟着升级的依赖和一层要在出问题时读懂的抽象。
//
// 07 §部署形态：同进程 serve 静态前端和 API，零 CORS、零二次部署。
// 所以这里也顺带管静态文件 —— 一个 `dist/` 目录，五种 MIME，没了。

import { createReadStream, existsSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';

export const JSON_LIMIT = 1_000_000;

/** 读请求体并解析 JSON。超限直接拒 —— 学生机不该发一兆的排队 */
export async function readJson<T>(req: IncomingMessage): Promise<T | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > JSON_LIMIT) return null;
    chunks.push(buf);
  }
  if (chunks.length === 0) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
  } catch {
    return null;
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(text);
}

export function sendText(res: ServerResponse, status: number, body: string, type = 'text/plain; charset=utf-8'): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

/**
 * 开一条 SSE。
 *
 * `X-Accel-Buffering: no` 是给反向代理看的 —— D13 把服务放到了公网，
 * 前面大概率有一层 nginx，而 nginx 默认会缓冲响应体，
 * 于是 SSE 变成「攒够 4KB 才推一次」：讲师点了冻结，学生那边过半分钟才黑屏。
 * 这个故障的现象是「有时候慢有时候不慢」，在本机永远复现不出来。
 */
export function openSse(res: ServerResponse): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  // 先冲一个注释出去，让浏览器立刻把连接判定为已建立
  res.write(': open\n\n');
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/**
 * 静态文件。找不到就返回 false，交给调用方兜底。
 *
 * ⚠️ 路径穿越必须挡住。`normalize` 之后再确认它仍在 root 之下 ——
 *    只做字符串替换（把 `..` 删掉）是挡不住的：`....//` 删一次还剩 `../`。
 */
export function serveStatic(root: string, urlPath: string, res: ServerResponse): boolean {
  const rootAbs = resolve(root);
  const rel = normalize(decodeURIComponent(urlPath)).replace(/^([/\\])+/, '');
  const full = resolve(join(rootAbs, rel));
  if (full !== rootAbs && !full.startsWith(rootAbs + sep)) return false;
  if (!existsSync(full) || !statSync(full).isFile()) return false;

  res.writeHead(200, {
    'content-type': MIME[extname(full).toLowerCase()] ?? 'application/octet-stream',
    'cache-control': 'no-cache',
  });
  createReadStream(full).pipe(res);
  return true;
}

/** 请求里的查询串 */
export function query(req: IncomingMessage): URLSearchParams {
  const i = (req.url ?? '').indexOf('?');
  return new URLSearchParams(i < 0 ? '' : (req.url ?? '').slice(i + 1));
}

export function pathOf(req: IncomingMessage): string {
  const url = req.url ?? '/';
  const i = url.indexOf('?');
  return i < 0 ? url : url.slice(0, i);
}
