// web/components/MoneyInput.tsx —— 金额输入
//
// 07 号文档的目录：「MoneyInput.tsx  分↔W 换算 + 千分位（金额只在这里格式化）」。
//
// 两条设计：
//   ① **受控但保留原始文本**。玩家打「1」的中途不能被格式化成「1」再跳一下光标；
//      所以组件持有用户敲的字符串，只在失焦时规范化。
//   ② **拒绝而不是悄悄舍入**。0.005W 这类输入直接标红，不四舍五入 ——
//      「悄悄舍入」正是 D10 裁定优先级第 1 条要防的那类静默出错。

import { useEffect, useState } from 'react';

import { formatW, parseW } from './money.ts';

export type MoneyInputProps = {
  /** 当前值（分）。null = 空 */
  readonly valueFen: number | null;
  readonly onChange: (fen: number | null) => void;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  readonly width?: number;
};

export function MoneyInput(props: MoneyInputProps): React.JSX.Element {
  const { valueFen, onChange } = props;
  const [text, setText] = useState(() => (valueFen === null ? '' : formatW(valueFen, { grouping: false })));
  const [touched, setTouched] = useState(false);

  // 外部把值改了（撤销、切队伍、重置）时同步回来，但玩家正在敲的时候不打断
  useEffect(() => {
    if (touched) return;
    setText(valueFen === null ? '' : formatW(valueFen, { grouping: false }));
  }, [valueFen, touched]);

  const parsed = text.trim() === '' ? null : parseW(text);
  const invalid = text.trim() !== '' && parsed === null;

  return (
    <input
      className={invalid ? 'money bad' : 'money'}
      type="text"
      inputMode="numeric"
      value={text}
      disabled={props.disabled === true}
      placeholder={props.placeholder ?? ''}
      aria-label={props.ariaLabel ?? ''}
      aria-invalid={invalid}
      style={props.width === undefined ? undefined : { width: `${props.width}px` }}
      onChange={(e) => {
        setTouched(true);
        setText(e.target.value);
        const next = e.target.value.trim() === '' ? null : parseW(e.target.value);
        // 解析不出来时不往上报 —— 上层拿到的永远是合法的分，或者 null
        if (next !== null || e.target.value.trim() === '') onChange(next);
      }}
      onBlur={() => {
        setTouched(false);
        setText(parsed === null ? '' : formatW(parsed, { grouping: false }));
      }}
    />
  );
}
