// web/state/draft-driver.ts —— 订货会驱动器在界面这一侧的门面
//
// **状态机本身已经挪进 `engine/draft/driver.ts`**（M5，见 09 号文档 R-34）。
// 挪的理由是分层：M5 的服务端也要按格驱动它，而服务端不许 import 界面层。
// 单机真人 / 联机真人 / 无头机器人三条路径因此共用同一份，不存在第二个实现。
//
// 这里只剩两样真正属于界面的东西：
//   · 转出引擎那一份，让 M3 写下的 import 路径原样有效
//   · `warningsFor()` —— 卡面上那两个红字提示，是**文案**不是规则

import { committedOf, type DraftState } from '../../engine/draft/driver.ts';
import type { Bidder } from '../../engine/draft/meeting.ts';
import type { Order } from '../../engine/types.ts';
import { T } from '../i18n/text.ts';

export {
  autoFinish,
  awardsFor,
  cellUnitPriceFen,
  committedOf,
  currentTurn,
  draftFinished,
  heatOf,
  HUMAN_FALLBACK_PREFS,
  passCell,
  pick,
  startDraft,
  timeoutPass,
} from '../../engine/draft/driver.ts';
export type { DraftRound, DraftState } from '../../engine/draft/driver.ts';

/**
 * 这张卡对这支队伍有没有风险（缺 ISO / 量偏大）—— **只提示，不拦**。
 *
 * 见 R-21：接一张交不出的单、年末按 20% 缴违约罚款，是这游戏最该被亲身体会的一课。
 */
export function warningsFor(order: Order, bidder: Bidder, committed: number): readonly string[] {
  const out: string[] = [];
  if (order.isoRequired !== null && !bidder.isoQualified.includes(order.isoRequired)) {
    out.push(order.isoRequired);
  }
  if (committed + order.qty > 12) out.push(T.labels.bigQty);
  return out;
}

/** 供界面直接读某席位当前已接量 */
export function committedFor(state: DraftState, seatId: string): number {
  return committedOf(state, seatId);
}
