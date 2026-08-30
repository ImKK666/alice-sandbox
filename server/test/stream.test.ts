// 帧缓冲与 Last-Event-ID 补齐（M5 验收第 3 条的可单测部分）
//
// 端到端那一半（真拔连接、EventSource 自动重连）在 e2e.test.ts 里。

import test from 'node:test';
import assert from 'node:assert/strict';

import { encodeFrame, encodeHeartbeat, parseLastEventId, type Frame } from '../protocol.ts';
import { createFrameLog, FRAME_BUFFER } from '../stream.ts';

function frame(id: number): Frame {
  return {
    id,
    room: {
      code: 'X',
      roomPhase: 'playing',
      frozen: false,
      year: 1,
      quarter: 1,
      totalYears: 6,
      seats: [],
      group: null,
      groupRemainingMs: null,
      pendingJoins: [],
    },
    head: null,
    newEvents: [],
    resetLog: false,
    draft: null,
    rejections: [],
  };
}

test('缺口在缓冲区内 → 只补那几帧（断 30 秒通常只错过 1~3 帧）', () => {
  const log = createFrameLog();
  for (let i = 1; i <= 10; i++) log.push(frame(i));

  const missed = log.since(7);
  assert.notEqual(missed, null);
  assert.deepEqual(missed?.map((f) => f.id), [8, 9, 10], '只补 8/9/10 三帧，不是把十帧全发一遍');
});

test('已经是最新的 → 补零帧，不做无谓的下行', () => {
  const log = createFrameLog();
  for (let i = 1; i <= 5; i++) log.push(frame(i));
  assert.deepEqual(log.since(5), []);
  assert.deepEqual(log.since(9), [], '客户端报了个比服务端还新的 id（不该发生），也不能崩');
});

test('★ 缺口比缓冲区还老 → 返回 null，让调用方发全量', () => {
  const log = createFrameLog();
  for (let i = 1; i <= FRAME_BUFFER + 20; i++) log.push(frame(i));
  assert.equal(log.since(3), null, '第 3 帧早滚出去了，补不齐就该说补不齐');
  assert.notEqual(log.since(FRAME_BUFFER + 15), null, '近的还在');
});

test('首次连接（没带 id、缓冲为空）拿到空数组，由调用方发全量', () => {
  const log = createFrameLog();
  assert.deepEqual(log.since(0), []);
  assert.equal(log.lastId(), 0);
});

test('缓冲区不会无限长', () => {
  const log = createFrameLog();
  for (let i = 1; i <= FRAME_BUFFER * 3; i++) log.push(frame(i));
  const all = log.since(0);
  // since(0) 在缓冲已滚动的情况下返回 null（0 比 first-1 还老）
  assert.equal(all, null);
  assert.equal(log.lastId(), FRAME_BUFFER * 3);
});

test('SSE 编帧：id 行在前，数据是单行 JSON，空行分帧', () => {
  const text = encodeFrame(frame(42));
  const lines = text.split('\n');
  assert.equal(lines[0], 'id: 42');
  assert.ok(lines[1]?.startsWith('data: '));
  assert.equal(lines[2], '');
  assert.equal(lines[3], '');
  // 裸换行会把一帧劈成两帧 —— JSON.stringify 把换行转义成两个字符，所以天然安全
  assert.equal(text.trimEnd().split('\n').length, 2);
});

test('心跳是一行注释 —— 代理掐空闲连接时用它保活', () => {
  assert.equal(encodeHeartbeat(), ': ping\n\n');
});

test('Last-Event-ID 解析：坏值一律当 0（重新发全量），不能抛', () => {
  assert.equal(parseLastEventId('17'), 17);
  assert.equal(parseLastEventId(undefined), 0);
  assert.equal(parseLastEventId(null), 0);
  assert.equal(parseLastEventId('abc'), 0);
  assert.equal(parseLastEventId('-3'), 0);
  assert.equal(parseLastEventId('1e999'), 0);
});
