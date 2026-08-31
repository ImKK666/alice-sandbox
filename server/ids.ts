// server/ids.ts —— 房间码与令牌
//
// 07 §持久化与认证定的三样东西，精确对应教室里的三个真实威胁：
//
//   | 威胁       | 对策                                        |
//   |------------|---------------------------------------------|
//   | 进错队     | 房间码 + 席位选择页永远显示「我是谁 / 换个身份」|
//   | 误入控台   | 服务端启动时**只在控制台打印一次**的 HOST 令牌 |
//   | 冒充别队   | 128 位随机 seatToken + 默认开启的讲师审批入队  |
//
// 零注册、零密码，学生 30 秒进场。没有 JWT、没有 OAuth ——
// 那些解决的问题这里一个都不存在，代价却是第一节课前十分钟花在注册上。
//
// ---------------------------------------------------------------------------
// 房间码为什么用 Crockford base32
//
// 因为它要被**投影到幕布上、由学生照着敲**。Crockford 的字母表
// `0123456789ABCDEFGHJKMNPQRSTVWXYZ` 恰好剔掉了 I / L / O / U 四个字母：
// 前三个在投影上与 1 / 1 / 0 认错，U 被剔是为了避免拼出脏话。
// 这不是密码学考虑，是**教室后排看不清**这个考虑。
//
// ⚠️ 本文件是服务端唯一读随机源的地方，理由与 clock.ts 同构：
//    引擎的随机必须可复现（走 seed），而令牌的随机必须不可预测（走 crypto）。
//    两者放在一起会出「用 seedRng 生成 token」这种看起来能跑的灾难，
//    所以在文件级别把它们分开。

import { randomBytes } from 'node:crypto';

/** Crockford base32：无 I / L / O / U */
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export const ROOM_CODE_LENGTH = 6;

/**
 * 生成房间码。默认 6 位 = 32^6 ≈ 10.7 亿种，
 * 而同时存在的房间是个位数 —— 撞码的概率与「猜中」的概率都可以忽略。
 */
export function newRoomCode(length: number = ROOM_CODE_LENGTH): string {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += CROCKFORD[(bytes[i] ?? 0) % CROCKFORD.length];
  }
  return out;
}

/**
 * 把学生敲进来的房间码规范化。
 *
 * 大小写不敏感；并且把三对**投影上认错的字符**折回去：
 * I/L → 1、O → 0、U → V。老师念「哦」学生敲 O 而码里是 0，这在课堂上一定会发生一次。
 */
export function normalizeRoomCode(input: string): string {
  let out = '';
  for (const ch of input.toUpperCase()) {
    if (ch === ' ' || ch === '-' || ch === '_') continue;
    if (ch === 'I' || ch === 'L') out += '1';
    else if (ch === 'O') out += '0';
    else if (ch === 'U') out += 'V';
    else out += ch;
  }
  return out;
}

/** 128 位随机令牌，十六进制。seatToken 与 HOST 令牌都用它 */
export function newToken(): string {
  return randomBytes(16).toString('hex');
}

/**
 * 一局的随机种子。
 *
 * ⚠️ 单人练习局的种子**必须由服务端生成，不能由客户端指定**，而理由不是随机性 ——
 *    是本目录 `hub.ts` 头部那句话：「订单池是按 seed 派生的，摸透一次就等于知道了
 *    下节课每一格有几张什么单」。让学生自己填种子，等于把课堂那一局的订单池
 *    拿去线下预演二十遍。
 *
 * 走 crypto 而不是引擎的 seedRng：这是「不该被猜到」的随机，与令牌同一类。
 */
export function newSeed(): string {
  return randomBytes(6).toString('hex');
}

/**
 * 定长比较。
 *
 * 说实话：这里的时序侧信道在一个 30 人的教室里不是真实威胁。
 * 之所以还是写成定长比较，是因为**代价是一行**，而将来 D13 把服务放到公网上之后
 * 「谁能访问到这个端点」这件事就不再由教室的墙来保证了。
 */
export function tokenEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
