// 金额显示。负数同时用颜色和减号标 —— 颜色只是辅助（同 R6 的道理）
import { formatW } from './money.ts';

export function Money(props: { readonly fen: number; readonly sign?: boolean }): React.JSX.Element {
  const text = props.sign === true ? formatW(props.fen, { sign: true }) : formatW(props.fen);
  return <span className={props.fen < 0 ? 'money-text neg' : 'money-text'}>{text}</span>;
}

/** 表格里的金额单元格 */
export function MoneyCell(props: { readonly fen: number; readonly sign?: boolean }): React.JSX.Element {
  return (
    <td className={props.fen < 0 ? 'money neg' : 'money'}>
      {props.sign === true ? formatW(props.fen, { sign: true }) : formatW(props.fen)}
    </td>
  );
}
