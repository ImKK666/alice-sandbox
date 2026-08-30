// web/board/pieces.tsx —— 盘面上的实体件：筹码堆 / 资格牌 / 贷款桶
//
// D8 说拟物盘面的核心价值不是「好看」，是**让每个规则动作可见**：
// 筹码从现金库挪到「租金」格、标识牌翻面、空桶往前挪一格。
// 所以这三个组件不是装饰，它们各自对应一条规则的**物理表达**：
//
//   · `<Chips>`    —— 筹码堆叠。数量本身就是信息（库里有几颗料、几个成品）
//   · `<FlipCard>` —— 资格牌背面朝上 / 翻正面。研发投满才翻，翻了才能投产
//   · `<Barrel>`   —— S032 的原话：「拿一个空桶放进对应格，桶里放张字条写贷款金额」
//
// 三个都是纯展示组件：拿到值，画出来，不改任何东西。

import { T } from '../i18n/text.ts';

/**
 * 筹码堆叠。
 *
 * 最多画 8 枚图标，超过就显示 `×47` —— 07 号文档的原话。
 * 为什么要有上限：一个格子里塞 47 个小圆点，读者数不出来也看不清，
 * 反而不如一个数字；而 1~8 枚的时候「一眼看出是几」比读数字快。
 */
export function Chips({ n }: { readonly n: number }): React.JSX.Element | null {
  if (n <= 0) return null;
  if (n > 8) return <span className="chips">×{n}</span>;
  return (
    <span className="chips">
      {Array.from({ length: n }, (_, i) => (
        <i key={i} className="chip" />
      ))}
    </span>
  );
}

/**
 * 资格牌 / 标识牌。
 *
 * `faceUp` = 已获得（研发投满、市场准入换证、ISO 到手、产线贴上标识）。
 * 背面朝上时压暗并留一条斜纹，让「还没拿到」在一屏里一眼可辨 ——
 * 这比只把数字置灰强：学生要的是「我还差哪几张牌」，那是个**清点**动作。
 *
 * 翻面用 CSS 的 3D 旋转，不用 JS。状态一变，浏览器自己补间。
 */
export function FlipCard(props: {
  readonly faceUp: boolean;
  readonly label: string;
  readonly value: string;
}): React.JSX.Element {
  return (
    <span className={props.faceUp ? 'flipcard up' : 'flipcard down'} aria-label={props.label}>
      <span className="flipcard-inner">{props.value === '' ? (props.faceUp ? T.labels.qualified : '') : props.value}</span>
    </span>
  );
}

/**
 * 贷款桶。
 *
 * S032 写得很具体：**拿一个空桶放进对应格，桶里放张字条写贷款金额（如 10W）**。
 * 5 年期长贷放 FY5 格，逐年往 FY1 挪，挪到头即到期还本。
 *
 * 所以这个组件画的就是「桶 + 字条」。`count` 是这一格里有几只桶 ——
 * 同一格可能有多笔（比如两笔都还剩 2 季的短贷）。
 */
export function Barrel(props: { readonly amount: string; readonly count: number }): React.JSX.Element {
  return (
    <span className="barrel" aria-label={T.board.barrel}>
      <span className="barrel-body" />
      <span className="barrel-slip money-text">{props.amount}</span>
      {props.count > 1 && <span className="barrel-count">×{props.count}</span>}
    </span>
  );
}
