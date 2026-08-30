// server/auth.ts —— 访问控制
//
// ┌────────────────────────────────────────────────────────────────────────┐
// │ 07 §C.4 提出的那个新问题：**公网可达 ≠ 只内部用。**                     │
// │                                                                        │
// │ D2 说「只内部用，不公开发布」，那是指不对外分发，不等于访问不到。        │
// │ D13 把服务放上公网之后，域名谁都能打开。不加门槛的话：                  │
// │   · 任何人都能开局，把服务器塞满                                       │
// │   · 任何人都能进讲师控台，用上帝模式改数据                             │
// │   · 学生可以在课后自己开局，把订单池摸透 —— 而订单池是按 seed 派生的，   │
// │     摸透一次就等于知道了下节课每一格有几张什么单                       │
// └────────────────────────────────────────────────────────────────────────┘
//
// 分层与 C.4 定的一致：
//
//   | 层       | 门槛                                    |
//   |----------|-----------------------------------------|
//   | 讲师控台 | 一个固定密码（环境变量注入）+ 长效 cookie |
//   | 学生端   | 房间码 + 房间生命周期（课后即失效）       |
//   | 站点整体 | **不加门槛** —— 学生要能直接访问          |
//
// 明确**不做**：账号系统、注册、找回密码、OAuth。
// 房间码 + 一个讲师密码对「一个班、一学期」这个规模足够，
// 而每多一层，课前十分钟就多一件会出错的事。

import { env } from 'node:process';

import { newToken, tokenEquals } from './ids.ts';

/** 环境变量名。**密码不进代码库** —— 这是这个文件唯一的硬要求 */
export const PASSWORD_ENV = 'SANDBOX_HOST_PASSWORD';

/** 讲师会话有效期：一学期。Alice 老师登一次记住即可（C.4「长效 cookie」） */
export const SESSION_TTL_MS = 120 * 24 * 60 * 60 * 1000;

export type Auth = {
  /** 密码对不对 */
  check(password: string): boolean;
  /** 发一个会话令牌 */
  issue(nowMs: number): string;
  /** 这个令牌还有效吗 */
  valid(token: string, nowMs: number): boolean;
  revoke(token: string): void;
  /** 没配环境变量时，启动横幅要把随机生成的那个念出来 */
  generatedPassword(): string | null;
};

export function createAuth(explicit?: string): Auth {
  const fromEnv = env[PASSWORD_ENV];
  const configured = explicit ?? (fromEnv === undefined || fromEnv === '' ? null : fromEnv);
  // 没配就随机生成一个并在启动时打印。**不给默认密码** ——
  // 「admin/123456」这种默认值在公网上等于没有门
  const generated = configured === null ? newToken().slice(0, 12) : null;
  const password = configured ?? generated ?? '';

  const sessions = new Map<string, number>();

  return {
    check(input: string): boolean {
      // 定长比较。公网上「谁能访问到这个端点」不再由教室的墙来保证
      return input.length > 0 && tokenEquals(input, password);
    },
    issue(nowMs: number): string {
      const token = newToken();
      sessions.set(token, nowMs + SESSION_TTL_MS);
      return token;
    },
    valid(token: string, nowMs: number): boolean {
      const until = sessions.get(token);
      if (until === undefined) return false;
      if (nowMs > until) {
        sessions.delete(token);
        return false;
      }
      return true;
    },
    revoke(token: string): void {
      sessions.delete(token);
    },
    generatedPassword(): string | null {
      return generated;
    },
  };
}

// ============================================================================
// Cookie
// ============================================================================

export const SESSION_COOKIE = 'sandbox_host';

/**
 * 种一个会话 cookie。
 *
 * `HttpOnly` —— JS 读不到，于是一个 XSS 偷不走讲师身份。
 * `SameSite=Lax` —— 别的站点发过来的 POST 带不上它。
 * **`Secure` 由部署决定**：D13 定的是 HTTPS（Caddy 自动证书），
 * 但开发时跑 http://localhost，写死 Secure 会让本地登录直接失效 ——
 * 而那种失败长得像「密码错了」，能耗掉半小时。
 */
export function sessionCookie(token: string, secure: boolean): string {
  const bits = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) bits.push('Secure');
  return bits.join('; ');
}

export function clearCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

/** 从请求头里挑出会话令牌 */
export function readCookie(header: string | undefined): string {
  if (header === undefined) return '';
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === SESSION_COOKIE) return part.slice(eq + 1).trim();
  }
  return '';
}
