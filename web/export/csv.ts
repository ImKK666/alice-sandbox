// web/export/csv.ts —— CSV 导出
//
// ⚠️ 首三字节必须是 EF BB BF（UTF-8 BOM）。
//
// Excel 靠文件头识别编码，**没有 BOM 就按本地 ANSI 读**。失败形态极阴险：
// WPS 打开完全正常、Excel 全乱码 —— 开发者本机装的多半是 WPS，大概率测不出来。
// 所以「导出文件首三字节是 EF BB BF」被写成 M3 验收第 5 条，并有一条测试守着
// （见 web/test/csv.test.ts）。
//
// 本文件刻意拆成两半：
//   · `toCsv()` / `withBom()` 是纯函数，能在 Node 里测；
//   · `download()` 碰 DOM，不进测试。
// 这样「首三字节」这条断言不需要浏览器就能跑进 ci.sh。

/** RFC 4180 的转义：含逗号、引号、换行的字段要用引号包起来，内部引号翻倍 */
function escapeField(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.split('"').join('""')}"`;
  return value;
}

export type CsvRow = readonly (string | number)[];

/** 二维数组 → CSV 文本（不含 BOM）。换行统一用 CRLF，Excel 对它最省心 */
export function toCsv(rows: readonly CsvRow[]): string {
  return rows.map((row) => row.map((cell) => escapeField(String(cell))).join(',')).join('\r\n');
}

/**
 * 加上 UTF-8 BOM。
 *
 * '﻿' 在 UTF-8 下编码就是 EF BB BF —— 不用手拼字节数组。
 */
export function withBom(text: string): string {
  return `﻿${text}`;
}

/** 导出文本的字节序列（测试用：断言首三字节） */
export function toUtf8Bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/**
 * 触发下载。
 *
 * 走 `<a download>` 而不是异步剪贴板 / showSaveFilePicker ——
 * 那两个需要 secure context，而 M5 之前（以及任何 http 明文场景）拿不到。
 */
export function download(fileName: string, text: string): void {
  const blob = new Blob([withBom(text)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
