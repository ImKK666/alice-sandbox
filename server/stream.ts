// server/stream.ts —— SSE 的帧缓冲与断点续传
//
// 07 §通信 选 SSE 而不是 WebSocket 的决定性理由：
// **EventSource 有浏览器内建的自动重连 + Last-Event-ID 断点续传**，
// 这正好白送掉手写 WS 重连协议那 150 行 —— 而那 150 行是课堂上最难复现最难调试的部分。
//
// ---------------------------------------------------------------------------
// Last-Event-ID 在这里是**缺口探测器**，不是回放索引
//
// M5 验收第 3 条要的是「拔网线 30 秒再插回，靠 Last-Event-ID 补齐，无需刷新」。
// 直觉做法是把所有历史帧存下来按 id 回放。这里没这么做，因为客户端**不持有派生状态**
// （见 web/net/store.ts：它渲染的是服务端算好的视图）——
// 所以「补齐」在语义上等价于「把现在的样子发过去一份」，回放历史是多余的。
//
// 于是分两种情况：
//   · 缺口在缓冲区内（几乎总是如此：断 30 秒通常只错过 1~3 帧）
//     → 只补那几帧，真增量，几 KB。
//   · 缺口太老 / 没带 id（首次连接、缓冲已滚掉）
//     → 发一帧 `resetLog: true` 的全量，客户端先清空再铺。
//
// 第二条是**兜底而不是降级**：它给出的结果和第一条完全一样，只是多花几 KB。
// 所以这里不存在「补齐失败」这个状态 —— 那是 WS 手写协议才有的东西。

import type { Frame } from './protocol.ts';

/** 每个席位保留多少帧。断 30 秒错过 1~3 帧，64 帧给出的余量是两个数量级 */
export const FRAME_BUFFER = 64;

export type FrameLog = {
  /** 记一帧，返回它的 id */
  push(frame: Frame): void;
  /** 从 afterId 之后的帧。返回 null = 缺口太老，调用方应当发全量 */
  since(afterId: number): readonly Frame[] | null;
  lastId(): number;
};

export function createFrameLog(): FrameLog {
  let frames: Frame[] = [];

  return {
    push(frame: Frame): void {
      frames.push(frame);
      if (frames.length > FRAME_BUFFER) frames = frames.slice(frames.length - FRAME_BUFFER);
    },
    since(afterId: number): readonly Frame[] | null {
      if (frames.length === 0) return afterId === 0 ? [] : null;
      const first = frames[0];
      const last = frames[frames.length - 1];
      if (first === undefined || last === undefined) return null;
      if (afterId >= last.id) return [];
      // 缺口比缓冲区还老 —— 补不齐，让调用方发全量
      if (afterId < first.id - 1) return null;
      return frames.filter((f) => f.id > afterId);
    },
    lastId(): number {
      const last = frames[frames.length - 1];
      return last === undefined ? 0 : last.id;
    },
  };
}

/**
 * 一个订阅者的进度。
 *
 * `lastEventSeq` 记的是**已经发给它的最后一条流水的 seq**，
 * 下一帧的 `newEvents` 就从这里往后取 —— 这是「流水推增量」的全部实现。
 */
export type Progress = {
  frameId: number;
  lastEventSeq: number;
};

export function newProgress(): Progress {
  return { frameId: 0, lastEventSeq: 0 };
}
